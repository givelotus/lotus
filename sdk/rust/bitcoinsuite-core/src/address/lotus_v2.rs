//! Lotus V2 network identity and typed-address encoding.
use super::cashaddress::{convert_bits, polymod, CHARSET};

pub struct NetworkProfile {
    pub id: &'static str,
    /// RPC display order.
    pub genesis_rpc: [u8; 32],
    /// Raw Chronik bytes.
    pub genesis_chronik: [u8; 32],
    /// Digest order, as committed in native signatures.
    pub signing_domain: [u8; 32],
    pub caip2: &'static str,
    pub hrp: &'static str,
    checksum: u64,
}

include!("regtest_generated.rs");

pub enum AddressKind {
    BranchRoot = 0,
    KeyHash = 1,
}

impl NetworkProfile {
    /// Network-level evidence only. A private instance also needs its operator checkpoint.
    pub fn matches_network(
        &self,
        rpc_genesis: &[u8],
        chronik_genesis: &[u8],
        rpc_domain: &[u8],
        chronik_domain: &[u8],
        caip2: &str,
    ) -> bool {
        rpc_genesis == self.genesis_rpc
            && chronik_genesis == self.genesis_chronik
            && rpc_domain == self.signing_domain
            && chronik_domain == self.signing_domain
            && caip2 == self.caip2
    }

    pub fn encode_address(&self, kind: AddressKind, payload: [u8; 32]) -> String {
        let mut symbols = vec![kind as u8];
        symbols.extend(
            convert_bits(payload.into_iter(), 8, 5, true).expect("all bytes fit eight bits"),
        );
        let check = polymod(symbols.iter().copied().chain([0; 8])) ^ self.checksum;
        symbols.extend((0..8).rev().map(|i| ((check >> (5 * i)) & 31) as u8));
        let mut address = format!("{}1", self.hrp);
        address.extend(symbols.into_iter().map(|v| CHARSET[usize::from(v)] as char));
        address
    }
}
