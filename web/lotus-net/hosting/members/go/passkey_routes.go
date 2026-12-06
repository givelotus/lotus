package main

import (
	"context"
	"errors"
	"net"
	"net/http"
)

// The passkey credential service uses the same immutable account, session
// store, epoch and authorization boundary as OPAQUE, not another account
// table or a second login protocol API token.
func (s *signup) registerPasskeys(mux *http.ServeMux, shared *sharedAuthConfig, rpID string) error {
	if shared == nil || s.origin == nil || rpID == "" {
		return errors.New("passkeys require shared account authority and a configured RP")
	}
	origins := []string{s.origin.String()}
	walletOrigin := s.walletOrigin
	if s.edge != nil {
		walletOrigin = s.edge.walletOrigin
	}
	if walletOrigin != nil {
		origins = append(origins, walletOrigin.String())
	}
	hooks := passkeyHooks{
		current: func(ctx context.Context, r *http.Request, fresh bool) (passkeyPrincipal, error) {
			session, err := s.authSession(ctx, r, fresh)
			if err != nil {
				return passkeyPrincipal{}, err
			}
			return passkeyPrincipal{AccountID: session.AccountID, Epoch: session.CredentialEpoch, Digest: session.Digest}, nil
		},
		login: newAuthoritySession,
		setCookie: func(w http.ResponseWriter, token string) {
			s.setSessionCookie(w, token, int(sessionLifetime.Seconds()))
		},
		clearCookie:    func(w http.ResponseWriter) { s.setSessionCookie(w, "", -1) },
		previousDigest: s.sessionDigest,
		authorize: func(r *http.Request, _ string) ([32]byte, bool) {
			// Production visitor identity comes only from the authenticated
			// edge; do not use caller-controlled forwarding headers.
			if s.edge != nil {
				ip, ok := s.edge.authorize(r)
				if !ok {
					return [32]byte{}, false
				}
				return shared.digest("passkey:visitor", ip.String()), true
			}
			// The private test service is explicitly loopback-only.
			host, _, err := net.SplitHostPort(r.RemoteAddr)
			ip := net.ParseIP(host)
			if err != nil || ip == nil || !ip.IsLoopback() {
				return [32]byte{}, false
			}
			if r.Host != s.listen && r.Host != s.origin.Host &&
				(walletOrigin == nil || r.Host != walletOrigin.Host) {
				return [32]byte{}, false
			}
			return shared.digest("passkey:visitor", ip.String()), true
		},
	}
	service, err := newPasskeyService(s.pool, passkeyConfig{RPID: rpID, Origins: origins}, hooks)
	if err != nil {
		return err
	}
	s.passkeyRPID = rpID
	service.register(mux)
	return nil
}
