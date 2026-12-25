//! Payout address check, made before the miner contacts a pool.
//!
//! A pool pays a worker in the coinbase, so the worker's address must be one
//! the node can turn into an output: a type-0 (`q`) or type-1 (`p`) address
//! for the pool's network. The format rules live in the SDK decoder
//! (`lotus_core::address`); this module only words its verdict for a miner.

use lotus_core::address::{Address, Network};

use crate::settings::{MAINNET_POOL_URL, TESTNET_POOL_URL};

/// The network a pool URL is known to serve. Only the public pools are known;
/// any other URL (a private node, a regtest node) returns `None`.
pub fn pool_network(pool_url: &str) -> Option<Network> {
    let url = pool_url.trim().trim_end_matches('/').to_ascii_lowercase();
    let host = url.strip_prefix("https://").unwrap_or(&url);
    if host == MAINNET_POOL_URL.trim_start_matches("https://") {
        Some(Network::Mainnet)
    } else if host == TESTNET_POOL_URL.trim_start_matches("https://") {
        Some(Network::Testnet)
    } else {
        None
    }
}

fn network_name(network: Network) -> &'static str {
    match network {
        Network::Mainnet => "mainnet",
        Network::Testnet => "testnet",
        Network::Regtest => "regtest",
    }
}

/// The network of a payment code (`<prefix>1z...`, address type 2), if
/// `address` is one. A payment code names a wallet, not an output, and no node
/// accepts it as a payout address.
fn payment_code_network(address: &str) -> Option<Network> {
    let lower = address.to_ascii_lowercase();
    let (prefix, body) = lower.rsplit_once('1')?;
    let network = Network::from_hrp(prefix)?;
    body.starts_with('z').then_some(network)
}

/// Check that a pool on `expected` (or on any network, when `None`) can pay
/// `address`. The error is a sentence for the person who typed the address.
pub fn check_payout_address(address: &str, expected: Option<Network>) -> Result<(), String> {
    let receive_hint = |network: Option<Network>| match network {
        Some(network) => format!("it starts with {}1p", network.hrp()),
        None => "it starts with xpi1p on mainnet or txpi1p on testnet".to_string(),
    };
    match Address::decode(address) {
        Ok(decoded) => match expected {
            Some(expected) if decoded.network != expected => Err(format!(
                "This is a {} address; {} payout addresses start with {}1p.",
                network_name(decoded.network),
                network_name(expected),
                expected.hrp()
            )),
            _ => Ok(()),
        },
        Err(reason) => match payment_code_network(address) {
            Some(code_network) => Err(format!(
                "This is a payment code, not a payout address. Use your wallet's receive address; {}.",
                receive_hint(expected.or(Some(code_network)))
            )),
            None => Err(format!(
                "This is not a Lotus payout address ({reason}). Use your wallet's receive address; {}.",
                receive_hint(expected)
            )),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The mainnet and testnet payment-code vectors of the SDK fixtures.
    const MAINNET_PAYMENT_CODE: &str = "xpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2ucndwj2vw3";
    const TESTNET_PAYMENT_CODE: &str = "txpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2ucsxr5kcr6";

    fn keyhash(network: Network) -> String {
        Address::from_keyhash(network, [7; 32]).encode()
    }

    #[test]
    fn knows_only_the_public_pools() {
        for url in [
            "https://mainnet.lotus.net",
            "https://MAINNET.lotus.net/",
            "mainnet.lotus.net",
        ] {
            assert_eq!(pool_network(url), Some(Network::Mainnet), "{}", url);
        }
        assert_eq!(
            pool_network("https://testnet.lotus.net"),
            Some(Network::Testnet)
        );
        for url in ["http://127.0.0.1:11604", "https://pool.example.com", ""] {
            assert_eq!(pool_network(url), None, "{}", url);
        }
    }

    #[test]
    fn accepts_both_payable_types_on_their_network() {
        for network in [Network::Mainnet, Network::Testnet, Network::Regtest] {
            let branch_root = Address::from_branch_root(network, [9; 32]).encode();
            for address in [keyhash(network), branch_root] {
                assert_eq!(check_payout_address(&address, Some(network)), Ok(()));
                assert_eq!(check_payout_address(&address, None), Ok(()));
                assert_eq!(
                    check_payout_address(&address.to_ascii_uppercase(), Some(network)),
                    Ok(())
                );
            }
        }
        // The specification's mainnet type-0 example.
        assert_eq!(
            check_payout_address(
                "xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx",
                Some(Network::Mainnet)
            ),
            Ok(())
        );
    }

    #[test]
    fn refuses_a_payment_code() {
        assert_eq!(
            check_payout_address(MAINNET_PAYMENT_CODE, Some(Network::Mainnet)).unwrap_err(),
            "This is a payment code, not a payout address. Use your wallet's receive address; it starts with xpi1p."
        );
        assert_eq!(
            check_payout_address(TESTNET_PAYMENT_CODE, Some(Network::Testnet)).unwrap_err(),
            "This is a payment code, not a payout address. Use your wallet's receive address; it starts with txpi1p."
        );
        // A pool of unknown network: the code's own prefix names the address to use.
        assert_eq!(
            check_payout_address(&MAINNET_PAYMENT_CODE.to_ascii_uppercase(), None).unwrap_err(),
            "This is a payment code, not a payout address. Use your wallet's receive address; it starts with xpi1p."
        );
        // A testnet code pasted for the mainnet pool is still first of all a payment code.
        assert_eq!(
            check_payout_address(TESTNET_PAYMENT_CODE, Some(Network::Mainnet)).unwrap_err(),
            "This is a payment code, not a payout address. Use your wallet's receive address; it starts with xpi1p."
        );
    }

    #[test]
    fn refuses_another_networks_address() {
        assert_eq!(
            check_payout_address(&keyhash(Network::Testnet), Some(Network::Mainnet)).unwrap_err(),
            "This is a testnet address; mainnet payout addresses start with xpi1p."
        );
        assert_eq!(
            check_payout_address(&keyhash(Network::Mainnet), Some(Network::Testnet)).unwrap_err(),
            "This is a mainnet address; testnet payout addresses start with txpi1p."
        );
        assert_eq!(
            check_payout_address(&keyhash(Network::Regtest), Some(Network::Mainnet)).unwrap_err(),
            "This is a regtest address; mainnet payout addresses start with xpi1p."
        );
    }

    #[test]
    fn refuses_what_is_not_an_address() {
        let valid = keyhash(Network::Mainnet);
        let mut typo = valid.clone().into_bytes();
        let last = typo.len() - 1;
        typo[last] = if typo[last] == b'q' { b'p' } else { b'q' };
        let typo = String::from_utf8(typo).unwrap();
        for (address, reason) in [
            (typo.as_str(), "bad checksum"),
            (&valid[..valid.len() - 1], "bad length"),
            (
                "lotus_16PSJNf1EDEfGvaYzaXJCJZrXH4pgiTo7kyW61iGi",
                "mixed case",
            ),
            (
                "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
                "unknown prefix",
            ),
            ("xpi1pqqqq?foo=1", "unknown prefix"),
        ] {
            assert_eq!(
                check_payout_address(address, Some(Network::Mainnet)).unwrap_err(),
                format!(
                    "This is not a Lotus payout address ({reason}). Use your wallet's receive address; it starts with xpi1p."
                ),
                "{}", address
            );
        }
        assert_eq!(
            check_payout_address("nonsense", None).unwrap_err(),
            "This is not a Lotus payout address (unknown prefix). Use your wallet's receive address; it starts with xpi1p on mainnet or txpi1p on testnet."
        );
    }
}
