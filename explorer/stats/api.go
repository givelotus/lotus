package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	dayLayout       = "2006-01-02"
	maxDays         = 31
	readConcurrency = 4
	maxAge          = 45 * time.Second
)

var errNoRevision = errors.New("no statistics revision")

type dailyBucket struct {
	Day          string `json:"day"`
	Blocks       string `json:"blocks"`
	Transactions string `json:"transactions"`
	Provisional  bool   `json:"provisional"`
}

type dailySeries struct {
	Profile      string        `json:"profile"`
	Genesis      string        `json:"genesis"`
	SigningChain string        `json:"signing_chain_id"`
	IndexProfile string        `json:"index_profile_id"`
	BlockOne     string        `json:"block_one"`
	AsOf         anchor        `json:"as_of"`
	SourceTip    anchor        `json:"last_observed_source_tip"`
	Revision     string        `json:"revision"`
	ObservedAt   time.Time     `json:"observed_at"`
	ValidatedAt  time.Time     `json:"validated_at"`
	Availability string        `json:"freshness"`
	Fresh        bool          `json:"fresh"`
	Coverage     coverage      `json:"coverage"`
	From         string        `json:"from"`
	To           string        `json:"to"`
	Buckets      []dailyBucket `json:"buckets"`
}

func (s store) daily(ctx context.Context, from, to time.Time) (dailySeries, error) {
	now := time.Now().UTC()
	order := s.nodeHashOrder()
	disp := displayIdentity(s.id, order)
	result := dailySeries{Profile: disp.Profile, Genesis: disp.Binding.Genesis,
		SigningChain: disp.Binding.ChainID, IndexProfile: disp.Binding.IndexProfile, BlockOne: disp.BlockOne,
		From: from.Format(dayLayout), To: to.Format(dayLayout), Buckets: make([]dailyBucket, 0)}
	err := pgx.BeginTxFunc(ctx, s.db, readOnly, func(tx pgx.Tx) error {
		v, err := s.load(ctx, tx, false)
		if err != nil {
			return err
		}
		if v.revision == 0 || v.tipHeight < 0 { // No publication yet, also after a chain reset.
			return errNoRevision
		}
		result.AsOf = anchor{convertNodeHash(v.tipHash, order), strconv.FormatInt(v.tipHeight, 10)}
		result.SourceTip = anchor{convertNodeHash(v.sourceHash, order), strconv.FormatInt(v.sourceHeight, 10)}
		result.Revision = strconv.FormatInt(v.revision, 10)
		result.ObservedAt = v.observed.UTC()
		result.ValidatedAt = v.validated.UTC()
		result.Coverage = coverage{"0", result.AsOf.Height, true, "canonical_confirmed"}
		result.Availability = v.freshness
		if v.freshness == "current" && now.Sub(v.validated) > maxAge {
			result.Availability = "observation_expired"
		}
		result.Fresh = result.Availability == "current"
		rows, err := tx.Query(ctx, `
SELECT utc_day, blocks::text, transactions::text FROM lotus_stats.daily
WHERE slot = $1 AND utc_day >= $2 AND utc_day < $3 ORDER BY utc_day`, v.activeSlot, from.Unix()/86400, to.Unix()/86400)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var day int64
			var bucket dailyBucket
			if err := rows.Scan(&day, &bucket.Blocks, &bucket.Transactions); err != nil {
				return err
			}
			bucket.Day = time.Unix(day*86400, 0).UTC().Format(dayLayout)
			bucket.Provisional = day == now.Unix()/86400
			result.Buckets = append(result.Buckets, bucket)
		}
		return rows.Err()
	})
	return result, err
}

func (s store) handler() http.Handler {
	mux := http.NewServeMux()
	active := make(chan struct{}, readConcurrency)
	mux.HandleFunc("GET /api/v1/stats/economic", func(w http.ResponseWriter, r *http.Request) { s.serveEconomic(w, r, active) })
	ranking := &rankingReader{read: s.topAddresses, now: time.Now}
	mux.HandleFunc("GET "+addressStatsPath, func(w http.ResponseWriter, r *http.Request) { ranking.serve(w, r, active) })
	s.registerSourceHandlers(mux, active)
	mux.HandleFunc("GET /api/v1/stats/daily", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		query, queryErr := url.ParseQuery(r.URL.RawQuery)
		from, fromErr := time.Parse(dayLayout, query.Get("from"))
		to, toErr := time.Parse(dayLayout, query.Get("to"))
		if queryErr != nil || fromErr != nil || toErr != nil || len(query) != 2 ||
			len(query["from"]) != 1 || len(query["to"]) != 1 || from.Year() < 1 ||
			from.Format(dayLayout) != query.Get("from") || to.Format(dayLayout) != query.Get("to") ||
			!from.Before(to) || to.After(from.AddDate(0, 0, maxDays)) {
			http.Error(w, "use from and exclusive to as UTC dates, up to 31 days", http.StatusBadRequest)
			return
		}
		select {
		case active <- struct{}{}:
			defer func() { <-active }()
		default:
			http.Error(w, "statistics API is busy", http.StatusServiceUnavailable)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		result, err := s.daily(ctx, from, to)
		if err != nil {
			if !errors.Is(err, errNoRevision) {
				log.Print("could not read statistics revision")
			}
			http.Error(w, "statistics unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(result)
	})
	return mux
}
