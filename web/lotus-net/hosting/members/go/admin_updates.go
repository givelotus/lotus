package main

import (
	"context"
	"crypto/rand"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	postSlug         = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	errPostMissing   = errors.New("no such post")
	errPostTooLarge  = errors.New("the email would be too large")
	errPostDraft     = errors.New("the post is a draft")
	errNobodyWaiting = errors.New("nobody is left to send to")
)

type updatesMailer struct {
	mail *resendAccountMail
	// Whether the provider can tell us of bounces and complaints.
	hearsBounces bool
}

func (s *signup) registerUpdates(mux *http.ServeMux, mailer updatesMailer) {
	mux.HandleFunc("GET /api/v1/updates", s.protect("GET", s.publicUpdates))
	mux.HandleFunc("GET "+unsubscribePath+"{token}", s.unsubscribe)
	mux.HandleFunc("POST "+unsubscribePath+"{token}", s.unsubscribe)
	mux.HandleFunc("GET /api/v1/admin/posts", s.protectAdmin("GET", writeUpdates, mailer.list(s)))
	mux.HandleFunc("PUT /api/v1/admin/posts", s.protectAdmin("PUT", writeUpdates, s.adminSavePost))
	mux.HandleFunc("DELETE /api/v1/admin/posts", s.protectAdmin("DELETE", writeUpdates, s.adminDeletePost))
	mux.HandleFunc("POST /api/v1/admin/posts/preview", s.protectAdmin("POST", writeUpdates, s.adminPreview))
	mux.HandleFunc("POST /api/v1/admin/posts/test", s.protectAdmin("POST", writeUpdates, mailer.test(s)))
	mux.HandleFunc("POST /api/v1/admin/posts/send", s.protectAdmin("POST", sendUpdates, mailer.send(s)))
}

type adminPost struct {
	updatePost
	// How many people Send would reach now: updates on, and not yet sent this post.
	Recipients int            `json:"recipients"`
	Deliveries map[string]int `json:"deliveries"`
}

func (m updatesMailer) list(s *signup) adminHandler {
	return func(w http.ResponseWriter, r *http.Request, _ adminSession) {
		posts, err := s.adminPosts(r.Context())
		if err != nil {
			sessionUnavailable(w)
			return
		}
		authJSON(w, http.StatusOK, map[string]any{"posts": posts, "bouncesMissing": !m.hearsBounces})
	}
}

func (s *signup) adminPosts(ctx context.Context) ([]adminPost, error) {
	posts, err := s.readPosts(ctx, `ORDER BY posted_on DESC, created_at DESC`)
	if err != nil {
		return nil, err
	}
	type counts struct {
		recipients int
		deliveries map[string]int
	}
	rows, err := s.pool.Query(ctx, `
		WITH wanting AS MATERIALIZED (SELECT a.id FROM citizens.accounts a WHERE `+wantsUpdates+`),
		deliveries AS (SELECT c.post_id, d.account_id, d.state FROM citizens.campaign_deliveries d JOIN citizens.campaigns c ON c.id = d.campaign_id)
		SELECT u.id::text,
		       (SELECT count(*) FROM wanting) - (SELECT count(*) FROM deliveries d JOIN wanting ON wanting.id = d.account_id
		           WHERE d.post_id = u.id AND d.state IN ('waiting', 'sent', 'unknown')),
		       (SELECT COALESCE(jsonb_object_agg(state, n), '{}') FROM (SELECT state, count(*) AS n FROM deliveries d WHERE d.post_id = u.id GROUP BY state) x)
		FROM citizens.update_posts u`)
	if err != nil {
		return nil, err
	}
	byPost := map[string]counts{}
	var id string
	var found counts
	if _, err := pgx.ForEachRow(rows, []any{&id, &found.recipients, &found.deliveries}, func() error {
		byPost[id] = found
		found.deliveries = nil
		return nil
	}); err != nil {
		return nil, err
	}
	list := make([]adminPost, len(posts))
	for i, post := range posts {
		list[i] = adminPost{post, byPost[post.ID].recipients, byPost[post.ID].deliveries}
	}
	return list, nil
}

func readPost(w http.ResponseWriter, r *http.Request) (updatePost, bool) {
	var post updatePost
	// A post with every picture linked stays far below this; it bounds memory.
	if !readLimitedJSON(w, r, &post, 1<<20, "The post could not be read.") {
		return post, false
	}
	post.Title = strings.TrimSpace(readable(post.Title))
	post.Summary, post.Body = readable(post.Summary), readable(post.Body)
	_, dateErr := time.Parse(time.DateOnly, post.Date)
	if post.Title == "" || strings.ContainsAny(post.Title, "\r\n") || !postSlug.MatchString(post.Slug) || dateErr != nil ||
		strings.TrimSpace(post.Summary) == "" || strings.TrimSpace(post.Body) == "" {
		authJSON(w, http.StatusBadRequest, map[string]string{"code": "post_incomplete", "error": "A post needs a title, a link name, a date, a summary and a text."})
		return post, false
	}
	return post, true
}

// postTooLarge: lotus.net can show the post, but it does not fit in an email.
func postTooLarge(w http.ResponseWriter) {
	authJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"code": "post_too_large", "error": "The email of this post would be too large to send."})
}

// adminSavePost adds a post, or changes the one with the given id.
func (s *signup) adminSavePost(w http.ResponseWriter, r *http.Request, _ adminSession) {
	post, ok := readPost(w, r)
	if !ok {
		return
	}
	query := `INSERT INTO citizens.update_posts (slug, posted_on, title, summary, body, published)
		VALUES ($1, $2::text::date, $3, $4, $5, $6) RETURNING id::text`
	args := []any{post.Slug, post.Date, post.Title, post.Summary, post.Body, post.Published}
	if post.ID != "" {
		query = `UPDATE citizens.update_posts SET slug = $1, posted_on = $2::text::date, title = $3, summary = $4, body = $5, published = $6
			WHERE id::text = $7 RETURNING id::text`
		args = append(args, post.ID)
	}
	err := s.pool.QueryRow(r.Context(), query, args...).Scan(&post.ID)
	var conflict *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		authError(w, http.StatusNotFound, "Not found.")
	case errors.As(err, &conflict) && conflict.Code == "23505":
		authJSON(w, http.StatusConflict, map[string]string{"code": "slug_taken", "error": "Another post has this link name."})
	case err != nil:
		sessionUnavailable(w)
	default:
		authJSON(w, http.StatusOK, post)
	}
}

func (s *signup) adminDeletePost(w http.ResponseWriter, r *http.Request, _ adminSession) {
	var body struct{ ID string }
	if !readSignupJSON(w, r, &body) {
		return
	}
	if _, err := s.pool.Exec(r.Context(), `DELETE FROM citizens.update_posts WHERE id::text = $1`, body.ID); err != nil {
		sessionUnavailable(w)
		return
	}
	authJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

type adminHandler = func(http.ResponseWriter, *http.Request, adminSession)

func (s *signup) adminPreview(w http.ResponseWriter, r *http.Request, _ adminSession) {
	post, ok := readPost(w, r)
	if !ok {
		return
	}
	_, inSummary := parsePost([]byte(post.Summary), "")
	_, inBody := parsePost([]byte(post.Body), "")
	mail := updateMail(post, s.origin.String()).fill(map[string]string{"unsubscribe": s.origin.String() + "/updates/unsubscribe/"})
	authJSON(w, http.StatusOK, map[string]any{
		"page": render(pageTemplate, []updatePost{post}), "email": mail.HTML, "plain": mail.Plain,
		"droppedLinks": append(inSummary, inBody...),
	})
}

// test sends the post as it is in the editor to the signed-in admin alone.
func (m updatesMailer) test(s *signup) adminHandler {
	return func(w http.ResponseWriter, r *http.Request, admin adminSession) {
		post, ok := readPost(w, r)
		if !ok {
			return
		}
		if strings.HasSuffix(admin.email, placeholderEmailSuffix) {
			authJSON(w, http.StatusConflict, map[string]string{"code": "no_email", "error": "Your account has no email address."})
			return
		}
		link, err := unsubscribeLink(r.Context(), s.pool, s.edge.apiOrigin(), admin.accountID)
		if err != nil {
			sessionUnavailable(w)
			return
		}
		content := updateMail(post, s.origin.String())
		if !content.fits() {
			postTooLarge(w)
			return
		}
		mail := content.fill(map[string]string{"unsubscribe": link})
		if err := m.mail.sendBulk(r.Context(), admin.email, mail, link, rand.Text()); err != nil {
			authJSON(w, http.StatusBadGateway, map[string]string{"code": "mail_refused", "error": "The mail service did not take the message."})
			return
		}
		authJSON(w, http.StatusOK, map[string]string{"sentTo": admin.email})
	}
}

// send queues a published post for everyone who wants updates and has not been
// sent it. Pressing it twice queues nobody twice.
func (m updatesMailer) send(s *signup) adminHandler {
	return func(w http.ResponseWriter, r *http.Request, admin adminSession) {
		var body struct{ ID string }
		if !readSignupJSON(w, r, &body) {
			return
		}
		if !admin.fresh {
			authJSON(w, http.StatusForbidden, map[string]string{"code": "reauthentication_required", "error": "Sign in again to send."})
			return
		}
		ctx := r.Context()
		var queued int64
		err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
			// The lock makes a second press wait, and then find nobody left.
			rows, err := tx.Query(ctx, selectUpdatePosts+`WHERE id::text = $1 FOR UPDATE`, body.ID)
			if err != nil {
				return err
			}
			post, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[updatePost])
			if errors.Is(err, pgx.ErrNoRows) {
				return errPostMissing
			}
			if err != nil {
				return err
			}
			if !post.Published {
				return errPostDraft
			}
			mail := updateMail(post, s.origin.String())
			if !mail.fits() {
				return errPostTooLarge
			}
			if _, err := tx.Exec(ctx, `DELETE FROM citizens.campaign_deliveries d USING citizens.campaigns c
				WHERE c.id = d.campaign_id AND c.post_id::text = $1 AND d.state IN ('failed', 'skipped')`, post.ID); err != nil {
				return err
			}
			campaign := uuid.NewString()
			if _, err := tx.Exec(ctx, `INSERT INTO citizens.campaigns (id, post_id, subject, html, plain)
				VALUES ($1::text::uuid, $2::text::uuid, $3, $4, $5)`, campaign, post.ID, mail.Subject, mail.HTML, mail.Plain); err != nil {
				return err
			}
			result, err := tx.Exec(ctx, `INSERT INTO citizens.campaign_deliveries (campaign_id, account_id)
				SELECT $1::text::uuid, a.id FROM citizens.accounts a WHERE `+wantsUpdates+` AND NOT EXISTS (
					SELECT FROM citizens.campaign_deliveries d JOIN citizens.campaigns c ON c.id = d.campaign_id
					WHERE c.post_id::text = $2 AND d.account_id = a.id)`, campaign, post.ID)
			if err != nil {
				return err
			}
			if queued = result.RowsAffected(); queued == 0 {
				return errNobodyWaiting
			}
			return nil
		})
		switch {
		case errors.Is(err, errPostMissing):
			authError(w, http.StatusNotFound, "Not found.")
		case errors.Is(err, errPostDraft):
			authJSON(w, http.StatusConflict, map[string]string{"code": "post_draft", "error": "Publish the post first."})
		case errors.Is(err, errPostTooLarge):
			postTooLarge(w)
		case errors.Is(err, errNobodyWaiting):
			authJSON(w, http.StatusConflict, map[string]string{"code": "nobody_left", "error": "Everyone with updates on already has this post."})
		case err != nil:
			sessionUnavailable(w)
		default:
			authJSON(w, http.StatusOK, map[string]int64{"queued": queued})
		}
	}
}
