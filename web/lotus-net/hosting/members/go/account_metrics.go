package main

import (
	"context"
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
	{"recent_sign_ins", "Accounts whose unexpired session began in the last day, week and month.", "window",
		`SELECT w.name, count(DISTINCT s.account_id) FROM (VALUES ('1d', interval '1 day'), ('7d', interval '7 days'), ('30d', interval '30 days')) w(name, span)
		LEFT JOIN citizens.sessions s ON s.created_at > now() - w.span AND s.expires_at > now() GROUP BY 1`},
	{"vase_accounts", "Accounts that sign in with a Vase wallet.", "",
		`SELECT count(DISTINCT account_id) FROM citizens.vase_identities`},
	{"wallet_link_accounts", "Accounts with a linked wallet address, by network.", "network",
		`SELECT CASE WHEN address LIKE 'txpi1%' THEN 'testnet' ELSE 'mainnet' END, count(DISTINCT account_id) FROM citizens.wallet_links GROUP BY 1`},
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
	pool *pgxpool.Pool
	mu   sync.Mutex
	text string
	at   time.Time
}

func (h *accountMetricsHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if time.Since(h.at) >= accountMetricsEvery {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 8*time.Second)
		h.text, h.at = readAccountMetrics(ctx, h.pool), time.Now()
		cancel()
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	_, _ = w.Write([]byte(h.text))
}

// readAccountMetrics leaves out a metric it cannot read, so the dashboard
// shows a gap instead of a false zero.
func readAccountMetrics(ctx context.Context, pool *pgxpool.Pool) string {
	var out strings.Builder
	for _, metric := range accountMetrics {
		samples, err := metric.read(ctx, pool)
		if err != nil {
			// 42P01: a feature this deployment has not migrated has no table.
			var problem *pgconn.PgError
			if !errors.As(err, &problem) || problem.Code != "42P01" {
				log.Printf("Citizens account metric %s could not be read", metric.name)
			}
			continue
		}
		fmt.Fprintf(&out, "# HELP citizens_%[1]s %[2]s\n# TYPE citizens_%[1]s gauge\n%[3]s", metric.name, metric.help, samples)
	}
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
