//! Relay fee calculation from indexed parameters for one tip.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeRates {
    pub relay_atoms_per_kcu: u64,
    pub floor_atoms_per_kcu: u64,
    pub dust_limit_atoms: u64,
}

impl FeeRates {
    /// Cost is twice the encoded transaction size plus all static script charges.
    /// Count only spendable outputs in `coins_created`.
    pub fn relay_fee(
        self,
        cost: u64,
        token_outputs: u16,
        coins_spent: u16,
        coins_created: u16,
    ) -> u128 {
        let cost = u128::from(cost);
        let dust = u128::from(self.dust_limit_atoms);
        let floor = (cost * u128::from(self.floor_atoms_per_kcu)).div_ceil(1000);
        let relay = (cost * u128::from(self.relay_atoms_per_kcu)).div_ceil(1000);
        let discount = dust * u128::from(coins_spent.saturating_sub(coins_created));
        let burn = 2 * dust * u128::from(token_outputs);
        burn + floor.max(relay.saturating_sub(discount))
    }
}

#[cfg(test)]
mod tests {
    use super::FeeRates;
    use serde_json::Value;

    #[test]
    fn reads_shared_fee_rule_vectors() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
        ))
        .unwrap();
        assert_eq!(vectors["schema"], "lotus/fee-vectors/11");

        let rows = vectors["fee_rule_vectors"].as_array().unwrap();
        assert!(!rows.is_empty());
        for row in rows {
            let decimal = |key: &str| row[key].as_str().unwrap().parse::<u64>().unwrap();
            let count = |key: &str| u16::try_from(row[key].as_u64().unwrap()).unwrap();
            let rates = FeeRates {
                relay_atoms_per_kcu: decimal("rate_per_kcu"),
                floor_atoms_per_kcu: decimal("floor_rate_per_kcu"),
                dust_limit_atoms: decimal("dust_limit_atoms"),
            };
            let fee = rates.relay_fee(
                decimal("transaction_cost_cu"),
                count("token_outputs"),
                count("coins_spent"),
                count("coins_created"),
            );
            assert_eq!(
                fee,
                row["fee_atoms"].as_str().unwrap().parse::<u128>().unwrap(),
                "{row}"
            );
        }
    }
}
