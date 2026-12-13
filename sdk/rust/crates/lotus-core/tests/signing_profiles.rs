use lotus_core::hash::chain_id_from_name;
use serde_json::Value;

#[test]
fn signing_ids_match_the_named_network_profiles() {
    let registry: Value = serde_json::from_str(include_str!(
        "../../../../../docs/lotus/network-profiles/v1.json"
    ))
    .expect("the shared profiles must be valid JSON");

    for network in ["mainnet", "testnet", "regtest"] {
        let key = registry["signing_profiles"][network]
            .as_str()
            .expect("named signing profile");
        let profile = &registry["profiles"][key];
        let name = profile["signing_network_name"]
            .as_str()
            .expect("node network name");
        assert_eq!(
            hex::encode(chain_id_from_name(name)),
            profile["signing_chain_id_hex"]
                .as_str()
                .expect("signing ID"),
            "{network}"
        );
    }
}
