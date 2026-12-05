package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"time"
)

//go:embed source-baseline.json
var bundledSources []byte

// The baseline was fetched directly from the two EIA publication endpoints
// on this recorded UTC date/time; the immutable artifacts are retained in
// source-evidence/ and verified by TestBundledSourceEvidence.
const baselineVerifiedAt = "2026-12-05T19:22:44Z"
const scenarioOriginalSHA = "d90728229052786bfd014905f3ba3de7098dad0f811d0e173824562b40e5dc0e"

func sourceBundleRevision(b sourceBaseline) string {
	b.Revision = ""
	data, _ := json.Marshal(b)
	return "baseline-" + sha(data)
}

func makeSourceBaseline(workbook, metadata []byte) (sourceBaseline, error) {
	at, err := time.Parse(time.RFC3339, baselineVerifiedAt)
	if err != nil {
		return sourceBaseline{}, err
	}
	electricity, err := parseEIAWorkbook(workbook, metadata, at)
	if err != nil {
		return sourceBaseline{}, err
	}
	b := sourceBaseline{Electricity: electricity, Efficiency: []sourceRecord{scenarioRecord(at, scenarioOriginalSHA)}}
	b.Revision = sourceBundleRevision(b)
	return b, nil
}

func readBundledSources() (sourceBaseline, error) {
	var b sourceBaseline
	if json.Unmarshal(bundledSources, &b) != nil || len(b.Electricity) == 0 || len(b.Efficiency) == 0 || b.Revision != sourceBundleRevision(b) {
		return sourceBaseline{}, errors.New("invalid reference baseline revision")
	}
	for _, r := range append(append([]sourceRecord{}, b.Electricity...), b.Efficiency...) {
		id := r.ID
		assignSourceID(&r)
		if r.ID != id {
			return sourceBaseline{}, errors.New("invalid reference baseline observation ID")
		}
	}
	return b, nil
}
