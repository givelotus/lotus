package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"time"
)

// serveAddressMetrics serves GET /metrics on STATS_METRICS_LISTEN, a port of its
// own that no public route reaches. The values are read at each scrape, so they
// are right while the count itself hangs.
func serveAddressMetrics(ctx context.Context, listen string, db store) error {
	listener, err := net.Listen("tcp", listen)
	if err != nil {
		return fmt.Errorf("STATS_METRICS_LISTEN: %w", err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /metrics", db.handleAddressMetrics)
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
			log.Printf("metrics: %v", err)
		}
	}()
	go func() {
		<-ctx.Done()
		_ = server.Close()
	}()
	return nil
}

func (s store) handleAddressMetrics(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var behind int64
	var stopped bool
	if err := s.db.QueryRow(ctx, `
SELECT COALESCE(s.tip_height, -1) - a.height, a.stopped FROM lotus_stats.state s, lotus_stats.address_state a`).Scan(&behind, &stopped); err != nil {
		http.Error(w, "the database does not answer", http.StatusInternalServerError)
		return
	}
	stop := 0
	if stopped {
		stop = 1
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	_, _ = fmt.Fprintf(w, `# HELP lotus_explorer_address_count_blocks_behind Blocks of the served chain not yet in the address balances.
# TYPE lotus_explorer_address_count_blocks_behind gauge
lotus_explorer_address_count_blocks_behind{profile=%[1]q} %[2]d
# HELP lotus_explorer_address_count_stopped 1 if the balances disagreed with the supply twice and the count waits for a repair.
# TYPE lotus_explorer_address_count_stopped gauge
lotus_explorer_address_count_stopped{profile=%[1]q} %[3]d
`, s.id.Profile, max(behind, 0), stop)
}
