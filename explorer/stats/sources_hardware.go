package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/url"
	"regexp"
	"time"
)

const (
	scenarioRevision = "a690282147302dd32eb86ac924cebb0c1fe57592"
	// Full immutable repository commit and source bytes identify the original
	// declared example; they do not establish a measurement.
	scenarioSourceURL = "https://github.com/givelotus/lotus/blob/a690282147302dd32eb86ac924cebb0c1fe57592/explorer/v2/src/oracle.ts"
)

func scenarioRecord(verified time.Time, codeSHA string) sourceRecord {
	r := sourceRecord{Series: sourceEfficiency, SeriesID: efficiencyID, Kind: "scenario", EffectiveFrom: "2026-01-01", PublishedAt: strPtr("2026-12-03"), FirstVerifiedAt: verified.UTC(), LastVerifiedAt: verified.UTC(), OriginalValue: "100 W / 2.2 GH/s", OriginalUnit: "W / (GH/s)", Value: normalizeDecimal(big.NewRat(500, 11), 18), Unit: "J/GH", Region: "model only", SourceURL: scenarioSourceURL, SourceRelease: scenarioRevision, SHA256: codeSHA, Status: "scenario", Algorithm: "BLAKE3", Hardware: "Reference miner scenario", Methodology: "Declared model of Lotus full PoW nonce trials: 2.2 GH/s, assumed 100 W. Not a measured efficiency or fleet estimate; date is the originally declared model effective date, not an observation date.", Numerator: "500", Denominator: "11"}
	assignSourceID(&r)
	return r
}

// This is a curated, operator-reviewed import, not an automatically scraped
// benchmark. The exact raw result or meter log must be retained separately and
// SHA-pinned. The importer validates schema, units, date and exact calculation;
// it cannot attest that an operator's external measurement is genuine.
type hardwareImport struct {
	EffectiveFrom    string  `json:"effective_from"`
	PublishedAt      *string `json:"published_at"`
	SourceURL        string  `json:"source_url"`
	SHA256           string  `json:"sha256"`
	Hardware         string  `json:"hardware"`
	Algorithm        string  `json:"algorithm"`
	Workload         string  `json:"workload"`
	Methodology      string  `json:"methodology"`
	TrialCount       string  `json:"trial_count"`
	ElapsedSeconds   string  `json:"elapsed_seconds"`
	EnergyJoules     string  `json:"energy_joules"`
	PowerBoundary    string  `json:"power_boundary"`
	SoftwareRevision string  `json:"software_revision"`
}

var commitPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)
var trialPattern = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)

func validateHardwareImport(h hardwareImport, evidence []byte, verified time.Time) (sourceRecord, error) {
	effective, err := sourceDate(h.EffectiveFrom)
	if err != nil || effective.After(verified.UTC()) {
		return sourceRecord{}, errors.New("invalid or future benchmark date")
	}
	if h.PublishedAt != nil {
		d, e := sourceDate(*h.PublishedAt)
		if e != nil || d.Before(effective) || d.After(verified.UTC()) {
			return sourceRecord{}, errors.New("invalid benchmark publication date")
		}
	}
	u, err := url.Parse(h.SourceURL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || len(h.SourceURL) > 2048 || h.SHA256 != sha(evidence) || len(evidence) == 0 || len(evidence) > 1<<20 {
		return sourceRecord{}, errors.New("benchmark provenance or evidence hash invalid")
	}
	if h.Algorithm != "BLAKE3" || h.Workload != "Lotus full PoW nonce trial" || len(h.Hardware) < 1 || len(h.Hardware) > 200 || len(h.Methodology) < 20 || len(h.Methodology) > 4096 || !trialPattern.MatchString(h.TrialCount) || !commitPattern.MatchString(h.SoftwareRevision) {
		return sourceRecord{}, errors.New("incomplete or incompatible Lotus benchmark metadata")
	}
	if h.PowerBoundary != "whole_device_wall" && h.PowerBoundary != "whole_device_dc" {
		return sourceRecord{}, errors.New("benchmark requires whole-device measured power boundary")
	}
	n, ok := new(big.Int).SetString(h.TrialCount, 10)
	if !ok || n.Sign() <= 0 {
		return sourceRecord{}, errors.New("invalid benchmark trial count")
	}
	seconds, err := positiveDecimalRat(h.ElapsedSeconds)
	if err != nil || seconds.Cmp(big.NewRat(30, 1)) < 0 || seconds.Cmp(big.NewRat(86400, 1)) > 0 {
		return sourceRecord{}, errors.New("benchmark duration outside 30s..24h")
	}
	joules, err := positiveDecimalRat(h.EnergyJoules)
	if err != nil {
		return sourceRecord{}, err
	}
	ratio := new(big.Rat).Quo(new(big.Rat).Mul(joules, big.NewRat(1000000000, 1)), new(big.Rat).SetInt(n))
	if ratio.Cmp(big.NewRat(1, 1000000000)) < 0 || ratio.Cmp(big.NewRat(1000000000, 1)) > 0 {
		return sourceRecord{}, errors.New("implausible benchmark efficiency")
	}
	r := sourceRecord{Series: sourceEfficiency, SeriesID: efficiencyID, Kind: "measured", EffectiveFrom: h.EffectiveFrom, PublishedAt: h.PublishedAt, FirstVerifiedAt: verified.UTC(), LastVerifiedAt: verified.UTC(), OriginalValue: h.EnergyJoules + " J / " + h.TrialCount + " trials", OriginalUnit: "J / trial", Value: normalizeDecimal(ratio, 18), Unit: "J/GH", Region: "device-specific", SourceURL: h.SourceURL, SourceRelease: h.SoftwareRevision, SHA256: h.SHA256, Status: "measured", Algorithm: h.Algorithm, Hardware: h.Hardware, Methodology: h.Methodology, Numerator: ratio.Num().String(), Denominator: ratio.Denom().String(), TrialCount: h.TrialCount, ElapsedSeconds: h.ElapsedSeconds, EnergyJoules: h.EnergyJoules, PowerBoundary: h.PowerBoundary, SoftwareRevision: h.SoftwareRevision}
	assignSourceID(&r)
	return r, nil
}

func parseHardwareManifest(raw, evidence []byte, verified time.Time) (sourceRecord, error) {
	var h hardwareImport
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if len(raw) > 16<<10 || decoder.Decode(&h) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return sourceRecord{}, errors.New("invalid benchmark manifest")
	}
	return validateHardwareImport(h, evidence, verified)
}
