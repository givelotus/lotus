//! Decoder for native block framing and transaction byte positions.

use crate::hash::Hash32;
use crate::tx::{Cursor, Transaction, TransactionWireProfile, TxError, MAX_TRANSACTION_BYTES};
use thiserror::Error;

const HEADER_BYTES: usize = 134;

/// Inclusive transaction count limit for native block framing.
pub const MAX_BLOCK_TRANSACTIONS: u32 = 1 << 25;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum BlockError {
    #[error("block size does not match the header")]
    SizeMismatch,
    #[error("invalid block transaction count: {0}")]
    TransactionCount(u32),
    #[error(transparent)]
    Wire(#[from] TxError),
}

/// Fixed fields of the 134-byte native block header.
#[derive(Debug, PartialEq, Eq)]
pub struct BlockHeader {
    pub prev_id: Hash32,
    pub bits: u32,
    pub time: u64,
    pub nonce: u64,
    pub version: u32,
    pub size: u64,
    pub height: u64,
    pub tx_root: Hash32,
    pub state_root: Hash32,
}

impl BlockHeader {
    pub fn decode(wire: &[u8]) -> Result<Self, BlockError> {
        let mut reader = Cursor::new(wire);
        let prev_id = reader.read_h32()?;
        let bits = reader.read_u32_le()?;
        let time = u64::from(reader.read_u32_le()?) | (u64::from(reader.read_u16_le()?) << 32);
        let header = Self {
            prev_id,
            bits,
            time,
            nonce: reader.read_u64_le()?,
            version: reader.read_u32_le()?,
            size: reader.read_u64_le()?,
            height: reader.read_u64_le()?,
            tx_root: reader.read_h32()?,
            state_root: reader.read_h32()?,
        };
        reader.finish()?;
        Ok(header)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct BlockTransaction {
    /// The first transaction byte, measured from the beginning of the block.
    pub offset: usize,
    pub length: usize,
    pub transaction: Transaction,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Block<'a> {
    pub header: &'a [u8],
    pub transactions: Vec<BlockTransaction>,
}

impl<'a> Block<'a> {
    /// Decode framing and transactions. Header commitments and consensus are checked by the node.
    pub fn decode(wire: &'a [u8]) -> Result<Self, BlockError> {
        Self::decode_with_profile(wire, TransactionWireProfile::Commissioned)
    }

    /// Decode each framed transaction using the selected wire topology limits.
    pub fn decode_with_profile(
        wire: &'a [u8],
        profile: TransactionWireProfile,
    ) -> Result<Self, BlockError> {
        let mut reader = Cursor::new(wire);
        let header = reader.take(HEADER_BYTES)?;
        if BlockHeader::decode(header)?.size != wire.len() as u64 {
            return Err(BlockError::SizeMismatch);
        }
        let count = reader.read_u32_le()?;
        if count == 0 || count > MAX_BLOCK_TRANSACTIONS {
            return Err(BlockError::TransactionCount(count));
        }

        let mut transactions = Vec::new();
        for _ in 0..count {
            let length = reader.read_compact_size(MAX_TRANSACTION_BYTES as u64)? as usize;
            let offset = reader.position();
            let transaction = Transaction::decode_with_profile(reader.take(length)?, profile)?;
            transactions.push(BlockTransaction {
                offset,
                length,
                transaction,
            });
        }
        reader.finish()?;
        Ok(Self {
            header,
            transactions,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hash::encode_compact_size;
    use crate::tx::InputAuth;
    use serde_json::Value;

    const SIZE_OFFSET: usize = 54;

    #[test]
    fn round_trips_every_shared_fee_transaction_at_its_block_byte_position() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
        ))
        .unwrap();
        assert_eq!(vectors["schema"], "lotus/fee-vectors/11");
        let vectors = vectors["vectors"].as_array().unwrap();
        let mut wire = vec![0; HEADER_BYTES];
        wire.extend_from_slice(&(vectors.len() as u32).to_le_bytes());
        let mut expected = Vec::new();
        for vector in vectors {
            let raw = hex::decode(vector["transaction_hex"].as_str().unwrap()).unwrap();
            let size = vector["size_bytes"].as_u64().unwrap();
            assert_eq!(raw.len() as u64, size);
            let prefix_length = match size {
                0..=252 => 1,
                253..=0xffff => 3,
                _ => 5,
            };
            let offset = wire.len() + prefix_length;
            encode_compact_size(size, &mut wire);
            wire.extend_from_slice(&raw);
            expected.push((offset, raw));
        }
        let size = (wire.len() as u64).to_le_bytes();
        wire[SIZE_OFFSET..SIZE_OFFSET + 8].copy_from_slice(&size);

        let block = Block::decode(&wire).unwrap();
        assert_eq!(block.transactions.len(), expected.len());
        for (frame, (offset, raw)) in block.transactions.iter().zip(expected) {
            assert_eq!(frame.offset, offset);
            assert_eq!(frame.length, raw.len());
            assert_eq!(frame.transaction.encode().unwrap(), raw);
        }

        let mut claim = block.transactions[0].transaction.clone();
        claim.inputs[0].auth = InputAuth::ExpiredSpend;
        let encoded = claim.encode().unwrap();
        assert_eq!(&encoded[52..57], &[255, 255, 255, 255, 4]);
        assert_eq!(Transaction::decode(&encoded).unwrap(), claim);
        claim.inputs[0].sequence = 0;
        assert_eq!(claim.encode(), Err(TxError::InvalidExpiredSpendSequence));

        let frame = &block.transactions[0];
        let output = frame.transaction.outputs.last().unwrap();
        let output_offset = frame.offset + frame.length - output.encode_to_vec().unwrap().len();
        let max = 1u64 << 62;
        wire[output_offset + 1..output_offset + 9].copy_from_slice(&(max + 1).to_le_bytes());
        assert_eq!(
            Block::decode(&wire).err(),
            Some(BlockError::Wire(TxError::LimitExceeded {
                value: max + 1,
                max,
            }))
        );
    }
}
