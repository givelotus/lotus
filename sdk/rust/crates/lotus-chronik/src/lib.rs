//! Async HTTP client for the Lotus Explorer (`/v1/explorer/*`) API.
//!
//! Specification: `docs/lotus-v2/explorer-api.md`.

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use thiserror::Error;

/// Typed errors returned by [`ChronikClient`].
#[derive(Debug, Error)]
pub enum ChronikError {
    /// HTTP 409: pinned `snapshot_token` was invalidated by a reorg or finalized-boundary advance.
    #[error("stale snapshot (409): {message}")]
    StaleSnapshot {
        code: Option<String>,
        message: String,
    },
    /// HTTP 404: requested block, transaction, or output was not found.
    #[error("not found (404): {message}")]
    NotFound {
        code: Option<String>,
        message: String,
    },
    /// HTTP 503: indexer unavailable or reorg in flight.
    #[error("service unavailable (503): {message}")]
    Unavailable {
        code: Option<String>,
        message: String,
    },
    /// Any other non-success HTTP status code.
    #[error("unexpected HTTP status {status}: {body}")]
    HttpStatus { status: u16, body: String },
    /// Underlying HTTP transport error.
    #[error("transport error: {0}")]
    Transport(#[from] reqwest::Error),
    /// JSON decoding error.
    #[error("response decode error: {0}")]
    Decode(#[from] serde_json::Error),
}

/// Snapshot metadata returned in every Explorer API envelope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotInfo {
    pub chain_id: String,
    pub genesis: String,
    pub profile_id: String,
    pub tip: String,
    pub height: String,
    pub service_epoch: String,
    pub generation: String,
}

/// Index coverage metadata returned in every Explorer API envelope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CoverageInfo {
    pub from_height: String,
    pub through_height: String,
    pub complete: bool,
    pub scope: String,
}

/// Common success envelope for `/v1/explorer/*` responses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExplorerEnvelope<T> {
    pub api_version: String,
    pub snapshot_token: String,
    pub snapshot: SnapshotInfo,
    pub coverage: CoverageInfo,
    pub data: T,
}

/// Request body for `POST /v1/explorer/branches/outputs`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchOutputsRequest {
    pub branch_root: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_size: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

/// Optional pagination and snapshot pinning parameters for list routes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct QueryOptions<'a> {
    pub snapshot_token: Option<&'a str>,
    pub page_size: Option<u32>,
    pub cursor: Option<&'a str>,
}

#[derive(Debug, Deserialize)]
struct ErrorBody {
    error: Option<ErrorDetail>,
}

#[derive(Debug, Deserialize)]
struct ErrorDetail {
    code: Option<String>,
    message: Option<String>,
}

/// Async client for the Lotus Explorer (`/v1/explorer`) API.
#[derive(Debug, Clone)]
pub struct ChronikClient {
    base_url: String,
    http: Client,
}

impl ChronikClient {
    /// Create a new client targeting `base_url` (e.g. `https://explorer.givelotus.org`).
    /// Trailing slashes are stripped automatically; `/v1/explorer` is appended to routes
    /// unless already present at the end of `base_url`.
    pub fn new(base_url: impl Into<String>) -> Self {
        Self::with_client(base_url, Client::new())
    }

    /// Create a new client using a caller-supplied [`reqwest::Client`].
    pub fn with_client(base_url: impl Into<String>, http: Client) -> Self {
        let trimmed = base_url.into().trim_end_matches('/').to_string();
        let api_base = if trimmed.ends_with("/v1/explorer") {
            trimmed
        } else {
            format!("{trimmed}/v1/explorer")
        };
        Self {
            base_url: api_base,
            http,
        }
    }

    /// `GET /v1/explorer/status`
    pub async fn status(&self) -> Result<ExplorerEnvelope<Value>, ChronikError> {
        self.get_json("/status", None).await
    }

    /// `GET /v1/explorer/blocks/by-height/:height`
    pub async fn block_by_height(
        &self,
        height: u64,
        snapshot_token: Option<&str>,
    ) -> Result<ExplorerEnvelope<Value>, ChronikError> {
        self.get_json(&format!("/blocks/by-height/{height}"), snapshot_token)
            .await
    }

    /// `GET /v1/explorer/blocks/:block_id`
    pub async fn block_by_id(
        &self,
        block_id: &str,
        snapshot_token: Option<&str>,
    ) -> Result<ExplorerEnvelope<Value>, ChronikError> {
        self.get_json(&format!("/blocks/{block_id}"), snapshot_token)
            .await
    }

    /// `GET /v1/explorer/transactions/by-id/:txid`
    pub async fn transaction_by_id(
        &self,
        txid: &str,
        snapshot_token: Option<&str>,
    ) -> Result<ExplorerEnvelope<Value>, ChronikError> {
        self.get_json(&format!("/transactions/by-id/{txid}"), snapshot_token)
            .await
    }

    /// `GET /v1/explorer/transactions/by-id/:txid/outputs`
    pub async fn transaction_outputs(
        &self,
        txid: &str,
        opts: QueryOptions<'_>,
    ) -> Result<ExplorerEnvelope<Value>, ChronikError> {
        let mut params: Vec<(&str, String)> = Vec::new();
        if let Some(tok) = opts.snapshot_token {
            params.push(("snapshot_token", tok.to_string()));
        }
        if let Some(ps) = opts.page_size {
            params.push(("page_size", ps.to_string()));
        }
        if let Some(cur) = opts.cursor {
            params.push(("cursor", cur.to_string()));
        }
        let url = format!("{}/transactions/by-id/{txid}/outputs", self.base_url);
        let resp = self.http.get(&url).query(&params).send().await?;
        decode_response(resp).await
    }

    /// `GET /v1/explorer/outputs/:txid/:out_idx`
    pub async fn output_by_outpoint(
        &self,
        txid: &str,
        out_idx: u32,
        snapshot_token: Option<&str>,
    ) -> Result<ExplorerEnvelope<Value>, ChronikError> {
        self.get_json(&format!("/outputs/{txid}/{out_idx}"), snapshot_token)
            .await
    }

    /// `POST /v1/explorer/branches/outputs` with optional snapshot pinning.
    pub async fn branch_outputs(
        &self,
        request: &BranchOutputsRequest,
    ) -> Result<ExplorerEnvelope<Value>, ChronikError> {
        let url = format!("{}/branches/outputs", self.base_url);
        let mut builder = self.http.post(&url).json(request);
        if let Some(tok) = request.snapshot_token.as_deref() {
            builder = builder.query(&[("snapshot_token", tok)]);
        }
        let resp = builder.send().await?;
        decode_response(resp).await
    }

    async fn get_json<T: DeserializeOwned>(
        &self,
        path: &str,
        snapshot_token: Option<&str>,
    ) -> Result<T, ChronikError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = self.http.get(&url);
        if let Some(tok) = snapshot_token {
            req = req.query(&[("snapshot_token", tok)]);
        }
        let resp = req.send().await?;
        decode_response(resp).await
    }
}

async fn decode_response<T: DeserializeOwned>(resp: reqwest::Response) -> Result<T, ChronikError> {
    let status = resp.status();
    let body = resp.text().await?;
    if status.is_success() {
        return Ok(serde_json::from_str(&body)?);
    }

    let parsed = serde_json::from_str::<ErrorBody>(&body)
        .ok()
        .and_then(|e| e.error);
    let code = parsed.as_ref().and_then(|d| d.code.clone());
    let message = parsed
        .and_then(|d| d.message)
        .unwrap_or_else(|| body.clone());

    match status {
        StatusCode::CONFLICT => Err(ChronikError::StaleSnapshot { code, message }),
        StatusCode::NOT_FOUND => Err(ChronikError::NotFound { code, message }),
        StatusCode::SERVICE_UNAVAILABLE => Err(ChronikError::Unavailable { code, message }),
        other => Err(ChronikError::HttpStatus {
            status: other.as_u16(),
            body,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn sample_envelope(data: Value) -> String {
        serde_json::json!({
            "api_version": "1",
            "snapshot_token": "snap-42",
            "snapshot": {
                "chain_id": "960da6d7e4c6f4fe0b639f08e7c344a2c654610aed4b3377149666406a0d1597",
                "genesis": "0000000000000000000000000000000000000000000000000000000000000001",
                "profile_id": "0000000000000000000000000000000000000000000000000000000000000002",
                "tip": "0000000000000000000000000000000000000000000000000000000000000003",
                "height": "100",
                "service_epoch": "epoch-1",
                "generation": "42"
            },
            "coverage": {
                "from_height": "0",
                "through_height": "100",
                "complete": true,
                "scope": "canonical_confirmed"
            },
            "data": data
        })
        .to_string()
    }

    async fn spawn_mock_server<F>(handler: F) -> String
    where
        F: Fn(String) -> (u16, String) + Send + Sync + 'static,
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
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let (status, body) = h(req);
                    let reason = match status {
                        200 => "OK",
                        404 => "Not Found",
                        409 => "Conflict",
                        503 => "Service Unavailable",
                        _ => "Error",
                    };
                    let resp = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        format!("http://{addr}")
    }

    #[tokio::test]
    async fn snapshot_pinning_and_error_mapping() {
        let base_url = spawn_mock_server(|req| {
            let first_line = req.lines().next().unwrap_or("");
            if first_line.starts_with("GET /v1/explorer/status ") {
                return (200, sample_envelope(serde_json::json!({"ready": true})));
            }
            if first_line.starts_with("GET /v1/explorer/blocks/by-height/100?snapshot_token=snap-42 ")
            {
                return (
                    200,
                    sample_envelope(serde_json::json!({"height": "100"})),
                );
            }
            if first_line.starts_with("POST /v1/explorer/branches/outputs?snapshot_token=snap-42 ")
            {
                assert!(req.contains("\"branch_root\":\"aa\""));
                assert!(req.contains("\"snapshot_token\":\"snap-42\""));
                return (
                    200,
                    sample_envelope(serde_json::json!({"items": []})),
                );
            }
            if first_line.contains("snapshot_token=stale-1") {
                return (
                    409,
                    serde_json::json!({"error": {"code": "stale_snapshot", "message": "tip changed"}})
                        .to_string(),
                );
            }
            if first_line.starts_with("GET /v1/explorer/outputs/missing/0 ") {
                return (
                    404,
                    serde_json::json!({"error": {"code": "not_found", "message": "output missing"}})
                        .to_string(),
                );
            }
            if first_line.starts_with("GET /v1/explorer/transactions/by-id/reorging ") {
                return (
                    503,
                    serde_json::json!({"error": {"code": "index_unavailable", "message": "reorg in progress"}})
                        .to_string(),
                );
            }
            (404, "{}".to_string())
        })
        .await;

        let client = ChronikClient::new(base_url);

        let st = client.status().await.unwrap();
        assert_eq!(st.snapshot_token, "snap-42");
        assert_eq!(st.data["ready"], true);

        let blk = client
            .block_by_height(100, Some(&st.snapshot_token))
            .await
            .unwrap();
        assert_eq!(blk.data["height"], "100");

        let branch = client
            .branch_outputs(&BranchOutputsRequest {
                branch_root: "aa".into(),
                snapshot_token: Some("snap-42".into()),
                page_size: Some(25),
                cursor: None,
            })
            .await
            .unwrap();
        assert_eq!(branch.data["items"], serde_json::json!([]));

        // 409 StaleSnapshot
        let err_409 = client
            .block_by_id("abc", Some("stale-1"))
            .await
            .unwrap_err();
        assert!(matches!(
            err_409,
            ChronikError::StaleSnapshot { code: Some(ref c), .. } if c == "stale_snapshot"
        ));

        // 404 NotFound
        let err_404 = client.output_by_outpoint("missing", 0, None).await.unwrap_err();
        assert!(matches!(err_404, ChronikError::NotFound { .. }));

        // 503 Unavailable
        let err_503 = client
            .transaction_by_id("reorging", None)
            .await
            .unwrap_err();
        assert!(matches!(err_503, ChronikError::Unavailable { .. }));
    }
}
