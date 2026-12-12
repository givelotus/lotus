use std::{env, net::IpAddr, time::Duration};

use lotus_chronik::{ChronikClient, LotusBinding};
use lotus_core::hash::{tagged_hash, Hash32, NodeHashTextOrder, NODE_HASH_TEXT_ORDER};
use lotus_rpc::{RpcAuth, RpcClient};
use reqwest::{redirect::Policy, Client, Url};
use serde_json::{json, Value};

pub struct LocalNode {
    pub rpc: RpcClient,
    pub chronik: ChronikClient,
    pub binding: LotusBinding,
    pub chain_id: Hash32,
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
        let genesis = NODE_HASH_TEXT_ORDER.parse(&genesis_hex).unwrap();
        let chain_id = NodeHashTextOrder::Digest
            .parse(config["chain"]["chainid"].as_str().unwrap())
            .unwrap();
        let binding = LotusBinding {
            chain_id: chain_id.to_vec(),
            genesis: genesis.to_vec(),
            profile_id: tagged_hash("Lotus/header/body", &genesis).to_vec(),
        };

        Self {
            rpc,
            chronik,
            binding,
            chain_id,
        }
    }
}

pub fn fee_vectors() -> Value {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
    ))
    .unwrap();
    assert_eq!(vectors["schema"], "lotus/fee-vectors/9");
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
