//! Candidate P04 header hashing and target encoding.

use std::convert::TryInto;

use eyre::{bail, Result};

pub const HEADER_LEN: usize = 134;
pub const NONCE_OFFSET: usize = 42;
pub const BODY_OFFSET: usize = 50;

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
    let body_hash = tagged_hash("Lotus/v2/header/body", &body_payload);

    let mut work_payload = [0u8; 50];
    work_payload[..18].copy_from_slice(&header[32..BODY_OFFSET]);
    work_payload[18..].copy_from_slice(&body_hash);
    let work_hash = tagged_hash("Lotus/v2/header/work", &work_payload);

    let mut id_payload = [0u8; 64];
    id_payload[..32].copy_from_slice(&header[..32]);
    id_payload[32..].copy_from_slice(&work_hash);
    let block_id = tagged_hash("Lotus/v2/blockid", &id_payload);
    Ok((body_hash, work_hash, block_id))
}

/// Compare the raw 32-byte hashes as little-endian unsigned integers.
pub fn meets_target(block_id: &[u8; 32], target: &[u8; 32]) -> bool {
    block_id.iter().rev().cmp(target.iter().rev()).is_le()
}

/// Offset of the compact target `bits:u32` in the header.
pub const BITS_OFFSET: usize = 32;

/// Decode P04 compact bits into a 32-byte little-endian target.
///
/// e is the high byte and m the low 23 bits; the sign bit (0x00800000) must be
/// zero. T = m >> 8*(3-e) when e <= 3, else m << 8*(e-3). Zero and values
/// wider than 256 bits are rejected. The POW_LIMIT check is the node's.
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
            "1704e11edcbc47eb829d210ac1affb606dd4021c82305e07a028962456efec3d"
        );
        assert_eq!(
            hex::encode(first.1),
            "56c49269bcb4709b42d48312a382badc0906162e5bd6e49aac48a7096288ffd1"
        );
        assert_eq!(
            hex::encode(first.2),
            "fbe9243579627fc3a41043c80395d33a8a01b91a9b86b6c6e629530595c83370"
        );
        header[NONCE_OFFSET] = 0x10;
        let second = hashes(&header, &chain_id).unwrap();
        assert_eq!(second.0, first.0);
        assert_eq!(
            hex::encode(second.1),
            "3df1f29ca207e25132c7b3fdddfae0163b16d0c6bf7488e2810858e84f0673e5"
        );
        assert_eq!(
            hex::encode(second.2),
            "8a967f4522d06f683830cf003b9f456001e045f617bf4d4336754a91c75f5824"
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
        assert_eq!(decode_compact(0x0212_3456).unwrap()[..2], [0x34, 0x12]);
        assert!(decode_compact(0x0480_0001).is_err(), "sign bit");
        assert!(decode_compact(0x2100_0001).is_ok());
        assert!(decode_compact(0x2201_0000).is_err(), "overflow");
        assert!(decode_compact(0x1d00_0000).is_err(), "zero");
        assert!(decode_compact(0x0100_00ff).is_err(), "shifted to zero");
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
