//! Lotus v7 transaction wire codec, `TxId`, `TxHash`, and `SigMessage`.
//!
//! Specification: `docs/lotus/decisions/encoding-and-signatures.md` (P01).

use std::collections::{HashMap, HashSet};

use thiserror::Error;

use crate::hash::{
    coins_root, encode_compact_size, encode_length_prefixed, indexed_tree_root, output_leaf,
    own_input_hash, tagged_hash, Hash32, TAG_INPUTCORE, TAG_INPUTFULL, TAG_SIGHASH, TAG_TXHASH,
    TAG_TXID,
};

/// Lotus transaction wire version (always 7).
pub const TX_VERSION_V7: u32 = 7;

/// Input authorization flags.
pub const INPUT_FLAG_SPEND: u8 = 0x01;
pub const INPUT_FLAG_COINBASE: u8 = 0x02;
pub const INPUT_FLAG_MINT: u8 = 0x03;
pub const INPUT_FLAG_EXPIRED_SPEND: u8 = 0x04;
/// A read input: names a coin the transaction reads without spending.
pub const INPUT_FLAG_READ: u8 = 0x05;
/// Wire size of a read input: outpoint, sequence `ffffffff` and flags `05`.
pub const READ_INPUT_BYTES: usize = 41;

/// Output flags.
pub const OUTPUT_FLAG_HAS_TOKEN: u8 = 0x01;
pub const OUTPUT_FLAG_IS_BURN: u8 = 0x02;
pub const OUTPUT_FLAG_HAS_STATE: u8 = 0x04;

/// Leading tag byte of a legacy-bridge coin output (`80 || value:u64 || Bytes(scriptPubKey)`).
pub const LEGACY_COIN_OUTPUT_TAG: u8 = 0x80;

/// Consensus bounds (C06 / P01 / P05).
pub const MAX_TRANSACTION_BYTES: usize = 33_554_432;
pub const MAX_INPUTS: usize = 256;
pub const MAX_OUTPUTS: usize = 256;
pub const MAX_OUTPUT_BRANCHES: usize = 4;
pub const MAX_OUTPUT_PATHS: usize = 6;
pub const MAX_WITNESSES_PER_INPUT: usize = MAX_OUTPUT_BRANCHES;
pub const MAX_SCRIPT_BYTES: usize = 10_000;
pub const MAX_LEGACY_SCRIPT_BYTES: usize = 10_000;
pub const MAX_SIBLINGS: usize = 64;
pub const MAX_WITNESS_ARGS: usize = 65_535;
pub const MAX_ARG_BYTES: usize = 8_192;
/// Inclusive bound on one native or token amount in atoms.
pub const MAX_MONEY_ATOMS: u64 = 1 << 62;
const RELATIVE_SEQUENCE_MASK: u32 = (1 << 22) | u16::MAX as u32;

/// Errors returned by the Lotus v7 transaction codec or sighash calculation.
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum TxError {
    #[error("unexpected end of input: needed {needed} bytes, {remaining} remaining")]
    Truncated { needed: usize, remaining: usize },
    #[error("trailing bytes: {0}")]
    TrailingBytes(usize),
    #[error("non-minimal CompactSize encoding")]
    NonMinimalCompactSize,
    #[error("limit exceeded: {value} > {max}")]
    LimitExceeded { value: u64, max: u64 },
    #[error("unsupported transaction version {0} (expected 7)")]
    UnsupportedVersion(u32),
    #[error("invalid lock field: kind={kind}, value={value}")]
    InvalidLock { kind: u8, value: u64 },
    #[error("invalid input count: {0}")]
    InvalidInputCount(usize),
    #[error("invalid output count: {0}")]
    InvalidOutputCount(usize),
    #[error("invalid input flags: 0x{0:02x}")]
    InvalidInputFlags(u8),
    #[error("a native spend must have at least one witness")]
    EmptySpendWitnesses,
    #[error("invalid sequence 0x{sequence:08x} for input flags 0x{flags:02x}")]
    InvalidInputSequence { flags: u8, sequence: u32 },
    #[error("expired spend must use the final sequence")]
    InvalidExpiredSpendSequence,
    #[error("invalid coinbase data: {0}")]
    InvalidCoinbaseData(&'static str),
    #[error("invalid output flags: 0x{0:02x}")]
    InvalidOutputFlags(u8),
    #[error("output commitment ({0}) must be nonzero")]
    ZeroOutputCommitment(&'static str),
    #[error("invalid output branches: {0}")]
    InvalidBranches(&'static str),
    #[error("invalid output paths: {0}")]
    InvalidPaths(&'static str),
    #[error("invalid input index {index} for {count} inputs")]
    InputIndexOutOfRange { index: usize, count: usize },
    #[error("invalid output index {index} for {count} outputs")]
    OutputIndexOutOfRange { index: usize, count: usize },
    #[error("resolved coin count {provided} does not match input count {expected}")]
    CoinCountMismatch { provided: usize, expected: usize },
    #[error("missing resolved coin for spend input {0}")]
    MissingResolvedCoin(usize),
    #[error("sighash mode {mode:?} is not valid for input kind")]
    InvalidSigModeForInput { mode: SigMode },
    #[error("read input sequence")]
    ReadInputSequence,
    #[error("read input order")]
    ReadInputOrder,
    #[error("repeated outpoint")]
    RepeatedOutpoint,
    #[error("coinbase shape")]
    CoinbaseShape,
    #[error("ordinary transaction must have at least one spend input")]
    MissingSpendInput,
    #[error("invalid mint pseudo-outpoint")]
    InvalidMintOutpoint,
}

fn check_amount(value: u64) -> Result<(), TxError> {
    check_limit(value, MAX_MONEY_ATOMS)
}

fn validate_asset_totals(
    amounts: impl Iterator<Item = (Option<Hash32>, u64)>,
) -> Result<(), TxError> {
    let mut totals = HashMap::new();
    for (token_id, value) in amounts {
        check_amount(value)?;
        let total = totals.entry(token_id).or_insert(0);
        // Both operands are at most 2^62, so the sum fits in u64.
        let next = *total + value;
        check_amount(next)?;
        *total = next;
    }
    Ok(())
}

fn check_limit(value: u64, max: u64) -> Result<(), TxError> {
    if value > max {
        return Err(TxError::LimitExceeded { value, max });
    }
    Ok(())
}

/// Safe bounded byte cursor for wire decoding.
pub struct Cursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    pub fn position(&self) -> usize {
        self.pos
    }

    pub fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }

    pub fn take(&mut self, n: usize) -> Result<&'a [u8], TxError> {
        let rem = self.remaining();
        if n > rem {
            return Err(TxError::Truncated {
                needed: n,
                remaining: rem,
            });
        }
        let slice = &self.bytes[self.pos..self.pos + n];
        self.pos += n;
        Ok(slice)
    }

    pub fn read_u8(&mut self) -> Result<u8, TxError> {
        Ok(self.take(1)?[0])
    }

    pub fn read_u16_le(&mut self) -> Result<u16, TxError> {
        let b: [u8; 2] = self.take(2)?.try_into().unwrap();
        Ok(u16::from_le_bytes(b))
    }

    pub fn read_u32_le(&mut self) -> Result<u32, TxError> {
        let b: [u8; 4] = self.take(4)?.try_into().unwrap();
        Ok(u32::from_le_bytes(b))
    }

    pub fn read_u64_le(&mut self) -> Result<u64, TxError> {
        let b: [u8; 8] = self.take(8)?.try_into().unwrap();
        Ok(u64::from_le_bytes(b))
    }

    pub fn read_h32(&mut self) -> Result<Hash32, TxError> {
        let b: [u8; 32] = self.take(32)?.try_into().unwrap();
        Ok(b)
    }

    pub fn read_compact_size(&mut self, cap: u64) -> Result<u64, TxError> {
        let tag = self.read_u8()?;
        let val = match tag {
            0..=252 => tag as u64,
            253 => {
                let n = self.read_u16_le()? as u64;
                if n < 253 {
                    return Err(TxError::NonMinimalCompactSize);
                }
                n
            }
            254 => {
                let n = self.read_u32_le()? as u64;
                if n <= u16::MAX as u64 {
                    return Err(TxError::NonMinimalCompactSize);
                }
                n
            }
            255 => {
                let n = self.read_u64_le()?;
                if n <= u32::MAX as u64 {
                    return Err(TxError::NonMinimalCompactSize);
                }
                n
            }
        };
        if val > cap {
            return Err(TxError::LimitExceeded {
                value: val,
                max: cap,
            });
        }
        Ok(val)
    }

    pub fn read_bytes(&mut self, cap: usize) -> Result<Vec<u8>, TxError> {
        let len = self.read_compact_size(cap as u64)? as usize;
        Ok(self.take(len)?.to_vec())
    }

    pub fn finish(&self) -> Result<(), TxError> {
        let rem = self.remaining();
        if rem != 0 {
            return Err(TxError::TrailingBytes(rem));
        }
        Ok(())
    }
}

/// Outpoint referencing a previous transaction output (`prev_txid:h32 || prev_index:u32`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OutPoint {
    pub txid: Hash32,
    pub index: u32,
}

impl OutPoint {
    pub fn encode(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.txid);
        out.extend_from_slice(&self.index.to_le_bytes());
    }

    pub fn decode(cur: &mut Cursor<'_>) -> Result<Self, TxError> {
        let txid = cur.read_h32()?;
        let index = cur.read_u32_le()?;
        Ok(Self { txid, index })
    }
}

/// The 41 wire bytes of a read input (also its `InputCore`):
/// `txid || index:u32 || ffffffff || 05`.
pub fn encode_read_input(read: &OutPoint, out: &mut Vec<u8>) {
    read.encode(out);
    out.extend_from_slice(&u32::MAX.to_le_bytes());
    out.push(INPUT_FLAG_READ);
}

/// One wire input: a consuming input or a read.
enum WireInput {
    Input(Input),
    Read(OutPoint),
}

/// Single MAST branch witness (`Bytes(script) || Vec(h32 sibling) || Vec(Bytes(arg))`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BranchWitness {
    pub script: Vec<u8>,
    pub siblings: Vec<Hash32>,
    pub args: Vec<Vec<u8>>,
}

impl BranchWitness {
    /// Serialize `CoreWitness = Bytes(script) || Vec(h32 sibling)` (omitting arguments).
    pub fn encode_core(&self, out: &mut Vec<u8>) {
        encode_length_prefixed(&self.script, out);
        encode_compact_size(self.siblings.len() as u64, out);
        for sib in &self.siblings {
            out.extend_from_slice(sib);
        }
    }

    /// Serialize full `BranchWitness = CoreWitness || Vec(Bytes(arg))`.
    pub fn encode_full(&self, out: &mut Vec<u8>) {
        self.encode_core(out);
        encode_compact_size(self.args.len() as u64, out);
        for arg in &self.args {
            encode_length_prefixed(arg, out);
        }
    }

    pub fn decode(cur: &mut Cursor<'_>) -> Result<Self, TxError> {
        let script = cur.read_bytes(MAX_SCRIPT_BYTES)?;
        let sib_count = cur.read_compact_size(MAX_SIBLINGS as u64)? as usize;
        if cur.remaining() < sib_count.saturating_mul(32) {
            return Err(TxError::Truncated {
                needed: sib_count * 32,
                remaining: cur.remaining(),
            });
        }
        let mut siblings = Vec::with_capacity(sib_count);
        for _ in 0..sib_count {
            siblings.push(cur.read_h32()?);
        }
        let arg_count = cur.read_compact_size(MAX_WITNESS_ARGS as u64)? as usize;
        let mut args = Vec::with_capacity(arg_count);
        for _ in 0..arg_count {
            args.push(cur.read_bytes(MAX_ARG_BYTES)?);
        }
        Ok(Self {
            script,
            siblings,
            args,
        })
    }
}

/// Input authorization payload discriminated by `Input.flags`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputAuth {
    /// `0x01`: Spend input (`CS(path_index) || Vec(BranchWitness)`).
    Spend {
        path_index: u64,
        witnesses: Vec<BranchWitness>,
    },
    /// `0x02`: Coinbase input (`Vec(Bytes(data))`, count 0 or 1; data 1..=8192).
    Coinbase { data: Option<Vec<u8>> },
    /// `0x03`: Mint input (single `BranchWitness`).
    Mint { witness: BranchWitness },
    /// `0x04`: Expired coin claim with no authorization payload.
    ExpiredSpend,
}

/// Lotus v7 transaction input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input {
    pub prev_out: OutPoint,
    pub sequence: u32,
    pub auth: InputAuth,
}

impl Input {
    pub const fn flags(&self) -> u8 {
        match self.auth {
            InputAuth::Spend { .. } => INPUT_FLAG_SPEND,
            InputAuth::Coinbase { .. } => INPUT_FLAG_COINBASE,
            InputAuth::Mint { .. } => INPUT_FLAG_MINT,
            InputAuth::ExpiredSpend => INPUT_FLAG_EXPIRED_SPEND,
        }
    }

    fn validate_sequence(&self) -> Result<(), TxError> {
        if self.sequence == u32::MAX {
            return Ok(());
        }
        match self.auth {
            InputAuth::Spend { .. } if self.sequence & !RELATIVE_SEQUENCE_MASK == 0 => Ok(()),
            InputAuth::ExpiredSpend => Err(TxError::InvalidExpiredSpendSequence),
            _ => Err(TxError::InvalidInputSequence {
                flags: self.flags(),
                sequence: self.sequence,
            }),
        }
    }

    fn validate_mint_outpoint(&self) -> Result<(), TxError> {
        if matches!(self.auth, InputAuth::Mint { .. })
            && (self.prev_out.txid == [0u8; 32] || self.prev_out.index != 0)
        {
            return Err(TxError::InvalidMintOutpoint);
        }
        Ok(())
    }

    fn validate_spend_bounds(&self) -> Result<(), TxError> {
        if let InputAuth::Spend {
            path_index,
            witnesses,
        } = &self.auth
        {
            check_limit(*path_index, (MAX_OUTPUT_PATHS - 1) as u64)?;
            check_limit(witnesses.len() as u64, MAX_WITNESSES_PER_INPUT as u64)?;
        }
        Ok(())
    }

    /// Number of branch witnesses carried by this input (0 for coinbase, 1 for mint).
    pub fn witness_count(&self) -> usize {
        match &self.auth {
            InputAuth::Spend { witnesses, .. } => witnesses.len(),
            InputAuth::Coinbase { .. } | InputAuth::ExpiredSpend => 0,
            InputAuth::Mint { .. } => 1,
        }
    }

    /// Encode `InputCore(i)` (omitting witness argument vectors).
    pub fn encode_core(&self, out: &mut Vec<u8>) {
        self.prev_out.encode(out);
        out.extend_from_slice(&self.sequence.to_le_bytes());
        out.push(self.flags());
        match &self.auth {
            InputAuth::Spend {
                path_index,
                witnesses,
            } => {
                encode_compact_size(*path_index, out);
                encode_compact_size(witnesses.len() as u64, out);
                for w in witnesses {
                    w.encode_core(out);
                }
            }
            InputAuth::Coinbase { data } => match data {
                None => out.push(0x00),
                Some(d) => {
                    out.push(0x01);
                    encode_length_prefixed(d, out);
                }
            },
            InputAuth::Mint { witness } => {
                witness.encode_core(out);
            }
            InputAuth::ExpiredSpend => {}
        }
    }

    /// Encode full wire `Input(i)`.
    pub fn encode_full(&self, out: &mut Vec<u8>) {
        self.prev_out.encode(out);
        out.extend_from_slice(&self.sequence.to_le_bytes());
        out.push(self.flags());
        match &self.auth {
            InputAuth::Spend {
                path_index,
                witnesses,
            } => {
                encode_compact_size(*path_index, out);
                encode_compact_size(witnesses.len() as u64, out);
                for w in witnesses {
                    w.encode_full(out);
                }
            }
            InputAuth::Coinbase { data } => match data {
                None => out.push(0x00),
                Some(d) => {
                    out.push(0x01);
                    encode_length_prefixed(d, out);
                }
            },
            InputAuth::Mint { witness } => {
                witness.encode_full(out);
            }
            InputAuth::ExpiredSpend => {}
        }
    }

    pub fn decode(cur: &mut Cursor<'_>) -> Result<Self, TxError> {
        match Self::decode_wire(cur)? {
            WireInput::Input(input) => Ok(input),
            WireInput::Read(_) => Err(TxError::InvalidInputFlags(INPUT_FLAG_READ)),
        }
    }

    fn decode_wire(cur: &mut Cursor<'_>) -> Result<WireInput, TxError> {
        let prev_out = OutPoint::decode(cur)?;
        let sequence = cur.read_u32_le()?;
        let flags = cur.read_u8()?;
        let auth = match flags {
            INPUT_FLAG_READ => {
                // Nothing follows the flags byte.
                if sequence != u32::MAX {
                    return Err(TxError::ReadInputSequence);
                }
                return Ok(WireInput::Read(prev_out));
            }
            INPUT_FLAG_SPEND => {
                let path_index = cur.read_compact_size((MAX_OUTPUT_PATHS - 1) as u64)?;
                let w_count = cur.read_compact_size(MAX_WITNESSES_PER_INPUT as u64)? as usize;
                let mut witnesses = Vec::with_capacity(w_count);
                for _ in 0..w_count {
                    witnesses.push(BranchWitness::decode(cur)?);
                }
                InputAuth::Spend {
                    path_index,
                    witnesses,
                }
            }
            INPUT_FLAG_COINBASE => {
                let count = cur.read_compact_size(1)?;
                let data = if count == 0 {
                    None
                } else {
                    let bytes = cur.read_bytes(MAX_ARG_BYTES)?;
                    if bytes.is_empty() {
                        return Err(TxError::InvalidCoinbaseData("empty present element"));
                    }
                    Some(bytes)
                };
                InputAuth::Coinbase { data }
            }
            INPUT_FLAG_MINT => {
                let witness = BranchWitness::decode(cur)?;
                InputAuth::Mint { witness }
            }
            INPUT_FLAG_EXPIRED_SPEND => InputAuth::ExpiredSpend,
            other => return Err(TxError::InvalidInputFlags(other)),
        };
        let input = Self {
            prev_out,
            sequence,
            auth,
        };
        input.validate_sequence()?;
        input.validate_mint_outpoint()?;
        Ok(WireInput::Input(input))
    }
}

/// Lotus v7 native output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Output {
    pub flags: u8,
    pub value: u64,
    pub token_id: Option<Hash32>,
    pub state_root: Option<Hash32>,
    pub branches: Vec<Hash32>,
    pub paths: Vec<Vec<u8>>,
}

impl Output {
    /// Construct a standard native spendable payment output (`flags=0`, single branch, `paths=[[0]]`).
    pub fn native_payment(value: u64, branch_root: Hash32) -> Self {
        Self {
            flags: 0,
            value,
            token_id: None,
            state_root: None,
            branches: vec![branch_root],
            paths: vec![vec![0]],
        }
    }

    fn validate_topology(&self) -> Result<(), TxError> {
        // The canonical, distinct paths can contain at most 18 indices across
        // six paths over four branches. Even with both optional commitments
        // this caps the encoded output at 227 bytes.
        check_limit(self.branches.len() as u64, MAX_OUTPUT_BRANCHES as u64)?;
        check_limit(self.paths.len() as u64, MAX_OUTPUT_PATHS as u64)?;
        self.validate()
    }

    /// Validate structural consensus rules for this output.
    pub fn validate(&self) -> Result<(), TxError> {
        check_amount(self.value)?;
        if (self.flags & !0x07) != 0
            || ((self.flags & OUTPUT_FLAG_IS_BURN) != 0
                && (self.flags & OUTPUT_FLAG_HAS_STATE) != 0)
        {
            return Err(TxError::InvalidOutputFlags(self.flags));
        }
        let has_token = (self.flags & OUTPUT_FLAG_HAS_TOKEN) != 0;
        let has_state = (self.flags & OUTPUT_FLAG_HAS_STATE) != 0;
        let is_burn = (self.flags & OUTPUT_FLAG_IS_BURN) != 0;

        match (has_token, self.token_id) {
            (true, Some(tid)) if tid != [0u8; 32] => {}
            (true, _) => return Err(TxError::ZeroOutputCommitment("token_id")),
            (false, None) => {}
            (false, Some(_)) => return Err(TxError::InvalidOutputFlags(self.flags)),
        }
        match (has_state, self.state_root) {
            (true, Some(sr)) if sr != [0u8; 32] => {}
            (true, _) => return Err(TxError::ZeroOutputCommitment("state_root")),
            (false, None) => {}
            (false, Some(_)) => return Err(TxError::InvalidOutputFlags(self.flags)),
        }

        if self.branches.is_empty() || self.branches.len() > MAX_OUTPUT_BRANCHES {
            return Err(TxError::InvalidBranches("branch count must be 1..=4"));
        }
        let mut seen = HashSet::with_capacity(self.branches.len());
        for b in &self.branches {
            if !seen.insert(*b) {
                return Err(TxError::InvalidBranches("duplicate branch root"));
            }
        }

        if is_burn {
            if !self.paths.is_empty() {
                return Err(TxError::InvalidPaths("burn output must have empty paths"));
            }
        } else {
            if self.paths.is_empty() || self.paths.len() > MAX_OUTPUT_PATHS {
                return Err(TxError::InvalidPaths("spendable path count must be 1..=6"));
            }
            let mut prev_path: Option<&[u8]> = None;
            for path in &self.paths {
                if path.is_empty() || path.len() > MAX_OUTPUT_BRANCHES {
                    return Err(TxError::InvalidPaths("path must be nonempty"));
                }
                let mut prev_idx: Option<u8> = None;
                for &idx in path {
                    if (idx as usize) >= self.branches.len() {
                        return Err(TxError::InvalidPaths("branch index out of range"));
                    }
                    if let Some(p) = prev_idx {
                        if idx <= p {
                            return Err(TxError::InvalidPaths(
                                "branch indices within path must be strictly increasing",
                            ));
                        }
                    }
                    prev_idx = Some(idx);
                }
                if let Some(pp) = prev_path {
                    if path.as_slice() <= pp {
                        return Err(TxError::InvalidPaths(
                            "paths must be strictly lexicographically ordered",
                        ));
                    }
                }
                prev_path = Some(path.as_slice());
            }
        }
        Ok(())
    }

    pub fn encode(&self, out: &mut Vec<u8>) -> Result<(), TxError> {
        self.validate()?;
        out.push(self.flags);
        out.extend_from_slice(&self.value.to_le_bytes());
        if let Some(tid) = self.token_id {
            out.extend_from_slice(&tid);
        }
        if let Some(sr) = self.state_root {
            out.extend_from_slice(&sr);
        }
        encode_compact_size(self.branches.len() as u64, out);
        for b in &self.branches {
            out.extend_from_slice(b);
        }
        encode_compact_size(self.paths.len() as u64, out);
        for path in &self.paths {
            encode_compact_size(path.len() as u64, out);
            for &idx in path {
                encode_compact_size(idx as u64, out);
            }
        }
        Ok(())
    }

    pub fn encode_to_vec(&self) -> Result<Vec<u8>, TxError> {
        let mut out = Vec::new();
        self.encode(&mut out)?;
        Ok(out)
    }

    pub fn decode(cur: &mut Cursor<'_>) -> Result<Self, TxError> {
        let flags = cur.read_u8()?;
        let value = cur.read_u64_le()?;
        if (flags & !0x07) != 0
            || ((flags & OUTPUT_FLAG_IS_BURN) != 0 && (flags & OUTPUT_FLAG_HAS_STATE) != 0)
        {
            return Err(TxError::InvalidOutputFlags(flags));
        }
        let token_id = if (flags & OUTPUT_FLAG_HAS_TOKEN) != 0 {
            let tid = cur.read_h32()?;
            if tid == [0u8; 32] {
                return Err(TxError::ZeroOutputCommitment("token_id"));
            }
            Some(tid)
        } else {
            None
        };
        let state_root = if (flags & OUTPUT_FLAG_HAS_STATE) != 0 {
            let sr = cur.read_h32()?;
            if sr == [0u8; 32] {
                return Err(TxError::ZeroOutputCommitment("state_root"));
            }
            Some(sr)
        } else {
            None
        };
        let branch_count = cur.read_compact_size(MAX_OUTPUT_BRANCHES as u64)? as usize;
        if branch_count == 0 {
            return Err(TxError::InvalidBranches("branch count must be 1..=4"));
        }
        if cur.remaining() < branch_count * 32 {
            return Err(TxError::Truncated {
                needed: branch_count * 32,
                remaining: cur.remaining(),
            });
        }
        let mut branches = Vec::with_capacity(branch_count);
        for _ in 0..branch_count {
            branches.push(cur.read_h32()?);
        }
        let path_count = cur.read_compact_size(MAX_OUTPUT_PATHS as u64)? as usize;
        let mut paths = Vec::with_capacity(path_count);
        for _ in 0..path_count {
            let plen = cur.read_compact_size(MAX_OUTPUT_BRANCHES as u64)? as usize;
            let mut path = Vec::with_capacity(plen);
            for _ in 0..plen {
                let idx = cur.read_compact_size((MAX_OUTPUT_BRANCHES - 1) as u64)? as u8;
                path.push(idx);
            }
            paths.push(path);
        }
        let output = Self {
            flags,
            value,
            token_id,
            state_root,
            branches,
            paths,
        };
        output.validate()?;
        Ok(output)
    }
}

/// Legacy-bridge coin output (`80 || value:u64 || Bytes(scriptPubKey)`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyCoinOutput {
    pub value: u64,
    pub script_pub_key: Vec<u8>,
}

impl LegacyCoinOutput {
    pub fn encode(&self, out: &mut Vec<u8>) -> Result<(), TxError> {
        check_amount(self.value)?;
        if self.script_pub_key.len() > MAX_LEGACY_SCRIPT_BYTES {
            return Err(TxError::LimitExceeded {
                value: self.script_pub_key.len() as u64,
                max: MAX_LEGACY_SCRIPT_BYTES as u64,
            });
        }
        out.push(LEGACY_COIN_OUTPUT_TAG);
        out.extend_from_slice(&self.value.to_le_bytes());
        encode_length_prefixed(&self.script_pub_key, out);
        Ok(())
    }

    pub fn decode(cur: &mut Cursor<'_>) -> Result<Self, TxError> {
        let tag = cur.read_u8()?;
        if tag != LEGACY_COIN_OUTPUT_TAG {
            return Err(TxError::InvalidOutputFlags(tag));
        }
        let value = cur.read_u64_le()?;
        check_amount(value)?;
        let script_pub_key = cur.read_bytes(MAX_LEGACY_SCRIPT_BYTES)?;
        Ok(Self {
            value,
            script_pub_key,
        })
    }
}

/// Either a native v7 [`Output`] or a [`LegacyCoinOutput`], as carried inside a `Coin` record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoinOutput {
    Native(Output),
    Legacy(LegacyCoinOutput),
}

impl CoinOutput {
    pub fn encode_to_vec(&self) -> Result<Vec<u8>, TxError> {
        let mut out = Vec::new();
        match self {
            CoinOutput::Native(o) => o.encode(&mut out)?,
            CoinOutput::Legacy(l) => l.encode(&mut out)?,
        }
        Ok(out)
    }

    fn encode_for_signing(&self) -> Result<Vec<u8>, TxError> {
        if let Self::Native(output) = self {
            output.validate_topology()?;
        }
        self.encode_to_vec()
    }

    pub fn decode(cur: &mut Cursor<'_>) -> Result<Self, TxError> {
        if cur.remaining() == 0 {
            return Err(TxError::Truncated {
                needed: 1,
                remaining: 0,
            });
        }
        let peek = cur.bytes[cur.pos];
        if peek == LEGACY_COIN_OUTPUT_TAG {
            Ok(CoinOutput::Legacy(LegacyCoinOutput::decode(cur)?))
        } else {
            Ok(CoinOutput::Native(Output::decode(cur)?))
        }
    }
}

/// Lotus sighash signing mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum SigMode {
    /// Mode `0x00`: full transaction (`TxID` + `CoinsRoot` + `Selector`).
    Full = 0x00,
    /// Mode `0x01`: own input/coin + all outputs (`OwnInputHash` + `OutputsRoot` + `Selector`).
    OwnInputAllOutputs = 0x01,
    /// Mode `0x02`: own input/coin + paired output at same index (`OwnInputHash` + `OutputLeaf(i)` + `Selector`).
    OwnInputOneOutput = 0x02,
}

impl SigMode {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0x00 => Some(SigMode::Full),
            0x01 => Some(SigMode::OwnInputAllOutputs),
            0x02 => Some(SigMode::OwnInputOneOutput),
            _ => None,
        }
    }
}

/// Lotus v7 transaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transaction {
    pub version: u32,
    pub lock: u64,
    pub inputs: Vec<Input>,
    /// Read inputs (flags `05`): encoded after every input and counted in
    /// `input_count`, but neither spent nor in `CoinsRoot`.
    pub reads: Vec<OutPoint>,
    pub outputs: Vec<Output>,
}

impl Transaction {
    /// 16-byte fixed transaction prefix (`version:u32 || lock:u64 || input_count:u16 || output_count:u16`).
    pub fn header_core(&self) -> [u8; 16] {
        let mut hdr = [0u8; 16];
        hdr[0..4].copy_from_slice(&self.version.to_le_bytes());
        hdr[4..12].copy_from_slice(&self.lock.to_le_bytes());
        let input_count = (self.inputs.len() + self.reads.len()) as u16;
        hdr[12..14].copy_from_slice(&input_count.to_le_bytes());
        hdr[14..16].copy_from_slice(&(self.outputs.len() as u16).to_le_bytes());
        hdr
    }

    /// Whether this transaction is a coinbase transaction.
    pub fn is_coinbase(&self) -> bool {
        self.inputs
            .iter()
            .any(|input| matches!(input.auth, InputAuth::Coinbase { .. }))
    }

    /// Validate the transaction header and its structural input and output constraints.
    pub fn validate_structure(&self) -> Result<(), TxError> {
        if self.version != TX_VERSION_V7 {
            return Err(TxError::UnsupportedVersion(self.version));
        }
        let lock_kind = (self.lock & 0xff) as u8;
        let lock_value = self.lock >> 8;
        if lock_kind > 2 || (lock_kind == 0 && lock_value != 0) {
            return Err(TxError::InvalidLock {
                kind: lock_kind,
                value: lock_value,
            });
        }
        let input_count = self.inputs.len() + self.reads.len();
        if self.inputs.is_empty() || input_count > MAX_INPUTS {
            return Err(TxError::InvalidInputCount(input_count));
        }
        if self.outputs.len() > MAX_OUTPUTS {
            return Err(TxError::InvalidOutputCount(self.outputs.len()));
        }
        for input in &self.inputs {
            input.validate_sequence()?;
            input.validate_mint_outpoint()?;
            input.validate_spend_bounds()?;
        }
        self.validate_shape_and_outpoints()?;
        for output in &self.outputs {
            output.validate()?;
        }
        Ok(())
    }

    /// Enforce coinbase vs. ordinary transaction shape and reject repeated
    /// outpoints across all inputs and reads (including when `reads` is empty).
    fn validate_shape_and_outpoints(&self) -> Result<(), TxError> {
        let lock_kind = (self.lock & 0xff) as u8;
        if self.is_coinbase() {
            if self.inputs.len() != 1
                || !self.reads.is_empty()
                || lock_kind != 0
                || self.outputs.is_empty()
                || self.outputs.iter().any(|output| {
                    (output.flags & (OUTPUT_FLAG_HAS_TOKEN | OUTPUT_FLAG_HAS_STATE)) != 0
                })
            {
                return Err(TxError::CoinbaseShape);
            }
        } else if !self.inputs.iter().any(|input| {
            matches!(
                input.auth,
                InputAuth::Spend { .. } | InputAuth::ExpiredSpend
            )
        }) {
            return Err(TxError::MissingSpendInput);
        }

        let mut seen = HashSet::with_capacity(self.inputs.len() + self.reads.len());
        for input in &self.inputs {
            if !seen.insert(input.prev_out) {
                return Err(TxError::RepeatedOutpoint);
            }
        }
        for read in &self.reads {
            if !seen.insert(*read) {
                return Err(TxError::RepeatedOutpoint);
            }
        }
        Ok(())
    }

    pub(crate) fn validate_output_totals(&self) -> Result<(), TxError> {
        validate_asset_totals(
            self.outputs
                .iter()
                .map(|output| (output.token_id, output.value)),
        )
    }

    /// Encode this transaction into canonical Lotus v7 wire bytes.
    pub fn encode(&self) -> Result<Vec<u8>, TxError> {
        self.validate_topology()?;
        self.validate_output_totals()?;
        self.validate_structure()?;
        let mut out = Vec::new();
        out.extend_from_slice(&self.header_core());
        for inp in &self.inputs {
            inp.encode_full(&mut out);
        }
        for read in &self.reads {
            encode_read_input(read, &mut out);
        }
        for o in &self.outputs {
            o.encode(&mut out)?;
        }
        Self::check_wire_size(out.len())?;
        Ok(out)
    }

    fn check_wire_size(length: usize) -> Result<(), TxError> {
        if length > MAX_TRANSACTION_BYTES {
            return Err(TxError::LimitExceeded {
                value: length as u64,
                max: MAX_TRANSACTION_BYTES as u64,
            });
        }
        Ok(())
    }

    /// Decode a canonical Lotus v7 transaction from wire bytes (rejecting trailing bytes).
    pub fn decode(bytes: &[u8]) -> Result<Self, TxError> {
        Self::check_wire_size(bytes.len())?;
        let mut cur = Cursor::new(bytes);
        let version = cur.read_u32_le()?;
        if version != TX_VERSION_V7 {
            return Err(TxError::UnsupportedVersion(version));
        }
        let lock = cur.read_u64_le()?;
        let lock_kind = (lock & 0xff) as u8;
        let lock_value = lock >> 8;
        if lock_kind > 2 || (lock_kind == 0 && lock_value != 0) {
            return Err(TxError::InvalidLock {
                kind: lock_kind,
                value: lock_value,
            });
        }
        let input_count = cur.read_u16_le()? as usize;
        let output_count = cur.read_u16_le()? as usize;
        if input_count == 0 || input_count > MAX_INPUTS {
            return Err(TxError::InvalidInputCount(input_count));
        }
        if output_count > MAX_OUTPUTS {
            return Err(TxError::InvalidOutputCount(output_count));
        }
        let mut inputs = Vec::with_capacity(input_count);
        let mut reads = Vec::new();
        for _ in 0..input_count {
            match Input::decode_wire(&mut cur)? {
                WireInput::Read(read) => reads.push(read),
                // Every read input follows every other input.
                WireInput::Input(_) if !reads.is_empty() => {
                    return Err(TxError::ReadInputOrder);
                }
                WireInput::Input(input) => inputs.push(input),
            }
        }
        if inputs.is_empty() {
            return Err(TxError::InvalidInputCount(inputs.len()));
        }
        let mut outputs = Vec::with_capacity(output_count);
        for _ in 0..output_count {
            outputs.push(Output::decode(&mut cur)?);
        }
        cur.finish()?;
        let transaction = Self {
            version,
            lock,
            inputs,
            reads,
            outputs,
        };
        transaction.validate_shape_and_outpoints()?;
        transaction.validate_topology()?;
        Ok(transaction)
    }

    fn validate_topology(&self) -> Result<(), TxError> {
        for input in &self.inputs {
            input.validate_spend_bounds()?;
            if matches!(&input.auth, InputAuth::Spend { witnesses, .. } if witnesses.is_empty()) {
                return Err(TxError::EmptySpendWitnesses);
            }
        }
        for output in &self.outputs {
            output.validate_topology()?;
        }
        Ok(())
    }

    fn read_leaves(&self, tag: &'static str) -> impl Iterator<Item = Hash32> + '_ {
        self.reads.iter().map(move |read| {
            let mut buf = Vec::with_capacity(READ_INPUT_BYTES);
            encode_read_input(read, &mut buf);
            tagged_hash(tag, &buf)
        })
    }

    /// Indexed Merkle root over `InputCoreLeaf(i) = H_inputcore(InputCore(i))`,
    /// the read leaves last.
    pub fn inputs_root(&self) -> Hash32 {
        let mut buf = Vec::new();
        let leaves: Vec<Hash32> = self
            .inputs
            .iter()
            .map(|inp| {
                buf.clear();
                inp.encode_core(&mut buf);
                tagged_hash(TAG_INPUTCORE, &buf)
            })
            .chain(self.read_leaves(TAG_INPUTCORE))
            .collect();
        indexed_tree_root(&leaves)
    }

    /// Indexed Merkle root over `InputFullLeaf(i) = H_inputfull(Input(i))`,
    /// the read leaves last.
    pub fn full_inputs_root(&self) -> Hash32 {
        let mut buf = Vec::new();
        let leaves: Vec<Hash32> = self
            .inputs
            .iter()
            .map(|inp| {
                buf.clear();
                inp.encode_full(&mut buf);
                tagged_hash(TAG_INPUTFULL, &buf)
            })
            .chain(self.read_leaves(TAG_INPUTFULL))
            .collect();
        indexed_tree_root(&leaves)
    }

    /// `ReadsRoot = IndexedTreeRoot(InputCoreLeaf(read_k))`; `None` without reads.
    pub fn reads_root(&self) -> Option<Hash32> {
        if self.reads.is_empty() {
            return None;
        }
        let leaves: Vec<Hash32> = self.read_leaves(TAG_INPUTCORE).collect();
        Some(indexed_tree_root(&leaves))
    }

    /// Indexed Merkle root over `OutputLeaf(j) = H_output(Bytes(Output[j]))`.
    pub fn outputs_root(&self) -> Result<Hash32, TxError> {
        let mut buf = Vec::new();
        let mut leaves = Vec::with_capacity(self.outputs.len());
        for o in &self.outputs {
            buf.clear();
            o.encode(&mut buf)?;
            leaves.push(output_leaf(&buf));
        }
        Ok(indexed_tree_root(&leaves))
    }

    /// Core transaction identity (`TxID`, independent of witness arguments):
    /// `H_txid(ChainID || TxHeaderCore || InputsRoot || OutputsRoot)`.
    pub fn txid(&self, chain_id: &Hash32) -> Result<Hash32, TxError> {
        let mut preimage = [0u8; 112];
        preimage[0..32].copy_from_slice(chain_id);
        preimage[32..48].copy_from_slice(&self.header_core());
        preimage[48..80].copy_from_slice(&self.inputs_root());
        preimage[80..112].copy_from_slice(&self.outputs_root()?);
        Ok(tagged_hash(TAG_TXID, &preimage))
    }

    /// Full transaction identity (`TxHash`, committing witness arguments):
    /// `H_txhash(ChainID || TxHeaderCore || FullInputsRoot || OutputsRoot)`.
    pub fn txhash(&self, chain_id: &Hash32) -> Result<Hash32, TxError> {
        let mut preimage = [0u8; 112];
        preimage[0..32].copy_from_slice(chain_id);
        preimage[32..48].copy_from_slice(&self.header_core());
        preimage[48..80].copy_from_slice(&self.full_inputs_root());
        preimage[80..112].copy_from_slice(&self.outputs_root()?);
        Ok(tagged_hash(TAG_TXHASH, &preimage))
    }

    /// Compute the 32-byte `SigMessage` for a spend input under signing mode `0x00`, `0x01`, or `0x02`.
    ///
    /// `leaf_hash` is `branch_leaf(script)` for a native spend or `legacy_bridge_leaf(...)` for a legacy bridge spend.
    /// Full mode requires one `resolved_coins` entry per input, with each spend coin resolved and
    /// `None` for mint inputs. Partial modes require the selected input's coin.
    /// Output totals and totals of all supplied spend coins must fit the per-asset amount cap.
    pub fn signature_message(
        &self,
        chain_id: &Hash32,
        mode: SigMode,
        input_index: usize,
        branch_index: u32,
        leaf_hash: &Hash32,
        resolved_coins: &[Option<CoinOutput>],
    ) -> Result<Hash32, TxError> {
        if input_index >= self.inputs.len() {
            return Err(TxError::InputIndexOutOfRange {
                index: input_index,
                count: self.inputs.len(),
            });
        }
        if !matches!(self.inputs[input_index].auth, InputAuth::Spend { .. }) {
            return Err(TxError::InvalidSigModeForInput { mode });
        }
        self.validate_topology()?;
        check_limit(u64::from(branch_index), (MAX_OUTPUT_BRANCHES - 1) as u64)?;
        self.validate_output_totals()?;
        let input_amounts = self
            .inputs
            .iter()
            .zip(resolved_coins)
            .filter(|(input, _)| {
                matches!(
                    input.auth,
                    InputAuth::Spend { .. } | InputAuth::ExpiredSpend
                )
            })
            .filter_map(|(_, coin)| match coin {
                Some(CoinOutput::Native(output)) => Some((output.token_id, output.value)),
                Some(CoinOutput::Legacy(output)) => Some((None, output.value)),
                None => None,
            });
        validate_asset_totals(input_amounts)?;

        // SpendSelector = 0x01 || input_index:u32 || branch_index:u32 || leaf_hash:32 (41 bytes)
        let mut selector = [0u8; 41];
        selector[0] = INPUT_FLAG_SPEND;
        selector[1..5].copy_from_slice(&(input_index as u32).to_le_bytes());
        selector[5..9].copy_from_slice(&branch_index.to_le_bytes());
        selector[9..41].copy_from_slice(leaf_hash);

        match mode {
            SigMode::Full => {
                if resolved_coins.len() != self.inputs.len() {
                    return Err(TxError::CoinCountMismatch {
                        provided: resolved_coins.len(),
                        expected: self.inputs.len(),
                    });
                }
                let mut encoded_coins: Vec<Option<Vec<u8>>> =
                    Vec::with_capacity(resolved_coins.len());
                for (i, c) in resolved_coins.iter().enumerate() {
                    match (&self.inputs[i].auth, c) {
                        (InputAuth::Spend { .. } | InputAuth::ExpiredSpend, Some(co)) => {
                            encoded_coins.push(Some(co.encode_for_signing()?));
                        }
                        (InputAuth::Spend { .. } | InputAuth::ExpiredSpend, None) => {
                            return Err(TxError::MissingResolvedCoin(i));
                        }
                        (InputAuth::Mint { .. }, _) => encoded_coins.push(None),
                        (InputAuth::Coinbase { .. }, _) => {
                            return Err(TxError::InvalidSigModeForInput { mode });
                        }
                    }
                }
                let slices: Vec<Option<&[u8]>> =
                    encoded_coins.iter().map(|o| o.as_deref()).collect();
                let c_root = coins_root(&slices);
                let txid = self.txid(chain_id)?;

                // 32 + 1 + 32 + 32 + 41 = 138 bytes
                let mut preimage = [0u8; 138];
                preimage[0..32].copy_from_slice(chain_id);
                preimage[32] = SigMode::Full as u8;
                preimage[33..65].copy_from_slice(&txid);
                preimage[65..97].copy_from_slice(&c_root);
                preimage[97..138].copy_from_slice(&selector);
                Ok(tagged_hash(TAG_SIGHASH, &preimage))
            }
            SigMode::OwnInputAllOutputs => {
                let coin = resolved_coins
                    .get(input_index)
                    .and_then(|c| c.as_ref())
                    .ok_or(TxError::MissingResolvedCoin(input_index))?;
                let mut input_core = Vec::new();
                self.inputs[input_index].encode_core(&mut input_core);
                let coin_bytes = coin.encode_for_signing()?;
                let own_hash = own_input_hash(&input_core, &coin_bytes);
                let o_root = self.outputs_root()?;
                Ok(self.own_input_message(
                    chain_id,
                    SigMode::OwnInputAllOutputs,
                    &own_hash,
                    &o_root,
                    &selector,
                ))
            }
            SigMode::OwnInputOneOutput => {
                if input_index >= self.outputs.len() {
                    return Err(TxError::OutputIndexOutOfRange {
                        index: input_index,
                        count: self.outputs.len(),
                    });
                }
                let coin = resolved_coins
                    .get(input_index)
                    .and_then(|c| c.as_ref())
                    .ok_or(TxError::MissingResolvedCoin(input_index))?;
                let mut input_core = Vec::new();
                self.inputs[input_index].encode_core(&mut input_core);
                let coin_bytes = coin.encode_for_signing()?;
                let own_hash = own_input_hash(&input_core, &coin_bytes);
                let out_bytes = self.outputs[input_index].encode_to_vec()?;
                let out_leaf = output_leaf(&out_bytes);
                Ok(self.own_input_message(
                    chain_id,
                    SigMode::OwnInputOneOutput,
                    &own_hash,
                    &out_leaf,
                    &selector,
                ))
            }
        }
    }

    /// Modes 01 and 02: `ChainID || mode || version || lock || OwnInputHash
    /// || outputs || ReadsRoot? || Selector` (150 bytes, or 182 with a read).
    fn own_input_message(
        &self,
        chain_id: &Hash32,
        mode: SigMode,
        own_hash: &Hash32,
        outputs: &Hash32,
        selector: &[u8; 41],
    ) -> Hash32 {
        let mut preimage = Vec::with_capacity(182);
        preimage.extend_from_slice(chain_id);
        preimage.push(mode as u8);
        preimage.extend_from_slice(&self.version.to_le_bytes());
        preimage.extend_from_slice(&self.lock.to_le_bytes());
        preimage.extend_from_slice(own_hash);
        preimage.extend_from_slice(outputs);
        if let Some(reads_root) = self.reads_root() {
            preimage.extend_from_slice(&reads_root);
        }
        preimage.extend_from_slice(selector);
        tagged_hash(TAG_SIGHASH, &preimage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hash::{
        branch_leaf, coin_leaf, keyhash, keyhash_program, legacy_bridge_leaf, own_input_hash,
    };
    use crate::schnorr::SecretKey;

    #[test]
    fn signing_bounds_totals_on_each_side_for_each_asset() {
        use crate::psbt::{Psbt, PsbtError};

        let maximum = 1_u64 << 62;
        let chain_id = [1; 32];
        let script = vec![0x51];
        let leaf = branch_leaf(&script);
        let native = |value| Output::native_payment(value, leaf);
        let asset = |id, value| Output {
            flags: OUTPUT_FLAG_HAS_TOKEN,
            token_id: Some([id; 32]),
            ..native(value)
        };
        let spend = |index| Input {
            prev_out: OutPoint {
                txid: [index; 32],
                index: 0,
            },
            sequence: u32::MAX,
            auth: InputAuth::Spend {
                path_index: 0,
                witnesses: vec![BranchWitness {
                    script: script.clone(),
                    siblings: vec![],
                    args: vec![],
                }],
            },
        };
        let mut tx = Transaction {
            reads: Vec::new(),
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![
                spend(1),
                spend(2),
                spend(3),
                Input {
                    auth: InputAuth::ExpiredSpend,
                    ..spend(4)
                },
                spend(5),
            ],
            outputs: vec![
                native(maximum - 1),
                native(1),
                asset(1, maximum - 1),
                asset(1, 1),
                asset(2, maximum),
            ],
        };
        let mut coins: Vec<_> = tx
            .outputs
            .iter()
            .cloned()
            .map(|output| Some(CoinOutput::Native(output)))
            .collect();
        coins[1] = Some(CoinOutput::Legacy(LegacyCoinOutput {
            value: 1,
            script_pub_key: script.clone(),
        }));
        tx.outputs[3].flags |= OUTPUT_FLAG_IS_BURN;
        tx.outputs[3].paths.clear();
        tx.encode().unwrap();
        let error = TxError::LimitExceeded {
            value: maximum + 1,
            max: maximum,
        };
        let mut template = tx.clone();
        template.inputs[3] = spend(4);
        Psbt::from_template(chain_id, template.clone()).unwrap();
        for index in [1, 3] {
            let mut excessive_output = tx.clone();
            excessive_output.outputs[index].value += 1;
            assert_eq!(excessive_output.encode(), Err(error.clone()));
            // Totals are a consensus rule, not a framing rule: the decoder still reads them.
            let mut raw = excessive_output.header_core().to_vec();
            for input in &excessive_output.inputs {
                input.encode_full(&mut raw);
            }
            for output in &excessive_output.outputs {
                output.encode(&mut raw).unwrap();
            }
            assert_eq!(Transaction::decode(&raw).unwrap(), excessive_output);
            let mut excessive_template = template.clone();
            excessive_template.outputs = excessive_output.outputs;
            assert_eq!(
                Psbt::from_template(chain_id, excessive_template),
                Err(PsbtError::Wire(error.clone()))
            );
        }
        for mode in [
            SigMode::Full,
            SigMode::OwnInputAllOutputs,
            SigMode::OwnInputOneOutput,
        ] {
            let sign = |tx: &Transaction, coins: &[Option<CoinOutput>]| {
                tx.signature_message(&chain_id, mode, 0, 0, &leaf, coins)
            };
            sign(&tx, &coins).unwrap();
            if mode != SigMode::Full {
                sign(&tx, &coins[..1]).unwrap();
            }
            for index in [1, 3] {
                let mut excessive_output = tx.clone();
                excessive_output.outputs[index].value += 1;
                assert_eq!(sign(&excessive_output, &coins), Err(error.clone()));

                let mut excessive_input = coins.clone();
                excessive_input[index] = Some(match excessive_input[index].take().unwrap() {
                    CoinOutput::Native(mut output) => {
                        output.value += 1;
                        CoinOutput::Native(output)
                    }
                    CoinOutput::Legacy(mut output) => {
                        output.value += 1;
                        CoinOutput::Legacy(output)
                    }
                });
                assert_eq!(sign(&tx, &excessive_input), Err(error.clone()));
            }
        }
    }

    #[test]
    fn bounds_individual_output_amounts_on_the_wire() {
        let max = 1 << 62;
        for flags in [
            0,
            OUTPUT_FLAG_IS_BURN,
            OUTPUT_FLAG_HAS_TOKEN,
            OUTPUT_FLAG_HAS_TOKEN | OUTPUT_FLAG_IS_BURN,
        ] {
            let mut output = Output::native_payment(max, [1; 32]);
            output.flags = flags;
            if flags & OUTPUT_FLAG_HAS_TOKEN != 0 {
                output.token_id = Some([2; 32]);
            }
            if flags & OUTPUT_FLAG_IS_BURN != 0 {
                output.paths.clear();
            }
            let mut wire = output.encode_to_vec().unwrap();
            assert_eq!(Output::decode(&mut Cursor::new(&wire)).unwrap(), output);
            output.value += 1;
            let error = TxError::LimitExceeded {
                value: output.value,
                max,
            };
            assert_eq!(output.encode_to_vec(), Err(error.clone()));
            wire[1..9].copy_from_slice(&output.value.to_le_bytes());
            assert_eq!(Output::decode(&mut Cursor::new(&wire)), Err(error));
        }
    }

    #[test]
    fn bounds_legacy_coin_amounts_on_the_wire() {
        let max = 1 << 62;
        let mut coin = CoinOutput::Legacy(LegacyCoinOutput {
            value: max,
            script_pub_key: vec![0x51],
        });
        let mut wire = coin.encode_to_vec().unwrap();
        assert_eq!(CoinOutput::decode(&mut Cursor::new(&wire)).unwrap(), coin);
        let CoinOutput::Legacy(output) = &mut coin else {
            unreachable!();
        };
        output.value += 1;
        wire[1..9].copy_from_slice(&output.value.to_le_bytes());
        let error = TxError::LimitExceeded {
            value: max + 1,
            max,
        };
        assert_eq!(coin.encode_to_vec(), Err(error.clone()));
        assert_eq!(CoinOutput::decode(&mut Cursor::new(&wire)), Err(error));
    }

    #[test]
    fn rejects_overlong_transaction_before_decoding() {
        let wire = vec![0; MAX_TRANSACTION_BYTES + 1];
        assert_eq!(
            Transaction::decode(&wire),
            Err(TxError::LimitExceeded {
                value: wire.len() as u64,
                max: MAX_TRANSACTION_BYTES as u64,
            })
        );
    }

    #[test]
    fn round_trips_witnesses_above_the_old_script_and_argument_caps() {
        let transaction = Transaction {
            reads: Vec::new(),
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![Input {
                prev_out: OutPoint {
                    txid: [1; 32],
                    index: 0,
                },
                sequence: u32::MAX,
                auth: InputAuth::Spend {
                    path_index: 0,
                    witnesses: vec![BranchWitness {
                        // The largest script the node accepts (`DefaultTxProfile`).
                        script: vec![0x4e; 10_000],
                        siblings: vec![],
                        args: vec![vec![]; 65],
                    }],
                },
            }],
            outputs: vec![],
        };
        let wire = transaction.encode().unwrap();
        assert_eq!(Transaction::decode(&wire).unwrap(), transaction);
    }

    #[test]
    fn p01_worked_example_exact_digests() {
        // The P01 worked example transaction; digests from the Python reference (node tags).
        let tx_hex = concat!(
            "07000000",
            "0000000000000000",
            "0100",
            "0100",
            "0000000000000000000000000000000000000000000000000000000000000001",
            "00000000",
            "ffffffff",
            "01",
            "00",
            "01",
            "00",
            "00",
            "02",
            "40",
            "0000000000000000000000000000000000000000000000000000000000000000",
            "0000000000000000000000000000000000000000000000000000000000000000",
            "21",
            "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "00",
            "4054890000000000",
            "01",
            "a88cef369f758aec3e594eaa4e8d08c9f12ef3f11bea972ec53a416a148f0605",
            "01",
            "01",
            "00"
        );
        let tx_bytes = hex::decode(tx_hex).unwrap();
        let tx = Transaction::decode(&tx_bytes).unwrap();
        assert_eq!(tx.encode().unwrap(), tx_bytes);

        let chain_id = [0u8; 32];
        let txid = tx.txid(&chain_id).unwrap();
        assert_eq!(
            hex::encode(txid),
            "207f3d5365973d3ae4366c6af8c74a9d3e5a4eb97e2a0755ed04cb0bdf2e2d6f"
        );

        let spk = hex::decode("76a914751e76e8199196d454941c45d1b3a323f1433bd688ac").unwrap();
        let legacy_coin = CoinOutput::Legacy(LegacyCoinOutput {
            value: 10_000_000,
            script_pub_key: spk.clone(),
        });
        let legacy_coin_bytes = legacy_coin.encode_to_vec().unwrap();
        assert_eq!(
            hex::encode(&legacy_coin_bytes),
            "8080969800000000001976a914751e76e8199196d454941c45d1b3a323f1433bd688ac"
        );

        let bridge_leaf = legacy_bridge_leaf(&spk, &[]);
        assert_eq!(
            hex::encode(bridge_leaf),
            "f0ae8a72b988791ff47d001ef977dd115241496c21bf9d0f9740c221bc22dbfa"
        );

        assert_eq!(
            hex::encode(coin_leaf(Some(&legacy_coin_bytes))),
            "47ca48f488a36059886ecd5863a05a7e6539e7555fe1382ef3dfba397b5b017d"
        );

        let mut input_core = Vec::new();
        tx.inputs[0].encode_core(&mut input_core);
        assert_eq!(
            hex::encode(own_input_hash(&input_core, &legacy_coin_bytes)),
            "4f801d144487b8000e1cd64ccd5677702eec5bf0142a79c1e4549a4782b3ff9b"
        );

        let resolved = vec![Some(legacy_coin)];
        let m0 = tx
            .signature_message(&chain_id, SigMode::Full, 0, 0, &bridge_leaf, &resolved)
            .unwrap();
        assert_eq!(
            hex::encode(m0),
            "85f738d4211bfbd50b885124a07fed9c4fb9c72eb2ff0081f8bcd3fd86e44272"
        );
        let m1 = tx
            .signature_message(
                &chain_id,
                SigMode::OwnInputAllOutputs,
                0,
                0,
                &bridge_leaf,
                &resolved,
            )
            .unwrap();
        assert_eq!(
            hex::encode(m1),
            "c235626cb04909e4d3207491ffa2adb9d08425e54b3442c1cf25f1d4da7c6cac"
        );
        let m2 = tx
            .signature_message(
                &chain_id,
                SigMode::OwnInputOneOutput,
                0,
                0,
                &bridge_leaf,
                &resolved,
            )
            .unwrap();
        assert_eq!(
            hex::encode(m2),
            "b914e38791aeb99c13a3ccabf6f81a679654b9c567be1c7b20610121aaf72e90"
        );
    }

    #[test]
    fn native_spend_txid_txhash_and_bip340_sign_verify_roundtrip() {
        let mut sk_bytes = [0u8; 32];
        sk_bytes[31] = 1;
        let sk = SecretKey::from_bytes(sk_bytes).unwrap();
        let pk = sk.xonly_public_key();
        let prog = keyhash_program(&keyhash(pk.as_bytes()));
        let leaf = branch_leaf(&prog);

        let spent_coin = CoinOutput::Native(Output::native_payment(100_000, leaf));
        let mut tx = Transaction {
            reads: Vec::new(),
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![Input {
                prev_out: OutPoint {
                    txid: [0x22; 32],
                    index: 0,
                },
                sequence: 0xffff_ffff,
                auth: InputAuth::Spend {
                    path_index: 0,
                    witnesses: vec![BranchWitness {
                        script: prog.to_vec(),
                        siblings: vec![],
                        args: vec![],
                    }],
                },
            }],
            outputs: vec![Output::native_payment(99_000, leaf)],
        };

        let chain_id = [0x42u8; 32];
        let txid_before = tx.txid(&chain_id).unwrap();
        let txhash_before = tx.txhash(&chain_id).unwrap();

        let msg = tx
            .signature_message(&chain_id, SigMode::Full, 0, 0, &leaf, &[Some(spent_coin)])
            .unwrap();
        let sig = sk.sign(&msg).unwrap();
        pk.verify(&msg, &sig).unwrap();

        // Populate witness arguments: [signature, xonly_pubkey]
        if let InputAuth::Spend { witnesses, .. } = &mut tx.inputs[0].auth {
            witnesses[0].args = vec![sig.to_vec(), pk.as_bytes().to_vec()];
        }

        // TxID MUST remain unchanged while TxHash MUST change
        let txid_after = tx.txid(&chain_id).unwrap();
        let txhash_after = tx.txhash(&chain_id).unwrap();
        assert_eq!(txid_before, txid_after);
        assert_ne!(txhash_before, txhash_after);

        // Full wire round-trip
        let wire = tx.encode().unwrap();
        let decoded = Transaction::decode(&wire).unwrap();
        assert_eq!(decoded, tx);
    }

    fn dummy_spend(txid_byte: u8, index: u32) -> Input {
        Input {
            prev_out: OutPoint {
                txid: [txid_byte; 32],
                index,
            },
            sequence: u32::MAX,
            auth: InputAuth::Spend {
                path_index: 0,
                witnesses: vec![BranchWitness {
                    script: vec![0x4e],
                    siblings: vec![],
                    args: vec![],
                }],
            },
        }
    }

    fn dummy_coinbase() -> Input {
        Input {
            prev_out: OutPoint {
                txid: [0u8; 32],
                index: 1,
            },
            sequence: u32::MAX,
            auth: InputAuth::Coinbase { data: None },
        }
    }

    fn dummy_mint(txid: Hash32, index: u32) -> Input {
        Input {
            prev_out: OutPoint { txid, index },
            sequence: u32::MAX,
            auth: InputAuth::Mint {
                witness: BranchWitness {
                    script: vec![0x4e],
                    siblings: vec![],
                    args: vec![],
                },
            },
        }
    }

    fn raw_wire_unchecked(tx: &Transaction) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&tx.header_core());
        for inp in &tx.inputs {
            inp.encode_full(&mut out);
        }
        for read in &tx.reads {
            encode_read_input(read, &mut out);
        }
        for o in &tx.outputs {
            o.encode(&mut out).unwrap();
        }
        out
    }

    #[test]
    fn rejects_duplicate_input_outpoints_without_reads() {
        let tx = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![dummy_spend(0x11, 0), dummy_spend(0x11, 0)],
            reads: vec![],
            outputs: vec![Output::native_payment(1_000, [0x22; 32])],
        };
        assert_eq!(tx.validate_structure(), Err(TxError::RepeatedOutpoint));
        assert_eq!(tx.encode(), Err(TxError::RepeatedOutpoint));
        let wire = raw_wire_unchecked(&tx);
        assert_eq!(Transaction::decode(&wire), Err(TxError::RepeatedOutpoint));
    }

    #[test]
    fn enforces_coinbase_shape_and_exposes_is_coinbase() {
        let valid_coinbase = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![dummy_coinbase()],
            reads: vec![],
            outputs: vec![Output::native_payment(5_000, [0x33; 32])],
        };
        assert!(valid_coinbase.is_coinbase());
        let wire = valid_coinbase.encode().unwrap();
        let decoded = Transaction::decode(&wire).unwrap();
        assert!(decoded.is_coinbase());

        // [Spend, Coinbase] must be rejected and reported as coinbase.
        let spend_then_coinbase = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![dummy_spend(0x11, 0), dummy_coinbase()],
            reads: vec![],
            outputs: vec![Output::native_payment(5_000, [0x33; 32])],
        };
        assert!(spend_then_coinbase.is_coinbase());
        assert_eq!(
            spend_then_coinbase.validate_structure(),
            Err(TxError::CoinbaseShape)
        );
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&spend_then_coinbase)),
            Err(TxError::CoinbaseShape)
        );

        // Coinbase with non-zero lock_kind rejected.
        let locked_coinbase = Transaction {
            lock: 1 | (100 << 8),
            ..valid_coinbase.clone()
        };
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&locked_coinbase)),
            Err(TxError::CoinbaseShape)
        );

        // Coinbase with zero outputs rejected.
        let empty_out_coinbase = Transaction {
            outputs: vec![],
            ..valid_coinbase.clone()
        };
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&empty_out_coinbase)),
            Err(TxError::CoinbaseShape)
        );

        // Coinbase with token output rejected.
        let token_coinbase = Transaction {
            outputs: vec![Output {
                flags: OUTPUT_FLAG_HAS_TOKEN,
                value: 1_000,
                token_id: Some([0x44; 32]),
                state_root: None,
                branches: vec![[0x33; 32]],
                paths: vec![vec![0]],
            }],
            ..valid_coinbase.clone()
        };
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&token_coinbase)),
            Err(TxError::CoinbaseShape)
        );

        // Coinbase with state output rejected.
        let state_coinbase = Transaction {
            outputs: vec![Output {
                flags: OUTPUT_FLAG_HAS_STATE,
                value: 1_000,
                token_id: None,
                state_root: Some([0x55; 32]),
                branches: vec![[0x33; 32]],
                paths: vec![vec![0]],
            }],
            ..valid_coinbase
        };
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&state_coinbase)),
            Err(TxError::CoinbaseShape)
        );
    }

    #[test]
    fn rejects_mint_only_tx_and_invalid_mint_pseudo_outpoint() {
        let mint_only = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![dummy_mint([0x77; 32], 0)],
            reads: vec![],
            outputs: vec![Output::native_payment(1_000, [0x33; 32])],
        };
        assert!(!mint_only.is_coinbase());
        assert_eq!(
            mint_only.validate_structure(),
            Err(TxError::MissingSpendInput)
        );
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&mint_only)),
            Err(TxError::MissingSpendInput)
        );

        // Zero prev_txid on mint rejected even alongside a valid spend.
        let zero_txid_mint = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![dummy_spend(0x11, 0), dummy_mint([0u8; 32], 0)],
            reads: vec![],
            outputs: vec![Output::native_payment(1_000, [0x33; 32])],
        };
        assert_eq!(
            zero_txid_mint.validate_structure(),
            Err(TxError::InvalidMintOutpoint)
        );
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&zero_txid_mint)),
            Err(TxError::InvalidMintOutpoint)
        );

        // Non-zero prev_index on mint rejected even alongside a valid spend.
        let nonzero_idx_mint = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![dummy_spend(0x11, 0), dummy_mint([0x77; 32], 1)],
            reads: vec![],
            outputs: vec![Output::native_payment(1_000, [0x33; 32])],
        };
        assert_eq!(
            nonzero_idx_mint.validate_structure(),
            Err(TxError::InvalidMintOutpoint)
        );
        assert_eq!(
            Transaction::decode(&raw_wire_unchecked(&nonzero_idx_mint)),
            Err(TxError::InvalidMintOutpoint)
        );

        // Valid spend + valid mint passes.
        let valid_mint_tx = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![dummy_spend(0x11, 0), dummy_mint([0x77; 32], 0)],
            reads: vec![],
            outputs: vec![Output::native_payment(1_000, [0x33; 32])],
        };
        let wire = valid_mint_tx.encode().unwrap();
        assert_eq!(Transaction::decode(&wire).unwrap(), valid_mint_tx);

        // ExpiredSpend alone satisfies ordinary spend requirement.
        let expired_only = Transaction {
            version: TX_VERSION_V7,
            lock: 0,
            inputs: vec![Input {
                prev_out: OutPoint {
                    txid: [0x88; 32],
                    index: 0,
                },
                sequence: u32::MAX,
                auth: InputAuth::ExpiredSpend,
            }],
            reads: vec![],
            outputs: vec![Output::native_payment(1_000, [0x33; 32])],
        };
        let wire = expired_only.encode().unwrap();
        assert_eq!(Transaction::decode(&wire).unwrap(), expired_only);
    }
}
