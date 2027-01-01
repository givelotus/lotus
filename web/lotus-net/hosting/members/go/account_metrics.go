package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Totals for the accounts dashboard, served on LOTUS_CITIZENS_METRICS_LISTEN:
// a port of its own that no public route reaches. Every value is a count. No
// name, email, address or account id leaves the database.

const accountMetricsEvery = time.Minute

//go:embed migrations/023_login_days.sql
var loginDaysMigration string

//go:embed migrations/024_login_days_trigger.sql
var loginDaysTriggerMigration string

//go:embed migrations/025_login_days_backfill.sql
var loginDaysBackfillMigration string

// retentionCohort pairs each week after joining with the accounts it can be
// judged for: verified, not the team's, with the whole week over and all of it
// since sign-in days have been recorded. Week 1 is days 7 to 13 after joining.
const retentionCohort = ` FROM generate_series(1, 12) w
		CROSS JOIN (SELECT min(day) AS day FROM citizens.login_days WHERE NOT backfilled) started
		JOIN (SELECT id, (created_at AT TIME ZONE 'UTC')::date AS joined FROM citizens.accounts
			WHERE email_verified_at IS NOT NULL AND id NOT IN (SELECT account_id FROM citizens.team_accounts)) a
			ON a.joined + 7*w >= started.day AND a.joined + 7*w + 6 < (now() AT TIME ZONE 'UTC')::date
		GROUP BY w`

// accountMetric is one gauge. The query returns one row per label value, as
// (label, count), or a single count when label is empty.
type accountMetric struct {
	name, help, label, query string
}

var accountMetrics = []accountMetric{
	{"accounts", "Accounts, by whether their email is verified.", "email",
		`SELECT CASE WHEN email_verified_at IS NULL THEN 'unverified' ELSE 'verified' END, count(*) FROM citizens.accounts GROUP BY 1`},
	{"signups", "Accounts created in the last day, week and month.", "window",
		`SELECT w.name, count(a.id) FROM (VALUES ('1d', interval '1 day'), ('7d', interval '7 days'), ('30d', interval '30 days')) w(name, span)
		LEFT JOIN citizens.accounts a ON a.created_at > now() - w.span GROUP BY 1`},
	{"signups_on_day", "Accounts created on each of the last 30 UTC days.", "day",
		`SELECT to_char(d, 'YYYY-MM-DD'), count(a.id)
		FROM generate_series((now() AT TIME ZONE 'UTC')::date - 29, (now() AT TIME ZONE 'UTC')::date, interval '1 day') d
		LEFT JOIN citizens.accounts a ON (a.created_at AT TIME ZONE 'UTC')::date = d::date GROUP BY 1`},
	{"signed_in_accounts", "Accounts with a session that has not expired.", "",
		`SELECT count(DISTINCT account_id) FROM citizens.sessions WHERE expires_at > now()`},
	{"sign_ins_last_day", "Accounts that signed in during the last day and have not signed out.", "",
		`SELECT count(DISTINCT account_id) FROM citizens.sessions WHERE created_at > now() - interval '1 day' AND expires_at > now()`},
	{"retention_accounts", "Accounts old enough to have come back in each week after joining.", "week",
		`SELECT to_char(w, 'FM00'), count(*)` + retentionCohort},
	{"retention_returned", "Those of retention_accounts that signed in during that week.", "week",
		`SELECT to_char(w, 'FM00'), count(*) FILTER (WHERE EXISTS (SELECT FROM citizens.login_days l
			WHERE l.account_id = a.id AND l.day BETWEEN a.joined + 7*w AND a.joined + 7*w + 6))` + retentionCohort},
	{"vase_accounts", "Accounts that sign in with a Vase wallet.", "",
		`SELECT count(DISTINCT account_id) FROM citizens.vase_identities`},
	{"wallet_link_accounts", "Accounts with a linked wallet address, by network.", "network",
		`SELECT CASE WHEN address LIKE 'txpi1%' THEN 'testnet' ELSE 'mainnet' END, count(DISTINCT account_id) FROM citizens.wallet_links WHERE address IS NOT NULL GROUP BY 1`},
	{"passkey_accounts", "Accounts with a passkey.", "",
		`SELECT count(DISTINCT account_id) FROM citizens.passkeys`},
	{"handles", "Claimed handles, by network.", "network",
		`SELECT network, count(*) FROM citizens.handle_bindings GROUP BY 1`},
	{"patreon_links", "Linked Patreon accounts, by status.", "status",
		`SELECT patron_status, count(*) FROM citizens.patreon_links GROUP BY 1`},
	{"card_orders", "Card orders, by tier.", "tier",
		`SELECT tier_id, count(*) FROM citizens.card_orders GROUP BY 1`},
	{"newsletter_subscribers", "Accounts subscribed to the newsletter.", "",
		`SELECT count(*) FROM citizens.newsletter_preferences WHERE subscribed`},
	{"mail_waiting", "Account emails still to be sent.", "",
		`SELECT count(*) FROM citizens.account_mail_queue WHERE payload IS NOT NULL AND expires_at > now()`},
}

type accountMetricsHandler struct {
	pool   *pgxpool.Pool
	mu     sync.Mutex
	text   string
	at     time.Time
	failed map[string]bool // metrics whose failure is already logged
}

func (h *accountMetricsHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if time.Since(h.at) >= accountMetricsEvery {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 8*time.Second)
		h.text, h.at = h.read(ctx), time.Now()
		cancel()
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	_, _ = w.Write([]byte(h.text))
}

// read leaves out a metric it cannot read, so the dashboard shows a gap
// instead of a false zero.
func (h *accountMetricsHandler) read(ctx context.Context) string {
	var out strings.Builder
	failed := map[string]bool{}
	for _, metric := range accountMetrics {
		samples, err := metric.read(ctx, h.pool)
		if err != nil {
			failed[metric.name] = true
			if !h.failed[metric.name] {
				var problem *pgconn.PgError
				code := "none"
				if errors.As(err, &problem) {
					code = problem.Code
				}
				log.Printf("Citizens account metric %s could not be read: PostgreSQL code %s", metric.name, code)
			}
			continue
		}
		fmt.Fprintf(&out, "# HELP citizens_%[1]s %[2]s\n# TYPE citizens_%[1]s gauge\n%[3]s", metric.name, metric.help, samples)
	}
	h.failed = failed
	return out.String()
}

func (m accountMetric) read(ctx context.Context, pool *pgxpool.Pool) (string, error) {
	rows, err := pool.Query(ctx, m.query)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var out strings.Builder
	for rows.Next() {
		var value string
		var count int64
		if m.label == "" {
			if err := rows.Scan(&count); err != nil {
				return "", err
			}
			fmt.Fprintf(&out, "citizens_%s %d\n", m.name, count)
			continue
		}
		if err := rows.Scan(&value, &count); err != nil {
			return "", err
		}
		fmt.Fprintf(&out, "citizens_%s{%s=%q} %d\n", m.name, m.label, value, count)
	}
	return out.String(), rows.Err()
}

// serveAccountMetrics listens until ctx ends. A failure here is logged and
// never stops the account service.
func serveAccountMetrics(ctx context.Context, listen string, pool *pgxpool.Pool) {
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", &accountMetricsHandler{pool: pool})
	server := &http.Server{Addr: listen, Handler: mux, ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 15 * time.Second}
	stop := context.AfterFunc(ctx, func() { _ = server.Close() })
	defer stop()
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Print("Citizens account metrics listener stopped")
	}
}
