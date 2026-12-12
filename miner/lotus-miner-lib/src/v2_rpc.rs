//! Daemon jobs for Lotus V2 mining over JSON-RPC.
//!
//! Two daemon paths are supported:
//!
//! - **pool**: `getminingjob(worker_id)` / `submitminingshare(job_id,
//!   worker_id, nonce)`, the node's built-in PPLNS pool. The node builds the
//!   coinbase and full header; the miner only varies the low 40 nonce bits
//!   under its assigned 24-bit `nonce_prefix`.
//! - **solo**: `getrawunsolvedblock(address)` / `submitblock(blockhex)`, the
//!   path `getchainconfig.mining.pow` names as `template_rpc`/`submit_rpc`.
//!   The search target is the real-time target `rtt.nexttarget` when the
//!   node reports one, since enforcing nodes park a block above it.
//!
//! Byte order follows P04 and the daemon's descriptor. Header, ChainID and
//! BodyHash hex are raw bytes. Target strings are big-endian integers
//! (`targetbyteorder: "big"`); they are reversed into the raw little-endian
//! bytes that BlockID is compared against, and every target is checked
//! against the header's compact bits before any work starts. The nonce is
//! written little endian at header offset 42 and submitted as a `0x` hex
//! integer.

use std::convert::TryInto;

use eyre::{bail, eyre, Result, WrapErr};
use serde_json::{json, Value};

use crate::v2_header::{
    decode_compact, header_bits, meets_target, target_from_rpc_hex, HEADER_LEN, NONCE_OFFSET,
};
use crate::v2_search::SearchJob;

/// Low nonce bits a pool worker may vary under its 24-bit prefix.
pub const POOL_NONCE_BITS: u32 = 40;
/// The `protocol` number of a `getminingjob` reply this miner implements.
pub const POOL_PROTOCOL: u64 = 1;
const SIZE_OFFSET: usize = 54;
const HEIGHT_OFFSET: usize = 62;

/// What `getchainconfig.mining.pow` must say for this miner to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChainProfile {
    pub network: String,
    pub chain_id: [u8; 32],
}

impl ChainProfile {
    pub fn from_chain_config(config: &Value) -> Result<Self> {
        if config["version"] != 1 {
            bail!("unsupported getchainconfig version {}", config["version"]);
        }
        let pow = &config["mining"]["pow"];
        let expect = [
            ("version", json!(1)),
            ("algorithm", json!("lotus-blockid")),
            ("headerbytes", json!(HEADER_LEN)),
            ("nonceoffset", json!(NONCE_OFFSET)),
            ("noncebytes", json!(8)),
            ("noncebyteorder", json!("little")),
            ("hashbyteorder", json!("little")),
            ("targetbyteorder", json!("big")),
        ];
        for (key, value) in expect {
            if pow[key] != value {
                bail!(
                    "daemon mining descriptor {key} is {}, this miner implements {value}",
                    pow[key]
                );
            }
        }
        let chain_id = hex32(&pow["chainid"], "chainid")?;
        if config["chain"]["chainid"] != pow["chainid"] {
            bail!("getchainconfig chain.chainid and mining.pow.chainid disagree");
        }
        Ok(Self {
            network: config["chain"]["network"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
            chain_id,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JobSource {
    Pool {
        job_id: String,
        worker_id: String,
        nonce_prefix: u32,
    },
    /// The rest of the serialized block after the 134-byte header.
    Solo { body: Vec<u8> },
}

/// A validated daemon job. `search.target` is the share target for pool jobs
/// (which may be harder than the network target) and the network target for
/// solo jobs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkJob {
    pub search: SearchJob,
    pub network_target: [u8; 32],
    pub height: u64,
    pub source: JobSource,
}

impl NetworkJob {
    pub fn prev_id(&self) -> &[u8] {
        &self.search.header[..32]
    }

    /// The first nonce and how many nonces this job may search.
    pub fn nonce_space(&self) -> (u64, u64) {
        match &self.source {
            JobSource::Pool { nonce_prefix, .. } => (
                u64::from(*nonce_prefix) << POOL_NONCE_BITS,
                1u64 << POOL_NONCE_BITS,
            ),
            JobSource::Solo { .. } => (0, u64::MAX),
        }
    }

    pub fn is_block(&self, nonce: u64) -> bool {
        meets_target(&self.search.block_id(nonce), &self.network_target)
    }

    /// Parse a `getminingjob` result.
    pub fn from_pool_job(job: &Value, profile: &ChainProfile) -> Result<Self> {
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
        let header = header_from(&job["header"])?;
        if let Some(alias) = job.get("header_hex") {
            if alias != &job["header"] {
                bail!("mining job header and header_hex disagree");
            }
        }
        let chain_id = hex32(&job["chain_id"], "chain_id")?;
        if chain_id != profile.chain_id {
            bail!("mining job chain_id differs from getchainconfig");
        }
        if let Some(body_hash) = job.get("body_hash") {
            let (computed, _, _) = crate::v2_header::hashes(&header, &chain_id)?;
            if hex32(body_hash, "body_hash")? != computed {
                bail!("mining job body_hash differs from BodyHash(chain_id, header)");
            }
        }
        let bits_text = text(&job["bits"], "bits")?;
        let bits = u32::from_str_radix(bits_text, 16)
            .ok()
            .filter(|_| bits_text.len() == 8)
            .ok_or_else(|| eyre!("mining job bits must be 8 hex digits"))?;
        if bits != header_bits(&header) {
            bail!("mining job bits {bits:08x} differ from header bits");
        }
        let network_target = checked_target(&job["network_target"], bits, "network_target")?;
        let share_target = target_from_rpc_hex(text(&job["share_target"], "share_target")?)?;
        if let Some(alias) = job.get("target") {
            if alias != &job["share_target"] {
                bail!("mining job target and share_target disagree");
            }
        }
        // The daemon's vardiff can tighten a share target past the network
        // target (seen on regtest). submitminingshare checks the share target
        // first, so a block that misses it is rejected: search at the share
        // target, the only nonces the daemon will take.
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
        Ok(Self {
            search: SearchJob {
                header,
                chain_id,
                target: share_target,
            },
            network_target,
            height,
            source: JobSource::Pool {
                job_id,
                worker_id,
                nonce_prefix,
            },
        })
    }

    /// Parse a `getrawunsolvedblock` result.
    pub fn from_unsolved_block(block: &Value, profile: &ChainProfile) -> Result<Self> {
        let bytes =
            hex::decode(text(&block["blockhex"], "blockhex")?).wrap_err("blockhex is not hex")?;
        if bytes.len() <= HEADER_LEN {
            bail!(
                "unsolved block is {} bytes, shorter than a V2 header",
                bytes.len()
            );
        }
        let header: [u8; HEADER_LEN] = bytes[..HEADER_LEN].try_into()?;
        let size = u64::from_le_bytes(header[SIZE_OFFSET..SIZE_OFFSET + 8].try_into()?);
        if size != bytes.len() as u64 {
            bail!(
                "unsolved block is {} bytes but its header says {size}; not a V2 block",
                bytes.len()
            );
        }
        let target = checked_target(&block["target"], header_bits(&header), "target")?;
        let search_target = match block.get("rtt") {
            None => target,
            Some(rtt) => real_time_target(rtt, &target)?,
        };
        Ok(Self {
            search: SearchJob {
                header,
                chain_id: profile.chain_id,
                target: search_target,
            },
            network_target: target,
            height: header_height(&header),
            source: JobSource::Solo {
                body: bytes[HEADER_LEN..].to_vec(),
            },
        })
    }

    /// The complete block for `submitblock` with `nonce` filled in.
    pub fn block_hex(&self, nonce: u64) -> Result<String> {
        match &self.source {
            JobSource::Solo { body } => {
                let mut block = self.search.with_nonce(nonce).to_vec();
                block.extend_from_slice(body);
                Ok(hex::encode(block))
            }
            JobSource::Pool { .. } => bail!("pool jobs are submitted as shares"),
        }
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
        .map_err(|b: Vec<u8>| eyre!("V2 header must be {HEADER_LEN} bytes, got {}", b.len()))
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

/// The target of `rtt.nexttarget`, 8 hex digits of compact bits. Once
/// Avalanche has finalized a block, nodes park a block whose hash is above it
/// when its header arrives (`policy-bad-rtt`); a block that meets only the
/// network target is valid but lost. The node never reports one easier than
/// the block's own target. It rises with time, so the job is refetched every
/// poll interval to pick up the latest value.
fn real_time_target(rtt: &Value, network_target: &[u8; 32]) -> Result<[u8; 32]> {
    let text = text(&rtt["nexttarget"], "rtt.nexttarget")?;
    let bits = u32::from_str_radix(text, 16)
        .ok()
        .filter(|_| text.len() == 8)
        .ok_or_else(|| eyre!("rtt.nexttarget must be 8 hex digits"))?;
    let target = decode_compact(bits)?;
    if !meets_target(&target, network_target) {
        bail!("rtt.nexttarget {bits:08x} is easier than the block's target");
    }
    Ok(target)
}

/// Result of one submission, as the daemon reported it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Submission {
    pub accepted: bool,
    pub block_found: bool,
    pub reason: String,
}

pub struct RpcClient {
    url: String,
    user: String,
    password: String,
    client: reqwest::Client,
}

impl RpcClient {
    pub fn new(url: &str, user: &str, password: &str) -> Self {
        Self {
            url: url.to_string(),
            user: user.to_string(),
            password: password.to_string(),
            client: reqwest::Client::new(),
        }
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let body =
            json!({"jsonrpc": "1.0", "id": "lotus-miner", "method": method, "params": params});
        let response = self
            .client
            .post(&self.url)
            .basic_auth(&self.user, Some(&self.password))
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .wrap_err_with(|| format!("{method}: cannot reach {}", self.url))?;
        let status = response.status();
        let text = response.text().await?;
        let reply: Value = serde_json::from_str(&text)
            .map_err(|_| eyre!("{method} failed ({status}): {}", text.trim()))?;
        if !reply["error"].is_null() {
            bail!("{method} RPC error: {}", reply["error"]);
        }
        Ok(reply["result"].clone())
    }

    pub async fn chain_profile(&self) -> Result<ChainProfile> {
        ChainProfile::from_chain_config(&self.call("getchainconfig", json!([])).await?)
    }

    pub async fn pool_job(&self, worker_id: &str, profile: &ChainProfile) -> Result<NetworkJob> {
        let job = self.call("getminingjob", json!([worker_id])).await?;
        NetworkJob::from_pool_job(&job, profile)
    }

    pub async fn solo_job(&self, address: &str, profile: &ChainProfile) -> Result<NetworkJob> {
        let block = self.call("getrawunsolvedblock", json!([address])).await?;
        NetworkJob::from_unsolved_block(&block, profile)
    }

    /// Submit `nonce` for `job`, as a share or as a full block.
    pub async fn submit(&self, job: &NetworkJob, nonce: u64) -> Result<Submission> {
        match &job.source {
            JobSource::Pool {
                job_id, worker_id, ..
            } => {
                let reply = self
                    .call(
                        "submitminingshare",
                        json!([job_id, worker_id, format!("0x{nonce:016x}")]),
                    )
                    .await?;
                Ok(Submission {
                    accepted: reply["accepted"] == true,
                    block_found: reply["block_found"] == true,
                    reason: reply["reason"].as_str().unwrap_or_default().to_string(),
                })
            }
            JobSource::Solo { .. } => {
                let reply = self
                    .call("submitblock", json!([job.block_hex(nonce)?]))
                    .await?;
                let accepted = reply.is_null();
                Ok(Submission {
                    accepted,
                    block_found: accepted,
                    reason: reply.as_str().unwrap_or("accepted").to_string(),
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2_header::target_to_rpc_hex;

    fn profile() -> ChainProfile {
        ChainProfile {
            network: "regtest".to_string(),
            chain_id: [0; 32],
        }
    }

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

    /// Shape of the reset node's `getminingjob` reply on regtest.
    fn pool_job() -> Value {
        let bits = 0x207f_ffffu32;
        let header_bytes = header(bits, 1, 5, 400);
        let body_hash = crate::v2_header::hashes(&header_bytes, &[0; 32]).unwrap().0;
        let header = hex::encode(header_bytes);
        let network = target_to_rpc_hex(&decode_compact(bits).unwrap());
        let mut share = [0xff; 32];
        share[31] = 0xbf;
        let share = target_to_rpc_hex(&share);
        json!({
            "job_id": "3", "job_id_num": 3, "protocol": 1, "worker_id": "rig1",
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

    #[test]
    fn parses_daemon_pool_job() {
        let job = NetworkJob::from_pool_job(&pool_job(), &profile()).unwrap();
        assert_eq!(job.height, 5);
        assert_eq!(job.search.target[31], 0xbf);
        assert_eq!(job.network_target, decode_compact(0x207f_ffff).unwrap());
        assert_eq!(job.nonce_space(), (1 << 40, 1 << 40));
        assert!(
            matches!(&job.source, JobSource::Pool { job_id, nonce_prefix: 1, .. } if job_id == "3")
        );
        // Vardiff past the network target: mine at the share target.
        let mut hard = pool_job();
        let mut target = [0u8; 32];
        target[30] = 1;
        hard["share_target"] = json!(target_to_rpc_hex(&target));
        hard["target"] = hard["share_target"].clone();
        let job = NetworkJob::from_pool_job(&hard, &profile()).unwrap();
        assert_eq!(job.search.target, target);
    }

    #[test]
    fn rejects_targets_in_raw_byte_order() {
        // The pre-V2 miner read target hex as raw little-endian bytes. The
        // network target is tied to the header bits, so that misreading fails.
        let mut job = pool_job();
        let mut raw = hex::decode(job["network_target"].as_str().unwrap()).unwrap();
        raw.reverse();
        job["network_target"] = json!(hex::encode(raw));
        let err = NetworkJob::from_pool_job(&job, &profile()).unwrap_err();
        assert!(err.to_string().contains("compact bits"), "{}", err);
        // The share target has no header field to check against. A reversed
        // share target parses to a different number; only the daemon's
        // high-hash rejection catches a miner that uses it (see the regtest
        // test in v2_mine).
        let mut job = pool_job();
        let mut raw = hex::decode(job["share_target"].as_str().unwrap()).unwrap();
        raw.reverse();
        job["share_target"] = json!(hex::encode(raw));
        job["target"] = job["share_target"].clone();
        let parsed = NetworkJob::from_pool_job(&job, &profile()).unwrap();
        assert_ne!(parsed.search.target[31], 0xbf);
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
            let mut job = pool_job();
            job[field] = value;
            assert!(
                NetworkJob::from_pool_job(&job, &profile()).is_err(),
                "accepted bad {}",
                field
            );
        }
        let mut job = pool_job();
        job.as_object_mut().unwrap().remove("share_target");
        assert!(NetworkJob::from_pool_job(&job, &profile()).is_err());
    }

    #[test]
    fn parses_unsolved_block_and_rebuilds_it() {
        let bits = 0x207f_ffffu32;
        let mut block = header(bits, 0, 9, HEADER_LEN as u64 + 3).to_vec();
        block.extend_from_slice(&[1, 2, 3]);
        let target = target_to_rpc_hex(&decode_compact(bits).unwrap());
        let reply = json!({"blockhex": hex::encode(&block), "target": target});
        let job = NetworkJob::from_unsolved_block(&reply, &profile()).unwrap();
        assert_eq!(job.height, 9);
        let rebuilt = hex::decode(job.block_hex(0x0102_0304_0506_0708).unwrap()).unwrap();
        assert_eq!(
            &rebuilt[NONCE_OFFSET..NONCE_OFFSET + 8],
            &[8, 7, 6, 5, 4, 3, 2, 1]
        );
        assert_eq!(&rebuilt[HEADER_LEN..], &[1, 2, 3]);

        let mut misread = reply.clone();
        let mut raw = hex::decode(&target).unwrap();
        raw.reverse();
        misread["target"] = json!(hex::encode(raw));
        assert!(NetworkJob::from_unsolved_block(&misread, &profile()).is_err());
        let mut v1 = reply.clone();
        v1["blockhex"] = json!(hex::encode([0u8; 200]));
        assert!(NetworkJob::from_unsolved_block(&v1, &profile()).is_err());
    }

    /// The reset node's `getrawunsolvedblock` adds `rtt`; once Avalanche has
    /// finalized a block, a block above `rtt.nexttarget` is parked
    /// (`policy-bad-rtt`), so a solo job searches at `nexttarget`.
    #[test]
    fn solo_job_searches_at_the_real_time_target() {
        let bits = 0x207f_ffffu32;
        let mut block = header(bits, 0, 9, HEADER_LEN as u64 + 3).to_vec();
        block.extend_from_slice(&[1, 2, 3]);
        let target = target_to_rpc_hex(&decode_compact(bits).unwrap());
        let rtt = |next: &str| {
            json!({"blockhex": hex::encode(&block), "target": target, "rtt": {
                "prevheadertime": [1_800_000_000u64, 0, 0, 0, 0],
                "prevbits": "207fffff", "nodetime": 1_800_000_010u64,
                "nexttarget": next,
            }})
        };
        let job = NetworkJob::from_unsolved_block(&rtt("1f00ffff"), &profile()).unwrap();
        assert_eq!(job.search.target, decode_compact(0x1f00_ffff).unwrap());
        assert_eq!(job.network_target, decode_compact(bits).unwrap());
        // No real-time target yet: nexttarget equals bits.
        let job = NetworkJob::from_unsolved_block(&rtt("207fffff"), &profile()).unwrap();
        assert_eq!(job.search.target, job.network_target);
        // A real-time target is never easier than the block's own.
        for bad in ["2100ffff", "1f00fff", "zzzzzzzz", ""] {
            assert!(
                NetworkJob::from_unsolved_block(&rtt(bad), &profile()).is_err(),
                "accepted nexttarget {:?}",
                bad
            );
        }
    }

    #[test]
    fn chain_profile_requires_the_v2_descriptor() {
        let pow = json!({
            "version": 1, "algorithm": "lotus-blockid", "headerbytes": 134,
            "nonceoffset": 42, "noncebytes": 8, "noncebyteorder": "little",
            "hashbyteorder": "little", "targetbyteorder": "big",
            "chainid": "00".repeat(32), "template_rpc": "getrawunsolvedblock",
            "submit_rpc": "submitblock",
        });
        let config = json!({"version": 1, "chain": {"network": "regtest", "chainid": "00".repeat(32)}, "mining": {"pow": pow}});
        assert_eq!(ChainProfile::from_chain_config(&config).unwrap(), profile());
        for (key, value) in [
            ("algorithm", json!("sha256d")),
            ("algorithm", json!("lotus-v2-blockid")),
            ("targetbyteorder", json!("little")),
            ("headerbytes", json!(160)),
        ] {
            let mut changed = config.clone();
            changed["mining"]["pow"][key] = value;
            assert!(
                ChainProfile::from_chain_config(&changed).is_err(),
                "{}",
                key
            );
        }
    }
}
