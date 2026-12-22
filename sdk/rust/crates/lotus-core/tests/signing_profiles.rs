use lotus_core::hash::{chain_id_from_name, NodeHashTextOrder};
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

#[test]
fn profile_rpc_genesis_byte_order_matches_genesis_hashes() {
    let registry: Value = serde_json::from_str(include_str!(
        "../../../../../docs/lotus/network-profiles/v1.json"
    ))
    .expect("the shared profiles must be valid JSON");

    let profiles = registry["profiles"]
        .as_object()
        .expect("profiles map in network-profiles/v1.json");
    let mut saw_reversed = false;
    let mut saw_digest = false;
    for (name, profile) in profiles {
        let raw_order = profile["rpc_genesis_byte_order"]
            .as_str()
            .unwrap_or_else(|| panic!("{name} missing rpc_genesis_byte_order"));
        let order = NodeHashTextOrder::from_rpc_genesis_byte_order(raw_order)
            .unwrap_or_else(|| panic!("{name} unsupported rpc_genesis_byte_order: {raw_order}"));
        assert_eq!(order.as_rpc_genesis_byte_order(), raw_order, "{name}");
        match order {
            NodeHashTextOrder::Reversed => saw_reversed = true,
            NodeHashTextOrder::Digest => saw_digest = true,
        }
        if let (Some(chronik_hex), Some(rpc_hex)) = (
            profile["genesis_chronik_hex"].as_str(),
            profile["genesis_rpc_hex"].as_str(),
        ) {
            let genesis_digest = NodeHashTextOrder::Digest
                .parse(chronik_hex)
                .unwrap_or_else(|e| panic!("{name} invalid genesis_chronik_hex: {e}"));
            assert_eq!(order.format(&genesis_digest), rpc_hex, "{name}");
            assert_eq!(order.parse(rpc_hex).unwrap(), genesis_digest, "{name}");
        }
    }
    assert!(saw_reversed && saw_digest);
}
