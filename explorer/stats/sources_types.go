package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
	"regexp"
	"strings"
	"time"
)

const (
	sourceElectricity = "electricity"
	sourceEfficiency  = "efficiency"
	electricityID     = "EIA-EPM-5.3-US-industrial-monthly"
	efficiencyID      = "lotus-blake3-nonce-trial-efficiency"
	sourceMaxRecords  = 1000
)

// Source records describe observations, not oracle prices. The value field is
// the exact normalized decimal for electricity; hardware ratios additionally
// retain their exact numerator and denominator to avoid repeated rounding.
type sourceRecord struct {
	ID                 string    `json:"id"`
	Series             string    `json:"series"`
	SeriesID           string    `json:"series_id"`
	Kind               string    `json:"kind"`
	EffectiveFrom      string    `json:"effective_from"`
	EffectiveTo        *string   `json:"effective_to"`
	PublishedAt        *string   `json:"published_at"`
	FirstVerifiedAt    time.Time `json:"first_verified_at"`
	LastVerifiedAt     time.Time `json:"last_verified_at"`
	OriginalValue      string    `json:"original_value"`
	OriginalUnit       string    `json:"original_unit"`
	SourceNumericToken string    `json:"source_numeric_token,omitempty"`
	Value              string    `json:"value"`
	Unit               string    `json:"unit"`
	Region             string    `json:"region"`
	SourceURL          string    `json:"source_url"`
	ProvenanceURL      string    `json:"provenance_url,omitempty"`
	SourceRelease      string    `json:"source_release"`
	SHA256             string    `json:"sha256"`
	ReleaseSHA256      string    `json:"release_sha256,omitempty"`
	Status             string    `json:"status"`
	Algorithm          string    `json:"algorithm,omitempty"`
	Hardware           string    `json:"hardware,omitempty"`
	Methodology        string    `json:"methodology,omitempty"`
	Numerator          string    `json:"numerator,omitempty"`
	Denominator        string    `json:"denominator,omitempty"`
	TrialCount         string    `json:"trial_count,omitempty"`
	ElapsedSeconds     string    `json:"elapsed_seconds,omitempty"`
	EnergyJoules       string    `json:"energy_joules,omitempty"`
	PowerBoundary      string    `json:"power_boundary,omitempty"`
	SoftwareRevision   string    `json:"software_revision,omitempty"`
}

type sourceBaseline struct {
	Revision    string         `json:"revision"`
	Electricity []sourceRecord `json:"electricity"`
	Efficiency  []sourceRecord `json:"efficiency"`
}

func sha(data []byte) string {
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}

func assignSourceID(r *sourceRecord) {
	copy := *r
	copy.ID = ""
	copy.LastVerifiedAt = copy.FirstVerifiedAt
	data, _ := json.Marshal(copy)
	r.ID = sha(data)
}

func strPtr(s string) *string { return &s }

var positiveDecimalPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,19})(\.[0-9]{1,24})?$`)

func positiveDecimalRat(s string) (*big.Rat, error) {
	if !positiveDecimalPattern.MatchString(s) {
		return nil, errors.New("non-canonical source decimal")
	}
	x, ok := new(big.Rat).SetString(s)
	if !ok || x.Sign() <= 0 {
		return nil, errors.New("nonpositive source decimal")
	}
	return x, nil
}

func sourceDate(s string) (time.Time, error) {
	t, err := time.Parse(dayLayout, s)
	if err != nil || t.Year() < 1900 || t.Year() > 2200 || t.Format(dayLayout) != s {
		return time.Time{}, errors.New("invalid source date")
	}
	return t, nil
}

func sameSourceValue(a, b sourceRecord) bool {
	// Publication checksums and dates identify the originating vintage;
	// an unchanged effective observation is revalidated, not a new revision.
	return a.SeriesID == b.SeriesID && a.Kind == b.Kind && a.EffectiveFrom == b.EffectiveFrom &&
		((a.EffectiveTo == nil && b.EffectiveTo == nil) || (a.EffectiveTo != nil && b.EffectiveTo != nil && *a.EffectiveTo == *b.EffectiveTo)) &&
		a.Value == b.Value && a.OriginalValue == b.OriginalValue && a.Unit == b.Unit && a.OriginalUnit == b.OriginalUnit && a.Region == b.Region &&
		a.Status == b.Status && a.Algorithm == b.Algorithm && a.Hardware == b.Hardware && a.Methodology == b.Methodology &&
		a.Numerator == b.Numerator && a.Denominator == b.Denominator && a.TrialCount == b.TrialCount && a.ElapsedSeconds == b.ElapsedSeconds &&
		a.EnergyJoules == b.EnergyJoules && a.PowerBoundary == b.PowerBoundary && a.SoftwareRevision == b.SoftwareRevision &&
		// A genuinely different measured benchmark is a distinct observation.
		(a.Kind != "measured" || a.SHA256 == b.SHA256)
}

func normalizeDecimal(r *big.Rat, places int) string {
	s := r.FloatString(places)
	if strings.Contains(s, ".") {
		s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	}
	return s
}

func sourceVariant(r sourceRecord) string {
	if r.Series == sourceEfficiency {
		return r.Kind
	}
	return "retail"
}
