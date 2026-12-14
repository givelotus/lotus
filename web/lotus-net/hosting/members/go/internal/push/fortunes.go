package push

import (
	"fmt"
	"math"
	"time"
)

const (
	FortuneMinIntervalDays = 5
	FortuneMaxIntervalDays = 9
	FortuneEarliestHour    = 10
	FortuneLatestHour      = 19
	FortuneRecentCap       = 24
	FortuneTitle           = "Lotus Fortune"
	FortuneDefaultURL      = "https://wallet.lotus.net/"
)

// LotusFortune is a single curated weekly fortune message.
type LotusFortune struct {
	ID   int
	Text string
}

// LotusFortunes mirrors wallets/vase/vase-client/lib/features/push/lotus_fortunes.dart
// (IDs 0..61) so Vase Web and Dart Vase share the exact same curated set.
var LotusFortunes = []LotusFortune{
	{ID: 0, Text: "No mud, no lotus."},
	{ID: 1, Text: "Be like the lotus: rooted in the mud, rising clean into the sun."},
	{ID: 2, Text: "A lotus never hurries to bloom, yet it always arrives on time."},
	{ID: 3, Text: "Drop by drop fills the vase."},
	{ID: 4, Text: "The flower does not dream of the bee — it blossoms, and the bee comes."},
	{ID: 5, Text: "Still water reflects the sky; a calm mind sees the signal through the noise."},
	{ID: 6, Text: "Even in deep water, the lotus knows which way is up."},
	{ID: 7, Text: "What grows slowly puts down deeper roots."},
	{ID: 8, Text: "A lotus blooms cleanly above muddy water; keep your finances just as clear."},
	{ID: 9, Text: "The best vault has no receptionist."},
	{ID: 10, Text: "Real scarcity is forged in work, not in meeting rooms."},
	{ID: 11, Text: "Good money is like good water: clear, steady, and never diluted."},
	{ID: 12, Text: "Hold your own keys, and you will never need to ask permission for the door."},
	{ID: 13, Text: "Not every block is a spectacle; the quiet ones carry the chain."},
	{ID: 14, Text: "A gift shared in private weighs nothing and travels at the speed of light."},
	{ID: 15, Text: "Your lucky numbers today: 256 bits of entropy."},
	{ID: 16, Text: "A wise traveler checks their compass before the storm, and their Recovery Code before the phone drops."},
	{ID: 17, Text: "A calm wallet is a backed-up wallet. Keep your Recovery Code somewhere safe offline."},
	{ID: 18, Text: "Sound money needs no permission — only keys you hold yourself."},
	{ID: 19, Text: "Share your Lotus payment code once; every payment arrives at a fresh private address."},
	{ID: 20, Text: "Proof of Work turns energy into verifiable scarcity, block by steady block."},
	{ID: 21, Text: "Small habits compound. Check your recovery shares once a season."},
	{ID: 22, Text: "Privacy is not secrecy — it is ordinary dignity in everyday payments."},
	{ID: 23, Text: "Lotus issuance follows real-world difficulty, not committee promises."},
	{ID: 24, Text: "Sub-second finality, settled on Proof of Work: fast enough for coffee, strong enough for savings."},
	{ID: 25, Text: "The best time to verify your Recovery Code is long before you ever need it."},
	{ID: 26, Text: "Open protocols outlast closed platforms. Build and save on open rails."},
	{ID: 27, Text: "Resilient networks grow quietly from people who value reliability over noise."},
	{ID: 28, Text: "Verify, don’t trust — your wallet checks every checksum before it moves a single XPI."},
	{ID: 29, Text: "Keep one Recovery Share at home and one with someone you trust."},
	{ID: 30, Text: "Peer-to-peer cash works best when sending feels as natural as handing over a note."},
	{ID: 31, Text: "Long-term thinking beats short-term noise."},
	{ID: 32, Text: "True ownership means nobody can freeze, dilute, or revoke your savings."},
	{ID: 33, Text: "Patience and steady work build things that last."},
	{ID: 34, Text: "The obstacle is the proof of work."},
	{ID: 35, Text: "An empty cup can be filled; a clean ledger needs no excuses."},
	{ID: 36, Text: "Clay makes the vase, but the empty space inside makes it useful."},
	{ID: 37, Text: "A vase does not keep the water for itself; it holds it so the flower can live."},
	{ID: 38, Text: "Empty your vase before trying to pour fresh water in."},
	{ID: 39, Text: "A cracked vase still remembers the shape of the water."},
	{ID: 40, Text: "It is not the glaze that holds the water, but the vessel beneath."},
	{ID: 41, Text: "Pour slowly; a narrow vase overflows before it fills."},
	{ID: 42, Text: "Water rolls off the lotus leaf without leaving a mark."},
	{ID: 43, Text: "A lotus closes at dusk and opens at dawn; rest is part of the bloom."},
	{ID: 44, Text: "The lotus does not ask the pond for permission to rise."},
	{ID: 45, Text: "A thousand petals unfold from a single quiet stem."},
	{ID: 46, Text: "The mud feeds the lotus, yet never stains the flower."},
	{ID: 47, Text: "Before the lotus breaks the surface, all its work happens in the dark."},
	{ID: 48, Text: "A single flower does not make a spring, yet every spring begins with one."},
	{ID: 49, Text: "You cannot rush a flower by pulling on its petals."},
	{ID: 50, Text: "The seed never sees the flower, yet it still opens."},
	{ID: 51, Text: "Fragrance stays in the hand that gives the flower."},
	{ID: 52, Text: "Every flower opens in its own season, not on another’s clock."},
	{ID: 53, Text: "Cut flowers fade fast; rooted ones outlast the storm."},
	{ID: 54, Text: "What is the sound of one key signing?"},
	{ID: 55, Text: "If a miner finds a block and nobody verifies the header, did it make a sound?"},
	{ID: 56, Text: "Never mistake a promise for a coin."},
	{ID: 57, Text: "Those who print without work borrow from those who work without printing."},
	{ID: 58, Text: "A heavy lock is useless if you leave the spare key with a stranger."},
	{ID: 59, Text: "Trust is a bridge made of paper; verification is a bridge made of stone."},
	{ID: 60, Text: "The quietest ledger is the one nobody can edit."},
	{ID: 61, Text: "Fortune favors the self-custodied."},
}

// ClampTZOffsetMinutes clamps a client-reported UTC offset in minutes to [-720, +840] (UTC-12..UTC+14).
func ClampTZOffsetMinutes(offset int) int {
	if offset < -720 {
		return -720
	}
	if offset > 840 {
		return 840
	}
	return offset
}

// ValidateTZOffsetMinutes verifies a client-supplied UTC offset in minutes.
func ValidateTZOffsetMinutes(offset int) error {
	if offset < -720 || offset > 840 {
		return fmt.Errorf("tzOffsetMinutes must be between -720 and 840")
	}
	return nil
}

// SelectFortune picks a fortune not present in recentIDs (or any fortune if all were seen).
func SelectFortune(recentIDs []int, randIntn func(int) int) LotusFortune {
	seen := make(map[int]struct{}, len(recentIDs))
	for _, id := range recentIDs {
		seen[id] = struct{}{}
	}
	pool := make([]LotusFortune, 0, len(LotusFortunes))
	for _, f := range LotusFortunes {
		if _, ok := seen[f.ID]; !ok {
			pool = append(pool, f)
		}
	}
	if len(pool) == 0 {
		pool = LotusFortunes
	}
	idx := 0
	if randIntn != nil && len(pool) > 1 {
		idx = randIntn(len(pool))
		if idx < 0 || idx >= len(pool) {
			idx = 0
		}
	}
	return pool[idx]
}

// AppendRecentFortuneID appends id and caps the history slice at FortuneRecentCap.
func AppendRecentFortuneID(recent []int, id int) []int {
	out := make([]int, 0, len(recent)+1)
	for _, prev := range recent {
		if prev != id {
			out = append(out, prev)
		}
	}
	out = append(out, id)
	if len(out) > FortuneRecentCap {
		out = out[len(out)-FortuneRecentCap:]
	}
	return out
}

// ComputeNextFortuneTime computes the next delivery timestamp 5-9 days after now,
// clamped to 10:00-19:00 in the subscriber's local timezone (tzOffsetMinutes east of UTC).
// randFloat1 and randFloat2 must be in [0, 1).
func ComputeNextFortuneTime(now time.Time, tzOffsetMinutes int, randFloat1, randFloat2 float64) time.Time {
	tzOffsetMinutes = ClampTZOffsetMinutes(tzOffsetMinutes)
	if math.IsNaN(randFloat1) || randFloat1 < 0 {
		randFloat1 = 0
	} else if randFloat1 >= 1 {
		randFloat1 = 0.999999
	}
	if math.IsNaN(randFloat2) || randFloat2 < 0 {
		randFloat2 = 0
	} else if randFloat2 >= 1 {
		randFloat2 = 0.999999
	}

	minSec := float64(FortuneMinIntervalDays * 24 * 3600)
	maxSec := float64(FortuneMaxIntervalDays * 24 * 3600)
	deltaSec := int64(minSec + randFloat1*(maxSec-minSec))

	loc := time.FixedZone("subscriber", tzOffsetMinutes*60)
	target := now.UTC().Add(time.Duration(deltaSec) * time.Second).In(loc)

	if target.Hour() < FortuneEarliestHour {
		minute := int(randFloat2 * 60)
		target = time.Date(target.Year(), target.Month(), target.Day(), FortuneEarliestHour, minute, 0, 0, loc)
	} else if target.Hour() >= FortuneLatestHour {
		minute := int(randFloat2 * 60)
		nextDay := target.AddDate(0, 0, 1)
		target = time.Date(nextDay.Year(), nextDay.Month(), nextDay.Day(), FortuneEarliestHour, minute, 0, 0, loc)
	}
	return target.UTC()
}
