package main

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"net/http"
	"strings"
	"text/template"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/029_campaigns.sql
var campaignsMigration string

const unsubscribePath = "/api/v1/updates/unsubscribe/"

// wantsUpdates holds for an account a that gets Lotus Updates right now. The
// count on the Send screen, the queue and each single sending all use it.
const wantsUpdates = `(a.email_verified_at IS NOT NULL AND a.email NOT LIKE '%` + placeholderEmailSuffix + `'
	AND citizens.newsletter_blocked_reason(a.id, a.email) IS NULL
	AND EXISTS (SELECT FROM citizens.newsletter_preferences p WHERE p.account_id = a.id AND p.subscribed
	            AND p.consent_email = a.email AND p.email_verified_at = a.email_verified_at))`

// bulkMail is one message for many people. {{unsubscribe}}, and any {{name}}
// in a delivery's fields, is replaced for each of them.
type bulkMail struct{ Subject, HTML, Plain string }

func (m bulkMail) fill(fields map[string]string) bulkMail {
	var plain, escaped []string
	for name, value := range fields {
		plain = append(plain, "{{"+name+"}}", value)
		escaped = append(escaped, "{{"+name+"}}", html.EscapeString(value))
	}
	words := strings.NewReplacer(plain...)
	return bulkMail{words.Replace(m.Subject), strings.NewReplacer(escaped...).Replace(m.HTML), words.Replace(m.Plain)}
}

func (m *resendAccountMail) sendBulk(ctx context.Context, to string, mail bulkMail, unsubscribe, key string) error {
	return m.post(ctx, resendMessage{
		To: []string{to}, Subject: mail.Subject, HTML: mail.HTML, Text: mail.Plain,
		Headers: map[string]string{"List-Unsubscribe": "<" + unsubscribe + ">", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"},
	}, fmt.Sprintf("citizens/updates/%x", sha256.Sum256([]byte(key))))
}

// resend-relay takes updates up to 4 MiB. The rest is room for the recipient
// and the unsubscribe link, which is in the message three times.
const bulkMailLimit = 4<<20 - 16<<10

// fits reports whether the message is small enough to send. Encoding makes it
// larger: a "<" takes nine bytes in the HTML and six in the text.
func (mail bulkMail) fits() bool {
	raw, err := json.Marshal(mail)
	return err == nil && len(raw) <= bulkMailLimit
}

// Tables and inline colors, because mail programs drop much of the rest. It
// has no pictures, so blocking them changes nothing.
var mailTemplate = template.Must(template.New("mail").Funcs(postFuncs).Parse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>{{html .Post.Title}}</title>
<style>
:root { color-scheme: light dark; }
h4, h5, h6 { margin: 24px 0 8px; font-size: 18px; line-height: 1.35; }
p { margin: 0 0 16px; }
ul, ol { margin: 0 0 16px; padding-left: 22px; }
li { margin: 0 0 10px; }
a { color: #6b0080; }
code, pre { font-family: Menlo, Consolas, monospace; font-size: 14px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
blockquote { margin: 0 0 16px; padding-left: 14px; border-left: 3px solid #d9cbe0; }
img { max-width: 100%; height: auto; }
@media (prefers-color-scheme: dark) {
  .outer { background-color: #17101b !important; }
  .card { background-color: #241a2a !important; border-color: #443350 !important; }
  .ink, .ink h1, .ink h4, .ink h5, .ink h6 { color: #f4eef7 !important; }
  .quiet, .quiet a { color: #bcaec6 !important; }
  .brand, .ink a { color: #e5a8f3 !important; }
  .button { background-color: #e5a8f3 !important; }
  .button a { color: #241a2a !important; }
}
</style>
</head>
<body class="outer" style="margin:0;padding:0;background-color:#f6f3f8;">
<table role="presentation" class="outer" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f6f3f8" style="background-color:#f6f3f8;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
<tr><td class="brand" style="padding:0 4px 14px;font:700 15px/1.4 Arial,Helvetica,sans-serif;letter-spacing:1.5px;color:#6b0080;">LOTUS UPDATES</td></tr>
<tr><td class="card ink" bgcolor="#ffffff" style="padding:28px 24px;background-color:#ffffff;border:1px solid #ddd5e0;border-radius:14px;font:16px/1.6 Arial,Helvetica,sans-serif;color:#221c25;">
<h1 style="margin:0 0 6px;font-size:25px;line-height:1.25;">{{html .Post.Title}}</h1>
<p class="quiet" style="margin:0 0 18px;font-size:14px;color:#62586a;">{{.Day}}</p>
{{whole .Post.Summary .Site}}{{whole .Post.Body .Site}}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;"><tr>
<td class="button" bgcolor="#6b0080" style="background-color:#6b0080;border-radius:999px;"><a href="{{.Link}}" style="display:inline-block;padding:13px 26px;font:700 16px/1.2 Arial,Helvetica,sans-serif;color:#ffffff;text-decoration:none;">Read it on lotus.net</a></td>
</tr></table>
</td></tr>
<tr><td class="quiet" style="padding:16px 4px 0;font:13px/1.6 Arial,Helvetica,sans-serif;color:#62586a;">
You get Lotus Updates because you have a Lotus account with updates turned on.
<a href="{{"{{unsubscribe}}"}}" style="color:#62586a;">Unsubscribe</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`))

var mailPlainTemplate = template.Must(template.New("plain").Funcs(postFuncs).Parse(`{{.Post.Title}}
{{.Day}}

{{plain .Post.Summary .Site}}

{{plain .Post.Body .Site}}

Read it on lotus.net: {{.Link}}

--
You get Lotus Updates because you have a Lotus account with updates turned on.
Unsubscribe: {{"{{unsubscribe}}"}}
`))

func updateMail(post updatePost, site string) bulkMail {
	day, _ := time.Parse(time.DateOnly, post.Date)
	data := map[string]any{"Post": post, "Site": site,
		"Day": day.Format("January 2, 2006"), "Link": site + "/updates/#" + post.Slug}
	return bulkMail{post.Title, render(mailTemplate, data), render(mailPlainTemplate, data)}
}

type queryRower interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// unsubscribeLink is the same for every message to an account, and is what
// stops them without signing in.
func unsubscribeLink(ctx context.Context, db queryRower, apiOrigin, accountID string) (string, error) {
	var token string
	err := db.QueryRow(ctx, `INSERT INTO citizens.unsubscribe_links AS l (account_id) VALUES ($1::text::uuid)
		ON CONFLICT (account_id) DO UPDATE SET account_id = l.account_id RETURNING token::text`, accountID).Scan(&token)
	return apiOrigin + unsubscribePath + token, err
}

// unsubscribe answers the button on the page that the link opens, and the
// mail programs that post to it themselves. The token is the whole proof, so
// there is no origin to check. Opening the link alone changes nothing: mail
// scanners open links.
func (s *signup) unsubscribe(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	token, err := uuid.Parse(r.PathValue("token"))
	if err != nil {
		authError(w, http.StatusNotFound, "This unsubscribe link is not valid.")
		return
	}
	if r.Method != http.MethodPost {
		http.Redirect(w, r, s.origin.String()+"/updates/unsubscribe/#"+token.String(), http.StatusSeeOther)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var account string
		if err := tx.QueryRow(ctx, `SELECT a.id::text FROM citizens.accounts a JOIN citizens.unsubscribe_links l ON l.account_id = a.id
			WHERE l.token = $1 FOR UPDATE OF a`, token).Scan(&account); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO citizens.newsletter_preferences AS p
				(account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision)
			SELECT id, email, email_verified_at, false, 'unsubscribe-link/1', statement_timestamp(), 1
			FROM citizens.accounts WHERE id = $1::text::uuid AND email_verified_at IS NOT NULL
			ON CONFLICT (account_id) DO UPDATE SET subscribed = false, consent_version = EXCLUDED.consent_version,
				changed_at = EXCLUDED.changed_at, revision = p.revision + 1
			WHERE p.subscribed`, account)
		return err
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		authError(w, http.StatusNotFound, "This unsubscribe link is not valid.")
	case err != nil:
		sessionUnavailable(w)
	default:
		authJSON(w, http.StatusOK, map[string]bool{"unsubscribed": true})
	}
}

// sendNextDelivery sends at most one waiting message and reports whether there
// was one. Its row is settled before the next is taken. If this process dies
// in between, the row is tried again after a minute under the same key, which
// the provider accepts once.
func sendNextDelivery(ctx context.Context, pool *pgxpool.Pool, mail *resendAccountMail, apiOrigin string) (bool, error) {
	var campaign, account, email, state string
	var content bulkMail
	var fields map[string]string
	var attempts int
	var unsureBefore *time.Time
	var unsubscribe string
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		// The provider remembers a key for 24 hours. Past that, sending again
		// could deliver a second copy.
		err := tx.QueryRow(ctx, `
			SELECT d.campaign_id::text, d.account_id::text, a.email, c.subject, c.html, c.plain, d.fields, d.attempts + 1, d.unsure_since,
			       CASE WHEN c.post_id IS NULL OR (`+wantsUpdates+` AND EXISTS (SELECT FROM citizens.update_posts u WHERE u.id = c.post_id AND u.published))
			            THEN CASE WHEN d.unsure_since < statement_timestamp() - interval '23 hours' THEN 'unknown' ELSE 'waiting' END
			            ELSE CASE WHEN d.unsure_since IS NULL THEN 'skipped' ELSE 'unknown' END END
			FROM citizens.campaign_deliveries d
			JOIN citizens.campaigns c ON c.id = d.campaign_id
			JOIN citizens.accounts a ON a.id = d.account_id
			WHERE d.state = 'waiting' AND d.next_attempt_at <= statement_timestamp()
			ORDER BY d.next_attempt_at LIMIT 1 FOR UPDATE OF d SKIP LOCKED`).
			Scan(&campaign, &account, &email, &content.Subject, &content.HTML, &content.Plain, &fields, &attempts, &unsureBefore, &state)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE citizens.campaign_deliveries
			SET state = $3, attempts = $4, next_attempt_at = statement_timestamp() + interval '1 minute',
			    unsure_since = COALESCE(unsure_since, statement_timestamp())
			WHERE campaign_id = $1::text::uuid AND account_id = $2::text::uuid`, campaign, account, state, attempts); err != nil {
			return err
		}
		unsubscribe, err = unsubscribeLink(ctx, tx, apiOrigin, account)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if state != "waiting" {
		return true, nil
	}

	if fields == nil {
		fields = map[string]string{}
	}
	fields["unsubscribe"] = unsubscribe
	err = mail.sendBulk(ctx, email, content.fill(fields), unsubscribe, campaign+"\x00"+account+"\x00"+email)
	state, delay := "sent", 0
	var refusal *resendMailError
	if errors.As(err, &refusal) && !refusal.retryable {
		state = "failed"
		if unsureBefore != nil {
			// This try was refused, but an earlier one may have been delivered.
			// "failed" would let the next Send mail the person again.
			state = "unknown"
		}
	} else if err != nil {
		state, delay = "waiting", 15<<min(attempts-1, 6)
	}
	// "Too many requests" means that it was not accepted.
	refused := refusal != nil && refusal.status == http.StatusTooManyRequests
	settle, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err = pool.Exec(settle, `UPDATE citizens.campaign_deliveries
		SET state = $4, next_attempt_at = statement_timestamp() + make_interval(secs => $5),
		    unsure_since = CASE WHEN $6 THEN $7 ELSE unsure_since END
		WHERE campaign_id = $1::text::uuid AND account_id = $2::text::uuid AND attempts = $3 AND state = 'waiting'`,
		campaign, account, attempts, state, delay, refused, unsureBefore)
	return true, err
}

// The provider takes 10 requests a second from the whole team. Half of that
// leaves room for sign-up and password mail.
const deliveryPace = 200 * time.Millisecond

func deliverCampaigns(ctx context.Context, pool *pgxpool.Pool, mail *resendAccountMail, apiOrigin string) {
	for ctx.Err() == nil {
		attempt, cancel := context.WithTimeout(ctx, 20*time.Second)
		handled, err := sendNextDelivery(attempt, pool, mail, apiOrigin)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Print("Citizens campaign delivery operation failed")
		}
		pause := 5 * time.Second
		if handled {
			pause = deliveryPace
		}
		select {
		case <-ctx.Done():
		case <-time.After(pause):
		}
	}
}
