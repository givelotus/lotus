//! Pure-Rust `browser-connect/1` (`browser-connect-auth/1`) server verifier,
//! challenge store, and optional cross-device QR session store.
//!
//! Built exclusively on pure-Rust `k256` + `sha2` + strict `serde_json` with
//! **zero C `libsecp256k1` dependencies** (static-musl safe and avoids
//! `secp256k1-abc` symbol collisions).

pub mod qr_session;
pub mod strict_json;
pub mod timestamp;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use k256::schnorr::{Signature as K256Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;
use url::Url;

use crate::strict_json::{parse_strict_json_object, StrictValue};
use crate::timestamp::{parse_rfc3339_utc, Timestamp};

pub use crate::qr_session::{
    build_lotus_auth_uri, validate_callback_url, CreateQrSessionOptions, MemoryQrSessionStore,
    QrPollResult, QrSessionCreated, QrSessionStatus, QrSessionStore,
};

pub const PROTOCOL: &str = "browser-connect/1";
pub const AUTH_SCHEME: &str = "browser-connect-auth/1";
pub const AUTH_METHOD: &str = "wallet_authenticate";
const RETIRED_LOTUS_MAINNET_CAIP2: &str = "bip122:000000000abc0cde58ee7e919d3d4de1";

pub const DEFAULT_CHALLENGE_TTL_SECS: i64 = 300; // 5 minutes
pub const MAX_CHALLENGE_LIFETIME_SECS: i64 = 600; // 10 minutes
pub const DEFAULT_FUTURE_SKEW_SECS: i64 = 60;
pub const MAX_JSON_BYTES: usize = 4096;
pub const NONCE_BYTES: usize = 32;
pub const MIN_NONCE_LEN: usize = 32;
pub const MAX_NONCE_LEN: usize = 128;
pub const MAX_STATEMENT_LEN: usize = 280;

pub const CUSTOMER_INFO_FIELDS: &[&str] = &["name", "email", "phone", "shippingAddress"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthAction {
    Login,
    Signup,
    Link,
}

impl AuthAction {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Login => "login",
            Self::Signup => "signup",
            Self::Link => "link",
        }
    }

    pub fn parse(s: &str) -> Result<Self, AuthError> {
        match s {
            "login" => Ok(Self::Login),
            "signup" => Ok(Self::Signup),
            "link" => Ok(Self::Link),
            _ => Err(AuthError::InvalidChallenge(format!(
                "Unsupported action \"{s}\"."
            ))),
        }
    }
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum AuthError {
    #[error("INVALID_JSON: {0}")]
    InvalidJson(String),
    #[error("INVALID_SCHEME: {0}")]
    InvalidScheme(String),
    #[error("INVALID_PUBKEY: {0}")]
    InvalidPubkey(String),
    #[error("INVALID_SIGNATURE_FORMAT: {0}")]
    InvalidSignatureFormat(String),
    #[error("ORIGIN_MISMATCH: {0}")]
    OriginMismatch(String),
    #[error("NONCE_MISMATCH: {0}")]
    NonceMismatch(String),
    #[error("ACTION_MISMATCH: {0}")]
    ActionMismatch(String),
    #[error("TIMESTAMP_MISMATCH: {0}")]
    TimestampMismatch(String),
    #[error("INVALID_CHALLENGE: {0}")]
    InvalidChallenge(String),
    #[error("EXPIRED: {0}")]
    Expired(String),
    #[error("SIGNATURE_INVALID: {0}")]
    SignatureInvalid(String),
    #[error("CHALLENGE_NOT_FOUND: {0}")]
    ChallengeNotFound(String),
    #[error("UNAUTHORIZED: {0}")]
    Unauthorized(String),
    #[error("INTERNAL: {0}")]
    Internal(String),
}

/// Unauthenticated, wallet-supplied shipping address metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerShippingAddress {
    pub line1: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line2: Option<String>,
    pub city: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    pub postal_code: String,
    pub country: String,
}

/// Value type for `customerInfo.custom` entries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CustomFieldValue {
    String(String),
    Bool(bool),
}

/// Unauthenticated, wallet-supplied off-chain profile metadata.
/// NOT covered by the 5-field BIP-340 challenge signature.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shipping_address: Option<CustomerShippingAddress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom: Option<BTreeMap<String, CustomFieldValue>>,
}

/// Server-issued `browser-connect/1` authentication challenge.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Challenge {
    pub protocol: String,
    pub method: String,
    pub origin: String,
    pub nonce: String,
    pub issued_at: String,
    pub expires_at: String,
    pub action: AuthAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub statement: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requested_chains: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requested_fields: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_fields: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CreateChallengeOptions {
    pub origin: String,
    pub action: AuthAction,
    pub ttl_secs: i64,
    pub statement: Option<String>,
    pub requested_chains: Vec<String>,
    pub requested_fields: Vec<String>,
    pub required_fields: Vec<String>,
    pub now: Option<Timestamp>,
    pub allow_loopback_http: bool,
}

impl CreateChallengeOptions {
    pub fn new(origin: impl Into<String>) -> Self {
        Self {
            origin: origin.into(),
            action: AuthAction::Login,
            ttl_secs: DEFAULT_CHALLENGE_TTL_SECS,
            statement: None,
            requested_chains: Vec::new(),
            requested_fields: Vec::new(),
            required_fields: Vec::new(),
            now: None,
            allow_loopback_http: false,
        }
    }
}

/// Parsed `WalletAuthenticateResult` wire payload.
/// `chain_addresses` is covered canonically by the BIP-340 challenge signature;
/// `customer_info` is unauthenticated, wallet-supplied metadata outside the signature.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthResult {
    pub scheme: String,
    pub pubkey: String,
    pub signature: String,
    pub origin: String,
    pub nonce: String,
    pub issued_at: String,
    pub expires_at: String,
    pub action: AuthAction,
    /// Optional wallet-supplied CAIP-2 -> address map covered by the BIP-340 signature.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chain_addresses: Option<BTreeMap<String, String>>,
    /// Optional, unauthenticated wallet-supplied customer profile metadata.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_info: Option<CustomerInfo>,
}

#[derive(Debug, Clone)]
pub struct VerifyAuthOptions {
    pub expected_origin: String,
    pub expected_nonce: Option<String>,
    pub expected_action: Option<AuthAction>,
    pub expected_issued_at: Option<String>,
    pub expected_expires_at: Option<String>,
    pub allow_loopback_http: bool,
    pub now: Option<Timestamp>,
    pub max_json_bytes: usize,
}

impl VerifyAuthOptions {
    pub fn new(expected_origin: impl Into<String>) -> Self {
        Self {
            expected_origin: expected_origin.into(),
            expected_nonce: None,
            expected_action: None,
            expected_issued_at: None,
            expected_expires_at: None,
            allow_loopback_http: false,
            now: None,
            max_json_bytes: MAX_JSON_BYTES,
        }
    }
}

/// Result of a verified `browser-connect-auth/1` authentication proof.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedAuth {
    pub pubkey: String,
    pub origin: String,
    pub nonce: String,
    pub issued_at: String,
    pub expires_at: String,
    pub action: AuthAction,
    pub digest_hex: String,
    /// Optional wallet-supplied CAIP-2 -> address map covered by the BIP-340 signature.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chain_addresses: Option<BTreeMap<String, String>>,
    /// Optional, unauthenticated wallet-supplied metadata outside the BIP-340 signature.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_info: Option<CustomerInfo>,
}

/// Atomic single-use challenge persistence interface.
pub trait ChallengeStore: Send + Sync {
    fn put(&self, challenge: Challenge) -> Result<(), AuthError>;
    /// Atomically retrieve and delete the challenge for `nonce`.
    fn take(&self, nonce: &str) -> Result<Option<Challenge>, AuthError>;
}

pub(crate) fn constant_time_eq(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for i in 0..32 {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

pub(crate) fn is_loopback_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}

/// Validate a nonce against `^[A-Za-z0-9_-]{32,128}$` (no trimming).
pub fn validate_nonce(nonce: &str) -> Result<(), AuthError> {
    let len = nonce.len();
    if !(MIN_NONCE_LEN..=MAX_NONCE_LEN).contains(&len)
        || !nonce
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(AuthError::InvalidChallenge(
            "Nonce must match ^[A-Za-z0-9_-]{32,128}$.".into(),
        ));
    }
    Ok(())
}

fn is_lower_hex(s: &str, expected_len: usize) -> bool {
    s.len() == expected_len && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Validate a CAIP-2 chain identifier and reject retired Lotus mainnet identities.
pub fn validate_caip2(chain_id: &str) -> Result<(), AuthError> {
    if chain_id == "bip122:lotus" || chain_id == RETIRED_LOTUS_MAINNET_CAIP2 {
        return Err(AuthError::InvalidChallenge(
            "This Lotus mainnet chain identifier is retired.".into(),
        ));
    }
    let Some((ns, reference)) = chain_id.split_once(':') else {
        return Err(AuthError::InvalidChallenge(format!(
            "Invalid CAIP-2 chain identifier \"{chain_id}\"."
        )));
    };
    let ns_ok = (3..=8).contains(&ns.len())
        && ns
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'));
    let ref_ok = (1..=32).contains(&reference.len())
        && reference
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !ns_ok || !ref_ok {
        return Err(AuthError::InvalidChallenge(format!(
            "Invalid CAIP-2 chain identifier \"{chain_id}\"."
        )));
    }
    Ok(())
}

fn is_valid_custom_key(k: &str) -> bool {
    let bytes = k.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 || !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn has_forbidden_statement_char(s: &str) -> bool {
    s.chars().any(|c| {
        let cp = c as u32;
        cp <= 0x1f
            || (0x7f..=0x9f).contains(&cp)
            || cp == 0x2028
            || cp == 0x2029
            || (0x202a..=0x202e).contains(&cp)
            || (0x2066..=0x2069).contains(&cp)
    })
}

/// Strictly validate an already-canonical ASCII origin (`scheme://host[:port]`, no trimming).
pub fn normalize_origin(origin: &str, allow_loopback_http: bool) -> Result<String, AuthError> {
    if origin.is_empty()
        || origin.len() > 255
        || !origin.bytes().all(|b| (0x21..=0x7e).contains(&b))
    {
        return Err(AuthError::OriginMismatch(
            "Invalid authentication origin.".into(),
        ));
    }
    let parsed = Url::parse(origin)
        .map_err(|_| AuthError::OriginMismatch("Invalid authentication origin.".into()))?;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || (parsed.path() != "/" && !parsed.path().is_empty())
    {
        return Err(AuthError::OriginMismatch(
            "Invalid authentication origin.".into(),
        ));
    }
    let scheme = parsed.scheme();
    let host = parsed
        .host_str()
        .ok_or_else(|| AuthError::OriginMismatch("Invalid authentication origin.".into()))?;
    let is_https = scheme == "https";
    let is_loopback = allow_loopback_http && scheme == "http" && is_loopback_host(host);
    if !is_https && !is_loopback {
        return Err(AuthError::OriginMismatch(
            "Authentication origin must use HTTPS.".into(),
        ));
    }
    let mut canonical = format!("{scheme}://{host}");
    if let Some(port) = parsed.port() {
        let is_default = (scheme == "https" && port == 443) || (scheme == "http" && port == 80);
        if is_default {
            return Err(AuthError::OriginMismatch(
                "Authentication origin must not include default port.".into(),
            ));
        }
        canonical.push(':');
        canonical.push_str(&port.to_string());
    }
    if canonical != origin {
        return Err(AuthError::OriginMismatch(
            "Authentication origin must be canonical.".into(),
        ));
    }
    Ok(canonical)
}

fn validate_customer_info_field_list(
    requested: &[String],
    required: &[String],
) -> Result<(), AuthError> {
    let mut req_set = HashSet::with_capacity(requested.len());
    for f in requested {
        if !CUSTOMER_INFO_FIELDS.contains(&f.as_str()) {
            return Err(AuthError::InvalidChallenge(format!(
                "Unknown requested field \"{f}\"."
            )));
        }
        req_set.insert(f.as_str());
    }
    for f in required {
        if !CUSTOMER_INFO_FIELDS.contains(&f.as_str()) {
            return Err(AuthError::InvalidChallenge(format!(
                "Unknown required field \"{f}\"."
            )));
        }
        if !req_set.contains(f.as_str()) {
            return Err(AuthError::InvalidChallenge(format!(
                "Required field \"{f}\" must be included in requestedFields."
            )));
        }
    }
    Ok(())
}

/// Generate a new single-use `browser-connect/1` challenge with a 256-bit CSPRNG
/// nonce and canonical integer-second RFC 3339 `Z` timestamps.
pub fn create_challenge(opts: CreateChallengeOptions) -> Result<Challenge, AuthError> {
    let origin = normalize_origin(&opts.origin, opts.allow_loopback_http)?;
    let ttl = if opts.ttl_secs == 0 {
        DEFAULT_CHALLENGE_TTL_SECS
    } else {
        opts.ttl_secs
    };
    if ttl <= 0 || ttl > MAX_CHALLENGE_LIFETIME_SECS {
        return Err(AuthError::InvalidChallenge(
            "Challenge TTL must be > 0 and <= 10 minutes.".into(),
        ));
    }
    if let Some(ref stmt) = opts.statement {
        if stmt.is_empty()
            || stmt.len() > MAX_STATEMENT_LEN
            || stmt.trim() != stmt
            || has_forbidden_statement_char(stmt)
        {
            return Err(AuthError::InvalidChallenge("Invalid statement.".into()));
        }
    }
    for chain in &opts.requested_chains {
        validate_caip2(chain)?;
    }
    validate_customer_info_field_list(&opts.requested_fields, &opts.required_fields)?;

    let mut nonce_raw = [0u8; NONCE_BYTES];
    getrandom::getrandom(&mut nonce_raw)
        .map_err(|e| AuthError::Internal(format!("getrandom nonce: {e}")))?;
    let nonce = URL_SAFE_NO_PAD.encode(nonce_raw);

    let now = opts
        .now
        .unwrap_or_else(Timestamp::now)
        .truncate_to_seconds();
    let expires = now.add_secs(ttl);

    Ok(Challenge {
        protocol: PROTOCOL.to_owned(),
        method: AUTH_METHOD.to_owned(),
        origin,
        nonce,
        issued_at: now.format_rfc3339_z(),
        expires_at: expires.format_rfc3339_z(),
        action: opts.action,
        statement: opts.statement,
        requested_chains: opts.requested_chains,
        requested_fields: opts.requested_fields,
        required_fields: opts.required_fields,
    })
}

/// Compute the BIP-340 tagged hash `SHA256(SHA256(tag) || SHA256(tag) || payload)`.
pub fn tagged_hash(tag: &str, payload: &[u8]) -> [u8; 32] {
    let tag_hash = Sha256::digest(tag.as_bytes());
    let mut hasher = Sha256::new();
    hasher.update(tag_hash);
    hasher.update(tag_hash);
    hasher.update(payload);
    hasher.finalize().into()
}

fn has_forbidden_text_char(s: &str) -> bool {
    s.chars().any(|c| {
        c.is_control()
            || matches!(
                c,
                '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
            )
    })
}

fn validate_chain_addresses_map(map: &BTreeMap<String, String>) -> Result<(), AuthError> {
    if map.is_empty() || map.len() > 16 {
        return Err(AuthError::InvalidChallenge(
            "chainAddresses must contain between 1 and 16 entries.".into(),
        ));
    }
    for (chain_id, addr) in map {
        validate_caip2(chain_id)?;
        if addr.is_empty()
            || addr.len() > 256
            || addr.trim() != addr
            || has_forbidden_text_char(addr)
        {
            return Err(AuthError::InvalidChallenge(format!(
                "Invalid address for chain \"{chain_id}\"."
            )));
        }
    }
    Ok(())
}

/// Compose the exact UTF-8 canonical challenge string (`browser-connect-auth/1`)
/// without `chainAddresses`.
pub fn build_canonical_challenge(
    origin: &str,
    nonce: &str,
    issued_at: &str,
    expires_at: &str,
    action: AuthAction,
    allow_loopback_http: bool,
) -> Result<String, AuthError> {
    build_canonical_challenge_with_addresses(
        origin,
        nonce,
        issued_at,
        expires_at,
        action,
        None,
        allow_loopback_http,
    )
}

/// Compose the exact UTF-8 canonical challenge string (`browser-connect-auth/1`),
/// appending sorted `chainAddress:<caip2>=<address>` lines when `chain_addresses`
/// is `Some`.
pub fn build_canonical_challenge_with_addresses(
    origin: &str,
    nonce: &str,
    issued_at: &str,
    expires_at: &str,
    action: AuthAction,
    chain_addresses: Option<&BTreeMap<String, String>>,
    allow_loopback_http: bool,
) -> Result<String, AuthError> {
    let canonical_origin = normalize_origin(origin, allow_loopback_http)?;
    validate_nonce(nonce)?;
    let issued = parse_rfc3339_utc(issued_at)?;
    let expires = parse_rfc3339_utc(expires_at)?;
    let lifetime_micros = expires.diff_micros(issued);
    if lifetime_micros <= 0 {
        return Err(AuthError::InvalidChallenge(
            "expiresAt must be after issuedAt.".into(),
        ));
    }
    if lifetime_micros > (MAX_CHALLENGE_LIFETIME_SECS as i128) * 1_000_000 {
        return Err(AuthError::InvalidChallenge(
            "Challenge lifetime exceeds 10 minutes.".into(),
        ));
    }
    let mut out = format!(
        "{AUTH_SCHEME}\norigin:{canonical_origin}\nnonce:{nonce}\nissuedAt:{issued_at}\nexpiresAt:{expires_at}\naction:{}",
        action.as_str()
    );
    if let Some(addrs) = chain_addresses {
        validate_chain_addresses_map(addrs)?;
        for (chain_id, addr) in addrs {
            out.push_str("\nchainAddress:");
            out.push_str(chain_id);
            out.push('=');
            out.push_str(addr);
        }
    }
    Ok(out)
}

/// Compute the 32-byte `browser-connect-auth/1` BIP-340 tagged challenge digest
/// without `chainAddresses`.
pub fn challenge_digest(
    origin: &str,
    nonce: &str,
    issued_at: &str,
    expires_at: &str,
    action: AuthAction,
    allow_loopback_http: bool,
) -> Result<[u8; 32], AuthError> {
    challenge_digest_with_addresses(
        origin,
        nonce,
        issued_at,
        expires_at,
        action,
        None,
        allow_loopback_http,
    )
}

/// Compute the 32-byte `browser-connect-auth/1` BIP-340 tagged challenge digest,
/// canonically including `chain_addresses` when `Some`.
pub fn challenge_digest_with_addresses(
    origin: &str,
    nonce: &str,
    issued_at: &str,
    expires_at: &str,
    action: AuthAction,
    chain_addresses: Option<&BTreeMap<String, String>>,
    allow_loopback_http: bool,
) -> Result<[u8; 32], AuthError> {
    let canonical = build_canonical_challenge_with_addresses(
        origin,
        nonce,
        issued_at,
        expires_at,
        action,
        chain_addresses,
        allow_loopback_http,
    )?;
    Ok(tagged_hash(AUTH_SCHEME, canonical.as_bytes()))
}

/// Verify a 64-byte BIP-340 Schnorr signature against a 32-byte x-only pubkey
/// and 32-byte message digest using pure-Rust `k256`.
pub fn verify_bip340(pubkey: &[u8; 32], msg32: &[u8; 32], sig: &[u8; 64]) -> bool {
    let Ok(vk) = VerifyingKey::from_bytes(pubkey) else {
        return false;
    };
    let Ok(signature) = K256Signature::try_from(sig.as_slice()) else {
        return false;
    };
    vk.verify_raw(msg32, &signature).is_ok()
}

/// Strictly parse raw JSON bytes into an [`AuthResult`], rejecting oversized
/// payloads, invalid UTF-8, duplicate/escaped keys, prototype keys, and unknown fields.
pub fn parse_auth_result(raw: &[u8], max_bytes: usize) -> Result<AuthResult, AuthError> {
    let mut obj = parse_strict_json_object(raw, max_bytes)?;

    const ALLOWED_KEYS: &[&str] = &[
        "scheme",
        "pubkey",
        "signature",
        "origin",
        "nonce",
        "issuedAt",
        "expiresAt",
        "action",
        "chainAddresses",
        "customerInfo",
    ];
    for key in obj.keys() {
        if !ALLOWED_KEYS.contains(&key.as_str()) {
            return Err(AuthError::InvalidJson(format!(
                "Unknown field \"{key}\" in auth result."
            )));
        }
    }

    let mut req_str = |field: &str| -> Result<String, AuthError> {
        match obj.remove(field) {
            Some(StrictValue::String(s)) => Ok(s),
            Some(_) => Err(AuthError::InvalidChallenge(format!(
                "Field \"{field}\" must be a string."
            ))),
            None => Err(AuthError::InvalidChallenge(format!(
                "Missing required field \"{field}\"."
            ))),
        }
    };

    let scheme = req_str("scheme")?;
    let pubkey = req_str("pubkey")?;
    let signature = req_str("signature")?;
    let origin = req_str("origin")?;
    let nonce = req_str("nonce")?;
    let issued_at = req_str("issuedAt")?;
    let expires_at = req_str("expiresAt")?;
    let action_str = req_str("action")?;
    let action = AuthAction::parse(&action_str)?;

    let chain_addresses = match obj.remove("chainAddresses") {
        None => None,
        Some(StrictValue::Object(map)) => {
            if map.is_empty() || map.len() > 16 {
                return Err(AuthError::InvalidChallenge(
                    "chainAddresses must contain between 1 and 16 entries.".into(),
                ));
            }
            let mut out = BTreeMap::new();
            for (k, v) in map {
                validate_caip2(&k)?;
                let StrictValue::String(addr) = v else {
                    return Err(AuthError::InvalidChallenge(format!(
                        "Address for chain \"{k}\" must be a string."
                    )));
                };
                if addr.is_empty()
                    || addr.len() > 256
                    || addr.trim() != addr
                    || has_forbidden_text_char(&addr)
                {
                    return Err(AuthError::InvalidChallenge(format!(
                        "Invalid address for chain \"{k}\"."
                    )));
                }
                out.insert(k, addr);
            }
            Some(out)
        }
        Some(_) => {
            return Err(AuthError::InvalidChallenge(
                "chainAddresses must be an object.".into(),
            ))
        }
    };

    let customer_info = match obj.remove("customerInfo") {
        None => None,
        Some(StrictValue::Object(map)) => Some(parse_customer_info(map)?),
        Some(_) => {
            return Err(AuthError::InvalidChallenge(
                "customerInfo must be an object.".into(),
            ))
        }
    };

    Ok(AuthResult {
        scheme,
        pubkey,
        signature,
        origin,
        nonce,
        issued_at,
        expires_at,
        action,
        chain_addresses,
        customer_info,
    })
}

fn parse_customer_info(mut map: BTreeMap<String, StrictValue>) -> Result<CustomerInfo, AuthError> {
    const ALLOWED: &[&str] = &["name", "email", "phone", "shippingAddress", "custom"];
    for key in map.keys() {
        if !ALLOWED.contains(&key.as_str()) {
            return Err(AuthError::InvalidJson(format!(
                "Unknown field \"{key}\" in customerInfo."
            )));
        }
    }

    let mut opt_str = |field: &str| -> Result<Option<String>, AuthError> {
        match map.remove(field) {
            None => Ok(None),
            Some(StrictValue::String(s)) => Ok(Some(s)),
            Some(_) => Err(AuthError::InvalidChallenge(format!(
                "customerInfo.{field} must be a string."
            ))),
        }
    };

    let name = opt_str("name")?;
    let email = opt_str("email")?;
    let phone = opt_str("phone")?;

    let shipping_address = match map.remove("shippingAddress") {
        None => None,
        Some(StrictValue::Object(mut addr_map)) => {
            const ADDR_ALLOWED: &[&str] =
                &["line1", "line2", "city", "region", "postalCode", "country"];
            for key in addr_map.keys() {
                if !ADDR_ALLOWED.contains(&key.as_str()) {
                    return Err(AuthError::InvalidJson(format!(
                        "Unknown field \"{key}\" in shippingAddress."
                    )));
                }
            }
            fn req_addr(
                addr_map: &mut BTreeMap<String, StrictValue>,
                field: &str,
            ) -> Result<String, AuthError> {
                match addr_map.remove(field) {
                    Some(StrictValue::String(s)) if !s.is_empty() => Ok(s),
                    _ => Err(AuthError::InvalidChallenge(format!(
                        "shippingAddress.{field} must be a non-empty string."
                    ))),
                }
            }
            fn opt_addr(
                addr_map: &mut BTreeMap<String, StrictValue>,
                field: &str,
            ) -> Result<Option<String>, AuthError> {
                match addr_map.remove(field) {
                    None => Ok(None),
                    Some(StrictValue::String(s)) => Ok(Some(s)),
                    Some(_) => Err(AuthError::InvalidChallenge(format!(
                        "shippingAddress.{field} must be a string."
                    ))),
                }
            }
            Some(CustomerShippingAddress {
                line1: req_addr(&mut addr_map, "line1")?,
                line2: opt_addr(&mut addr_map, "line2")?,
                city: req_addr(&mut addr_map, "city")?,
                region: opt_addr(&mut addr_map, "region")?,
                postal_code: req_addr(&mut addr_map, "postalCode")?,
                country: req_addr(&mut addr_map, "country")?,
            })
        }
        Some(_) => {
            return Err(AuthError::InvalidChallenge(
                "customerInfo.shippingAddress must be an object.".into(),
            ))
        }
    };

    let custom = match map.remove("custom") {
        None => None,
        Some(StrictValue::Object(custom_map)) => {
            let mut out = BTreeMap::new();
            for (k, v) in custom_map {
                if !is_valid_custom_key(&k) {
                    return Err(AuthError::InvalidChallenge(format!(
                        "Invalid customerInfo.custom key \"{k}\"."
                    )));
                }
                match v {
                    StrictValue::String(s) => {
                        out.insert(k, CustomFieldValue::String(s));
                    }
                    StrictValue::Bool(b) => {
                        out.insert(k, CustomFieldValue::Bool(b));
                    }
                    _ => {
                        return Err(AuthError::InvalidChallenge(format!(
                            "customerInfo.custom.{k} must be string or boolean."
                        )));
                    }
                }
            }
            Some(out)
        }
        Some(_) => {
            return Err(AuthError::InvalidChallenge(
                "customerInfo.custom must be an object.".into(),
            ))
        }
    };

    Ok(CustomerInfo {
        name,
        email,
        phone,
        shipping_address,
        custom,
    })
}

/// Strictly parse `raw_json` and verify the `browser-connect-auth/1` BIP-340 proof.
pub fn verify_auth(raw_json: &[u8], opts: &VerifyAuthOptions) -> Result<VerifiedAuth, AuthError> {
    let result = parse_auth_result(raw_json, opts.max_json_bytes)?;
    verify_auth_result(result, opts)
}

/// Verify a pre-parsed [`AuthResult`] against `opts`.
pub fn verify_auth_result(
    result: AuthResult,
    opts: &VerifyAuthOptions,
) -> Result<VerifiedAuth, AuthError> {
    if result.scheme != AUTH_SCHEME {
        return Err(AuthError::InvalidScheme(format!(
            "Expected scheme \"{AUTH_SCHEME}\", got \"{}\".",
            result.scheme
        )));
    }
    if !is_lower_hex(&result.pubkey, 64) {
        return Err(AuthError::InvalidPubkey(
            "pubkey must be 64 lowercase hex characters.".into(),
        ));
    }
    if !is_lower_hex(&result.signature, 128) {
        return Err(AuthError::InvalidSignatureFormat(
            "signature must be 128 lowercase hex characters.".into(),
        ));
    }

    let expected_origin = normalize_origin(&opts.expected_origin, opts.allow_loopback_http)?;
    let response_origin = normalize_origin(&result.origin, opts.allow_loopback_http)?;
    if response_origin != expected_origin {
        return Err(AuthError::OriginMismatch(format!(
            "Origin mismatch: expected \"{expected_origin}\", got \"{response_origin}\"."
        )));
    }

    validate_nonce(&result.nonce)?;
    if let Some(ref exp_nonce) = opts.expected_nonce {
        if &result.nonce != exp_nonce {
            return Err(AuthError::NonceMismatch(
                "Nonce does not match expected challenge.".into(),
            ));
        }
    }
    if let Some(exp_action) = opts.expected_action {
        if result.action != exp_action {
            return Err(AuthError::ActionMismatch(
                "Action does not match expected challenge.".into(),
            ));
        }
    }
    if let Some(ref exp_issued) = opts.expected_issued_at {
        if &result.issued_at != exp_issued {
            return Err(AuthError::TimestampMismatch(
                "issuedAt does not match expected challenge.".into(),
            ));
        }
    }
    if let Some(ref exp_expires) = opts.expected_expires_at {
        if &result.expires_at != exp_expires {
            return Err(AuthError::TimestampMismatch(
                "expiresAt does not match expected challenge.".into(),
            ));
        }
    }

    let issued = parse_rfc3339_utc(&result.issued_at)?;
    let expires = parse_rfc3339_utc(&result.expires_at)?;
    let lifetime_micros = expires.diff_micros(issued);
    if lifetime_micros <= 0 || lifetime_micros > (MAX_CHALLENGE_LIFETIME_SECS as i128) * 1_000_000 {
        return Err(AuthError::InvalidChallenge(
            "Challenge lifetime must be > 0 and <= 10 minutes.".into(),
        ));
    }

    let now = opts.now.unwrap_or_else(Timestamp::now);
    if issued > now.add_secs(DEFAULT_FUTURE_SKEW_SECS) {
        return Err(AuthError::InvalidChallenge(
            "Challenge issuedAt is too far in the future.".into(),
        ));
    }
    if now > expires {
        return Err(AuthError::Expired(
            "Authentication challenge has expired.".into(),
        ));
    }

    let digest = challenge_digest_with_addresses(
        &response_origin,
        &result.nonce,
        &result.issued_at,
        &result.expires_at,
        result.action,
        result.chain_addresses.as_ref(),
        opts.allow_loopback_http,
    )?;

    let pub_vec = hex::decode(&result.pubkey).expect("validated hex64");
    let sig_vec = hex::decode(&result.signature).expect("validated hex128");
    let mut pubkey = [0u8; 32];
    let mut sig = [0u8; 64];
    pubkey.copy_from_slice(&pub_vec);
    sig.copy_from_slice(&sig_vec);

    if !verify_bip340(&pubkey, &digest, &sig) {
        return Err(AuthError::SignatureInvalid(
            "BIP-340 Schnorr signature verification failed.".into(),
        ));
    }

    Ok(VerifiedAuth {
        pubkey: result.pubkey,
        origin: response_origin,
        nonce: result.nonce,
        issued_at: result.issued_at,
        expires_at: result.expires_at,
        action: result.action,
        digest_hex: hex::encode(digest),
        chain_addresses: result.chain_addresses,
        customer_info: result.customer_info,
    })
}

/// Pre-parse `raw_json` once and validate the nonce regex BEFORE atomically
/// consuming the challenge via `store.take()`, then verify all challenge bindings
/// and the BIP-340 Schnorr signature.
pub fn verify_auth_with_store<S: ChallengeStore>(
    store: &S,
    raw_json: &[u8],
    opts: &VerifyAuthOptions,
) -> Result<VerifiedAuth, AuthError> {
    let result = parse_auth_result(raw_json, opts.max_json_bytes)?;
    validate_nonce(&result.nonce)?;

    let Some(challenge) = store.take(&result.nonce)? else {
        return Err(AuthError::ChallengeNotFound(
            "Authentication challenge is invalid, expired, or already consumed.".into(),
        ));
    };

    let expected_origin = if opts.expected_origin.is_empty() {
        challenge.origin.clone()
    } else if opts.expected_origin != challenge.origin {
        return Err(AuthError::OriginMismatch(
            "Stored challenge origin does not match expected origin.".into(),
        ));
    } else {
        opts.expected_origin.clone()
    };

    let verify_opts = VerifyAuthOptions {
        expected_origin,
        expected_nonce: Some(challenge.nonce),
        expected_action: Some(challenge.action),
        expected_issued_at: Some(challenge.issued_at),
        expected_expires_at: Some(challenge.expires_at),
        allow_loopback_http: opts.allow_loopback_http,
        now: opts.now,
        max_json_bytes: opts.max_json_bytes,
    };

    verify_auth_result(result, &verify_opts)
}

/// Thread-safe in-memory [`ChallengeStore`].
pub struct MemoryChallengeStore {
    items: Mutex<HashMap<String, (Challenge, Timestamp)>>,
    now_override: Mutex<Option<Timestamp>>,
}

impl Default for MemoryChallengeStore {
    fn default() -> Self {
        Self::new()
    }
}

impl MemoryChallengeStore {
    pub fn new() -> Self {
        Self {
            items: Mutex::new(HashMap::new()),
            now_override: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub(crate) fn set_now(&self, now: Timestamp) {
        *self.now_override.lock().unwrap() = Some(now);
    }

    fn current_now(&self) -> Timestamp {
        self.now_override
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or_else(Timestamp::now)
    }
}

impl ChallengeStore for MemoryChallengeStore {
    fn put(&self, challenge: Challenge) -> Result<(), AuthError> {
        validate_nonce(&challenge.nonce)?;
        let expires = parse_rfc3339_utc(&challenge.expires_at)?;
        let now = self.current_now();

        let mut items = self
            .items
            .lock()
            .map_err(|_| AuthError::Internal("lock poisoned".into()))?;
        items.retain(|_, (_, exp)| now <= *exp);
        if items.contains_key(&challenge.nonce) {
            return Err(AuthError::InvalidChallenge(
                "Duplicate challenge nonce.".into(),
            ));
        }
        items.insert(challenge.nonce.clone(), (challenge, expires));
        Ok(())
    }

    fn take(&self, nonce: &str) -> Result<Option<Challenge>, AuthError> {
        let now = self.current_now();
        let mut items = self
            .items
            .lock()
            .map_err(|_| AuthError::Internal("lock poisoned".into()))?;
        items.retain(|_, (_, exp)| now <= *exp);
        let Some((challenge, expires)) = items.remove(nonce) else {
            return Ok(None);
        };
        if now > expires {
            return Ok(None);
        }
        Ok(Some(challenge))
    }
}

#[cfg(test)]
mod tests {
    const FIXTURE_CAIP2: &str = "bip122:1234567890abcdef1234567890abcdef";

    use super::*;
    use k256::schnorr::SigningKey;

    fn sign_bip340_zero_aux(sk_hex: &str, digest: &[u8; 32]) -> (String, String) {
        let sk_bytes = hex::decode(sk_hex).unwrap();
        let sk = SigningKey::from_bytes(&sk_bytes).unwrap();
        let pub_hex = hex::encode(sk.verifying_key().to_bytes());
        let sig = sk.sign_raw(digest, &[0u8; 32]).unwrap();
        (pub_hex, hex::encode(sig.to_bytes()))
    }

    #[test]
    fn canonical_64byte_bip39_vector() {
        let origin = "https://lotus.net";
        let nonce = "0123456789abcdef0123456789abcdef";
        let issued_at = "2026-12-08T00:00:00Z";
        let expires_at = "2026-12-08T00:05:00Z";
        let want_priv = "6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919";
        let want_pub = "879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a";
        let want_digest = "f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978";
        let want_sig = "c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f";

        let digest = challenge_digest(
            origin,
            nonce,
            issued_at,
            expires_at,
            AuthAction::Login,
            false,
        )
        .unwrap();
        assert_eq!(hex::encode(digest), want_digest);

        let (got_pub, got_sig) = sign_bip340_zero_aux(want_priv, &digest);
        assert_eq!(got_pub, want_pub);
        assert_eq!(got_sig, want_sig);

        let payload = serde_json::json!({
            "scheme": AUTH_SCHEME,
            "pubkey": want_pub,
            "signature": want_sig,
            "origin": origin,
            "nonce": nonce,
            "issuedAt": issued_at,
            "expiresAt": expires_at,
            "action": "login",
            "customerInfo": {
                "name": "Ada Lovelace",
                "email": "ada@example.org"
            }
        });
        let raw = serde_json::to_vec(&payload).unwrap();
        let mut opts = VerifyAuthOptions::new(origin);
        opts.now = Some(parse_rfc3339_utc("2026-12-08T00:01:00Z").unwrap());
        let verified = verify_auth(&raw, &opts).unwrap();
        assert_eq!(verified.pubkey, want_pub);
        assert_eq!(verified.digest_hex, want_digest);
        assert!(verified.chain_addresses.is_none());
        assert_eq!(
            verified.customer_info.unwrap().email.as_deref(),
            Some("ada@example.org")
        );

        // Injecting chainAddresses onto a signature created without them MUST fail.
        let injected = serde_json::json!({
            "scheme": AUTH_SCHEME,
            "pubkey": want_pub,
            "signature": want_sig,
            "origin": origin,
            "nonce": nonce,
            "issuedAt": issued_at,
            "expiresAt": expires_at,
            "action": "login",
            "chainAddresses": {
                FIXTURE_CAIP2: "xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n"
            }
        });
        assert!(matches!(
            verify_auth(&serde_json::to_vec(&injected).unwrap(), &opts),
            Err(AuthError::SignatureInvalid(_))
        ));
    }

    #[test]
    fn shared_auth_vectors_and_chain_addresses_tamper_rejection() {
        const VECTORS_JSON: &str =
            include_str!("../../../../typescript/browser-connect/vectors/auth.json");
        let parsed: serde_json::Value = serde_json::from_str(VECTORS_JSON).unwrap();
        let vectors = parsed["vectors"].as_array().unwrap();
        assert!(vectors.len() >= 3);

        for vec in vectors {
            let origin = vec["origin"].as_str().unwrap();
            let nonce = vec["nonce"].as_str().unwrap();
            let issued_at = vec["issuedAt"].as_str().unwrap();
            let expires_at = vec["expiresAt"].as_str().unwrap();
            let action = AuthAction::parse(vec["action"].as_str().unwrap()).unwrap();
            let want_priv = vec["privkey"].as_str().unwrap();
            let want_pub = vec["pubkey"].as_str().unwrap();
            let want_canonical = vec["canonicalChallenge"].as_str().unwrap();
            let want_digest = vec["digest"].as_str().unwrap();
            let want_sig = vec["signature"].as_str().unwrap();

            let chain_addresses: Option<BTreeMap<String, String>> =
                vec.get("chainAddresses").and_then(|v| {
                    v.as_object().map(|obj| {
                        obj.iter()
                            .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
                            .collect()
                    })
                });

            let canonical = build_canonical_challenge_with_addresses(
                origin,
                nonce,
                issued_at,
                expires_at,
                action,
                chain_addresses.as_ref(),
                false,
            )
            .unwrap();
            assert_eq!(canonical, want_canonical);

            let digest = challenge_digest_with_addresses(
                origin,
                nonce,
                issued_at,
                expires_at,
                action,
                chain_addresses.as_ref(),
                false,
            )
            .unwrap();
            assert_eq!(hex::encode(digest), want_digest);

            let (got_pub, got_sig) = sign_bip340_zero_aux(want_priv, &digest);
            assert_eq!(got_pub, want_pub);
            assert_eq!(got_sig, want_sig);

            let mut payload = serde_json::json!({
                "scheme": AUTH_SCHEME,
                "pubkey": want_pub,
                "signature": want_sig,
                "origin": origin,
                "nonce": nonce,
                "issuedAt": issued_at,
                "expiresAt": expires_at,
                "action": action.as_str(),
            });
            if let Some(ref addrs) = chain_addresses {
                payload["chainAddresses"] = serde_json::to_value(addrs).unwrap();
            }

            let mut opts = VerifyAuthOptions::new(origin);
            opts.now = Some(parse_rfc3339_utc("2026-12-08T00:01:00Z").unwrap());
            let verified = verify_auth(&serde_json::to_vec(&payload).unwrap(), &opts).unwrap();
            assert_eq!(verified.pubkey, want_pub);
            assert_eq!(verified.digest_hex, want_digest);
            assert_eq!(verified.chain_addresses, chain_addresses);

            if let Some(ref addrs) = chain_addresses {
                // Mutate an entry -> SIGNATURE_INVALID
                let mut mutated = addrs.clone();
                let first_key = mutated.keys().next().unwrap().clone();
                mutated.insert(
                    first_key,
                    "lotus_16PSJLkXR5e6XrC1jNHxaeu1EvvNkYFYGdtuRUajm".into(),
                );
                let mut p_mut = payload.clone();
                p_mut["chainAddresses"] = serde_json::to_value(&mutated).unwrap();
                assert!(matches!(
                    verify_auth(&serde_json::to_vec(&p_mut).unwrap(), &opts),
                    Err(AuthError::SignatureInvalid(_))
                ));

                // Add an entry -> SIGNATURE_INVALID
                let mut added = addrs.clone();
                added.insert(
                    "eip155:137".into(),
                    "0x0000000000000000000000000000000000001234".into(),
                );
                let mut p_add = payload.clone();
                p_add["chainAddresses"] = serde_json::to_value(&added).unwrap();
                assert!(matches!(
                    verify_auth(&serde_json::to_vec(&p_add).unwrap(), &opts),
                    Err(AuthError::SignatureInvalid(_))
                ));

                // Remove one entry -> SIGNATURE_INVALID
                let mut removed = addrs.clone();
                let last_key = removed.keys().last().unwrap().clone();
                removed.remove(&last_key);
                let mut p_rem = payload.clone();
                p_rem["chainAddresses"] = serde_json::to_value(&removed).unwrap();
                assert!(matches!(
                    verify_auth(&serde_json::to_vec(&p_rem).unwrap(), &opts),
                    Err(AuthError::SignatureInvalid(_))
                ));

                // Remove chainAddresses completely -> SIGNATURE_INVALID
                let mut p_none = payload.clone();
                p_none.as_object_mut().unwrap().remove("chainAddresses");
                assert!(matches!(
                    verify_auth(&serde_json::to_vec(&p_none).unwrap(), &opts),
                    Err(AuthError::SignatureInvalid(_))
                ));
            }
        }
    }

    #[test]
    fn canonical_32byte_root32_vector() {
        let origin = "https://example.org";
        let nonce = "r0ot32_Test-Nonce_0123456789abcdef012345678";
        let issued_at = "2026-12-08T00:00:00Z";
        let expires_at = "2026-12-08T00:05:00Z";
        let want_priv = "5625fa4f6c532fba755a3013e48ad20c37804f5e09d65de555b2ad6d52976903";
        let want_pub = "afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e";
        let want_digest = "dea092c32ade201e1d0406e345bfa4e358c9230e7a45a3d97f48e9d19eda51e6";
        let want_sig = "b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f726992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3";

        let digest = challenge_digest(
            origin,
            nonce,
            issued_at,
            expires_at,
            AuthAction::Login,
            false,
        )
        .unwrap();
        assert_eq!(hex::encode(digest), want_digest);

        let (got_pub, got_sig) = sign_bip340_zero_aux(want_priv, &digest);
        assert_eq!(got_pub, want_pub);
        assert_eq!(got_sig, want_sig);

        let payload = serde_json::json!({
            "scheme": AUTH_SCHEME,
            "pubkey": want_pub,
            "signature": want_sig,
            "origin": origin,
            "nonce": nonce,
            "issuedAt": issued_at,
            "expiresAt": expires_at,
            "action": "login"
        });
        let raw = serde_json::to_vec(&payload).unwrap();
        let mut opts = VerifyAuthOptions::new(origin);
        opts.now = Some(parse_rfc3339_utc("2026-12-08T00:01:00Z").unwrap());
        let verified = verify_auth(&raw, &opts).unwrap();
        assert_eq!(verified.pubkey, want_pub);
        assert_eq!(verified.digest_hex, want_digest);
    }

    #[test]
    fn strict_json_hardening() {
        let valid_base = r#"{"scheme":"browser-connect-auth/1","pubkey":"879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a","signature":"c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f","origin":"https://lotus.net","nonce":"0123456789abcdef0123456789abcdef","issuedAt":"2026-12-08T00:00:00Z","expiresAt":"2026-12-08T00:05:00Z","action":"login"}"#;
        let mut opts = VerifyAuthOptions::new("https://lotus.net");
        opts.now = Some(parse_rfc3339_utc("2026-12-08T00:01:00Z").unwrap());

        let bad_cases: Vec<Vec<u8>> = vec![
            valid_base
                .replacen(
                    r#""action":"login""#,
                    r#""action":"login","action":"signup""#,
                    1,
                )
                .into_bytes(),
            valid_base
                .replacen(
                    r#""action":"login""#,
                    r#""action":"login","\u0061ction":"login""#,
                    1,
                )
                .into_bytes(),
            valid_base
                .replacen(r#""action":"login""#, r#""action":"login","extra":1"#, 1)
                .into_bytes(),
            valid_base
                .replacen(
                    r#""action":"login""#,
                    r#""action":"login","__proto__":{}"#,
                    1,
                )
                .into_bytes(),
            vec![b' '; 4097],
            vec![b'{', b'"', b'a', b'"', b':', b'"', 0xff, 0xfe, b'"', b'}'],
            format!("{valid_base} {{}}").into_bytes(),
            valid_base
                .replacen(
                    r#""action":"login""#,
                    r#""action":"login","chainAddresses":{"bip122:lotus":"xpi1abc"}"#,
                    1,
                )
                .into_bytes(),
            valid_base
                .replacen(
                    r#""0123456789abcdef0123456789abcdef""#,
                    r#"" 0123456789abcdef0123456789abcdef ""#,
                    1,
                )
                .into_bytes(),
        ];

        for raw in bad_cases {
            assert!(verify_auth(&raw, &opts).is_err());
        }
    }

    #[test]
    fn rejects_retired_mainnet_identities() {
        for retired in ["bip122:lotus", RETIRED_LOTUS_MAINNET_CAIP2] {
            let error = validate_caip2(retired).unwrap_err();
            assert!(error.to_string().contains("identifier is retired"));
        }
    }

    #[test]
    fn timestamps_and_challenge_validation() {
        let mut opts = CreateChallengeOptions::new("https://lotus.net");
        opts.now = Some(Timestamp {
            secs: parse_rfc3339_utc("2026-12-08T01:02:03Z").unwrap().secs,
            micros: 987_654,
        });
        opts.requested_chains = vec![FIXTURE_CAIP2.to_owned()];
        opts.requested_fields = vec!["name".into(), "email".into()];
        opts.required_fields = vec!["email".into()];
        let ch = create_challenge(opts).unwrap();
        assert_eq!(ch.issued_at, "2026-12-08T01:02:03Z");
        assert_eq!(ch.expires_at, "2026-12-08T01:07:03Z");
        assert!(validate_nonce(&ch.nonce).is_ok());

        for ok_ts in [
            "2026-12-08T00:00:00Z",
            "2026-12-08T00:00:00.1Z",
            "2026-12-08T00:00:00.123Z",
            "2026-12-08T00:00:00.123456Z",
        ] {
            assert!(parse_rfc3339_utc(ok_ts).is_ok(), "should accept {ok_ts}");
        }
        for bad_ts in [
            "2026-12-08T00:00:00.1234567Z",
            "2026-12-08T00:00:00+00:00",
            "2026-12-08T00:00:00z",
            "2026-02-30T00:00:00Z",
        ] {
            assert!(parse_rfc3339_utc(bad_ts).is_err(), "should reject {bad_ts}");
        }

        let mut too_long = CreateChallengeOptions::new("https://lotus.net");
        too_long.ttl_secs = 601;
        assert!(create_challenge(too_long).is_err());

        let mut bad_req = CreateChallengeOptions::new("https://lotus.net");
        bad_req.requested_fields = vec!["name".into()];
        bad_req.required_fields = vec!["email".into()];
        assert!(create_challenge(bad_req).is_err());
    }

    #[test]
    fn store_atomic_consumption_and_qr_session_flow() {
        let now = parse_rfc3339_utc("2026-12-08T12:00:00Z").unwrap();
        let store = MemoryChallengeStore::new();
        store.set_now(now);

        let mut c_opts = CreateChallengeOptions::new("https://lotus.net");
        c_opts.now = Some(now);
        let ch = create_challenge(c_opts).unwrap();
        store.put(ch.clone()).unwrap();

        let sk_hex = "6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919";
        let digest = challenge_digest(
            &ch.origin,
            &ch.nonce,
            &ch.issued_at,
            &ch.expires_at,
            ch.action,
            false,
        )
        .unwrap();
        let (pub_hex, sig_hex) = sign_bip340_zero_aux(sk_hex, &digest);
        let raw = serde_json::to_vec(&serde_json::json!({
            "scheme": AUTH_SCHEME,
            "pubkey": pub_hex,
            "signature": sig_hex,
            "origin": ch.origin,
            "nonce": ch.nonce,
            "issuedAt": ch.issued_at,
            "expiresAt": ch.expires_at,
            "action": "login"
        }))
        .unwrap();

        let mut v_opts = VerifyAuthOptions::new("https://lotus.net");
        v_opts.now = Some(now.add_secs(10));
        let verified = verify_auth_with_store(&store, &raw, &v_opts).unwrap();
        assert_eq!(verified.pubkey, pub_hex);
        assert!(matches!(
            verify_auth_with_store(&store, &raw, &v_opts),
            Err(AuthError::ChallengeNotFound(_))
        ));

        // QR session flow
        let qr = MemoryQrSessionStore::new();
        let mut qr_c_opts = CreateChallengeOptions::new("https://lotus.net");
        qr_c_opts.now = Some(now);
        let created = qr
            .create_session(CreateQrSessionOptions {
                challenge: qr_c_opts,
                callback_url: "https://lotus.net/api/auth/callback".into(),
            })
            .unwrap();

        assert!(created.auth_uri.starts_with("lotus-auth://auth/v1?"));
        assert!(!created.auth_uri.contains(&created.poll_token));
        assert!(!created.auth_uri.contains("pollToken"));

        assert!(matches!(
            qr.poll(&created.session_id, "wrong-token", Some(now)),
            Err(AuthError::Unauthorized(_))
        ));
        assert_eq!(
            qr.poll(&created.session_id, &created.poll_token, Some(now))
                .unwrap()
                .status,
            QrSessionStatus::Pending
        );

        let qr_digest = challenge_digest(
            &created.challenge.origin,
            &created.challenge.nonce,
            &created.challenge.issued_at,
            &created.challenge.expires_at,
            created.challenge.action,
            false,
        )
        .unwrap();
        let (qr_pub, qr_sig) = sign_bip340_zero_aux(sk_hex, &qr_digest);
        let cb_raw = serde_json::to_vec(&serde_json::json!({
            "scheme": AUTH_SCHEME,
            "pubkey": qr_pub,
            "signature": qr_sig,
            "origin": created.challenge.origin,
            "nonce": created.challenge.nonce,
            "issuedAt": created.challenge.issued_at,
            "expiresAt": created.challenge.expires_at,
            "action": "login"
        }))
        .unwrap();

        let cb_auth = qr.complete_callback(&cb_raw, &v_opts).unwrap();
        assert_eq!(cb_auth.pubkey, qr_pub);
        // Replay rejected
        assert!(qr.complete_callback(&cb_raw, &v_opts).is_err());

        let poll2 = qr
            .poll(
                &created.session_id,
                &created.poll_token,
                Some(now.add_secs(15)),
            )
            .unwrap();
        assert_eq!(poll2.status, QrSessionStatus::Approved);
        let comp = poll2.completion_token.unwrap();

        assert!(matches!(
            qr.redeem(
                &created.session_id,
                "wrong-token",
                &comp,
                Some(now.add_secs(16))
            ),
            Err(AuthError::Unauthorized(_))
        ));
        let redeemed = qr
            .redeem(
                &created.session_id,
                &created.poll_token,
                &comp,
                Some(now.add_secs(16)),
            )
            .unwrap();
        assert_eq!(redeemed.pubkey, qr_pub);
        // Single-use redeem
        assert!(qr
            .redeem(
                &created.session_id,
                &created.poll_token,
                &comp,
                Some(now.add_secs(17)),
            )
            .is_err());
    }
}
