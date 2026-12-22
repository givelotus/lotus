//! Candidate P04 header hashing and target encoding.

use std::convert::TryInto;

use eyre::{bail, Result};

pub const HEADER_LEN: usize = 134;
pub const NONCE_OFFSET: usize = 42;
pub const BODY_OFFSET: usize = 50;

/// The three header hash labels, as the node's `TagView`
/// (`src/lotus_v2/tagged_hash.cpp`) names them. Each tagged hash is
/// `BLAKE3(label || 00 || payload)`.
pub const BODY_LABEL: &str = "Lotus/header/body";
pub const WORK_LABEL: &str = "Lotus/header/work";
pub const ID_LABEL: &str = "Lotus/blockid";

fn tagged_hash(tag: &str, payload: &[u8]) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(tag.as_bytes());
    hasher.update(&[0]);
    hasher.update(payload);
    *hasher.finalize().as_bytes()
}

/// Returns BodyHash, WorkHash, and BlockID in consensus byte order.
/// `chain_id` is an explicit chain-manifest input; no network value is assumed.
pub fn hashes(header: &[u8], chain_id: &[u8; 32]) -> Result<([u8; 32], [u8; 32], [u8; 32])> {
    if header.len() != HEADER_LEN {
        bail!("V2 header must be exactly {HEADER_LEN} bytes");
    }
    let mut body_payload = [0u8; 116];
    body_payload[..32].copy_from_slice(chain_id);
    body_payload[32..].copy_from_slice(&header[BODY_OFFSET..]);
    let body_hash = tagged_hash(BODY_LABEL, &body_payload);
    let (work_hash, block_id) = work_and_id(header, &body_hash);
    Ok((body_hash, work_hash, block_id))
}

/// WorkHash and BlockID from the first 50 header bytes (parent id, bits,
/// time, nonce) and a BodyHash already computed for this header.
pub fn work_and_id(header: &[u8], body_hash: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    let mut work_payload = [0u8; 50];
    work_payload[..18].copy_from_slice(&header[32..BODY_OFFSET]);
    work_payload[18..].copy_from_slice(body_hash);
    let work_hash = tagged_hash(WORK_LABEL, &work_payload);

    let mut id_payload = [0u8; 64];
    id_payload[..32].copy_from_slice(&header[..32]);
    id_payload[32..].copy_from_slice(&work_hash);
    (work_hash, tagged_hash(ID_LABEL, &id_payload))
}

/// A BlockID as the node prints it: the 32 bytes reversed into big-endian
/// hexadecimal order (matching `getblockhash` and `rpc_genesis_byte_order:
/// "reverse-native"`). Because both display hex and little-endian numeric order
/// place the most-significant byte first, lower ids sort earlier.
pub fn id_to_display_hex(id: &[u8; 32]) -> String {
    let mut bytes = *id;
    bytes.reverse();
    hex::encode(bytes)
}

/// Compare the raw 32-byte hashes as little-endian unsigned integers.
pub fn meets_target(block_id: &[u8; 32], target: &[u8; 32]) -> bool {
    block_id.iter().rev().cmp(target.iter().rev()).is_le()
}

/// Offset of the compact target `bits:u32` in the header.
pub const BITS_OFFSET: usize = 32;

/// Encode a 32-byte little-endian target as P04 compact bits, as the node's
/// `EncodeTarget` (`src/lotus_v2/header.cpp`) does. Zero encodes as 0.
pub fn encode_compact(target: &[u8; 32]) -> u32 {
    let Some(top) = target.iter().rposition(|byte| *byte != 0) else {
        return 0;
    };
    let mut exponent = top as u32 + 1;
    let mut mantissa = if exponent <= 3 {
        let value = target[..=top]
            .iter()
            .rev()
            .fold(0u32, |value, byte| (value << 8) | u32::from(*byte));
        value << (8 * (3 - exponent))
    } else {
        (u32::from(target[top]) << 16)
            | (u32::from(target[top - 1]) << 8)
            | u32::from(target[top - 2])
    };
    if mantissa & 0x0080_0000 != 0 {
        mantissa >>= 8;
        exponent += 1;
    }
    (exponent << 24) | mantissa
}

/// Decode P04 compact bits into a 32-byte little-endian target.
///
/// e is the high byte and m the low 23 bits; the sign bit (0x00800000) must be
/// zero. T = m >> 8*(3-e) when e <= 3, else m << 8*(e-3). Zero, values wider
/// than 256 bits and non-canonical bits (those that [`encode_compact`] does
/// not give back from their own target) are rejected, as the node's
/// `DecodeTarget` rejects them. The proof-of-work limit is checked by
/// [`decode_compact_within`].
pub fn decode_compact(bits: u32) -> Result<[u8; 32]> {
    if bits & 0x0080_0000 != 0 {
        bail!("compact target {bits:08x} has the sign bit set");
    }
    let exponent = (bits >> 24) as usize;
    let mantissa = bits & 0x007f_ffff;
    let mut target = [0u8; 32];
    if exponent <= 3 {
        let value = mantissa >> (8 * (3 - exponent));
        target[..4].copy_from_slice(&value.to_le_bytes());
    } else {
        let shift = exponent - 3;
        for (i, byte) in mantissa.to_le_bytes()[..3].iter().enumerate() {
            if *byte == 0 {
                continue;
            }
            if i + shift >= 32 {
                bail!("compact target {bits:08x} overflows 256 bits");
            }
            target[i + shift] = *byte;
        }
    }
    if target.iter().all(|byte| *byte == 0) {
        bail!("compact target {bits:08x} decodes to zero");
    }
    let canonical = encode_compact(&target);
    if canonical != bits {
        bail!("compact target {bits:08x} is not canonical (the node writes {canonical:08x})");
    }
    Ok(target)
}

/// [`decode_compact`], and the target must be at or below `limit` (a 32-byte
/// little-endian target, such as the network's proof-of-work limit), as the
/// node's `DecodeTarget` requires.
pub fn decode_compact_within(bits: u32, limit: &[u8; 32]) -> Result<[u8; 32]> {
    let target = decode_compact(bits)?;
    if !meets_target(&target, limit) {
        bail!(
            "compact target {bits:08x} is above the limit {}",
            target_to_rpc_hex(limit)
        );
    }
    Ok(target)
}

/// The compact bits stored in a header, read as little-endian u32.
pub fn header_bits(header: &[u8; HEADER_LEN]) -> u32 {
    u32::from_le_bytes(header[BITS_OFFSET..BITS_OFFSET + 4].try_into().unwrap())
}

/// Parse a 64-character RPC target string into raw little-endian bytes.
///
/// The daemon prints targets as a big-endian hexadecimal integer
/// (`getchainconfig` reports `targetbyteorder: "big"`), the reverse of the
/// raw bytes that P04 compares against BlockID.
pub fn target_from_rpc_hex(text: &str) -> Result<[u8; 32]> {
    if text.len() != 64 {
        bail!("RPC target must be 64 hex characters, got {}", text.len());
    }
    let mut bytes: [u8; 32] = hex::decode(text)?.try_into().unwrap();
    bytes.reverse();
    Ok(bytes)
}

/// The inverse of [`target_from_rpc_hex`].
pub fn target_to_rpc_hex(target: &[u8; 32]) -> String {
    let mut bytes = *target;
    bytes.reverse();
    hex::encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_noncanonical_header_length() {
        assert!(hashes(&[0; HEADER_LEN - 1], &[0; 32]).is_err());
        assert!(hashes(&[0; HEADER_LEN + 1], &[0; 32]).is_err());
    }

    #[test]
    fn nonce_changes_work_and_block_id_but_not_body() {
        let mut header = [0u8; HEADER_LEN];
        header[BODY_OFFSET..BODY_OFFSET + 4].copy_from_slice(&2u32.to_le_bytes());
        let first = hashes(&header, &[7; 32]).unwrap();
        header[NONCE_OFFSET] = 1;
        let second = hashes(&header, &[7; 32]).unwrap();
        assert_eq!(first.0, second.0);
        assert_ne!(first.1, second.1);
        assert_ne!(first.2, second.2);
    }

    #[test]
    fn target_is_inclusive_little_endian() {
        let mut id = [0u8; 32];
        id[0] = 1;
        let mut target = [0u8; 32];
        target[1] = 1;
        assert!(meets_target(&id, &id));
        assert!(meets_target(&id, &target));
        assert!(!meets_target(&target, &id));
    }

    #[test]
    fn independent_p04_vector() {
        let chain_id: [u8; 32] = std::array::from_fn(|index| index as u8);
        let mut header = hex::decode(concat!(
            "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f",
            "ffff001d0605040302010f0e0d0c0b0a0908020000008877665544332211",
            "00ffeeddccbbaa99404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f",
            "606162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f"
        ))
        .unwrap();
        let first = hashes(&header, &chain_id).unwrap();
        assert_eq!(
            hex::encode(first.0),
            "8ee4abc42bca870a3b99433d251a1bf430fb6f979a094002db90ecf5f8f9bd7f"
        );
        assert_eq!(
            hex::encode(first.1),
            "7fd992ed7a2a1230110fbc1bbdc651f93167e7d3eea4d5a6bb589dbf1292182e"
        );
        assert_eq!(
            hex::encode(first.2),
            "b59c18dad28423fc49c5dc611fb690319a87c3c4fcfd3bf5b40779afa18d84a2"
        );
        header[NONCE_OFFSET] = 0x10;
        let second = hashes(&header, &chain_id).unwrap();
        assert_eq!(second.0, first.0);
        assert_eq!(
            hex::encode(second.1),
            "ed69366386529aa6cfc11e2b667270cb0b69e306a4d42073c4e88f96e721fa72"
        );
        assert_eq!(
            hex::encode(second.2),
            "942943a3478d45e7f9efef7b912dfd2f91de1cd83ffcf056415777d912bd64d4"
        );
    }

    /// The regtest genesis block of the reset node: its header from
    /// `test/functional/test_framework/blocktools.py` and the chain id of
    /// "Lotus regtest". The node prints the id byte-reversed, so
    /// `getblockhash 0` is `40c4d549...33a5`.
    #[test]
    fn reset_regtest_genesis_block_id() {
        let header = hex::decode(concat!(
            "0000000000000000000000000000000000000000000000000000000000000000",
            "ffff7f20dae5494d00000100000000000000020000",
            "00fe000000000000000000000000000000",
            "c4d11d3dea01f1f8504bd7eda30ef112c3c4ad928cc1fb0d908f559a33bc48b4",
            "e4296fc83db7d7299f9a7a0f0c1b3db04b2932b6af2e818f321da0c0907ef638"
        ))
        .unwrap();
        let chain_id: [u8; 32] =
            hex::decode("244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a")
                .unwrap()
                .try_into()
                .unwrap();
        let id = hashes(&header, &chain_id).unwrap().2;
        assert_eq!(
            id_to_display_hex(&id),
            "40c4d549e3c74ebfafa991bdee3f79ef5dedf6d3179964821d5c5e4cf93f33a5"
        );
    }

    #[test]
    fn compact_decoding_follows_p04() {
        // Regtest powLimit 0x7fffff << 8*(0x20-3): top byte 0x7f.
        let regtest = decode_compact(0x207f_ffff).unwrap();
        assert_eq!(regtest[31], 0x7f);
        assert_eq!(regtest[29..31], [0xff, 0xff]);
        assert!(regtest[..29].iter().all(|b| *b == 0));
        // Bitcoin genesis bits: 0xffff << 8*(0x1d-3) = 0x00000000ffff0000...
        let genesis = decode_compact(0x1d00_ffff).unwrap();
        assert_eq!(
            target_to_rpc_hex(&genesis),
            "00000000ffff0000000000000000000000000000000000000000000000000000"
        );
        assert_eq!(
            decode_compact(0x0312_3456).unwrap()[..3],
            [0x56, 0x34, 0x12]
        );
        assert_eq!(decode_compact(0x0212_3400).unwrap()[..2], [0x34, 0x12]);
        assert_eq!(decode_compact(0x0500_8000).unwrap()[3], 0x80);
        assert!(decode_compact(0x0480_0001).is_err(), "sign bit");
        assert!(decode_compact(0x1f01_0000).unwrap()[30] == 1);
        assert!(decode_compact(0x2201_0000).is_err(), "overflow");
        assert!(decode_compact(0x1d00_0000).is_err(), "zero");
        assert!(decode_compact(0x0100_00ff).is_err(), "shifted to zero");
    }

    #[test]
    fn compact_decoding_rejects_noncanonical_bits() {
        // Each pair: bits the node refuses, and the bits it writes for the
        // same target.
        for (loose, canonical) in [
            (0x0212_3456, 0x0212_3400), // a dropped low byte that is not zero
            (0x0400_1234, 0x0312_3400), // a leading zero byte in the mantissa
            (0x1e00_00ff, 0x1d00_ff00), // two leading zero bytes
            (0x2100_0001, 0x1f01_0000), // exponent above the top byte
            (0x0112_0034, 0x0112_0000), // e = 1 with a dropped byte that is not zero
        ] {
            let target = decode_compact(canonical).unwrap();
            assert_eq!(encode_compact(&target), canonical);
            let error = decode_compact(loose).unwrap_err().to_string();
            assert!(error.contains("not canonical"), "{:08x}: {}", loose, error);
        }
    }

    #[test]
    fn compact_encoding_round_trips() {
        for bits in [
            0x207f_ffff,
            0x1d00_ffff,
            0x1d05_0000,
            0x1f00_ffff,
            0x0312_3456,
            0x0500_8000,
            0x0101_0000,
        ] {
            assert_eq!(
                encode_compact(&decode_compact(bits).unwrap()),
                bits,
                "{bits:08x}"
            );
        }
        assert_eq!(encode_compact(&[0; 32]), 0);
        // A top byte with its high bit set moves into a wider exponent.
        let mut target = [0u8; 32];
        target[2] = 0x80;
        assert_eq!(encode_compact(&target), 0x0400_8000);
    }

    #[test]
    fn compact_decoding_within_a_limit() {
        let limit = decode_compact(0x207f_ffff).unwrap();
        assert_eq!(decode_compact_within(0x207f_ffff, &limit).unwrap(), limit);
        assert!(decode_compact_within(0x1d00_ffff, &limit).is_ok());
        let error = decode_compact_within(0x2100_8000, &limit)
            .unwrap_err()
            .to_string();
        assert!(error.contains("above the limit"), "{}", error);
        assert!(
            decode_compact_within(0x2100_0001, &limit).is_err(),
            "non-canonical first"
        );
    }

    #[test]
    fn rpc_target_hex_is_big_endian() {
        let raw = decode_compact(0x207f_ffff).unwrap();
        let text = target_to_rpc_hex(&raw);
        assert!(text.starts_with("7fffff00"));
        assert_eq!(target_from_rpc_hex(&text).unwrap(), raw);
        // Reading the RPC string as raw bytes is the old miner's mistake: it
        // yields a different number, here one far smaller than the target.
        let misread: [u8; 32] = hex::decode(&text).unwrap().try_into().unwrap();
        assert_ne!(misread, raw);
        assert!(meets_target(&misread, &raw));
        assert!(target_from_rpc_hex("00").is_err());
    }
}
