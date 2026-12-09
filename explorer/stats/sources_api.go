package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"
)

func (s store) registerSourceHandlers(mux *http.ServeMux, active chan struct{}) {
	mux.HandleFunc("GET /api/v1/stats/sources/{series}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		series := r.PathValue("series")
		if series != sourceElectricity && series != sourceEfficiency {
			http.NotFound(w, r)
			return
		}
		q, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			http.Error(w, "invalid reference source query", 400)
			return
		}
		for key, values := range q {
			if len(values) != 1 || (key != "from" && key != "to" && key != "as_known_at" && key != "revisions") {
				http.Error(w, "invalid reference source query", 400)
				return
			}
		}
		var from, to, cutoff time.Time
		mode := "revised"
		if q.Has("from") || q.Has("to") {
			from, err = sourceDate(q.Get("from"))
			if err == nil {
				to, err = sourceDate(q.Get("to"))
			}
			if err != nil || !from.Before(to) || to.After(from.AddDate(20, 0, 0)) {
				http.Error(w, "use inclusive from and exclusive to UTC dates, up to 20 years", 400)
				return
			}
		}
		if q.Has("as_known_at") {
			cutoff, err = time.Parse(time.RFC3339Nano, q.Get("as_known_at"))
			if err != nil || cutoff.After(time.Now().UTC()) || cutoff.Year() < 1900 {
				http.Error(w, "invalid as-known timestamp", 400)
				return
			}
			mode = "as_known"
		}
		if q.Has("revisions") && (q.Get("revisions") != "all" || q.Has("as_known_at") || from.IsZero() || to.After(from.AddDate(2, 0, 0))) {
			http.Error(w, "revision audit requires an explicit range up to two years without as_known_at", 400)
			return
		}
		select {
		case active <- struct{}{}:
			defer func() { <-active }()
		default:
			http.Error(w, "statistics API is busy", 503)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		if q.Get("revisions") == "all" {
			result, err := s.sourceRevisionRows(ctx, series, from, to)
			if err != nil {
				if errors.Is(err, errSourceRange) {
					http.Error(w, "source revision range exceeds bound", 400)
				} else {
					http.Error(w, "reference source unavailable", 503)
				}
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(result)
			return
		}
		result, err := s.sourceHistory(ctx, series, from, to, mode, cutoff)
		if err != nil {
			if errors.Is(err, errSourceRange) {
				http.Error(w, "source history exceeds bound", 400)
			} else {
				http.Error(w, "reference source unavailable", 503)
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(result)
	})
}
