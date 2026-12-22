package server

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"time"

	"github.com/givelotus/lotus/sdk/go/address"

	"vase.lotus.net/server/storage"
)

var pushTopicPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// pushAlertHandler serves PUT and DELETE /api/v1/notifications/{address}/{topic}.
// A wallet registers each address it wants push alerts for, together with the
// opaque topic its devices subscribed to at the push service. Knowing the pair
// is what allows removing it; nothing here proves ownership of the address, and
// nothing needs to: the alert carries no wallet data and chain activity is public.
func pushAlertHandler(cfg Config, apply func(context.Context, storage.PushAlert) error) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// No cookies or credentials are involved, so the hosted web wallet may
		// call from its own origin.
		w.Header().Set("Access-Control-Allow-Origin", "*")
		addr, err := address.Decode(r.PathValue("address"))
		if err != nil || !slices.Contains(cfg.PushAlertNetworks, addr.Network) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "not a Lotus address on a network this server watches"})
			return
		}
		topic := r.PathValue("topic")
		if !pushTopicPattern.MatchString(topic) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "topic must be 64 lowercase hex characters"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		err = apply(ctx, storage.PushAlert{Address: addr.String(), Topic: topic})
		switch {
		case errors.Is(err, storage.ErrPushAlertsFull):
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
		case err != nil:
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "unable to update push alerts"})
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	})
}

// pushAlertPreflight answers the browser's check before a cross-origin PUT or DELETE.
func pushAlertPreflight(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "PUT, DELETE")
	w.Header().Set("Access-Control-Max-Age", "86400")
	w.WriteHeader(http.StatusNoContent)
}
