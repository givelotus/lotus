use bitcoinsuite_core::lotus_v2::{AddressKind, REGTEST};
use serde_json::Value;

const REGISTRY: &str = include_str!("../../../../docs/lotus-v2/network-profiles/v1.json");
const IDENTITIES: &str = include_str!("../../../../docs/lotus-v2/network-profiles/v1-vectors.json");
const ADDRESSES: &str = include_str!("../../../fixtures/vase-v2-regtest/lotus_v2_address.json");
const PAYMENTS: &str = include_str!("../../../fixtures/vase-v2-regtest/v2_transactions.json");

#[test]
fn network_and_payment_domains() {
    let registry: Value = serde_json::from_str(REGISTRY).unwrap();
    assert_eq!(registry["active_profiles"]["regtest"], REGTEST.id);
    let p = &registry["profiles"][REGTEST.id];
    let mut wire = REGTEST.genesis_rpc;
    wire.reverse();
    assert_eq!(wire, REGTEST.genesis_chronik);
    let vectors: Value = serde_json::from_str(IDENTITIES).unwrap();
    for v in vectors["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["profile"] == REGTEST.id)
    {
        let obs = &v["observation_overrides"];
        let field = |key: &str, default: &str| {
            let value = obs.get(key).unwrap_or(&p[default]);
            hex::decode(value.as_str().unwrap_or("")).unwrap()
        };
        let matches = REGTEST.matches_network(
            &field("genesis_rpc_hex", "genesis_rpc_hex"),
            &field("genesis_chronik_hex", "genesis_chronik_hex"),
            &field("rpc_signing_chain_id_hex", "signing_chain_id_hex"),
            &field("chronik_signing_chain_id_hex", "signing_chain_id_hex"),
            obs.get("caip2").unwrap_or(&p["caip2"]).as_str().unwrap(),
        ) && obs
            .get("chronik_ready")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        assert_eq!(matches, v.get("reject").is_none(), "{}", v["name"]);
    }
    let payments: Value = serde_json::from_str(PAYMENTS).unwrap();
    let domains: Vec<_> = payments["scenarios"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| hex::decode(v["chain_id"].as_str().unwrap()).unwrap())
        .collect();
    assert!(domains.iter().any(|d| *d == REGTEST.signing_domain));
    assert!(domains.iter().any(|d| *d != REGTEST.signing_domain));
}

#[test]
fn typed_root_addresses() {
    let vectors: Value = serde_json::from_str(ADDRESSES).unwrap();
    let mut count = 0;
    for v in vectors["valid"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["hrp"] == REGTEST.hrp)
    {
        let root = hex::decode(v["root"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap();
        assert_eq!(
            REGTEST.encode_address(AddressKind::BranchRoot, root),
            v["address"].as_str().unwrap().to_lowercase()
        );
        count += 1;
    }
    assert!(count > 0);
}

// Independent P01 full-mode spend verifier for the single-input public fixture.
// The shared transaction vectors are also reconstructed and signed by Dart and Nakamoto.
#[test]
fn regtest_full_spend_domain_digest() {
    let payments: Value = serde_json::from_str(PAYMENTS).unwrap();
    let payment = payments["scenarios"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["chain_id"].as_str() == Some(&hex::encode(REGTEST.signing_domain)))
        .unwrap();
    let input = &payment["inputs"][0];
    assert_eq!(payment["inputs"].as_array().unwrap().len(), 1);
    let value: u64 = input["value"].as_str().unwrap().parse().unwrap();
    let leaf = hex::decode(input["coin_root"].as_str().unwrap()).unwrap();
    let mut coin = vec![0]; // native flags
    coin.extend(value.to_le_bytes());
    coin.push(1); // one branch
    coin.extend(&leaf);
    coin.extend([1, 1, 0]); // path [[0]]
    let mut coins = blake3::Hasher::new();
    coins.update(b"Lotus/v2/coinentry\0");
    coins.update(&[u8::try_from(coin.len()).unwrap()]);
    coins.update(&coin);
    assert_eq!(
        full_spend_digest(
            &REGTEST.signing_domain,
            payment,
            coins.finalize().as_bytes(),
            &leaf
        ),
        payment["digests"][0].as_str().unwrap()
    );
}

fn full_spend_digest(domain: &[u8], payment: &Value, coins_root: &[u8], leaf: &[u8]) -> String {
    let mut message = blake3::Hasher::new();
    message.update(b"Lotus/v2/sighash\0");
    message.update(domain);
    message.update(&[0]); // full signature
    message.update(&hex::decode(payment["txid"].as_str().unwrap()).unwrap());
    message.update(coins_root);
    message.update(&[1]); // spend selector
    message.update(&0u32.to_le_bytes()); // input index
    message.update(&0u32.to_le_bytes()); // branch index
    message.update(leaf);
    message.finalize().to_hex().to_string()
}

#[test]
fn nonzero_signing_domain_stays_in_digest_order() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../dart/test/fixtures/v2/daemon_vectors.json"
    ))
    .unwrap();
    let payment = &fixture["payment"];
    let mut domain = hex::decode(payment["chain_id"].as_str().unwrap()).unwrap();
    let coins = hex::decode(payment["coins_root"].as_str().unwrap()).unwrap();
    let coin = hex::decode(payment["coin"].as_str().unwrap()).unwrap();
    let leaf = &coin[10..42]; // native flags, u64 amount, one branch
    let expected = payment["signing_messages"][0].as_str().unwrap();
    assert_eq!(full_spend_digest(&domain, payment, &coins, leaf), expected);
    domain.reverse();
    assert_ne!(full_spend_digest(&domain, payment, &coins, leaf), expected);
}

#[test]
fn keyhash_addresses_match_daemon_oracle() {
    let oracle: Value = serde_json::from_str(include_str!(
        "../../../../wallets/node-pwa/test/fixtures/xpiaddr_type1_vectors.json"
    ))
    .unwrap();
    let mut seen = 0;
    for v in oracle["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["hrp"] == REGTEST.hrp)
    {
        let payload = hex::decode(v["payload"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap();
        assert_eq!(
            REGTEST.encode_address(AddressKind::KeyHash, payload),
            v["address"].as_str().unwrap()
        );
        seen += 1;
    }
    assert!(seen > 0);
}
