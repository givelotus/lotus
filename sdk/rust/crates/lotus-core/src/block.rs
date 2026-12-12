//! Decoder for native block framing and transaction byte positions.

use crate::tx::{Cursor, Transaction, TxError};
use thiserror::Error;

const HEADER_BYTES: usize = 134;
const SIZE_OFFSET: usize = 54;
const MAX_TRANSACTIONS: u32 = 33_554_432;
const MAX_FRAME_BYTES: u64 = 0x02000000;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum BlockError {
    #[error("block size does not match the header")]
    SizeMismatch,
    #[error("invalid block transaction count: {0}")]
    TransactionCount(u32),
    #[error(transparent)]
    Wire(#[from] TxError),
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
        let mut reader = Cursor::new(wire);
        let header = reader.take(HEADER_BYTES)?;
        let size = Cursor::new(&header[SIZE_OFFSET..]).read_u64_le()?;
        if size != wire.len() as u64 {
            return Err(BlockError::SizeMismatch);
        }
        let count = reader.read_u32_le()?;
        if count == 0 || count > MAX_TRANSACTIONS {
            return Err(BlockError::TransactionCount(count));
        }

        let mut transactions = Vec::new();
        for _ in 0..count {
            let length = reader.read_compact_size(MAX_FRAME_BYTES)? as usize;
            let offset = reader.position();
            let transaction = Transaction::decode(reader.take(length)?)?;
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

    #[test]
    fn reads_transaction_at_the_byte_after_the_compact_size_prefix() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
        ))
        .unwrap();
        let raw = hex::decode(vectors["vectors"][0]["transaction_hex"].as_str().unwrap()).unwrap();
        let mut wire = vec![0; HEADER_BYTES];
        wire.extend_from_slice(&1_u32.to_le_bytes());
        encode_compact_size(raw.len() as u64, &mut wire);
        let offset = wire.len();
        wire.extend_from_slice(&raw);
        let size = (wire.len() as u64).to_le_bytes();
        wire[SIZE_OFFSET..SIZE_OFFSET + 8].copy_from_slice(&size);

        let block = Block::decode(&wire).unwrap();
        assert_eq!(block.transactions[0].offset, offset);
        assert_eq!(block.transactions[0].length, raw.len());
        assert_eq!(block.transactions[0].transaction.encode().unwrap(), raw);

        let mut claim = block.transactions[0].transaction.clone();
        claim.inputs[0].auth = InputAuth::ExpiredSpend;
        let encoded = claim.encode().unwrap();
        assert_eq!(&encoded[52..57], &[255, 255, 255, 255, 4]);
        assert_eq!(Transaction::decode(&encoded).unwrap(), claim);
        claim.inputs[0].sequence = 0;
        assert_eq!(claim.encode(), Err(TxError::InvalidExpiredSpendSequence));
    }
}
