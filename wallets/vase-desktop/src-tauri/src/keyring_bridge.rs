//! Hardened native OS keyring bridge for Lotus Vase desktop.
//!
//! Security properties:
//! - Hardcoded OS keyring service namespace (`net.lotus.wallet`).
//! - Strict allowlist for account/slot keys (`^device-kek:[a-f0-9]{12,64}$`).
//! - Stores ONLY random 32-byte device KEKs generated in Rust via `OsRng`;
//!   WebView JavaScript can never write arbitrary secrets or read other entries.
//! - Sensitive byte buffers are wrapped in `zeroize::Zeroizing` and never logged.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use rand::rngs::OsRng;
use rand::RngCore;
use std::fmt;
use zeroize::Zeroizing;

/// Hardcoded OS keychain / credential store service namespace.
pub const SERVICE_NAME: &str = "net.lotus.wallet";

/// Exact byte length of every device Key Encryption Key (KEK).
pub const KEK_BYTE_LEN: usize = 32;

const SLOT_PREFIX: &str = "device-kek:";
const SLOT_HEX_MIN_LEN: usize = 12;
const SLOT_HEX_MAX_LEN: usize = 64;

/// Probe slot used only for non-destructive availability checks.
const AVAILABILITY_PROBE_SLOT: &str = "device-kek:000000000000";

/// Errors returned by the keyring bridge. Never contains secret material.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeyringError {
    InvalidSlot,
    Unavailable(String),
    CorruptedEntry,
    Backend(String),
}

impl fmt::Display for KeyringError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSlot => write!(
                f,
                "Invalid keyring slot. Expected format: device-kek:<12..64 lowercase hex chars>."
            ),
            Self::Unavailable(msg) => write!(f, "OS keyring is unavailable: {msg}"),
            Self::CorruptedEntry => {
                write!(f, "Stored keyring device KEK has an invalid format or length.")
            }
            Self::Backend(msg) => write!(f, "OS keyring operation failed: {msg}"),
        }
    }
}

impl std::error::Error for KeyringError {}

/// Validates that `slot` matches `^device-kek:[a-f0-9]{12,64}$`.
pub fn validate_slot(slot: &str) -> Result<(), KeyringError> {
    let Some(suffix) = slot.strip_prefix(SLOT_PREFIX) else {
        return Err(KeyringError::InvalidSlot);
    };
    let len = suffix.len();
    if !(SLOT_HEX_MIN_LEN..=SLOT_HEX_MAX_LEN).contains(&len) {
        return Err(KeyringError::InvalidSlot);
    }
    if !suffix
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(KeyringError::InvalidSlot);
    }
    Ok(())
}

/// Low-level storage backend trait for dependency injection in tests.
pub trait KeyringBackend: Send + Sync {
    fn is_available(&self) -> bool;
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Zeroizing<String>>, KeyringError>;
    fn set_secret(&self, service: &str, account: &str, secret: &str) -> Result<(), KeyringError>;
    fn delete_secret(&self, service: &str, account: &str) -> Result<bool, KeyringError>;
}

/// Production backend backed by the native OS keychain / credential manager.
#[derive(Debug, Default, Clone, Copy)]
pub struct OsKeyringBackend;

impl OsKeyringBackend {
    fn map_err(err: keyring::Error) -> KeyringError {
        match err {
            keyring::Error::NoStorageAccess(inner) => KeyringError::Unavailable(inner.to_string()),
            keyring::Error::PlatformFailure(inner) => KeyringError::Unavailable(inner.to_string()),
            other => KeyringError::Backend(other.to_string()),
        }
    }
}

impl KeyringBackend for OsKeyringBackend {
    fn is_available(&self) -> bool {
        let Ok(entry) = keyring::Entry::new(SERVICE_NAME, AVAILABILITY_PROBE_SLOT) else {
            return false;
        };
        match entry.get_password() {
            Ok(mut secret) => {
                zeroize::Zeroize::zeroize(&mut secret);
                true
            }
            Err(keyring::Error::NoEntry) => true,
            Err(_) => false,
        }
    }

    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Zeroizing<String>>, KeyringError> {
        let entry = keyring::Entry::new(service, account).map_err(Self::map_err)?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(Zeroizing::new(secret))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(Self::map_err(err)),
        }
    }

    fn set_secret(&self, service: &str, account: &str, secret: &str) -> Result<(), KeyringError> {
        let entry = keyring::Entry::new(service, account).map_err(Self::map_err)?;
        entry.set_password(secret).map_err(Self::map_err)
    }

    fn delete_secret(&self, service: &str, account: &str) -> Result<bool, KeyringError> {
        let entry = keyring::Entry::new(service, account).map_err(Self::map_err)?;
        match entry.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(err) => Err(Self::map_err(err)),
        }
    }
}

/// High-level device KEK service enforcing namespace, slot allowlist, and KEK format.
pub struct KeyringService<B: KeyringBackend> {
    backend: B,
}

impl<B: KeyringBackend> KeyringService<B> {
    pub fn new(backend: B) -> Self {
        Self { backend }
    }

    pub fn is_available(&self) -> bool {
        self.backend.is_available()
    }

    /// Returns the existing 32-byte device KEK (base64url, no padding) for `slot`,
    /// or generates and stores a new random 32-byte KEK via `OsRng`.
    pub fn get_or_create_kek(&self, slot: &str) -> Result<Zeroizing<String>, KeyringError> {
        validate_slot(slot)?;
        if let Some(existing) = self.get_kek(slot)? {
            return Ok(existing);
        }
        let mut raw = Zeroizing::new([0u8; KEK_BYTE_LEN]);
        OsRng.fill_bytes(&mut *raw);
        let encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(*raw));
        self.backend.set_secret(SERVICE_NAME, slot, &encoded)?;
        Ok(encoded)
    }

    /// Reads an existing 32-byte device KEK (base64url, no padding) for `slot`.
    pub fn get_kek(&self, slot: &str) -> Result<Option<Zeroizing<String>>, KeyringError> {
        validate_slot(slot)?;
        let Some(encoded) = self.backend.get_secret(SERVICE_NAME, slot)? else {
            return Ok(None);
        };
        let decoded = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(encoded.as_bytes())
                .map_err(|_| KeyringError::CorruptedEntry)?,
        );
        if decoded.len() != KEK_BYTE_LEN {
            return Err(KeyringError::CorruptedEntry);
        }
        Ok(Some(encoded))
    }

    /// Deletes the device KEK stored at `slot`. Returns `true` if an entry existed.
    pub fn delete_kek(&self, slot: &str) -> Result<bool, KeyringError> {
        validate_slot(slot)?;
        self.backend.delete_secret(SERVICE_NAME, slot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MemoryKeyringBackend {
        entries: Mutex<HashMap<(String, String), String>>,
        available: bool,
    }

    impl MemoryKeyringBackend {
        fn available() -> Self {
            Self {
                entries: Mutex::new(HashMap::new()),
                available: true,
            }
        }

        fn unavailable() -> Self {
            Self {
                entries: Mutex::new(HashMap::new()),
                available: false,
            }
        }

        fn insert_raw(&self, service: &str, account: &str, value: &str) {
            self.entries
                .lock()
                .expect("lock")
                .insert((service.to_string(), account.to_string()), value.to_string());
        }

        fn keys(&self) -> Vec<(String, String)> {
            self.entries.lock().expect("lock").keys().cloned().collect()
        }
    }

    impl KeyringBackend for MemoryKeyringBackend {
        fn is_available(&self) -> bool {
            self.available
        }

        fn get_secret(
            &self,
            service: &str,
            account: &str,
        ) -> Result<Option<Zeroizing<String>>, KeyringError> {
            if !self.available {
                return Err(KeyringError::Unavailable("headless test backend".into()));
            }
            let guard = self.entries.lock().expect("lock");
            Ok(guard
                .get(&(service.to_string(), account.to_string()))
                .cloned()
                .map(Zeroizing::new))
        }

        fn set_secret(
            &self,
            service: &str,
            account: &str,
            secret: &str,
        ) -> Result<(), KeyringError> {
            if !self.available {
                return Err(KeyringError::Unavailable("headless test backend".into()));
            }
            self.entries
                .lock()
                .expect("lock")
                .insert((service.to_string(), account.to_string()), secret.to_string());
            Ok(())
        }

        fn delete_secret(&self, service: &str, account: &str) -> Result<bool, KeyringError> {
            if !self.available {
                return Err(KeyringError::Unavailable("headless test backend".into()));
            }
            Ok(self
                .entries
                .lock()
                .expect("lock")
                .remove(&(service.to_string(), account.to_string()))
                .is_some())
        }
    }

    #[test]
    fn validate_slot_accepts_strict_allowlist_and_rejects_arbitrary_keys() {
        assert!(validate_slot("device-kek:0123456789ab").is_ok());
        assert!(validate_slot(&format!("device-kek:{}", "a".repeat(64))).is_ok());

        let invalid = [
            "",
            "device-kek:",
            "device-kek:0123456789a",              // 11 chars (too short)
            &format!("device-kek:{}", "a".repeat(65)), // 65 chars (too long)
            "device-kek:0123456789AB",             // uppercase hex
            "device-kek:0123456789ag",             // non-hex char
            "device-kek:../etc/passwd",            // traversal
            "device-kek:0123456789ab ",            // trailing space
            "other-prefix:0123456789ab",           // wrong prefix
            "chrome-safe-storage",                 // arbitrary keychain entry
            "login",                               // arbitrary keychain entry
        ];
        for bad in invalid {
            assert_eq!(
                validate_slot(bad),
                Err(KeyringError::InvalidSlot),
                "expected InvalidSlot for {bad:?}"
            );
        }
    }

    #[test]
    fn get_or_create_kek_generates_32_byte_kek_under_hardcoded_service() {
        let backend = MemoryKeyringBackend::available();
        let service = KeyringService::new(backend);
        let slot = "device-kek:0123456789abcdef0123456789abcdef";

        assert!(service.is_available());
        assert_eq!(service.get_kek(slot).unwrap(), None);

        let created = service.get_or_create_kek(slot).unwrap();
        let decoded = URL_SAFE_NO_PAD.decode(created.as_bytes()).unwrap();
        assert_eq!(decoded.len(), KEK_BYTE_LEN);

        // Subsequent calls return the exact same KEK.
        let fetched = service.get_kek(slot).unwrap().unwrap();
        assert_eq!(*fetched, *created);
        let fetched_again = service.get_or_create_kek(slot).unwrap();
        assert_eq!(*fetched_again, *created);

        // Verify hardcoded service namespace.
        let keys = service.backend.keys();
        assert_eq!(keys, vec![(SERVICE_NAME.to_string(), slot.to_string())]);
    }

    #[test]
    fn distinct_slots_get_distinct_random_keks() {
        let service = KeyringService::new(MemoryKeyringBackend::available());
        let kek1 = service
            .get_or_create_kek("device-kek:1111111111111111")
            .unwrap();
        let kek2 = service
            .get_or_create_kek("device-kek:2222222222222222")
            .unwrap();
        assert_ne!(*kek1, *kek2);
    }

    #[test]
    fn delete_kek_removes_existing_and_is_idempotent() {
        let service = KeyringService::new(MemoryKeyringBackend::available());
        let slot = "device-kek:abcdef0123456789";

        assert!(!service.delete_kek(slot).unwrap());
        let _ = service.get_or_create_kek(slot).unwrap();
        assert!(service.delete_kek(slot).unwrap());
        assert_eq!(service.get_kek(slot).unwrap(), None);
        assert!(!service.delete_kek(slot).unwrap());
    }

    #[test]
    fn corrupted_kek_length_or_encoding_is_rejected() {
        let backend = MemoryKeyringBackend::available();
        let slot_short = "device-kek:aaaaaaaaaaaa";
        let slot_bad_b64 = "device-kek:bbbbbbbbbbbb";
        backend.insert_raw(SERVICE_NAME, slot_short, &URL_SAFE_NO_PAD.encode([7u8; 16]));
        backend.insert_raw(SERVICE_NAME, slot_bad_b64, "!!!not-base64url!!!");

        let service = KeyringService::new(backend);
        assert_eq!(
            service.get_kek(slot_short),
            Err(KeyringError::CorruptedEntry)
        );
        assert_eq!(
            service.get_kek(slot_bad_b64),
            Err(KeyringError::CorruptedEntry)
        );
    }

    #[test]
    fn unavailable_backend_reports_unavailable_cleanly() {
        let service = KeyringService::new(MemoryKeyringBackend::unavailable());
        let slot = "device-kek:deadbeefcafebabe";
        assert!(!service.is_available());
        assert!(matches!(
            service.get_or_create_kek(slot),
            Err(KeyringError::Unavailable(_))
        ));
        assert!(matches!(
            service.get_kek(slot),
            Err(KeyringError::Unavailable(_))
        ));
        assert!(matches!(
            service.delete_kek(slot),
            Err(KeyringError::Unavailable(_))
        ));
    }
}
