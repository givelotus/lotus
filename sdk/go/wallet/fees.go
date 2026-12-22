package wallet

import "math/big"

// FeeRates holds the node's relay fee, floor fee, and dust limit parameters.
type FeeRates struct {
	RelayAtomsPerKcu uint64
	FloorAtomsPerKcu uint64
	DustLimitAtoms   uint64
}

// DefaultFeeRates returns conservative Lotus defaults for fee estimation
// when tip parameters are not explicitly provided.
func DefaultFeeRates() FeeRates {
	return FeeRates{
		RelayAtomsPerKcu: 1000,
		FloorAtomsPerKcu: 1000,
		DustLimitAtoms:   546,
	}
}

// KeyHashInputScriptCharge is the static CU charge of the standard Type-1
// 37-byte keyhash program: 37 (bytes) + 2*1 (DUP) + 4 (BLAKE3) + 2 (PUSH32) +
// 2 (EQUALVERIFY) + 320 (CHECKSIG) = 367 cu (use 400 cu safe estimate if needed).
const KeyHashInputScriptCharge uint64 = 367

// RelayFeeBig computes the exact Lotus relay fee in atoms as an arbitrary-precision
// *big.Int, matching sdk/rust/crates/lotus-core/src/fees.rs (u128) and
// tools/lotus-v2-reference/vectors/fee_vectors.json:
//
//	floor    = ceil(cost * floor_atoms_per_kcu / 1000)
//	relay    = ceil(cost * relay_atoms_per_kcu / 1000)
//	discount = dust_limit * max(0, coins_spent - coins_created)
//	burn     = 2 * dust_limit * token_outputs
//	fee      = burn + max(floor, max(0, relay - discount))
func (r FeeRates) RelayFeeBig(cost uint64, tokenOutputs, coinsSpent, coinsCreated uint16) *big.Int {
	thousand := big.NewInt(1000)
	c := new(big.Int).SetUint64(cost)
	dust := new(big.Int).SetUint64(r.DustLimitAtoms)

	divCeil := func(num *big.Int) *big.Int {
		q, rem := new(big.Int).QuoRem(num, thousand, new(big.Int))
		if rem.Sign() > 0 {
			q.Add(q, big.NewInt(1))
		}
		return q
	}

	floor := divCeil(new(big.Int).Mul(c, new(big.Int).SetUint64(r.FloorAtomsPerKcu)))
	relay := divCeil(new(big.Int).Mul(c, new(big.Int).SetUint64(r.RelayAtomsPerKcu)))

	var discount *big.Int
	if coinsSpent > coinsCreated {
		discount = new(big.Int).Mul(dust, big.NewInt(int64(coinsSpent-coinsCreated)))
	} else {
		discount = new(big.Int)
	}

	relayAfterDiscount := new(big.Int).Sub(relay, discount)
	if relayAfterDiscount.Sign() < 0 {
		relayAfterDiscount.SetInt64(0)
	}

	base := floor
	if relayAfterDiscount.Cmp(base) > 0 {
		base = relayAfterDiscount
	}

	burn := new(big.Int).Mul(big.NewInt(2), dust)
	burn.Mul(burn, big.NewInt(int64(tokenOutputs)))

	return new(big.Int).Add(burn, base)
}

// RelayFee computes the exact Lotus relay fee in atoms as a uint64.
func (r FeeRates) RelayFee(cost uint64, tokenOutputs, coinsSpent, coinsCreated uint16) uint64 {
	return r.RelayFeeBig(cost, tokenOutputs, coinsSpent, coinsCreated).Uint64()
}

// EstimateTxCost returns Lotus transaction cost in CU:
// 2 * encodedTxBytes + totalStaticScriptCharge.
func EstimateTxCost(encodedTxBytes uint64, totalStaticScriptCharge uint64) uint64 {
	return 2*encodedTxBytes + totalStaticScriptCharge
}
