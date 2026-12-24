//! Lotus HTTP pool client for `/pool/stats`, `/pool/jobs`, and `/pool/submit`.
//!
//! Lotus mining (both the public pool at `https://pool.lotus.net` and a local
//! `lotusd` node's built-in HTTP pool) uses the node's HTTP pool API:
//!
//! - `GET /pool/stats` — pool status and fee metadata.
//! - `GET /pool/jobs?worker=<address>.<label>` — fetch a 134-byte header job
//!   with an assigned 24-bit `nonce_prefix` (40-bit local nonce space). An
//!   optional `&message=<percent-encoded UTF-8>` asks the pool to write that
//!   text into the coinbase of a block found on the job; the reply's
//!   `message_included` says whether it went in. A message is at most
//!   [`MAX_MESSAGE_BYTES`] bytes of UTF-8.
//! - `POST /pool/submit` with `Content-Type: application/json` and body
//!   `{"job_id":"...","worker":"...","nonce":"..."}` — submit a share or block.
//!
//! Byte order follows P04 and the daemon's descriptor. Header, ChainID and
//! BodyHash hex are raw bytes. Target strings are big-endian integers; they are
//! reversed into the raw little-endian bytes that BlockID is compared against,
//! and every `network_target` is checked against the header's compact bits
//! before any work starts. The nonce is written little endian at header offset
//! 42 and submitted as a decimal uint64 string.

use std::{convert::TryInto, net::IpAddr, time::Duration};

use eyre::{bail, eyre, Result, WrapErr};
use reqwest::{
    header::{HeaderMap, ACCEPT, CONTENT_TYPE, RETRY_AFTER},
    StatusCode, Url,
};
use serde_json::{json, Value};

use lotus_core::address::Network;

use crate::payout;
use crate::v2_header::{
    decode_compact, header_bits, id_to_display_hex, meets_target, target_from_rpc_hex, HEADER_LEN,
    NONCE_OFFSET,
};
use crate::v2_search::SearchJob;

/// Low nonce bits a pool worker may vary under its 24-bit prefix.
pub const POOL_NONCE_BITS: u32 = 40;
/// The `protocol` number of a `/pool/jobs` reply this miner implements.
pub const POOL_PROTOCOL: u64 = 1;
/// The longest message the pool writes into a coinbase (lotusd's
/// `POOL_MAX_MESSAGE_BYTES`), in bytes of UTF-8.
pub const MAX_MESSAGE_BYTES: usize = 1024;

/// The start of `message` that the pool takes: at most [`MAX_MESSAGE_BYTES`]
/// bytes of UTF-8, never ending inside a character.
pub fn shorten_message(message: &str) -> &str {
    let mut end = message.len().min(MAX_MESSAGE_BYTES);
    while !message.is_char_boundary(end) {
        end -= 1;
    }
    &message[..end]
}

/// What to tell the user about a message that [`shorten_message`] cuts.
pub fn shortened_warning(message: &str) -> Option<String> {
    let kept = shorten_message(message).len();
    (kept < message.len()).then(|| {
        format!(
            "Your message was shortened to {kept} bytes: you entered {} and the limit is \
             {MAX_MESSAGE_BYTES}",
            message.len()
        )
    })
}

/// Default worker label appended when only a payout address is provided.
pub const DEFAULT_WORKER_LABEL: &str = "miner";
/// Default backoff when an HTTP 429 response omits a valid `Retry-After` header.
pub const DEFAULT_RETRY_AFTER_SECS: u64 = 5;
const MAX_RETRY_AFTER_SECS: u64 = 120;
const SUBMIT_HTTP_TIMEOUT_SECS: u64 = 10;
const JOBS_HTTP_TIMEOUT_SECS: u64 = 35;
const HEIGHT_OFFSET: usize = 62;

/// Returned when the pool responds with HTTP 429 Too Many Requests.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("pool rate limited (HTTP 429); retry after {}s", retry_after.as_secs())]
pub struct RateLimitedError {
    pub retry_after: Duration,
}

/// Returned when the pool answers a job request with HTTP 400 or 404: it will
/// not issue work under this worker name, and asking again will not change it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("the pool refused the worker name {worker:?} (HTTP {status}). Check the payout address and worker label{}", detail.as_deref().map(|d| format!("; the pool said: {d}")).unwrap_or_default())]
pub struct WorkerRefusedError {
    pub status: StatusCode,
    pub worker: String,
    /// The pool's own short plain-text reason, when it gave one.
    pub detail: Option<String>,
}

/// Returned when `GET /pool/jobs?longpoll=1` fails with a status indicating
/// that the server or proxy does not support long-polling (400, 404, 501, 504).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("pool long-poll unavailable (HTTP {status}): {body}")]
pub struct LongPollUnsupportedError {
    pub status: StatusCode,
    pub body: String,
}

/// Normalize a user-supplied pool URL, DNS hostname, or IP[:port] into a base
/// `http://` or `https://` URL with no trailing slash.
///
/// Bare host/IP rules:
/// - IP addresses (IPv4/IPv6), `localhost`, and hosts with an explicit non-443
///   port default to `http://`.
/// - Bare DNS hostnames without a port (or with port `:443`) default to
///   `https://`.
pub fn normalize_pool_url(input: &str) -> Result<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        bail!("pool URL must not be empty");
    }

    let candidate = if let Some((scheme, rest)) = trimmed.split_once("://") {
        let scheme_lower = scheme.to_ascii_lowercase();
        if scheme_lower != "http" && scheme_lower != "https" {
            bail!("unsupported pool URL scheme {scheme:?} (expected http or https)");
        }
        format!("{scheme_lower}://{rest}")
    } else {
        let stripped = trimmed.trim_end_matches('/');
        let (authority, path) = match stripped.find('/') {
            Some(idx) => (&stripped[..idx], &stripped[idx..]),
            None => (stripped, ""),
        };
        if authority.is_empty() {
            bail!("pool URL {input:?} is missing a host");
        }
        let (host, port, formatted_authority) = parse_bare_authority(authority)?;
        let is_ip = host.parse::<IpAddr>().is_ok();
        let is_localhost = host.eq_ignore_ascii_case("localhost")
            || host.to_ascii_lowercase().ends_with(".localhost");
        let scheme = if is_ip || is_localhost || matches!(port, Some(p) if p != "443") {
            "http"
        } else {
            "https"
        };
        format!("{scheme}://{formatted_authority}{path}")
    };

    let parsed = Url::parse(&candidate).wrap_err_with(|| format!("invalid pool URL {input:?}"))?;
    if parsed.host_str().is_none() {
        bail!("pool URL {input:?} is missing a host");
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

fn parse_bare_authority(authority: &str) -> Result<(&str, Option<&str>, String)> {
    if let Some(rest) = authority.strip_prefix('[') {
        let Some(end) = rest.find(']') else {
            bail!("unclosed IPv6 bracket in pool URL {authority:?}");
        };
        let host = &rest[..end];
        let after = &rest[end + 1..];
        let port = if after.is_empty() {
            None
        } else if let Some(p) = after.strip_prefix(':') {
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                bail!("invalid port in pool URL {authority:?}");
            }
            Some(p)
        } else {
            bail!("invalid authority in pool URL {authority:?}");
        };
        return Ok((host, port, authority.to_string()));
    }

    if authority.parse::<std::net::Ipv6Addr>().is_ok() {
        return Ok((authority, None, format!("[{authority}]")));
    }

    if let Some((host, port)) = authority.rsplit_once(':') {
        if host.contains(':') {
            bail!("IPv6 address with port must use brackets: [{host}]:{port}");
        }
        if host.is_empty() || port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
            bail!("invalid host:port in pool URL {authority:?}");
        }
        return Ok((host, Some(port), authority.to_string()));
    }

    Ok((authority, None, authority.to_string()))
}

/// Validate that a worker label matches `[A-Za-z0-9_-]{1,32}`.
pub fn is_valid_worker_label(label: &str) -> bool {
    (1..=32).contains(&label.len())
        && label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Format a pool worker identifier as `<address>.<label>`.
///
/// - If `label` is `None` or empty and `address` already contains `.`, the
///   existing `<address>.<label>` pair is validated and normalized.
/// - If `label` is `None` or empty and `address` has no `.`, `.miner` is
///   appended.
/// - The address portion must be one a pool on `network` can pay (any network
///   when `None`; see [`payout::check_payout_address`]) and is lowercased; the
///   label's case is preserved and must match `[A-Za-z0-9_-]{1,32}`.
pub fn format_worker_id(
    address: &str,
    label: Option<&str>,
    network: Option<Network>,
) -> Result<String> {
    let address = address.trim();
    let label = label.map(str::trim).filter(|s| !s.is_empty());
    if address.is_empty() {
        bail!("payout address must not be empty");
    }

    let (addr_part, label_part) = match label {
        Some(lbl) => {
            if address.contains('.') {
                bail!("payout address already includes a worker label; omit the separate label");
            }
            (address, lbl)
        }
        None => match address.split_once('.') {
            Some((addr, lbl)) => (addr, lbl),
            None => (address, DEFAULT_WORKER_LABEL),
        },
    };

    if let Err(message) = payout::check_payout_address(addr_part, network) {
        bail!(message);
    }
    if !is_valid_worker_label(label_part) {
        bail!("worker label {label_part:?} must be 1-32 characters matching [A-Za-z0-9_-]");
    }
    Ok(format!("{}.{label_part}", addr_part.to_ascii_lowercase()))
}

/// Resolve CLI/config `mine_to_address` and optional `worker_id` into a pool
/// worker identifier (`<address>.<label>`).
///
/// - If `worker_id` is empty, appends `.miner` to `mine_to_address` (unless
///   `mine_to_address` already carries `.<label>`).
/// - If `worker_id` contains `.` (or `mine_to_address` is empty), treats
///   `worker_id` as a full `<address>.<label>` (or bare address).
/// - Otherwise treats `worker_id` as `<label>` for `mine_to_address`.
///
/// The address must be payable by the pool at `pool_url`: a public pool pays
/// only its own network's addresses. This runs before any request is made.
pub fn resolve_worker_id(mine_to_address: &str, worker_id: &str, pool_url: &str) -> Result<String> {
    let addr = mine_to_address.trim();
    let worker = worker_id.trim();
    let network = payout::pool_network(pool_url);
    if worker.is_empty() {
        format_worker_id(addr, None, network)
    } else if worker.contains('.') || addr.is_empty() {
        format_worker_id(worker, None, network)
    } else {
        format_worker_id(addr, Some(worker), network)
    }
}

/// Parse an HTTP `Retry-After` header (integer seconds) with safe clamping.
pub fn parse_retry_after(headers: &HeaderMap) -> Duration {
    let secs = headers
        .get(RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|s| s.clamp(1, MAX_RETRY_AFTER_SECS))
        .unwrap_or(DEFAULT_RETRY_AFTER_SECS);
    Duration::from_secs(secs)
}

/// A validated pool job. `search.target` is the share target (which may be
/// harder than `network_target` under vardiff).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkJob {
    pub search: SearchJob,
    pub network_target: [u8; 32],
    pub height: u64,
    pub job_id: String,
    pub worker_id: String,
    pub nonce_prefix: u32,
    pub chain_id: [u8; 32],
    pub prev_block_hash: String,
    /// Whether the job's coinbase carries the miner's message, and the most
    /// bytes a message may be; `None` when no message was sent.
    pub message_included: Option<bool>,
    pub message_max_bytes: Option<u64>,
}

impl NetworkJob {
    pub fn prev_id(&self) -> &[u8] {
        &self.search.header[..32]
    }

    /// The first nonce and how many nonces this job may search.
    pub fn nonce_space(&self) -> (u64, u64) {
        (
            u64::from(self.nonce_prefix) << POOL_NONCE_BITS,
            1u64 << POOL_NONCE_BITS,
        )
    }

    pub fn is_block(&self, nonce: u64) -> bool {
        meets_target(&self.search.block_id(nonce), &self.network_target)
    }

    /// Parse a `/pool/jobs` JSON reply.
    pub fn from_pool_job(job: &Value, expected_chain_id: Option<&[u8; 32]>) -> Result<Self> {
        // The pool protocol's own version, a JSON number.
        if job["protocol"] != json!(POOL_PROTOCOL) {
            bail!(
                "mining job protocol is {}, this miner implements {POOL_PROTOCOL}",
                job["protocol"]
            );
        }
        let job_id = text(&job["job_id"], "job_id")?.to_string();
        if job_id.is_empty() || !job_id.bytes().all(|b| b.is_ascii_digit()) {
            bail!("mining job_id must be a decimal string, got {job_id:?}");
        }
        let worker_id = text(&job["worker_id"], "worker_id")?.to_string();
        let header_val = match (job.get("header_hex"), job.get("header")) {
            (Some(h1), Some(h2)) => {
                if h1 != h2 {
                    bail!("mining job header and header_hex disagree");
                }
                h1
            }
            (Some(h), None) | (None, Some(h)) => h,
            (None, None) => bail!("mining job field header_hex must be a string"),
        };
        let header = header_from(header_val)?;
        let chain_id = hex32(&job["chain_id"], "chain_id")?;
        if let Some(expected) = expected_chain_id {
            if &chain_id != expected {
                bail!("mining job chain_id changed mid-session");
            }
        }
        if let Some(body_hash) = job.get("body_hash") {
            let (computed, _, _) = crate::v2_header::hashes(&header, &chain_id)?;
            if hex32(body_hash, "body_hash")? != computed {
                bail!("mining job body_hash differs from BodyHash(chain_id, header)");
            }
        }
        let hdr_bits = header_bits(&header);
        if let Some(bits_val) = job.get("bits") {
            let bits_text = text(bits_val, "bits")?;
            let bits = u32::from_str_radix(bits_text, 16)
                .ok()
                .filter(|_| bits_text.len() == 8)
                .ok_or_else(|| eyre!("mining job bits must be 8 hex digits"))?;
            if bits != hdr_bits {
                bail!("mining job bits {bits:08x} differ from header bits");
            }
        }
        let network_target = checked_target(&job["network_target"], hdr_bits, "network_target")?;
        let share_target = target_from_rpc_hex(text(&job["share_target"], "share_target")?)?;
        if let Some(alias) = job.get("target") {
            if alias != &job["share_target"] {
                bail!("mining job target and share_target disagree");
            }
        }
        // The daemon's vardiff can tighten a share target past the network
        // target (seen on regtest). /pool/submit checks the share target first,
        // so a block that misses it is rejected: search at the share target,
        // the only nonces the pool will take.
        let nonce_prefix = job["nonce_prefix"]
            .as_u64()
            .filter(|p| *p > 0 && *p < 1 << 24)
            .ok_or_else(|| eyre!("mining job nonce_prefix must be in 1..2^24"))?
            as u32;
        let header_nonce = u64::from_le_bytes(header[NONCE_OFFSET..NONCE_OFFSET + 8].try_into()?);
        if header_nonce >> POOL_NONCE_BITS != u64::from(nonce_prefix) {
            bail!("mining job header nonce does not carry its nonce_prefix");
        }
        let height = header_height(&header);
        if job["height"].as_u64() != Some(height) {
            bail!("mining job height differs from header height {height}");
        }
        let prev_block_hash = job
            .get("prev_block_hash")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        if !prev_block_hash.is_empty() {
            let parent = id_to_display_hex(header[..32].try_into()?);
            if !prev_block_hash.eq_ignore_ascii_case(&parent) {
                bail!("mining job prev_block_hash differs from header parent");
            }
        }
        Ok(Self {
            search: SearchJob::new(header, &chain_id, share_target),
            network_target,
            height,
            job_id,
            worker_id,
            nonce_prefix,
            chain_id,
            prev_block_hash,
            message_included: job.get("message_included").and_then(Value::as_bool),
            message_max_bytes: job.get("message_max_bytes").and_then(Value::as_u64),
        })
    }
}

fn header_height(header: &[u8; HEADER_LEN]) -> u64 {
    u64::from_le_bytes(header[HEIGHT_OFFSET..HEIGHT_OFFSET + 8].try_into().unwrap())
}

fn text<'a>(value: &'a Value, name: &str) -> Result<&'a str> {
    value
        .as_str()
        .ok_or_else(|| eyre!("mining job field {name} must be a string"))
}

fn hex32(value: &Value, name: &str) -> Result<[u8; 32]> {
    let bytes = hex::decode(text(value, name)?).wrap_err_with(|| format!("{name} is not hex"))?;
    bytes
        .try_into()
        .map_err(|_| eyre!("{name} must be exactly 32 bytes"))
}

fn header_from(value: &Value) -> Result<[u8; HEADER_LEN]> {
    let bytes = hex::decode(text(value, "header")?).wrap_err("header is not hex")?;
    bytes
        .try_into()
        .map_err(|b: Vec<u8>| eyre!("Lotus header must be {HEADER_LEN} bytes, got {}", b.len()))
}

/// Parse a big-endian RPC target and require it to equal the decoded bits.
/// Reading the string as raw bytes, or the bits in the wrong order, fails here.
fn checked_target(value: &Value, bits: u32, name: &str) -> Result<[u8; 32]> {
    let target = target_from_rpc_hex(text(value, name)?)?;
    if target != decode_compact(bits)? {
        bail!("{name} does not match the header's compact bits {bits:08x}");
    }
    Ok(target)
}

/// Result of one share submission, as the pool reported it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Submission {
    pub accepted: bool,
    pub block_found: bool,
    pub reason: String,
    /// Updated worker share target returned by the pool, if present (raw little-endian bytes).
    pub share_target: Option<[u8; 32]>,
}

/// HTTP client for a Lotus node's built-in mining pool (or public relay such
/// as `https://pool.lotus.net`).
///
/// Uses two independent `reqwest::Client` instances (`submit_client` for
/// `/pool/submit` and `/pool/stats`, `jobs_client` for `/pool/jobs`) so that
/// submitting a winning block is never head-of-line blocked by a sleeping
/// long-poll connection.
#[derive(Clone)]
pub struct PoolClient {
    base_url: String,
    submit_client: reqwest::Client,
    jobs_client: reqwest::Client,
    /// Text asked for in the coinbase of a block found on our jobs; empty for none.
    message: String,
}

impl PoolClient {
    pub fn new(pool_url: &str) -> Result<Self> {
        let base_url = normalize_pool_url(pool_url)?;
        let connect_timeout = Duration::from_secs(5);
        let submit_client = reqwest::Client::builder()
            .connect_timeout(connect_timeout)
            .timeout(Duration::from_secs(SUBMIT_HTTP_TIMEOUT_SECS))
            .build()
            .wrap_err("failed to build HTTP pool submit client")?;
        let jobs_client = reqwest::Client::builder()
            .connect_timeout(connect_timeout)
            .timeout(Duration::from_secs(JOBS_HTTP_TIMEOUT_SECS))
            .build()
            .wrap_err("failed to build HTTP pool jobs client")?;
        Ok(Self {
            base_url,
            submit_client,
            jobs_client,
            message: String::new(),
        })
    }

    /// Ask for `message`, shortened to what the pool takes, in the coinbase of
    /// every block found on this client's jobs.
    pub fn with_message(mut self, message: &str) -> Self {
        self.message = shorten_message(message).to_string();
        self
    }

    pub fn has_message(&self) -> bool {
        !self.message.is_empty()
    }

    /// The `/pool/jobs` URL for a query, with the message when there is one.
    fn jobs_url(&self, query: String) -> Result<String> {
        let mut url = Url::parse(&format!("{}/pool/jobs?{query}", self.base_url))?;
        if !self.message.is_empty() {
            url.query_pairs_mut().append_pair("message", &self.message);
        }
        Ok(url.to_string())
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub async fn pool_stats(&self) -> Result<Value> {
        let url = format!("{}/pool/stats", self.base_url);
        let response = self
            .submit_client
            .get(&url)
            .header(ACCEPT, "application/json")
            .send()
            .await
            .wrap_err_with(|| format!("GET /pool/stats: cannot reach {}", self.base_url))?;
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS {
            let retry_after = parse_retry_after(response.headers());
            return Err(RateLimitedError { retry_after }.into());
        }
        let text = response.text().await?;
        if !status.is_success() {
            bail!("GET /pool/stats failed ({status}): {}", text.trim());
        }
        serde_json::from_str(&text)
            .wrap_err_with(|| format!("GET /pool/stats returned invalid JSON: {}", text.trim()))
    }

    pub async fn pool_job(
        &self,
        worker_id: &str,
        expected_chain_id: Option<&[u8; 32]>,
    ) -> Result<NetworkJob> {
        let url = self.jobs_url(format!("worker={worker_id}"))?;
        self.fetch_job(&url, worker_id, expected_chain_id, false)
            .await
    }

    /// Long-poll `GET /pool/jobs` waiting up to `timeout_ms` for a new chain tip
    /// different from `since_tip`.
    pub async fn get_job_longpoll(
        &self,
        worker_id: &str,
        since_tip: Option<&str>,
        timeout_ms: u64,
        expected_chain_id: Option<&[u8; 32]>,
    ) -> Result<NetworkJob> {
        let url = self.jobs_url(match since_tip.filter(|s| !s.is_empty()) {
            Some(tip) => {
                format!("worker={worker_id}&longpoll=1&since_tip={tip}&timeout_ms={timeout_ms}")
            }
            None => format!("worker={worker_id}&longpoll=1&timeout_ms={timeout_ms}"),
        })?;
        self.fetch_job(&url, worker_id, expected_chain_id, true)
            .await
    }

    async fn fetch_job(
        &self,
        url: &str,
        worker_id: &str,
        expected_chain_id: Option<&[u8; 32]>,
        is_longpoll: bool,
    ) -> Result<NetworkJob> {
        let response = self
            .jobs_client
            .get(url)
            .header(ACCEPT, "application/json")
            .send()
            .await
            .wrap_err_with(|| format!("GET /pool/jobs: cannot reach {}", self.base_url))?;
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS {
            let retry_after = parse_retry_after(response.headers());
            return Err(RateLimitedError { retry_after }.into());
        }
        let text = response.text().await?;
        if is_longpoll
            && matches!(
                status,
                StatusCode::GATEWAY_TIMEOUT
                    | StatusCode::BAD_REQUEST
                    | StatusCode::NOT_FOUND
                    | StatusCode::NOT_IMPLEMENTED
            )
        {
            return Err(LongPollUnsupportedError {
                status,
                body: text.trim().to_string(),
            }
            .into());
        }
        if matches!(status, StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND) {
            // A proxy answers with an HTML page; only a short plain reason is worth showing.
            let body = text.trim();
            let detail = (!body.is_empty() && body.len() <= 200 && !body.contains('<'))
                .then(|| body.to_string());
            return Err(WorkerRefusedError {
                status,
                worker: worker_id.to_string(),
                detail,
            }
            .into());
        }
        if !status.is_success() {
            bail!("GET /pool/jobs failed ({status}): {}", text.trim());
        }
        let job: Value = serde_json::from_str(&text)
            .wrap_err_with(|| format!("GET /pool/jobs returned invalid JSON: {}", text.trim()))?;
        if let Some(err) = job.get("error").filter(|v| !v.is_null()) {
            bail!("GET /pool/jobs error: {err}");
        }
        NetworkJob::from_pool_job(&job, expected_chain_id)
    }

    /// Submit `nonce` for `job` via `POST /pool/submit`.
    pub async fn submit(&self, job: &NetworkJob, nonce: u64) -> Result<Submission> {
        let url = format!("{}/pool/submit", self.base_url);
        let body = json!({
            "job_id": job.job_id,
            "worker": job.worker_id,
            "nonce": nonce.to_string(),
        });
        let response = self
            .submit_client
            .post(&url)
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "application/json")
            .body(body.to_string())
            .send()
            .await
            .wrap_err_with(|| format!("POST /pool/submit: cannot reach {}", self.base_url))?;
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS {
            let retry_after = parse_retry_after(response.headers());
            return Err(RateLimitedError { retry_after }.into());
        }
        let text = response.text().await?;
        if let Ok(reply) = serde_json::from_str::<Value>(&text) {
            if let Some(accepted) = reply.get("accepted").and_then(Value::as_bool) {
                let share_target = reply
                    .get("share_target")
                    .and_then(Value::as_str)
                    .and_then(|hex_target| target_from_rpc_hex(hex_target).ok());
                return Ok(Submission {
                    accepted,
                    block_found: reply["block_found"] == true,
                    reason: reply["reason"].as_str().unwrap_or_default().to_string(),
                    share_target,
                });
            }
        }
        if !status.is_success() {
            bail!("POST /pool/submit failed ({status}): {}", text.trim());
        }
        bail!(
            "POST /pool/submit returned unexpected response: {}",
            text.trim()
        )
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;
    use crate::v2_header::target_to_rpc_hex;

    const SIZE_OFFSET: usize = 54;

    fn header(bits: u32, prefix: u32, height: u64, size: u64) -> [u8; HEADER_LEN] {
        let mut header = [0u8; HEADER_LEN];
        header[..32].copy_from_slice(&[0xab; 32]);
        header[32..36].copy_from_slice(&bits.to_le_bytes());
        header[36..42].copy_from_slice(&1_800_000_000u64.to_le_bytes()[..6]);
        header[NONCE_OFFSET..NONCE_OFFSET + 8]
            .copy_from_slice(&(u64::from(prefix) << POOL_NONCE_BITS).to_le_bytes());
        header[50..54].copy_from_slice(&2u32.to_le_bytes());
        header[SIZE_OFFSET..SIZE_OFFSET + 8].copy_from_slice(&size.to_le_bytes());
        header[HEIGHT_OFFSET..HEIGHT_OFFSET + 8].copy_from_slice(&height.to_le_bytes());
        header
    }

    /// Shape of a `lotusd` `/pool/jobs` reply.
    fn sample_pool_job(worker_id: &str) -> Value {
        let bits = 0x207f_ffffu32;
        let header_bytes = header(bits, 1, 5, 400);
        let body_hash = crate::v2_header::hashes(&header_bytes, &[0; 32]).unwrap().0;
        let header = hex::encode(header_bytes);
        let network = target_to_rpc_hex(&decode_compact(bits).unwrap());
        let mut share = [0xff; 32];
        share[31] = 0xbf;
        let share = target_to_rpc_hex(&share);
        json!({
            "job_id": "3", "job_id_num": 3, "protocol": 1, "worker_id": worker_id,
            "height": 5, "prev_block_hash": "ab".repeat(32),
            "header_hex": header, "header": header,
            "body_hash": hex::encode(body_hash), "chain_id": "00".repeat(32),
            "bits": "207fffff", "time": 1_800_000_000u64,
            "nonce_prefix": 1, "nonce_prefix_hex": "000001",
            "share_target": share, "network_target": network, "target": share,
            "coinbase_tx_hex": "00", "coinbase_outputs": [],
            "operator_fee_bps": 0, "operator_address": "",
            "operator_commission_sats": 0, "worker_reward_sats": 0,
        })
    }

    #[derive(Debug, Clone)]
    struct RecordedRequest {
        method: String,
        target: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    type MockResponse = (u16, Vec<(&'static str, &'static str)>, String);

    async fn spawn_mock_pool(
        responses: Vec<MockResponse>,
    ) -> (String, Arc<Mutex<Vec<RecordedRequest>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let rec_clone = Arc::clone(&recorded);
        tokio::spawn(async move {
            for (status, extra_headers, body) in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                let mut header_end = None;
                let mut content_length = 0usize;
                loop {
                    let n = stream.read(&mut chunk).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let head = String::from_utf8_lossy(&buf[..pos]);
                            for line in head.lines().skip(1) {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.eq_ignore_ascii_case("content-length") {
                                        content_length = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if buf.len() >= end + content_length {
                            break;
                        }
                    }
                }
                let end = header_end.unwrap_or(buf.len());
                let head_str = String::from_utf8_lossy(&buf[..end]).to_string();
                let req_body = String::from_utf8_lossy(&buf[end..]).to_string();
                let mut lines = head_str.lines();
                let first = lines.next().unwrap_or_default();
                let mut parts = first.split_whitespace();
                let method = parts.next().unwrap_or_default().to_string();
                let target = parts.next().unwrap_or_default().to_string();
                let headers = lines
                    .filter_map(|l| l.split_once(':'))
                    .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
                    .collect();
                rec_clone.lock().unwrap().push(RecordedRequest {
                    method,
                    target,
                    headers,
                    body: req_body,
                });

                let reason = match status {
                    200 => "OK",
                    429 => "Too Many Requests",
                    400 => "Bad Request",
                    404 => "Not Found",
                    501 => "Not Implemented",
                    504 => "Gateway Timeout",
                    _ => "Error",
                };
                let mut resp = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                    body.len()
                );
                for (k, v) in extra_headers {
                    resp.push_str(&format!("{k}: {v}\r\n"));
                }
                resp.push_str("\r\n");
                resp.push_str(&body);
                stream.write_all(resp.as_bytes()).await.unwrap();
            }
        });
        (format!("http://{addr}"), recorded)
    }

    #[test]
    fn normalizes_pool_urls_for_dns_and_ip() {
        assert_eq!(
            normalize_pool_url("https://pool.lotus.net").unwrap(),
            "https://pool.lotus.net"
        );
        assert_eq!(
            normalize_pool_url("https://pool.lotus.net/").unwrap(),
            "https://pool.lotus.net"
        );
        assert_eq!(
            normalize_pool_url("http://127.0.0.1:11604/").unwrap(),
            "http://127.0.0.1:11604"
        );
        assert_eq!(
            normalize_pool_url("pool.lotus.net").unwrap(),
            "https://pool.lotus.net"
        );
        assert_eq!(
            normalize_pool_url("my-node.example.com").unwrap(),
            "https://my-node.example.com"
        );
        assert_eq!(
            normalize_pool_url("my-node.example.com:443").unwrap(),
            "https://my-node.example.com"
        );
        assert_eq!(
            normalize_pool_url("my-node.example.com:11604").unwrap(),
            "http://my-node.example.com:11604"
        );
        assert_eq!(
            normalize_pool_url("192.168.1.50").unwrap(),
            "http://192.168.1.50"
        );
        assert_eq!(
            normalize_pool_url("192.168.1.50:11604").unwrap(),
            "http://192.168.1.50:11604"
        );
        assert_eq!(normalize_pool_url("localhost").unwrap(), "http://localhost");
        assert_eq!(
            normalize_pool_url("localhost:11604").unwrap(),
            "http://localhost:11604"
        );
        assert_eq!(
            normalize_pool_url("[::1]:11604").unwrap(),
            "http://[::1]:11604"
        );
        assert_eq!(normalize_pool_url("[::1]").unwrap(), "http://[::1]");
        assert_eq!(normalize_pool_url("::1").unwrap(), "http://[::1]");

        assert!(normalize_pool_url("").is_err());
        assert!(normalize_pool_url("   ").is_err());
        assert!(normalize_pool_url("ftp://pool.lotus.net").is_err());
        assert!(normalize_pool_url("192.168.1.50:notaport").is_err());
    }

    #[test]
    fn formats_worker_ids() {
        use lotus_core::address::Address;
        let addr = Address::from_keyhash(Network::Testnet, [7; 32]).encode();
        let other = Address::from_branch_root(Network::Testnet, [9; 32]).encode();
        let testnet = crate::settings::TESTNET_POOL_URL;
        assert_eq!(
            format_worker_id(&addr, None, None).unwrap(),
            format!("{addr}.miner")
        );
        assert_eq!(
            format_worker_id(&addr.to_ascii_uppercase(), Some("Rig_01-a"), None).unwrap(),
            format!("{addr}.Rig_01-a")
        );
        assert_eq!(
            format_worker_id(&format!("{addr}.rig2"), None, None).unwrap(),
            format!("{addr}.rig2")
        );
        assert_eq!(
            resolve_worker_id(&addr, "", testnet).unwrap(),
            format!("{addr}.miner")
        );
        assert_eq!(
            resolve_worker_id(&addr, "rig1", testnet).unwrap(),
            format!("{addr}.rig1")
        );
        for mine_to in [addr.as_str(), ""] {
            assert_eq!(
                resolve_worker_id(mine_to, &format!("{other}.rig2"), testnet).unwrap(),
                format!("{other}.rig2")
            );
        }

        assert!(format_worker_id("", None, None).is_err());
        assert!(format_worker_id(&format!("{addr}."), None, None).is_err());
        assert!(format_worker_id(&addr, Some("bad label"), None).is_err());
        assert!(format_worker_id(&addr, Some(&"a".repeat(33)), None).is_err());
        assert!(format_worker_id(&format!("{addr}?foo=1"), None, None).is_err());
        assert!(format_worker_id(&format!("{addr}.rig1"), Some("rig2"), None).is_err());
    }

    #[test]
    fn refuses_unpayable_addresses_before_any_request() {
        use lotus_core::address::Address;
        let mainnet = crate::settings::MAINNET_POOL_URL;
        let testnet = crate::settings::TESTNET_POOL_URL;
        let private = "http://127.0.0.1:11604";
        let main_addr = Address::from_keyhash(Network::Mainnet, [7; 32]).encode();
        let test_addr = Address::from_keyhash(Network::Testnet, [7; 32]).encode();
        let code = "xpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2ucndwj2vw3";

        let refusal = |address: &str, label: &str, pool: &str| {
            resolve_worker_id(address, label, pool)
                .unwrap_err()
                .to_string()
        };
        // The payment code is refused whichever field carries it and whichever pool is set.
        for pool in [mainnet, testnet, private] {
            for (address, label) in [(code, ""), (code, "rig1"), ("", &*format!("{code}.rig1"))] {
                assert!(
                    refusal(address, label, pool)
                        .starts_with("This is a payment code, not a payout address."),
                    "{} {}",
                    pool,
                    label
                );
            }
        }
        assert_eq!(
            refusal(&test_addr, "", mainnet),
            "This is a testnet address; mainnet payout addresses start with xpi1p."
        );
        assert_eq!(
            refusal(&main_addr, "rig1", testnet),
            "This is a mainnet address; testnet payout addresses start with txpi1p."
        );
        assert!(refusal("xpi1pqqqq", "", mainnet)
            .starts_with("This is not a Lotus payout address (bad length)."));
        // A private pool's network is not known, so either network's address passes.
        for address in [&main_addr, &test_addr] {
            assert!(resolve_worker_id(address, "", private).is_ok());
        }
        assert!(resolve_worker_id(&main_addr, "", mainnet).is_ok());
    }

    #[test]
    fn pool_parent_matches_header_in_display_order() {
        let mut job = sample_pool_job("txpi1pqqqq.rig1");
        let mut header = hex::decode(job["header_hex"].as_str().unwrap()).unwrap();
        for (i, byte) in header[..32].iter_mut().enumerate() {
            *byte = i as u8;
        }
        job["header_hex"] = json!(hex::encode(&header));
        job["header"] = job["header_hex"].clone();
        job["prev_block_hash"] = json!(hex::encode(&header[..32]));
        assert!(NetworkJob::from_pool_job(&job, None).is_err());
        job["prev_block_hash"] =
            json!("1F1E1D1C1B1A191817161514131211100F0E0D0C0B0A09080706050403020100");
        NetworkJob::from_pool_job(&job, None).unwrap();
    }

    #[test]
    fn job_requests_carry_the_message_only_when_there_is_one() {
        let plain = PoolClient::new("http://127.0.0.1:11604").unwrap();
        assert_eq!(
            plain
                .jobs_url("worker=txpi1pqqqq.rig1".to_string())
                .unwrap(),
            "http://127.0.0.1:11604/pool/jobs?worker=txpi1pqqqq.rig1"
        );
        let with = plain.with_message("Let there be light & café 🌱");
        assert_eq!(
            with.jobs_url("worker=txpi1pqqqq.rig1&longpoll=1".to_string())
                .unwrap(),
            "http://127.0.0.1:11604/pool/jobs?worker=txpi1pqqqq.rig1&longpoll=1\
             &message=Let+there+be+light+%26+caf%C3%A9+%F0%9F%8C%B1"
        );
    }

    #[test]
    fn reads_whether_the_message_fit() {
        let mut job = sample_pool_job("txpi1pqqqq.rig1");
        let parsed = NetworkJob::from_pool_job(&job, None).unwrap();
        assert_eq!(
            (parsed.message_included, parsed.message_max_bytes),
            (None, None)
        );
        job["message_included"] = json!(false);
        job["message_max_bytes"] = json!(1024);
        let parsed = NetworkJob::from_pool_job(&job, None).unwrap();
        assert_eq!(
            (parsed.message_included, parsed.message_max_bytes),
            (Some(false), Some(1024))
        );
    }

    #[test]
    fn a_long_message_is_shortened_between_characters() {
        let x = "x".repeat(MAX_MESSAGE_BYTES);
        let trees = "🌱".repeat(256);
        // Up to 1,024 bytes of UTF-8 a message is sent as it is.
        for message in ["", "Let there be light.", &x, &trees] {
            assert_eq!(shorten_message(message), message);
            assert_eq!(shortened_warning(message), None);
        }
        assert_eq!(shorten_message(&format!("{x}y")), x);
        assert_eq!(shorten_message(&format!("{trees}🌱")), trees);
        // A character that would cross the limit is left out whole.
        for (fill, end) in [(1021, "🌱"), (1022, "🌱"), (1023, "🌱"), (1023, "é")] {
            let kept = "x".repeat(fill);
            let message = format!("{kept}{end}");
            assert_eq!(shorten_message(&message), kept);
            assert_eq!(
                shortened_warning(&message).unwrap(),
                format!(
                    "Your message was shortened to {fill} bytes: you entered {} and the limit is \
                     1024",
                    message.len()
                )
            );
        }
        // What is sent is the shortened message.
        let client = PoolClient::new("http://127.0.0.1:11604").unwrap();
        assert_eq!(
            client
                .with_message(&format!("{x}y"))
                .jobs_url("worker=a".to_string())
                .unwrap(),
            format!("http://127.0.0.1:11604/pool/jobs?worker=a&message={x}")
        );
    }

    #[test]
    fn parses_daemon_pool_job() {
        let job = NetworkJob::from_pool_job(&sample_pool_job("txpi1pqqqq.rig1"), None).unwrap();
        assert_eq!(job.height, 5);
        assert_eq!(job.search.target[31], 0xbf);
        assert_eq!(job.network_target, decode_compact(0x207f_ffff).unwrap());
        assert_eq!(job.nonce_space(), (1 << 40, 1 << 40));
        assert_eq!(job.job_id, "3");
        assert_eq!(job.nonce_prefix, 1);
        assert_eq!(job.prev_block_hash, "ab".repeat(32));

        // Older servers omitting `prev_block_hash` still parse with empty string.
        let mut without_prev = sample_pool_job("txpi1pqqqq.rig1");
        without_prev
            .as_object_mut()
            .unwrap()
            .remove("prev_block_hash");
        let parsed_without_prev = NetworkJob::from_pool_job(&without_prev, Some(&[0; 32])).unwrap();
        assert!(parsed_without_prev.prev_block_hash.is_empty());

        // Header-only (`header_hex` without `header` alias) is also accepted.
        let mut header_hex_only = sample_pool_job("txpi1pqqqq.rig1");
        header_hex_only.as_object_mut().unwrap().remove("header");
        assert!(NetworkJob::from_pool_job(&header_hex_only, Some(&[0; 32])).is_ok());

        // Vardiff past the network target: mine at the share target.
        let mut hard = sample_pool_job("txpi1pqqqq.rig1");
        let mut target = [0u8; 32];
        target[30] = 1;
        hard["share_target"] = json!(target_to_rpc_hex(&target));
        hard["target"] = hard["share_target"].clone();
        let job = NetworkJob::from_pool_job(&hard, Some(&[0; 32])).unwrap();
        assert_eq!(job.search.target, target);
    }

    #[test]
    fn rejects_targets_in_raw_byte_order() {
        let mut job = sample_pool_job("txpi1pqqqq.rig1");
        let mut raw = hex::decode(job["network_target"].as_str().unwrap()).unwrap();
        raw.reverse();
        job["network_target"] = json!(hex::encode(raw));
        let err = NetworkJob::from_pool_job(&job, None).unwrap_err();
        assert!(err.to_string().contains("compact bits"), "{}", err);
    }

    #[test]
    fn rejects_inconsistent_pool_jobs() {
        let cases: Vec<(&str, Value)> = vec![
            ("protocol", json!("v1")),
            ("protocol", json!("v2")),
            ("protocol", json!(2)),
            ("job_id", json!("0x3")),
            ("header", json!("00".repeat(160))),
            ("chain_id", json!("11".repeat(32))),
            ("bits", json!("1d00ffff")),
            ("nonce_prefix", json!(2)),
            ("nonce_prefix", json!(1 << 24)),
            ("height", json!(6)),
            ("target", json!("ff".repeat(32))),
            ("body_hash", json!("00".repeat(32))),
        ];
        for (field, value) in cases {
            let mut job = sample_pool_job("txpi1pqqqq.rig1");
            job[field] = value;
            assert!(
                NetworkJob::from_pool_job(&job, Some(&[0; 32])).is_err(),
                "accepted bad {}",
                field
            );
        }
        let mut job = sample_pool_job("txpi1pqqqq.rig1");
        job.as_object_mut().unwrap().remove("share_target");
        assert!(NetworkJob::from_pool_job(&job, None).is_err());
    }

    #[tokio::test]
    async fn http_pool_jobs_and_submit_roundtrip() {
        let worker = "txpi1pqqqq.rig1";
        let job_json = sample_pool_job(worker);
        let submit_reply = json!({
            "accepted": true,
            "block_found": true,
            "reason": "accepted",
        });
        let (base_url, recorded) = spawn_mock_pool(vec![
            (200, vec![], job_json.to_string()),
            (200, vec![], submit_reply.to_string()),
        ])
        .await;

        let client = PoolClient::new(&base_url).unwrap();
        let job = client.pool_job(worker, None).await.unwrap();
        assert_eq!(job.job_id, "3");
        assert_eq!(job.worker_id, worker);

        let nonce = (1u64 << 40) + 42;
        let submission = client.submit(&job, nonce).await.unwrap();
        assert!(submission.accepted);
        assert!(submission.block_found);
        assert_eq!(submission.reason, "accepted");

        let reqs = recorded.lock().unwrap();
        assert_eq!(reqs.len(), 2);

        // GET /pool/jobs?worker=<worker> with no Origin header.
        assert_eq!(reqs[0].method, "GET");
        assert_eq!(reqs[0].target, format!("/pool/jobs?worker={worker}"));
        assert!(!reqs[0].headers.iter().any(|(k, _)| k == "origin"));

        // POST /pool/submit with JSON body {"job_id","worker","nonce"} and no Origin header.
        assert_eq!(reqs[1].method, "POST");
        assert_eq!(reqs[1].target, "/pool/submit");
        assert!(!reqs[1].headers.iter().any(|(k, _)| k == "origin"));
        assert!(reqs[1]
            .headers
            .iter()
            .any(|(k, v)| k == "content-type" && v.starts_with("application/json")));
        let sent_body: Value = serde_json::from_str(&reqs[1].body).unwrap();
        assert_eq!(
            sent_body,
            json!({
                "job_id": "3",
                "worker": worker,
                "nonce": nonce.to_string(),
            })
        );
        // Never calls JSON-RPC getrawunsolvedblock.
        assert!(!reqs
            .iter()
            .any(|r| r.body.contains("getrawunsolvedblock") || r.target == "/"));
    }

    #[tokio::test]
    async fn http_429_parses_retry_after() {
        let (base_url, _) = spawn_mock_pool(vec![
            (429, vec![("Retry-After", "7")], "rate limited".to_string()),
            (429, vec![], "rate limited".to_string()),
        ])
        .await;

        let client = PoolClient::new(&base_url).unwrap();
        let err1 = client.pool_job("txpi1pqqqq.miner", None).await.unwrap_err();
        let rl1 = err1.downcast_ref::<RateLimitedError>().unwrap();
        assert_eq!(rl1.retry_after, Duration::from_secs(7));

        let err2 = client.pool_job("txpi1pqqqq.miner", None).await.unwrap_err();
        let rl2 = err2.downcast_ref::<RateLimitedError>().unwrap();
        assert_eq!(
            rl2.retry_after,
            Duration::from_secs(DEFAULT_RETRY_AFTER_SECS)
        );
    }

    #[tokio::test]
    async fn get_job_longpoll_sends_query_params_and_detects_unsupported_status() {
        let worker = "txpi1pqqqq.rig1";
        let tip = "ab".repeat(32);
        let job_json = sample_pool_job(worker);
        let (base_url, recorded) = spawn_mock_pool(vec![
            (200, vec![], job_json.to_string()),
            (504, vec![], "gateway timeout".to_string()),
            (400, vec![], "bad request".to_string()),
            (404, vec![], "not found".to_string()),
            (501, vec![], "not implemented".to_string()),
        ])
        .await;

        let client = PoolClient::new(&base_url).unwrap();
        let job = client
            .get_job_longpoll(worker, Some(&tip), 25_000, None)
            .await
            .unwrap();
        assert_eq!(job.prev_block_hash, tip);

        for expected_status in [
            StatusCode::GATEWAY_TIMEOUT,
            StatusCode::BAD_REQUEST,
            StatusCode::NOT_FOUND,
            StatusCode::NOT_IMPLEMENTED,
        ] {
            let err = client
                .get_job_longpoll(worker, None, 25_000, None)
                .await
                .unwrap_err();
            let lp_err = err
                .downcast_ref::<LongPollUnsupportedError>()
                .expect("expected LongPollUnsupportedError");
            assert_eq!(lp_err.status, expected_status);
        }

        let reqs = recorded.lock().unwrap();
        assert_eq!(reqs.len(), 5);
        assert_eq!(
            reqs[0].target,
            format!("/pool/jobs?worker={worker}&longpoll=1&since_tip={tip}&timeout_ms=25000")
        );
        assert_eq!(
            reqs[1].target,
            format!("/pool/jobs?worker={worker}&longpoll=1&timeout_ms=25000")
        );
    }

    #[tokio::test]
    async fn submit_succeeds_concurrently_while_longpoll_is_sleeping() {
        use std::time::Instant;
        use tokio::sync::Notify;

        let worker = "txpi1pqqqq.rig1";
        let tip = "ab".repeat(32);
        let job_json = sample_pool_job(worker).to_string();
        let job = NetworkJob::from_pool_job(&sample_pool_job(worker), None).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let longpoll_entered = Arc::new(Notify::new());
        let release_longpoll = Arc::new(Notify::new());
        let lp_entered_srv = Arc::clone(&longpoll_entered);
        let lp_release_srv = Arc::clone(&release_longpoll);
        let job_body_srv = job_json.clone();

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let lp_entered = Arc::clone(&lp_entered_srv);
                let lp_release = Arc::clone(&lp_release_srv);
                let job_body = job_body_srv.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let mut header_end = None;
                    let mut content_length = 0usize;
                    loop {
                        let n = stream.read(&mut chunk).await.unwrap();
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if header_end.is_none() {
                            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                header_end = Some(pos + 4);
                                let head = String::from_utf8_lossy(&buf[..pos]);
                                for line in head.lines().skip(1) {
                                    if let Some((k, v)) = line.split_once(':') {
                                        if k.eq_ignore_ascii_case("content-length") {
                                            content_length = v.trim().parse().unwrap_or(0);
                                        }
                                    }
                                }
                            }
                        }
                        if let Some(end) = header_end {
                            if buf.len() >= end + content_length {
                                break;
                            }
                        }
                    }
                    let head = String::from_utf8_lossy(&buf[..header_end.unwrap_or(buf.len())]);
                    let first = head.lines().next().unwrap_or_default();
                    let target = first.split_whitespace().nth(1).unwrap_or_default();
                    let body = if target.contains("longpoll=1") {
                        lp_entered.notify_one();
                        lp_release.notified().await;
                        job_body
                    } else {
                        json!({"accepted": true, "block_found": true, "reason": "accepted"})
                            .to_string()
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    stream.write_all(resp.as_bytes()).await.unwrap();
                });
            }
        });

        let client = PoolClient::new(&format!("http://{addr}")).unwrap();
        let lp_client = client.clone();
        let lp_task = tokio::spawn(async move {
            lp_client
                .get_job_longpoll(worker, Some(&tip), 25_000, None)
                .await
        });

        // Wait until the long-poll request is actively sleeping on the server.
        longpoll_entered.notified().await;

        // Submit a winning block concurrently while the long-poll is sleeping.
        let started = Instant::now();
        let submission = client.submit(&job, (1u64 << 40) + 7).await.unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "submit must not be blocked by sleeping long-poll"
        );
        assert!(submission.accepted);
        assert!(submission.block_found);

        // Now release the sleeping long-poll and ensure it completes cleanly.
        release_longpoll.notify_one();
        let lp_job = lp_task.await.unwrap().unwrap();
        assert_eq!(lp_job.job_id, "3");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn submit_parses_optional_share_target() {
        let worker = "txpi1pqqqq.rig1";
        let job = NetworkJob::from_pool_job(&sample_pool_job(worker), None).unwrap();
        let mut tighter = [0xff; 32];
        tighter[31] = 0x3f;
        let tighter_hex = target_to_rpc_hex(&tighter);
        let (base_url, _recorded) = spawn_mock_pool(vec![
            (
                200,
                vec![],
                json!({
                    "accepted": true,
                    "block_found": false,
                    "reason": "accepted",
                    "share_target": tighter_hex,
                })
                .to_string(),
            ),
            (
                200,
                vec![],
                json!({
                    "accepted": true,
                    "block_found": false,
                    "reason": "accepted",
                })
                .to_string(),
            ),
        ])
        .await;

        let client = PoolClient::new(&base_url).unwrap();
        let with_target = client.submit(&job, (1u64 << 40) + 1).await.unwrap();
        assert_eq!(with_target.share_target, Some(tighter));

        let without_target = client.submit(&job, (1u64 << 40) + 2).await.unwrap();
        assert_eq!(without_target.share_target, None);
    }

    #[tokio::test]
    async fn job_refusal_is_reported_without_the_html_page() {
        let worker = "xpi1zcode.miner";
        let html = "<html><head><title>404 Not Found</title></head><body><center><h1>404 Not Found</h1></center></body></html>";
        let (base, _reqs) = spawn_mock_pool(vec![
            (404, vec![], html.to_string()),
            (
                400,
                vec![],
                "Worker payout requires a valid native address for this network".to_string(),
            ),
            (500, vec![], "boom".to_string()),
        ])
        .await;
        let client = PoolClient::new(&base).unwrap();

        let err = client.pool_job(worker, None).await.unwrap_err();
        let refused = err.downcast_ref::<WorkerRefusedError>().unwrap();
        assert_eq!(refused.status, StatusCode::NOT_FOUND);
        assert_eq!(
            err.to_string(),
            "the pool refused the worker name \"xpi1zcode.miner\" (HTTP 404 Not Found). Check the payout address and worker label"
        );

        let err = client.pool_job(worker, None).await.unwrap_err();
        assert_eq!(
            err.to_string(),
            "the pool refused the worker name \"xpi1zcode.miner\" (HTTP 400 Bad Request). Check the payout address and worker label; the pool said: Worker payout requires a valid native address for this network"
        );

        // Other failures are not a refusal of the worker.
        let err = client.pool_job(worker, None).await.unwrap_err();
        assert!(err.downcast_ref::<WorkerRefusedError>().is_none());
    }
}
