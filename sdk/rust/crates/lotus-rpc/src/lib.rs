//! Async JSON-RPC 1.0 client for `lotusd`.
//!
//! Enable the `raw-result` feature to read exact result JSON with `RpcClient::call_raw`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use lotus_core::hash::{Hash32, NodeHashTextOrder, NODE_HASH_TEXT_ORDER};
use reqwest::Client;
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize};
#[cfg(feature = "raw-result")]
use serde_json::value::RawValue;
use serde_json::{json, Value};
use thiserror::Error;

/// Authentication mode for [`RpcClient`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RpcAuth {
    None,
    UserPass { username: String, password: String },
    CookieFile(PathBuf),
}

/// Typed errors returned by [`RpcClient`].
#[derive(Debug, Error)]
pub enum RpcError {
    /// JSON-RPC error object returned by `lotusd`.
    #[error("RPC error {code}: {message}")]
    Rpc { code: i64, message: String },
    /// Non-success HTTP response that did not contain a JSON-RPC error object.
    #[error("HTTP error {status}: {body}")]
    HttpStatus { status: u16, body: String },
    /// Underlying HTTP transport error.
    #[error("transport error: {0}")]
    Transport(#[from] reqwest::Error),
    /// Failed to read the `.cookie` authentication file.
    #[error("cookie file I/O error: {0}")]
    CookieIo(#[from] std::io::Error),
    /// `.cookie` file did not contain `<username>:<password>`.
    #[error("invalid cookie file format (expected username:password)")]
    InvalidCookieFormat,
    /// JSON decoding failure.
    #[error("JSON decode error: {0}")]
    Decode(#[from] serde_json::Error),
    /// Response contained neither `result` nor `error`.
    #[error("missing result field in JSON-RPC response")]
    MissingResult,
}

#[derive(Debug, Serialize)]
struct RpcRequest<'a> {
    jsonrpc: &'static str,
    id: u64,
    method: &'a str,
    params: Value,
}

#[derive(Debug, Deserialize)]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
struct RpcResponse<T> {
    // The outer option records whether the response included the field.
    #[serde(default, deserialize_with = "deserialize_present_result")]
    result: Option<Option<T>>,
    error: Option<RpcErrorObject>,
}

fn deserialize_present_result<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

impl<T: DeserializeOwned> RpcResponse<T> {
    fn into_result(self) -> Result<T, RpcError> {
        match self.result.ok_or(RpcError::MissingResult)? {
            Some(value) => Ok(value),
            None => serde_json::from_value(Value::Null).map_err(|_| RpcError::MissingResult),
        }
    }
}

#[derive(Debug, Deserialize)]
struct RpcErrorObject {
    code: i64,
    message: String,
}

/// Async JSON-RPC 1.0 client for `lotusd`.
#[derive(Debug)]
pub struct RpcClient {
    url: String,
    auth: RpcAuth,
    http: Client,
    hash_text_order: NodeHashTextOrder,
    next_id: AtomicU64,
}

impl RpcClient {
    /// Create a new JSON-RPC client for `url` with the given [`RpcAuth`].
    pub fn new(url: impl Into<String>, auth: RpcAuth) -> Self {
        Self::with_client(url, auth, Client::new())
    }

    /// Create a new JSON-RPC client using a caller-supplied [`reqwest::Client`].
    pub fn with_client(url: impl Into<String>, auth: RpcAuth, http: Client) -> Self {
        Self {
            url: url.into(),
            auth,
            http,
            hash_text_order: NODE_HASH_TEXT_ORDER,
            next_id: AtomicU64::new(1),
        }
    }

    /// Set the standalone hash text order used by typed digest selectors for this endpoint.
    ///
    /// [`NodeHashTextOrder::Reversed`] (`"reverse-native"`) is the default for current Lotus nodes.
    /// Use [`NodeHashTextOrder::Digest`] for `preview.7` / `"native"` nodes.
    /// Methods accepting or returning hash text preserve the caller or node spelling.
    pub fn with_hash_text_order(mut self, order: NodeHashTextOrder) -> Self {
        self.hash_text_order = order;
        self
    }

    /// Return the standalone hash text order configured for this endpoint.
    pub fn hash_text_order(&self) -> NodeHashTextOrder {
        self.hash_text_order
    }

    /// Invoke an arbitrary JSON-RPC 1.0 method on `lotusd`.
    pub async fn call<T: DeserializeOwned>(
        &self,
        method: &str,
        params: Value,
    ) -> Result<T, RpcError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let payload = RpcRequest {
            jsonrpc: "1.0",
            id,
            method,
            params,
        };

        let mut req = self.http.post(&self.url).json(&payload);
        match &self.auth {
            RpcAuth::None => {}
            RpcAuth::UserPass { username, password } => {
                req = req.basic_auth(username, Some(password));
            }
            RpcAuth::CookieFile(path) => {
                let raw = std::fs::read_to_string(path)?;
                let trimmed = raw.trim();
                let (user, pass) = trimmed
                    .split_once(':')
                    .ok_or(RpcError::InvalidCookieFormat)?;
                req = req.basic_auth(user, Some(pass));
            }
        }

        let resp = req.send().await?;
        let status = resp.status();
        let body = resp.text().await?;

        if let Ok(parsed) = serde_json::from_str::<RpcResponse<T>>(&body) {
            if let Some(err) = parsed.error {
                return Err(RpcError::Rpc {
                    code: err.code,
                    message: err.message,
                });
            }
            if status.is_success() {
                return parsed.into_result();
            }
        }

        if !status.is_success() {
            return Err(RpcError::HttpStatus {
                status: status.as_u16(),
                body,
            });
        }

        // Fallback to surface exact serde_json decode error
        let parsed: RpcResponse<T> = serde_json::from_str(&body)?;
        parsed.into_result()
    }

    /// Invoke a JSON-RPC method and return the original JSON of its `result` value.
    ///
    /// Use this for exact decimal amounts. Parsing results into [`Value`], as the
    /// convenience methods do, can round bare JSON decimals.
    #[cfg(feature = "raw-result")]
    pub async fn call_raw(&self, method: &str, params: Value) -> Result<Box<RawValue>, RpcError> {
        self.call(method, params).await
    }

    /// `getblockchaininfo`
    pub async fn getblockchaininfo(&self) -> Result<Value, RpcError> {
        self.call("getblockchaininfo", json!([])).await
    }

    /// `getblockcount`
    pub async fn getblockcount(&self) -> Result<u64, RpcError> {
        self.call("getblockcount", json!([])).await
    }

    /// `getblockhash <height>`
    pub async fn getblockhash(&self, height: u64) -> Result<String, RpcError> {
        self.call("getblockhash", json!([height])).await
    }

    /// `getblock <hash> <verbosity>` with the caller supplying hash text.
    pub async fn getblock(&self, hash: &str, verbosity: u8) -> Result<Value, RpcError> {
        self.call("getblock", json!([hash, verbosity])).await
    }

    /// `getblock <hash> <verbosity>` with a block hash in digest order.
    pub async fn getblock_by_digest(
        &self,
        hash: &Hash32,
        verbosity: u8,
    ) -> Result<Value, RpcError> {
        self.getblock(&self.hash_text_order.format(hash), verbosity)
            .await
    }

    /// `getblockmonetarystate <hash>` with the caller supplying hash text.
    pub async fn getblockmonetarystate(&self, hash: &str) -> Result<Value, RpcError> {
        self.call("getblockmonetarystate", json!([hash])).await
    }

    /// `getblockmonetarystate <hash>` with a block hash in digest order.
    pub async fn getblockmonetarystate_by_digest(&self, hash: &Hash32) -> Result<Value, RpcError> {
        self.getblockmonetarystate(&self.hash_text_order.format(hash))
            .await
    }

    /// `getrawtransaction <txid> <verbose>`
    pub async fn getrawtransaction(&self, txid: &str, verbose: bool) -> Result<Value, RpcError> {
        self.call("getrawtransaction", json!([txid, verbose])).await
    }

    /// `getrawtransaction <txid> <verbose>` with a transaction ID in digest order.
    pub async fn getrawtransaction_by_digest(
        &self,
        txid: &Hash32,
        verbose: bool,
    ) -> Result<Value, RpcError> {
        self.getrawtransaction(&self.hash_text_order.format(txid), verbose)
            .await
    }

    /// `sendrawtransaction <hex_tx>`
    pub async fn sendrawtransaction(&self, hex_tx: &str) -> Result<String, RpcError> {
        self.call("sendrawtransaction", json!([hex_tx])).await
    }

    /// `testmempoolaccept [<raw_txs>...]`
    pub async fn testmempoolaccept(&self, raw_txs: &[&str]) -> Result<Value, RpcError> {
        self.call("testmempoolaccept", json!([raw_txs])).await
    }

    /// `gettxout <txid> <vout> <include_mempool>`
    pub async fn gettxout(
        &self,
        txid: &str,
        vout: u32,
        include_mempool: bool,
    ) -> Result<Option<Value>, RpcError> {
        let val: Value = self
            .call("gettxout", json!([txid, vout, include_mempool]))
            .await?;
        if val.is_null() {
            Ok(None)
        } else {
            Ok(Some(val))
        }
    }

    /// `gettxout <txid> <vout> <include_mempool>` with a transaction ID in digest order.
    pub async fn gettxout_by_digest(
        &self,
        txid: &Hash32,
        vout: u32,
        include_mempool: bool,
    ) -> Result<Option<Value>, RpcError> {
        self.gettxout(&self.hash_text_order.format(txid), vout, include_mempool)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_mock_rpc<F>(handler: F) -> String
    where
        F: Fn(String, Value) -> (u16, String) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = std::sync::Arc::new(handler);

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let h = handler.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req_str = String::from_utf8_lossy(&buf[..n]).to_string();
                    let body_str = req_str.split("\r\n\r\n").nth(1).unwrap_or("");
                    let json_body: Value = serde_json::from_str(body_str).unwrap_or(Value::Null);
                    let (status, resp_body) = h(req_str, json_body);
                    let reason = if status == 200 {
                        "OK"
                    } else {
                        "Internal Server Error"
                    };
                    let resp = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        format!("http://{addr}")
    }

    #[tokio::test]
    async fn typed_block_lookup_uses_node_hash_text_and_raw_calls_keep_their_params() {
        let digest = std::array::from_fn(|index| index as u8);
        let digest_hex = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
        let reversed_hex = "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100";
        let raw_tx_hex = "07000000deadbeef";
        let url = spawn_mock_rpc(move |_, body| {
            let params = &body["params"];
            match body["method"].as_str().unwrap() {
                "getblock" if params[1] == 2 => assert_eq!(params[0], reversed_hex),
                "getblock" if params[1] == 0 => assert_eq!(params[0], digest_hex),
                "getblock" => assert_eq!(*params, json!(["00Aa", 1])),
                "getblockmonetarystate" => {
                    assert!(params[0] == reversed_hex || params[0] == digest_hex);
                }
                "getrawtransaction" if params[1] == true => assert_eq!(params[0], reversed_hex),
                "getrawtransaction" if params[1] == false => assert_eq!(params[0], digest_hex),
                "gettxout" if params[1] == 0 => assert_eq!(params[0], reversed_hex),
                "gettxout" if params[1] == 1 => assert_eq!(params[0], digest_hex),
                "sendrawtransaction" => {
                    assert_eq!(*params, json!([raw_tx_hex]));
                    return (
                        200,
                        json!({"result": reversed_hex, "id": body["id"]}).to_string(),
                    );
                }
                "testmempoolaccept" => assert_eq!(*params, json!([[raw_tx_hex]])),
                "example" => assert_eq!(*params, json!({"hash": "aBcD", "chainwork": "0005"})),
                method => panic!("unexpected method: {method}"),
            }
            (200, json!({"result": params, "id": body["id"]}).to_string())
        })
        .await;

        // Default order is Reversed ("reverse-native").
        let client = RpcClient::new(&url, RpcAuth::None);
        assert_eq!(client.hash_text_order(), NodeHashTextOrder::Reversed);
        assert_eq!(client.getblock_by_digest(&digest, 2).await.unwrap()[1], 2);
        assert_eq!(
            client
                .getblockmonetarystate_by_digest(&digest)
                .await
                .unwrap()[0],
            reversed_hex
        );
        assert_eq!(
            client
                .getrawtransaction_by_digest(&digest, true)
                .await
                .unwrap()[0],
            reversed_hex
        );
        assert_eq!(
            client
                .gettxout_by_digest(&digest, 0, true)
                .await
                .unwrap()
                .unwrap()[0],
            reversed_hex
        );
        assert_eq!(
            client.sendrawtransaction(raw_tx_hex).await.unwrap(),
            reversed_hex
        );
        assert_eq!(
            client.testmempoolaccept(&[raw_tx_hex]).await.unwrap()[0][0],
            raw_tx_hex
        );
        assert_eq!(client.getblock("00Aa", 1).await.unwrap()[0], "00Aa");

        // Explicit Digest override ("native") for preview.7 nodes.
        let digest_client =
            RpcClient::new(url, RpcAuth::None).with_hash_text_order(NodeHashTextOrder::Digest);
        assert_eq!(digest_client.hash_text_order(), NodeHashTextOrder::Digest);
        assert_eq!(
            digest_client.getblock_by_digest(&digest, 0).await.unwrap()[1],
            0
        );
        assert_eq!(
            digest_client
                .getblockmonetarystate_by_digest(&digest)
                .await
                .unwrap()[0],
            digest_hex
        );
        assert_eq!(
            digest_client
                .getrawtransaction_by_digest(&digest, false)
                .await
                .unwrap()[0],
            digest_hex
        );
        assert_eq!(
            digest_client
                .gettxout_by_digest(&digest, 1, false)
                .await
                .unwrap()
                .unwrap()[0],
            digest_hex
        );
        assert_eq!(
            digest_client
                .testmempoolaccept(&[raw_tx_hex])
                .await
                .unwrap()[0][0],
            raw_tx_hex
        );
        assert_eq!(digest_client.getblock("00Aa", 1).await.unwrap()[0], "00Aa");
        let params = json!({"hash": "aBcD", "chainwork": "0005"});
        assert_eq!(
            digest_client
                .call::<Value>("example", params.clone())
                .await
                .unwrap(),
            params
        );
    }

    #[tokio::test]
    async fn gettxout_distinguishes_explicit_null_from_missing_result() {
        let url = spawn_mock_rpc(|_, body| {
            assert_eq!(body["method"], "gettxout");
            let id = &body["id"];
            let response = match body["params"][1].as_u64() {
                Some(0) => json!({"result": null, "error": null, "id": id}),
                Some(1) => json!({"error": null, "id": id}),
                index => panic!("unexpected outpoint index: {index:?}"),
            };
            (200, response.to_string())
        })
        .await;
        let client = RpcClient::new(url, RpcAuth::None);

        assert_eq!(client.gettxout("00Aa", 0, true).await.unwrap(), None);
        assert!(matches!(
            client.gettxout("00Aa", 1, true).await,
            Err(RpcError::MissingResult)
        ));
    }

    #[cfg(feature = "raw-result")]
    #[tokio::test]
    async fn raw_call_preserves_exact_amounts_and_rpc_errors() {
        #[derive(Deserialize)]
        struct Output<'a> {
            #[serde(borrow)]
            value: &'a RawValue,
        }

        const XPI: &str = "4611686018427.387904";
        const ATOMS: u64 = 4_611_686_018_427_387_904;
        let url = spawn_mock_rpc(|_, body| {
            let id = &body["id"];
            match body["method"].as_str().unwrap() {
                "gettxout" if body["params"][1] == 1 => (
                    200,
                    json!({"result": null, "error": null, "id": id}).to_string(),
                ),
                "gettxout" if body["params"][1] == 2 => (
                    200,
                    json!({"error": null, "id": id}).to_string(),
                ),
                "gettxout" => (
                    200,
                    format!(r#"{{"result":{{ "value" : {XPI} }},"error":null,"id":{id}}}"#),
                ),
                "getblocktemplate" => (
                    200,
                    format!(r#"{{"result":{{"coinbasevalue":{ATOMS}}},"error":null,"id":{id}}}"#),
                ),
                "sendrawtransaction" => (
                    500,
                    json!({"result": null, "error": {"code": -26, "message": "min relay fee not met"}, "id": id})
                        .to_string(),
                ),
                "getrawtransaction" => (500, "unavailable".to_owned()),
                method => panic!("unexpected method: {method}"),
            }
        })
        .await;
        let client = RpcClient::new(url, RpcAuth::None);

        let raw = client
            .call_raw("gettxout", json!(["00Aa", 0, true]))
            .await
            .unwrap();
        assert_eq!(raw.get(), format!(r#"{{ "value" : {XPI} }}"#));
        let output: Output<'_> = serde_json::from_str(raw.get()).unwrap();
        assert_eq!(output.value.get(), XPI);
        let raw = client
            .call_raw("getblocktemplate", json!([]))
            .await
            .unwrap();
        let template: Value = serde_json::from_str(raw.get()).unwrap();
        assert_eq!(template["coinbasevalue"].as_u64(), Some(ATOMS));
        let raw = client
            .call_raw("gettxout", json!(["00Aa", 1, true]))
            .await
            .unwrap();
        assert_eq!(raw.get(), "null");
        assert!(matches!(
            client.call_raw("gettxout", json!(["00Aa", 2, true])).await,
            Err(RpcError::MissingResult)
        ));
        assert!(matches!(
            client
                .call_raw("sendrawtransaction", json!(["deadbeef"]))
                .await,
            Err(RpcError::Rpc { code: -26, .. })
        ));
        assert!(matches!(
            client
                .call_raw("getrawtransaction", json!(["00Aa", false]))
                .await,
            Err(RpcError::HttpStatus { status: 500, .. })
        ));
    }

    #[tokio::test]
    async fn rpc_methods_auth_and_error_handling() {
        let url = spawn_mock_rpc(|raw_req, body| {
            // Verify Basic auth header is present (dXNlcjpwYXNz == base64("user:pass"))
            assert!(
                raw_req
                    .to_ascii_lowercase()
                    .contains("authorization: basic dxnlcjpwyxnz"),
                "missing expected basic auth header: {raw_req}"
            );
            assert_eq!(body["jsonrpc"], "1.0");
            let id = &body["id"];
            match body["method"].as_str().unwrap_or("") {
                "getblockcount" => (200, json!({"result": 12345, "error": null, "id": id}).to_string()),
                "getblockhash" => {
                    assert_eq!(body["params"], json!([12345]));
                    (
                        200,
                        json!({"result": "0000abcd", "error": null, "id": id}).to_string(),
                    )
                }
                "sendrawtransaction" => (
                    500,
                    json!({"result": null, "error": {"code": -26, "message": "min relay fee not met"}, "id": id})
                        .to_string(),
                ),
                "gettxout" => (200, json!({"result": {"value": 1000}, "error": null, "id": id}).to_string()),
                _ => (
                    200,
                    json!({"result": {"chain": "main"}, "error": null, "id": id}).to_string(),
                ),
            }
        })
        .await;

        let client = RpcClient::new(
            url.clone(),
            RpcAuth::UserPass {
                username: "user".into(),
                password: "pass".into(),
            },
        );

        assert_eq!(client.getblockcount().await.unwrap(), 12345);
        assert_eq!(client.getblockhash(12345).await.unwrap(), "0000abcd");
        let info = client.getblockchaininfo().await.unwrap();
        assert_eq!(info["chain"], "main");
        let utxo = client.gettxout("aa", 0, true).await.unwrap();
        assert_eq!(utxo.unwrap()["value"], 1000);

        let err = client.sendrawtransaction("deadbeef").await.unwrap_err();
        assert!(matches!(
            err,
            RpcError::Rpc { code: -26, ref message } if message == "min relay fee not met"
        ));

        // Verify .cookie file auth
        let cookie_path = std::env::temp_dir().join(format!(
            "lotus_rpc_test_cookie_{}.cookie",
            std::process::id()
        ));
        std::fs::write(&cookie_path, "user:pass\n").unwrap();
        let cookie_client = RpcClient::new(url, RpcAuth::CookieFile(cookie_path.clone()));
        assert_eq!(cookie_client.getblockcount().await.unwrap(), 12345);
        let _ = std::fs::remove_file(cookie_path);
    }
}
