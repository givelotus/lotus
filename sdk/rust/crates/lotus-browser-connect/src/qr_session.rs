//! Optional cross-device QR session store (`POST callback` -> `GET poll` -> `Redeem`).
//!
//! Security invariant (C4 / C20):
//! - `poll_token` is a separate server-generated initiating-browser secret NEVER
//!   encoded into `lotus-auth://auth/v1?...` URIs.
//! - `complete_callback` authenticates SOLELY via `nonce` + BIP-340 proof (no
//!   desktop cookie or `poll_token` required).
//! - `poll` and `redeem` REQUIRE the desktop-private `poll_token` (constant-time
//!   SHA-256 comparison), preventing QR shoulder-surfing session hijack.

use std::collections::HashMap;
use std::sync::Mutex;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use url::Url;

use crate::timestamp::{parse_rfc3339_utc, Timestamp};
use crate::{
    constant_time_eq, create_challenge, is_loopback_host, normalize_origin, parse_auth_result,
    validate_nonce, verify_auth_result, AuthError, Challenge, CreateChallengeOptions,
    VerifiedAuth, VerifyAuthOptions,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum QrSessionStatus {
    Pending,
    Approved,
    Expired,
}

#[derive(Debug, Clone)]
pub struct CreateQrSessionOptions {
    pub challenge: CreateChallengeOptions,
    pub callback_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrSessionCreated {
    pub session_id: String,
    pub poll_token: String,
    pub auth_uri: String,
    pub challenge: Challenge,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPollResult {
    pub status: QrSessionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completion_token: Option<String>,
}

/// Validate that `callback_url` is an HTTPS URL (or loopback HTTP when
/// `allow_loopback_http` is true) on the exact same origin as `expected_origin`,
/// with no credentials or fragment.
pub fn validate_callback_url(
    callback_url: &str,
    expected_origin: &str,
    allow_loopback_http: bool,
) -> Result<String, AuthError> {
    let canonical_origin = normalize_origin(expected_origin, allow_loopback_http)?;
    if callback_url.is_empty()
        || callback_url.len() > 2048
        || callback_url.trim() != callback_url
    {
        return Err(AuthError::InvalidChallenge("Invalid callback URL.".into()));
    }
    let parsed = Url::parse(callback_url)
        .map_err(|_| AuthError::InvalidChallenge("Invalid callback URL.".into()))?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        return Err(AuthError::InvalidChallenge("Invalid callback URL.".into()));
    }
    let scheme = parsed.scheme();
    let host = parsed
        .host_str()
        .ok_or_else(|| AuthError::InvalidChallenge("Invalid callback URL.".into()))?;
    let is_https = scheme == "https";
    let is_loopback = allow_loopback_http && scheme == "http" && is_loopback_host(host);
    if !is_https && !is_loopback {
        return Err(AuthError::InvalidChallenge(
            "Callback URL must use HTTPS.".into(),
        ));
    }
    let mut cb_origin = format!("{scheme}://{host}");
    if let Some(port) = parsed.port() {
        let is_default = (scheme == "https" && port == 443) || (scheme == "http" && port == 80);
        if !is_default {
            cb_origin.push(':');
            cb_origin.push_str(&port.to_string());
        }
    }
    if cb_origin != canonical_origin {
        return Err(AuthError::OriginMismatch(
            "Callback URL origin does not match challenge origin.".into(),
        ));
    }
    Ok(callback_url.to_owned())
}

/// Build a `lotus-auth://auth/v1?...` URI for a challenge and validated
/// same-origin callback URL. NEVER encodes any desktop-private `poll_token`.
pub fn build_lotus_auth_uri(
    challenge: &Challenge,
    callback_url: &str,
    allow_loopback_http: bool,
) -> Result<String, AuthError> {
    validate_callback_url(callback_url, &challenge.origin, allow_loopback_http)?;
    let mut url = Url::parse("lotus-auth://auth/v1")
        .map_err(|_| AuthError::InvalidChallenge("Failed to build lotus-auth URI.".into()))?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("origin", &challenge.origin);
        q.append_pair("nonce", &challenge.nonce);
        q.append_pair("issuedAt", &challenge.issued_at);
        q.append_pair("expiresAt", &challenge.expires_at);
        q.append_pair("action", challenge.action.as_str());
        q.append_pair("callback", callback_url);
        if let Some(ref stmt) = challenge.statement {
            q.append_pair("statement", stmt);
        }
        if !challenge.requested_chains.is_empty() {
            q.append_pair("requestedChains", &challenge.requested_chains.join(","));
        }
        if !challenge.requested_fields.is_empty() {
            q.append_pair("requestedFields", &challenge.requested_fields.join(","));
        }
        if !challenge.required_fields.is_empty() {
            q.append_pair("requiredFields", &challenge.required_fields.join(","));
        }
    }
    Ok(url.into())
}

pub trait QrSessionStore: Send + Sync {
    fn create_session(&self, opts: CreateQrSessionOptions) -> Result<QrSessionCreated, AuthError>;
    fn complete_callback(
        &self,
        raw_json: &[u8],
        opts: &VerifyAuthOptions,
    ) -> Result<VerifiedAuth, AuthError>;
    fn poll(
        &self,
        session_id: &str,
        poll_token: &str,
        now: Option<Timestamp>,
    ) -> Result<QrPollResult, AuthError>;
    fn redeem(
        &self,
        session_id: &str,
        poll_token: &str,
        completion_token: &str,
        now: Option<Timestamp>,
    ) -> Result<VerifiedAuth, AuthError>;
}

struct QrSessionEntry {
    challenge: Challenge,
    expires_at: Timestamp,
    poll_token_digest: [u8; 32],
    approved: bool,
    claimed: bool,
    completion_token: Option<String>,
    completion_digest: [u8; 32],
    verified: Option<VerifiedAuth>,
}

struct QrStoreInner {
    by_session_id: HashMap<String, QrSessionEntry>,
    nonce_to_session_id: HashMap<String, String>,
}

/// Thread-safe in-memory [`QrSessionStore`].
pub struct MemoryQrSessionStore {
    inner: Mutex<QrStoreInner>,
}

impl Default for MemoryQrSessionStore {
    fn default() -> Self {
        Self::new()
    }
}

impl MemoryQrSessionStore {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(QrStoreInner {
                by_session_id: HashMap::new(),
                nonce_to_session_id: HashMap::new(),
            }),
        }
    }

    fn prune(inner: &mut QrStoreInner, now: Timestamp) {
        let expired_ids: Vec<(String, String)> = inner
            .by_session_id
            .iter()
            .filter(|(_, e)| now > e.expires_at || e.claimed)
            .map(|(id, e)| (id.clone(), e.challenge.nonce.clone()))
            .collect();
        for (id, nonce) in expired_ids {
            inner.by_session_id.remove(&id);
            inner.nonce_to_session_id.remove(&nonce);
        }
    }
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(input);
    hasher.finalize().into()
}

impl QrSessionStore for MemoryQrSessionStore {
    fn create_session(&self, opts: CreateQrSessionOptions) -> Result<QrSessionCreated, AuthError> {
        let allow_loopback = opts.challenge.allow_loopback_http;
        let now = opts.challenge.now.unwrap_or_else(Timestamp::now);
        let challenge = create_challenge(opts.challenge)?;
        let auth_uri = build_lotus_auth_uri(&challenge, &opts.callback_url, allow_loopback)?;
        let expires_at = parse_rfc3339_utc(&challenge.expires_at)?;

        let mut sid_raw = [0u8; 16];
        let mut poll_raw = [0u8; 32];
        getrandom::getrandom(&mut sid_raw)
            .map_err(|e| AuthError::Internal(format!("getrandom session_id: {e}")))?;
        getrandom::getrandom(&mut poll_raw)
            .map_err(|e| AuthError::Internal(format!("getrandom poll_token: {e}")))?;

        let session_id = hex::encode(sid_raw);
        let poll_token = URL_SAFE_NO_PAD.encode(poll_raw);
        let poll_token_digest = sha256_bytes(poll_token.as_bytes());

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AuthError::Internal("lock poisoned".into()))?;
        Self::prune(&mut inner, now);
        inner
            .nonce_to_session_id
            .insert(challenge.nonce.clone(), session_id.clone());
        inner.by_session_id.insert(
            session_id.clone(),
            QrSessionEntry {
                challenge: challenge.clone(),
                expires_at,
                poll_token_digest,
                approved: false,
                claimed: false,
                completion_token: None,
                completion_digest: [0u8; 32],
                verified: None,
            },
        );

        Ok(QrSessionCreated {
            session_id,
            poll_token,
            auth_uri,
            challenge,
        })
    }

    fn complete_callback(
        &self,
        raw_json: &[u8],
        opts: &VerifyAuthOptions,
    ) -> Result<VerifiedAuth, AuthError> {
        let result = parse_auth_result(raw_json, opts.max_json_bytes)?;
        validate_nonce(&result.nonce)?;
        let now = opts.now.unwrap_or_else(Timestamp::now);

        // Atomically consume the nonce mapping before verifying the signature.
        let (session_id, stored_challenge, expires_at) = {
            let mut inner = self
                .inner
                .lock()
                .map_err(|_| AuthError::Internal("lock poisoned".into()))?;
            let Some(sid) = inner.nonce_to_session_id.remove(&result.nonce) else {
                return Err(AuthError::ChallengeNotFound(
                    "QR authentication challenge is invalid, expired, or already consumed.".into(),
                ));
            };
            let Some(entry) = inner.by_session_id.get(&sid) else {
                return Err(AuthError::ChallengeNotFound(
                    "QR authentication session not found.".into(),
                ));
            };
            (sid, entry.challenge.clone(), entry.expires_at)
        };

        if now > expires_at {
            return Err(AuthError::ChallengeNotFound(
                "QR authentication challenge has expired.".into(),
            ));
        }

        let expected_origin = if opts.expected_origin.is_empty() {
            stored_challenge.origin.clone()
        } else if opts.expected_origin != stored_challenge.origin {
            return Err(AuthError::OriginMismatch(
                "Stored challenge origin does not match expected origin.".into(),
            ));
        } else {
            opts.expected_origin.clone()
        };

        let verify_opts = VerifyAuthOptions {
            expected_origin,
            expected_nonce: Some(stored_challenge.nonce.clone()),
            expected_action: Some(stored_challenge.action),
            expected_issued_at: Some(stored_challenge.issued_at.clone()),
            expected_expires_at: Some(stored_challenge.expires_at.clone()),
            allow_loopback_http: opts.allow_loopback_http,
            now: Some(now),
            max_json_bytes: opts.max_json_bytes,
        };

        let verified = verify_auth_result(result, &verify_opts)?;

        let mut comp_raw = [0u8; 32];
        getrandom::getrandom(&mut comp_raw)
            .map_err(|e| AuthError::Internal(format!("getrandom completion_token: {e}")))?;
        let completion_token = URL_SAFE_NO_PAD.encode(comp_raw);
        let completion_digest = sha256_bytes(completion_token.as_bytes());

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AuthError::Internal("lock poisoned".into()))?;
        let Some(entry) = inner.by_session_id.get_mut(&session_id) else {
            return Err(AuthError::ChallengeNotFound(
                "QR authentication session is no longer active.".into(),
            ));
        };
        if entry.claimed || entry.approved || now > entry.expires_at {
            return Err(AuthError::ChallengeNotFound(
                "QR authentication session is no longer active.".into(),
            ));
        }
        entry.approved = true;
        entry.completion_token = Some(completion_token);
        entry.completion_digest = completion_digest;
        entry.verified = Some(verified.clone());

        Ok(verified)
    }

    fn poll(
        &self,
        session_id: &str,
        poll_token: &str,
        now: Option<Timestamp>,
    ) -> Result<QrPollResult, AuthError> {
        if session_id.is_empty() || poll_token.is_empty() {
            return Err(AuthError::Unauthorized(
                "session_id and poll_token are required.".into(),
            ));
        }
        let current = now.unwrap_or_else(Timestamp::now);
        let got_digest = sha256_bytes(poll_token.as_bytes());

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AuthError::Internal("lock poisoned".into()))?;
        let Some(entry) = inner.by_session_id.get(session_id) else {
            return Ok(QrPollResult {
                status: QrSessionStatus::Expired,
                completion_token: None,
            });
        };
        if !constant_time_eq(&entry.poll_token_digest, &got_digest) {
            return Err(AuthError::Unauthorized("Invalid poll_token.".into()));
        }
        if entry.claimed || current > entry.expires_at {
            let nonce = entry.challenge.nonce.clone();
            inner.by_session_id.remove(session_id);
            inner.nonce_to_session_id.remove(&nonce);
            return Ok(QrPollResult {
                status: QrSessionStatus::Expired,
                completion_token: None,
            });
        }
        if !entry.approved {
            return Ok(QrPollResult {
                status: QrSessionStatus::Pending,
                completion_token: None,
            });
        }
        Ok(QrPollResult {
            status: QrSessionStatus::Approved,
            completion_token: entry.completion_token.clone(),
        })
    }

    fn redeem(
        &self,
        session_id: &str,
        poll_token: &str,
        completion_token: &str,
        now: Option<Timestamp>,
    ) -> Result<VerifiedAuth, AuthError> {
        if session_id.is_empty() || poll_token.is_empty() || completion_token.is_empty() {
            return Err(AuthError::Unauthorized(
                "session_id, poll_token, and completion_token are required.".into(),
            ));
        }
        let current = now.unwrap_or_else(Timestamp::now);
        let got_poll = sha256_bytes(poll_token.as_bytes());
        let got_comp = sha256_bytes(completion_token.as_bytes());

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AuthError::Internal("lock poisoned".into()))?;
        let Some(entry) = inner.by_session_id.get(session_id) else {
            return Err(AuthError::ChallengeNotFound(
                "QR session is expired or already redeemed.".into(),
            ));
        };
        if entry.claimed || current > entry.expires_at {
            let nonce = entry.challenge.nonce.clone();
            inner.by_session_id.remove(session_id);
            inner.nonce_to_session_id.remove(&nonce);
            return Err(AuthError::ChallengeNotFound(
                "QR session is expired or already redeemed.".into(),
            ));
        }
        if !constant_time_eq(&entry.poll_token_digest, &got_poll) {
            return Err(AuthError::Unauthorized("Invalid poll_token.".into()));
        }
        if !entry.approved || entry.verified.is_none() {
            return Err(AuthError::ChallengeNotFound(
                "QR session has not been approved yet.".into(),
            ));
        }
        if !constant_time_eq(&entry.completion_digest, &got_comp) {
            return Err(AuthError::Unauthorized("Invalid completion_token.".into()));
        }

        let entry = inner.by_session_id.remove(session_id).expect("checked");
        inner.nonce_to_session_id.remove(&entry.challenge.nonce);
        Ok(entry.verified.expect("checked"))
    }
}
