package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

var errRotationNotReady = errors.New("wallet backup rotation not ready")

type authorityRotationClient struct {
	origin *url.URL
	token  string
	client *http.Client
	local  backupStore
}

func rotationClientFromEnvironment() (*authorityRotationClient, error) {
	origin, token, path := os.Getenv("LOTUS_CITIZENS_VASE_ROTATION_URL"), os.Getenv("LOTUS_CITIZENS_VASE_ROTATION_TOKEN"), os.Getenv("LOTUS_CITIZENS_VASE_ROTATION_CA")
	if origin == "" && token == "" && path == "" {
		return nil, nil
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" || origin != "https://"+u.Host {
		return nil, errors.New("invalid Vase rotation origin")
	}
	raw, err := tokenEncoding.Strict().DecodeString(token)
	if err != nil || len(raw) != 32 || path == "" {
		return nil, errors.New("invalid Vase rotation service credential")
	}
	ca, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("Vase rotation CA unavailable")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return nil, errors.New("Vase rotation CA invalid")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS13, RootCAs: roots}, DisableCompression: true}
	return &authorityRotationClient{origin: u, token: token, client: &http.Client{Transport: transport, Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (c *authorityRotationClient) operation(ctx context.Context, f opaqueFlow, kind string) error {
	if c == nil {
		return errors.New("Vase rotation service unavailable")
	}
	if kind != "check" && kind != "cancel" {
		return errors.New("invalid rotation operation")
	}
	if c.local != nil {
		rot := backupRotation{
			AccountID:              f.AccountID.String(),
			CredentialID:           f.CredentialID.String(),
			KeyEpoch:               1,
			CurrentCredentialEpoch: f.Epoch - 1,
		}
		if kind == "check" {
			ready, err := c.local.CheckRotation(ctx, rot)
			if err != nil {
				return errors.New("Vase rotation service denied request")
			}
			if !ready {
				return errRotationNotReady
			}
			return nil
		}
		if err := c.local.CancelRotation(ctx, rot); err != nil {
			return errors.New("Vase rotation service denied request")
		}
		return nil
	}
	payload, err := json.Marshal(struct {
		AccountID              string `json:"accountId"`
		CredentialID           string `json:"credentialId"`
		KeyEpoch               int64  `json:"keyEpoch"`
		CurrentCredentialEpoch int64  `json:"currentCredentialEpoch"`
	}{f.AccountID.String(), f.CredentialID.String(), 1, f.Epoch - 1})
	if err != nil {
		return errors.New("invalid rotation request")
	}
	target := *c.origin
	target.Path = "/api/internal/credential-rotation/" + kind
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(payload))
	if err != nil {
		return errors.New("Vase rotation request unavailable")
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	response, err := c.client.Do(req)
	if err != nil {
		return errors.New("Vase rotation service unavailable")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return errors.New("Vase rotation service denied request")
	}
	dec := json.NewDecoder(io.LimitReader(response.Body, 1024))
	dec.DisallowUnknownFields()
	var ready bool
	if kind == "check" {
		var result struct {
			Ready bool `json:"ready"`
		}
		if err := dec.Decode(&result); err != nil {
			return errors.New("invalid Vase rotation response")
		}
		ready = result.Ready
	} else {
		var result struct {
			Cancelled bool `json:"cancelled"`
		}
		if err := dec.Decode(&result); err != nil {
			return errors.New("invalid Vase rotation response")
		}
		ready = result.Cancelled
	}
	if dec.Decode(new(any)) != io.EOF {
		return errors.New("invalid Vase rotation response")
	}
	if !ready {
		return errRotationNotReady
	}
	return nil
}

// The account row lock serializes rotation completion and all credential epoch
// mutations. Only cancel a fence when the old epoch is still authoritative.
func (s *signup) cancelPendingRotation(ctx context.Context, c *sharedAuthConfig, account pgtype.UUID, tokenDigest *[32]byte, expiredOnly bool, principal *authoritySession) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var current int64
		if err := tx.QueryRow(ctx, `SELECT credential_epoch FROM citizens.accounts WHERE id=$1 FOR UPDATE`, account).Scan(&current); errors.Is(err, pgx.ErrNoRows) {
			return nil
		} else if err != nil {
			return err
		}
		if principal != nil {
			if err := lockAuthoritySession(ctx, tx, *principal, true); err != nil {
				return err
			}
		}
		var f opaqueFlow
		f.Kind = "change"
		f.AccountID = account
		var digest []byte
		var raw any
		if tokenDigest != nil {
			raw = tokenDigest[:]
		}
		err := tx.QueryRow(ctx, `SELECT credential_id,epoch,token_digest FROM citizens.opaque_flows WHERE account_id=$1 AND kind='change'
           AND ($2::bytea IS NULL OR token_digest=$2) AND (NOT $3 OR expires_at<=clock_timestamp()) FOR UPDATE`, account, raw, expiredOnly).Scan(&f.CredentialID, &f.Epoch, &digest)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if current == f.Epoch-1 {
			if err := c.rotation.operation(ctx, f, "cancel"); err != nil {
				return err
			}
		} else if current < f.Epoch-1 {
			return errors.New("invalid pending credential epoch")
		}
		_, err = tx.Exec(ctx, `DELETE FROM citizens.opaque_flows WHERE token_digest=$1`, digest)
		return err
	})
}
func (s *signup) cancelOpaqueRegistration(w http.ResponseWriter, r *http.Request, c *sharedAuthConfig) {
	var body struct {
		FlowID string `json:"flowId"`
	}
	if !readAuthorityJSON(w, r, &body) {
		return
	}
	digest, ok := authorityTokenDigest(body.FlowID)
	if !ok {
		memberUnauthorized(w)
		return
	}
	p, err := s.authSession(r.Context(), r, true)
	if err != nil {
		authorityFailure(w, err)
		return
	}
	if p.AuthMethod != "strong" {
		memberUnauthorized(w)
		return
	}
	if err = s.cancelPendingRotation(r.Context(), c, p.AccountID, &digest, false, &p); err != nil {
		authorityFailure(w, err)
		return
	}
	authJSON(w, http.StatusOK, map[string]bool{"status": true})
}

// Reconcile expired pending operations without relying on a browser to cancel.
// Errors retain the durable row for a retry rather than discarding the fence.
func (s *signup) reconcileRotations(ctx context.Context, c *sharedAuthConfig) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		batchCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		var accounts []pgtype.UUID
		rows, err := s.pool.Query(batchCtx, `SELECT account_id FROM citizens.opaque_flows WHERE kind='change' AND expires_at<=clock_timestamp() ORDER BY expires_at LIMIT 20`)
		if err == nil {
			for rows.Next() {
				var id pgtype.UUID
				if rows.Scan(&id) == nil {
					accounts = append(accounts, id)
				}
			}
			rows.Close()
		}
		for _, account := range accounts {
			if batchCtx.Err() != nil {
				break
			}
			_ = s.cancelPendingRotation(batchCtx, c, account, nil, true, nil)
		}
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
