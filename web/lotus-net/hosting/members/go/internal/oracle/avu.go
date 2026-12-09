package oracle

import (
	"math"
	"sort"
)

const (
	// ElectricityAggregateSeries is the Rapture-compatible wholesale electricity series (USD/kWh).
	ElectricityAggregateSeries = "electricity/aggregate"
	// SeriesXpiUsdPrice is the optional spot USD/XPI series.
	SeriesXpiUsdPrice = "price/xpi-mainnet"
	// SeriesXpiAvuDirect is the optional direct AVU/XPI energy-spend reading from Lotus mining difficulty.
	SeriesXpiAvuDirect = "avu/xpi-mainnet"
	// DefaultStaleAfterSec flags market or chain readings older than 2 hours as stale.
	DefaultStaleAfterSec int64 = 2 * 60 * 60
)

// BasketChain identifies a PoW chain inside a basket entry.
type BasketChain struct {
	Chain string `json:"chain"`
}

// BasketEntry represents one body of hashing and every chain it is paid by
// (e.g. merge-mined Litecoin + Dogecoin share one scrypt entry).
type BasketEntry struct {
	ID        string        `json:"id"`
	Label     string        `json:"label"`
	Algorithm string        `json:"algorithm"`
	Chains    []BasketChain `json:"chains"`
}

// WeightCap caps a single dominant entry's weight (default: BTC <= 60%).
type WeightCap struct {
	Entry string  `json:"entry"`
	Max   float64 `json:"max"`
}

// BasketConfig defines the multi-chain PoW thermodynamic AVU_hash basket.
type BasketConfig struct {
	Entries   []BasketEntry `json:"entries"`
	WeightCap WeightCap     `json:"weightCap"`
}

// DefaultBasketConfig returns the canonical 5-entry Rapture PoW energy basket.
func DefaultBasketConfig() BasketConfig {
	return BasketConfig{
		WeightCap: WeightCap{Entry: "btc", Max: 0.60},
		Entries: []BasketEntry{
			{
				ID:        "btc",
				Label:     "Bitcoin",
				Algorithm: "sha256",
				Chains:    []BasketChain{{Chain: "btc-mainnet"}},
			},
			{
				ID:        "bch",
				Label:     "Bitcoin Cash",
				Algorithm: "sha256",
				Chains:    []BasketChain{{Chain: "bch-mainnet"}},
			},
			{
				ID:        "xec",
				Label:     "eCash",
				Algorithm: "sha256",
				Chains:    []BasketChain{{Chain: "xec-mainnet"}},
			},
			{
				ID:        "ltc-doge",
				Label:     "Litecoin + Dogecoin",
				Algorithm: "scrypt",
				Chains:    []BasketChain{{Chain: "ltc-mainnet"}, {Chain: "doge-mainnet"}},
			},
			{
				ID:        "xmr",
				Label:     "Monero",
				Algorithm: "randomx",
				Chains:    []BasketChain{{Chain: "xmr-mainnet"}},
			},
		},
	}
}

// SeriesData holds sorted samples and optional staleness metadata for one series.
type SeriesData struct {
	Points          []Sample
	Stale           bool
	EstimatedBefore *int64
}

// FeedInputs holds the basket config and time-series maps read by the AVU formulas.
type FeedInputs struct {
	Basket BasketConfig
	Series map[string]SeriesData
}

// FloorAt returns the latest point with ObservedAt <= at (never interpolated, never extended backwards).
func FloorAt(points []Sample, at int64) (Sample, bool) {
	if len(points) == 0 {
		return Sample{}, false
	}
	idx := sort.Search(len(points), func(i int) bool {
		return points[i].ObservedAt > at
	})
	if idx == 0 {
		return Sample{}, false
	}
	return points[idx-1], true
}

func isPositiveFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v > 0
}

// BasketWeights computes market-cap weights summing to 1.0, capping `cappedID`
// at `cap` when other positive-cap entries exist.
func BasketWeights(marketCaps map[string]float64, cap float64, cappedID string) map[string]float64 {
	var ids []string
	total := 0.0
	for id, mc := range marketCaps {
		if isPositiveFinite(mc) {
			ids = append(ids, id)
			total += mc
		}
	}
	if len(ids) == 0 || !isPositiveFinite(total) {
		return map[string]float64{}
	}
	cappedVal := 0.0
	hasCapped := false
	if v, ok := marketCaps[cappedID]; ok && isPositiveFinite(v) {
		cappedVal = v
		hasCapped = true
	}
	others := total - cappedVal
	capApplies := hasCapped && others > 0 && cap > 0 && cap < 1 && (cappedVal/total) > cap

	weights := make(map[string]float64, len(ids))
	for _, id := range ids {
		mc := marketCaps[id]
		if !capApplies {
			weights[id] = mc / total
		} else if id == cappedID {
			weights[id] = cap
		} else {
			weights[id] = ((1.0 - cap) * mc) / others
		}
	}
	return weights
}

// AvuHashEntry is one contributing PoW chain/merge-mined entry in AVU_hash(t).
type AvuHashEntry struct {
	ID           string  `json:"id"`
	Label        string  `json:"label"`
	ValuePerKwh  float64 `json:"valuePerKwh"`
	KwhPerValue  float64 `json:"kwhPerValue"`
	MarketCap    float64 `json:"marketCap"`
	Weight       float64 `json:"weight"`
	Estimated    bool    `json:"estimated"`
	FeesIncluded bool    `json:"feesIncluded"`
}

// LeftOutEntry explains why a basket entry did not contribute at time t.
type LeftOutEntry struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Reason string `json:"reason"` // "efficiency" | "price" | "chain"
}

// AvuHashResult is the PoW thermodynamic AVU/USD reading at time t.
type AvuHashResult struct {
	KwhPerValue   float64        `json:"kwhPerValue"`
	Entries       []AvuHashEntry `json:"entries"`
	LeftOut       []LeftOutEntry `json:"leftOut,omitempty"`
	BasketSize    int            `json:"basketSize"`
	OldestInputAt int64          `json:"oldestInputAt"`
	Stale         bool           `json:"stale"`
}

// ComputeAvuHashAt evaluates the Rapture PoW thermodynamic AVU_hash(t) formula:
//
//	$/kWh_c(t) = sum_chains(price(t) * reward(t) / hashrate(t)) * efficiency(t)
//	AVU_hash(t) = sum_c w_c(t) * (1 / ($/kWh_c(t)))   [kWh / USD = AVU / USD]
func ComputeAvuHashAt(inputs FeedInputs, at int64) (*AvuHashResult, bool) {
	var used []AvuHashEntry
	var leftOut []LeftOutEntry
	oldestInputAt := int64(math.MaxInt64)
	stale := false

	for _, entry := range inputs.Basket.Entries {
		effSeries, hasEffSeries := inputs.Series["efficiency/"+entry.Algorithm]
		effPt, hasEff := FloorAt(effSeries.Points, at)
		reason := ""
		if !hasEffSeries || !hasEff || !isPositiveFinite(effPt.Value) {
			reason = "efficiency"
		}

		valuePerHash := 0.0
		marketCap := 0.0
		entryOldest := int64(math.MaxInt64)
		entryStale := false
		feesIncluded := true

		if reason == "" {
			for _, ch := range entry.Chains {
				priceSeries := inputs.Series["price/"+ch.Chain]
				pricePt, okPrice := FloorAt(priceSeries.Points, at)
				if !okPrice || !isPositiveFinite(pricePt.Value) {
					reason = "price"
					break
				}

				capSeries := inputs.Series["marketCap/"+ch.Chain]
				capPt, okCap := FloorAt(capSeries.Points, at)
				hashSeries := inputs.Series["hashrate/"+ch.Chain]
				hashPt, okHash := FloorAt(hashSeries.Points, at)
				revSeries := inputs.Series["minerRevenue/"+ch.Chain]
				revPt, okRev := FloorAt(revSeries.Points, at)
				subSeries := inputs.Series["minerSubsidy/"+ch.Chain]
				subPt, okSub := FloorAt(subSeries.Points, at)

				exact := okRev && okHash && revPt.ObservedAt == hashPt.ObservedAt
				rewardPt := subPt
				okReward := okSub
				rewardSeries := subSeries
				if exact {
					rewardPt = revPt
					okReward = true
					rewardSeries = revSeries
				}
				feesIncluded = feesIncluded && exact

				if !okCap || !okHash || !okReward ||
					!isPositiveFinite(capPt.Value) ||
					!isPositiveFinite(hashPt.Value) ||
					!isPositiveFinite(rewardPt.Value) ||
					rewardPt.ObservedAt != hashPt.ObservedAt {
					reason = "chain"
					break
				}

				if priceSeries.Stale || capSeries.Stale || hashSeries.Stale || rewardSeries.Stale {
					entryStale = true
				}
				valuePerHash += (pricePt.Value * rewardPt.Value) / hashPt.Value
				marketCap += capPt.Value

				if pricePt.ObservedAt < entryOldest {
					entryOldest = pricePt.ObservedAt
				}
				if capPt.ObservedAt < entryOldest {
					entryOldest = capPt.ObservedAt
				}
				if hashPt.ObservedAt < entryOldest {
					entryOldest = hashPt.ObservedAt
				}
			}
		}

		if reason != "" || !isPositiveFinite(valuePerHash) {
			if reason == "" {
				reason = "chain"
			}
			leftOut = append(leftOut, LeftOutEntry{
				ID:     entry.ID,
				Label:  entry.Label,
				Reason: reason,
			})
			continue
		}

		valuePerKwh := valuePerHash * effPt.Value
		if !isPositiveFinite(valuePerKwh) {
			leftOut = append(leftOut, LeftOutEntry{
				ID:     entry.ID,
				Label:  entry.Label,
				Reason: "chain",
			})
			continue
		}

		estimated := effSeries.EstimatedBefore != nil && effPt.ObservedAt < *effSeries.EstimatedBefore
		used = append(used, AvuHashEntry{
			ID:           entry.ID,
			Label:        entry.Label,
			ValuePerKwh:  valuePerKwh,
			KwhPerValue:  1.0 / valuePerKwh,
			MarketCap:    marketCap,
			FeesIncluded: feesIncluded,
			Estimated:    estimated,
		})
		if entryOldest < oldestInputAt {
			oldestInputAt = entryOldest
		}
		stale = stale || entryStale
	}

	if len(used) == 0 {
		return nil, false
	}

	caps := make(map[string]float64, len(used))
	for _, e := range used {
		caps[e.ID] = e.MarketCap
	}
	weights := BasketWeights(caps, inputs.Basket.WeightCap.Max, inputs.Basket.WeightCap.Entry)

	kwhPerValue := 0.0
	for i := range used {
		used[i].Weight = weights[used[i].ID]
		kwhPerValue += used[i].Weight * used[i].KwhPerValue
	}
	if !isPositiveFinite(kwhPerValue) {
		return nil, false
	}
	if oldestInputAt == math.MaxInt64 {
		oldestInputAt = 0
	}

	return &AvuHashResult{
		KwhPerValue:   kwhPerValue,
		Entries:       used,
		LeftOut:       leftOut,
		BasketSize:    len(inputs.Basket.Entries),
		OldestInputAt: oldestInputAt,
		Stale:         stale,
	}, true
}

// AvuSpotResult is the inverse of the aggregate wholesale electricity price.
type AvuSpotResult struct {
	KwhPerValue *float64 `json:"kwhPerValue,omitempty"`
	PricePerKwh *float64 `json:"pricePerKwh,omitempty"`
	ObservedAt  *int64   `json:"observedAt,omitempty"`
	Stale       bool     `json:"stale"`
	Unavailable string   `json:"unavailable,omitempty"`
}

// ComputeAvuSpotAt evaluates AVU_spot(t) = 1 / electricity_aggregate(t).
func ComputeAvuSpotAt(inputs FeedInputs, at int64) AvuSpotResult {
	s := inputs.Series[ElectricityAggregateSeries]
	pt, ok := FloorAt(s.Points, at)
	if !ok {
		return AvuSpotResult{Stale: s.Stale, Unavailable: "no-data"}
	}
	obs := pt.ObservedAt
	price := pt.Value
	if !isPositiveFinite(price) {
		return AvuSpotResult{
			PricePerKwh: &price,
			ObservedAt:  &obs,
			Stale:       s.Stale,
			Unavailable: "not-positive",
		}
	}
	inv := 1.0 / price
	return AvuSpotResult{
		KwhPerValue: &inv,
		PricePerKwh: &price,
		ObservedAt:  &obs,
		Stale:       s.Stale,
	}
}

// RatesPoint represents the computed AVU/USD, XPI/AVU, and XPI/USD rates at time `At`.
type RatesPoint struct {
	At            int64          `json:"at"`
	ObservedAt    int64          `json:"observedAt"`
	AvuPerUsd     *float64       `json:"avuPerUsd"`
	UsdPerAvu     *float64       `json:"usdPerAvu"`
	AvuPerXpi     *float64       `json:"avuPerXpi"`
	XpiPerAvu     *float64       `json:"xpiPerAvu"`
	UsdPerXpi     *float64       `json:"usdPerXpi"`
	XpiAvailable  bool           `json:"xpiAvailable"`
	Stale         bool           `json:"stale"`
	Sources       []string       `json:"sources"`
	AvuSpot       AvuSpotResult  `json:"avuSpot"`
	Basket        *AvuHashResult `json:"basket,omitempty"`
}

// ComputeRatesAt derives AVU/USD, XPI/AVU, and XPI/USD (via avuPerXpi / avuPerUsd)
// at time `at`. When XPI spot/mining inputs are absent, XpiAvailable is false
// and XPI rate fields remain nil (never fabricated).
func ComputeRatesAt(inputs FeedInputs, at int64, staleAfterSec int64) RatesPoint {
	if staleAfterSec <= 0 {
		staleAfterSec = DefaultStaleAfterSec
	}
	out := RatesPoint{
		At:      at,
		Sources: []string{},
		AvuSpot: ComputeAvuSpotAt(inputs, at),
	}

	hash, okHash := ComputeAvuHashAt(inputs, at)
	if okHash {
		avuPerUsd := hash.KwhPerValue
		usdPerAvu := 1.0 / avuPerUsd
		out.AvuPerUsd = &avuPerUsd
		out.UsdPerAvu = &usdPerAvu
		out.ObservedAt = hash.OldestInputAt
		out.Basket = hash
		out.Stale = hash.Stale || (hash.OldestInputAt > 0 && at-hash.OldestInputAt > staleAfterSec)
		for _, e := range hash.Entries {
			out.Sources = append(out.Sources, "pow:"+e.ID)
		}
	} else {
		out.Stale = true
	}

	// XPI derivation:
	// 1. Direct energy-spend reading `avu/xpi-mainnet` (AVU per XPI from Lotus mining difficulty),
	//    yielding usdPerXpi = avuPerXpi / avuPerUsd when avuPerUsd is known.
	// 2. Otherwise spot USD/XPI `price/xpi-mainnet`, yielding avuPerXpi = usdPerXpi * avuPerUsd
	//    and usdPerXpi = avuPerXpi / avuPerUsd.
	directSeries := inputs.Series[SeriesXpiAvuDirect]
	directPt, hasDirect := FloorAt(directSeries.Points, at)
	spotSeries := inputs.Series[SeriesXpiUsdPrice]
	spotPt, hasSpot := FloorAt(spotSeries.Points, at)

	if hasDirect && isPositiveFinite(directPt.Value) {
		avuPerXpi := directPt.Value
		xpiPerAvu := 1.0 / avuPerXpi
		out.AvuPerXpi = &avuPerXpi
		out.XpiPerAvu = &xpiPerAvu
		out.XpiAvailable = true
		out.Sources = append(out.Sources, SeriesXpiAvuDirect)
		if out.AvuPerUsd != nil && isPositiveFinite(*out.AvuPerUsd) {
			usdPerXpi := avuPerXpi / *out.AvuPerUsd
			out.UsdPerXpi = &usdPerXpi
		}
		if out.ObservedAt == 0 || directPt.ObservedAt < out.ObservedAt {
			out.ObservedAt = directPt.ObservedAt
		}
		if directSeries.Stale || at-directPt.ObservedAt > staleAfterSec {
			out.Stale = true
		}
	} else if hasSpot && isPositiveFinite(spotPt.Value) {
		out.Sources = append(out.Sources, SeriesXpiUsdPrice)
		if out.AvuPerUsd != nil && isPositiveFinite(*out.AvuPerUsd) {
			avuPerXpi := spotPt.Value * (*out.AvuPerUsd)
			xpiPerAvu := 1.0 / avuPerXpi
			usdPerXpi := avuPerXpi / (*out.AvuPerUsd)
			out.AvuPerXpi = &avuPerXpi
			out.XpiPerAvu = &xpiPerAvu
			out.UsdPerXpi = &usdPerXpi
			out.XpiAvailable = true
		}
		if out.ObservedAt == 0 || spotPt.ObservedAt < out.ObservedAt {
			out.ObservedAt = spotPt.ObservedAt
		}
		if spotSeries.Stale || at-spotPt.ObservedAt > staleAfterSec {
			out.Stale = true
		}
	}

	if out.AvuSpot.KwhPerValue != nil {
		out.Sources = append(out.Sources, ElectricityAggregateSeries)
	}
	return out
}

// SamplingRules mirrors Rapture's provider sampling & EWMA smoothing rules.
type SamplingRules struct {
	Agree     float64 // Two answers within this fraction of the lower agree (e.g. 0.005 = 50 bps).
	Wide      float64 // Two answers further apart than this with no 3rd provider -> NoSample.
	Outlier   float64 // Jump larger than this vs recent smoothed value needs a 3rd provider.
	TauSec    float64 // EWMA smoothing time constant in seconds.
	LongGapSec int64  // Smoothed value older than this is not continued.
}

// DefaultSamplingRules returns Rapture's standard sampling tolerances.
func DefaultSamplingRules() SamplingRules {
	return SamplingRules{
		Agree:      0.005, // 50 bps
		Wide:       0.02,  // 200 bps
		Outlier:    0.05,  // 500 bps
		TauSec:     900,   // 15 minutes
		LongGapSec: 7200,  // 2 hours
	}
}

type SampleVerdict string

const (
	VerdictSample     SampleVerdict = "sample"
	VerdictAskAnother SampleVerdict = "ask-another"
	VerdictNoSample   SampleVerdict = "no-sample"
)

func medianFloat64(values []float64) float64 {
	cp := append([]float64(nil), values...)
	sort.Float64s(cp)
	mid := len(cp) / 2
	if len(cp)%2 == 1 {
		return cp[mid]
	}
	return (cp[mid-1] + cp[mid]) / 2.0
}

// JudgeSample applies Rapture's multi-provider consensus rules to a round's positive quotes.
func JudgeSample(
	answers []float64,
	listed int,
	canAsk bool,
	previous *Sample,
	now int64,
	rules SamplingRules,
) (SampleVerdict, float64) {
	orAsk := func(fallback SampleVerdict, val float64) (SampleVerdict, float64) {
		if canAsk {
			return VerdictAskAnother, 0
		}
		return fallback, val
	}

	var recent *Sample
	if previous != nil && isPositiveFinite(previous.Value) && now >= previous.ObservedAt && (now-previous.ObservedAt) <= rules.LongGapSec {
		recent = previous
	}

	valid := make([]float64, 0, len(answers))
	for _, a := range answers {
		if isPositiveFinite(a) {
			valid = append(valid, a)
		}
	}

	switch len(valid) {
	case 0:
		return orAsk(VerdictNoSample, 0)
	case 1:
		if listed <= 1 {
			only := valid[0]
			if recent != nil && math.Abs(only-recent.Value)/recent.Value > rules.Outlier {
				return VerdictNoSample, 0
			}
			return VerdictSample, only
		}
		return orAsk(VerdictNoSample, 0)
	case 2:
		a, b := valid[0], valid[1]
		low := math.Min(a, b)
		spread := math.Abs(a-b) / low
		if spread > rules.Agree {
			if canAsk {
				return VerdictAskAnother, 0
			}
			if spread > rules.Wide {
				return VerdictNoSample, 0
			}
		}
		mean := (a + b) / 2.0
		if recent != nil && math.Abs(mean-recent.Value)/recent.Value <= rules.Outlier {
			return VerdictSample, mean
		}
		if recent != nil && listed > 2 {
			return orAsk(VerdictNoSample, 0)
		}
		return orAsk(VerdictSample, mean)
	default:
		return VerdictSample, medianFloat64(valid)
	}
}

// SmoothEWMA computes Rapture's time-weighted exponential moving average.
func SmoothEWMA(previous *Sample, now int64, sample float64, rules SamplingRules) float64 {
	if !isPositiveFinite(sample) {
		return sample
	}
	if previous == nil || !isPositiveFinite(previous.Value) || rules.TauSec <= 0 {
		return sample
	}
	if now <= previous.ObservedAt || (now-previous.ObservedAt) > rules.LongGapSec {
		return sample
	}
	dt := float64(now - previous.ObservedAt)
	alpha := 1.0 - math.Exp(-dt/rules.TauSec)
	return previous.Value + alpha*(sample-previous.Value)
}
