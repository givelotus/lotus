//! The CLI refuses a payout address its pool cannot pay, before it touches a
//! device or the network. Every run names the packaged example configuration,
//! so no user configuration is read or written.

use std::process::{Command, Output};

const EXAMPLE_CONFIG: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../config.example.toml");
// The SDK's mainnet payment-code vector and the address specification's mainnet example.
const MAINNET_PAYMENT_CODE: &str = "xpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2ucndwj2vw3";
const MAINNET_ADDRESS: &str = "xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx";

fn run(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_lotus-miner-cli"))
        .args(["-c", EXAMPLE_CONFIG])
        .args(args)
        .output()
        .unwrap()
}

fn refusal(args: &[&str]) -> String {
    let output = run(args);
    assert!(!output.status.success(), "{:?} must exit non-zero", args);
    assert!(output.stdout.is_empty(), "{:?} must not start mining", args);
    String::from_utf8(output.stderr).unwrap()
}

#[test]
fn refuses_a_payment_code() {
    let stderr = refusal(&[
        "--network",
        "mainnet",
        "--mine-to-address",
        MAINNET_PAYMENT_CODE,
    ]);
    assert!(
        stderr.contains("This is a payment code, not a payout address. Use your wallet's receive address; it starts with xpi1p."),
        "{}", stderr
    );
}

#[test]
fn refuses_another_networks_address() {
    let stderr = refusal(&["--network", "testnet", "--mine-to-address", MAINNET_ADDRESS]);
    assert!(
        stderr.contains("This is a mainnet address; testnet payout addresses start with txpi1p."),
        "{}",
        stderr
    );
}

#[test]
fn refuses_what_is_not_an_address() {
    let stderr = refusal(&["--network", "mainnet", "--mine-to-address", "xpi1pqqqq"]);
    assert!(
        stderr.contains("This is not a Lotus payout address (bad length). Use your wallet's receive address; it starts with xpi1p."),
        "{}", stderr
    );
}
