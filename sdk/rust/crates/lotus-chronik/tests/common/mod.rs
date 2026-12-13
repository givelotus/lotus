use std::{env, net::IpAddr, time::Duration};

use lotus_chronik::{ChronikClient, LotusBinding};
use lotus_core::hash::{tagged_hash, Hash32, NodeHashTextOrder};
use lotus_rpc::{RpcAuth, RpcClient};
use reqwest::{redirect::Policy, Client, Url};
use serde_json::{json, Value};

pub struct LocalNode {
    pub rpc: RpcClient,
    pub chronik: ChronikClient,
    pub binding: LotusBinding,
    pub chain_id: Hash32,
    pub hash_text_order: NodeHashTextOrder,
}

impl LocalNode {
    pub async fn connect() -> Self {
        let http = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap();
        let rpc = RpcClient::with_client(
            local_url("LOTUS_SDK_RPC_URL"),
            RpcAuth::CookieFile(env::var_os("LOTUS_SDK_RPC_COOKIE").unwrap().into()),
            http.clone(),
        );
        let chronik = ChronikClient::with_client(local_url("LOTUS_SDK_CHRONIK_URL"), http);
        assert_eq!(rpc.getblockchaininfo().await.unwrap()["chain"], "regtest");
        assert_eq!(rpc.getblockcount().await.unwrap(), 0);
        let network: Value = rpc.call("getnetworkinfo", json!([])).await.unwrap();
        assert_eq!(network["networkactive"], false);

        let config: Value = rpc.call("getchainconfig", json!([])).await.unwrap();
        let genesis_hex = rpc.getblockhash(0).await.unwrap();
        assert_eq!(config["chain"]["genesis"], genesis_hex);
        let genesis: Hash32 = chronik
            .core_block_by_height(0)
            .await
            .unwrap()
            .block_info
            .unwrap()
            .hash
            .try_into()
            .unwrap();
        let hash_text_order = genesis_hash_text_order(&genesis_hex, &genesis)
            .expect("RPC genesis text must match the Chronik genesis digest in one order");
        let chain_id = NodeHashTextOrder::Digest
            .parse(config["chain"]["chainid"].as_str().unwrap())
            .unwrap();
        let binding = LotusBinding {
            chain_id: chain_id.to_vec(),
            genesis: genesis.to_vec(),
            profile_id: tagged_hash("Lotus/header/body", &genesis).to_vec(),
        };

        Self {
            rpc: rpc.with_hash_text_order(hash_text_order),
            chronik: chronik.with_core_hash_text_order(hash_text_order),
            binding,
            chain_id,
            hash_text_order,
        }
    }
}

fn genesis_hash_text_order(rpc_text: &str, genesis: &Hash32) -> Option<NodeHashTextOrder> {
    let digest = NodeHashTextOrder::Digest;
    let reversed = NodeHashTextOrder::Reversed;
    match (
        rpc_text == digest.format(genesis),
        rpc_text == reversed.format(genesis),
    ) {
        (true, false) => Some(digest),
        (false, true) => Some(reversed),
        _ => None,
    }
}

#[test]
fn rpc_genesis_identifies_only_one_hash_text_order() {
    let genesis = std::array::from_fn(|index| index as u8);
    let digest = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
    let reversed = "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100";
    assert_eq!(
        genesis_hash_text_order(digest, &genesis),
        Some(NodeHashTextOrder::Digest)
    );
    assert_eq!(
        genesis_hash_text_order(reversed, &genesis),
        Some(NodeHashTextOrder::Reversed)
    );
    assert_eq!(genesis_hash_text_order(&"11".repeat(32), &genesis), None);
    assert_eq!(genesis_hash_text_order(&"11".repeat(32), &[0x11; 32]), None);
}

pub fn fee_vectors() -> Value {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
    ))
    .unwrap();
    assert_eq!(vectors["schema"], "lotus/fee-vectors/11");
    vectors
}

fn local_url(name: &str) -> String {
    let input = env::var(name).unwrap_or_else(|_| panic!("{name} must name the local node"));
    let url = Url::parse(&input).expect("valid local node URL");
    assert_eq!(url.scheme(), "http");
    assert!(url.host_str().is_some_and(|host| host
        .trim_matches(['[', ']'])
        .parse::<IpAddr>()
        .is_ok_and(|addr| addr.is_loopback())));
    assert!(url.port().is_some());
    assert!(url.username().is_empty() && url.password().is_none());
    assert_eq!(url.path(), "/");
    assert!(url.query().is_none() && url.fragment().is_none());
    input
}

pub fn decimal_atoms(value: &Value) -> u128 {
    let (whole, fraction) = value
        .as_str()
        .expect("exact RPC decimal amount")
        .split_once('.')
        .expect("six-place amount");
    assert_eq!(fraction.len(), 6);
    whole.parse::<u128>().unwrap() * 1_000_000 + fraction.parse::<u128>().unwrap()
}
