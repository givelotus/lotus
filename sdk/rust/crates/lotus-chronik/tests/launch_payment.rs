//! Pass LOTUS_SDK_RPC_URL, LOTUS_SDK_RPC_COOKIE and LOTUS_SDK_CHRONIK_URL for a fresh
//! loopback regtest node. Enable launch rules and Chronik, disable peers and
//! nonstandard transactions, then run:
//! cargo test -p lotus-chronik --test launch_payment -- --ignored --nocapture

mod common;

use std::{future::Future, time::Duration};

use common::{decimal_atoms, fee_vectors, LocalNode};
use lotus_chronik::{ChronikError, NativeScript, ScriptHistory};
use lotus_core::{
    address::{Address, Network},
    block::Block,
    hash::{keyhash, keyhash_program, CommitmentDomain},
    schnorr::SecretKey,
    tx::{
        BranchWitness, CoinOutput, Input, InputAuth, OutPoint, Output, SigMode, Transaction,
        TransactionWireProfile, TX_VERSION_V7,
    },
};
use serde_json::{json, Value};

#[tokio::test]
#[ignore = "requires a fresh disposable regtest node with launch rules, Chronik, and standard transaction policy"]
async fn mines_schema_nine_payment_over_chronik() {
    let LocalNode {
        rpc,
        chronik,
        binding,
        chain_id,
        hash_text_order,
    } = LocalNode::connect().await;
    let domain = CommitmentDomain::Staged;
    let profile = TransactionWireProfile::Staged;
    let secret = SecretKey::from_bytes([1; 32]).unwrap();
    let public_key = secret.xonly_public_key();
    let sender = Address::from_xonly_pubkey(Network::Regtest, public_key.as_bytes());
    let recipient_key = SecretKey::from_bytes([2; 32]).unwrap().xonly_public_key();
    let recipient = Address::from_xonly_pubkey(Network::Regtest, recipient_key.as_bytes());
    let script = keyhash_program(&keyhash(public_key.as_bytes()));
    let root = domain.branch_leaf(&script);
    assert_eq!(sender.branch_root_with_domain(domain), root);

    let blocks: Vec<String> = rpc
        .call("generatetoaddress", json!([101, sender.encode()]))
        .await
        .unwrap();
    assert_eq!(blocks.len(), 101);
    let coinbase_block = rpc.getblock(&blocks[0], 0).await.unwrap();
    let wire = hex::decode(coinbase_block.as_str().unwrap()).unwrap();
    let funding_block = Block::decode_with_profile(&wire, profile).unwrap();
    let coinbase = &funding_block.transactions[0].transaction;
    let previous = coinbase.outputs[0].clone();
    assert_eq!(previous, Output::native_payment(previous.value, root));
    let funding_txid = coinbase.txid_with_domain(&chain_id, domain).unwrap();
    let funding = rpc.getblock(&blocks[0], 1).await.unwrap();
    assert_eq!(funding["tx"][0], hash_text_order.format(&funding_txid));
    let indexed_coinbase = retry_index_read(|| chronik.core_raw_tx_by_digest(&funding_txid))
        .await
        .unwrap();
    assert_eq!(
        indexed_coinbase.raw_tx,
        coinbase.encode_with_profile(profile).unwrap()
    );
    let sender_coins = retry_index_read(|| chronik.native_script_utxos(NativeScript::Branch(root)))
        .await
        .unwrap();
    assert!(sender_coins.utxos.iter().any(|coin| {
        coin.sats == i64::try_from(previous.value).unwrap()
            && coin.token.is_none()
            && coin
                .outpoint
                .as_ref()
                .is_some_and(|outpoint| outpoint.txid == funding_txid && outpoint.out_idx == 0)
    }));

    let vectors = fee_vectors();
    let vector = vectors["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "keyhash-payment-1in-2out" && row["scenario"] == "I=1")
        .unwrap();
    let status = chronik.status().await.unwrap();
    let quote = status
        .fee_quote_for(&binding)
        .expect("complete quote from the bound node");
    assert_eq!(quote.tip_height, blocks.len() as u64);
    assert_eq!(
        quote.tip_block_id,
        hash_text_order.parse(blocks.last().unwrap()).unwrap(),
    );
    let node_rate: Value = rpc.call("getfeerateinfo", json!([])).await.unwrap();
    let rates = quote.rates;
    assert_eq!(
        node_rate["indexed_feerate_per_kcu"],
        rates.relay_atoms_per_kcu
    );
    assert_eq!(
        node_rate["floor_feerate_per_kcu"],
        rates.floor_atoms_per_kcu
    );
    assert_eq!(node_rate["dust_limit"], rates.dust_limit_atoms);
    assert_eq!(
        vector["rate_per_kcu"],
        rates.relay_atoms_per_kcu.to_string()
    );
    // The launch floor can move between genesis and the maturity tip. The
    // RPC and Chronik observations above must agree at the current tip.
    assert_eq!(
        vector["inputs"]["dust_limit_atoms"],
        rates.dust_limit_atoms.to_string()
    );

    let size = vector["size_bytes"].as_u64().unwrap();
    let cost = size * 2 + vector["cost"]["invocation_charges_cu"][0].as_u64().unwrap();
    assert_eq!(vector["cost"]["transaction_cost_cu"], cost);
    let fee = u64::try_from(rates.relay_fee(cost, 0, 1, 2)).unwrap();
    assert_eq!(vector["relay_fee_atoms"], fee.to_string());

    let amount = 4_567_891;
    let recipient_root = recipient.branch_root_with_domain(domain);
    let recipient_output = Output::native_payment(amount, recipient_root);
    let change = Output::native_payment(previous.value - amount - fee, root);
    let mut payment = Transaction {
        version: TX_VERSION_V7,
        lock: 0,
        inputs: vec![Input {
            prev_out: OutPoint {
                txid: funding_txid,
                index: 0,
            },
            sequence: u32::MAX,
            auth: InputAuth::Spend {
                path_index: 0,
                witnesses: vec![BranchWitness {
                    script: script.to_vec(),
                    siblings: vec![],
                    args: vec![],
                }],
            },
        }],
        outputs: vec![recipient_output.clone(), change],
    };
    let signature_message = payment
        .signature_message_with_domain(
            &chain_id,
            SigMode::Full,
            0,
            0,
            &root,
            &[Some(CoinOutput::Native(previous.clone()))],
            domain,
        )
        .unwrap();
    let InputAuth::Spend { witnesses, .. } = &mut payment.inputs[0].auth else {
        unreachable!();
    };
    witnesses[0].args = vec![
        secret.sign(&signature_message).unwrap().to_vec(),
        public_key.as_bytes().to_vec(),
    ];
    let raw = payment.encode_with_profile(profile).unwrap();
    assert_eq!(raw.len() as u64, size);
    let txid = payment.txid_with_domain(&chain_id, domain).unwrap();
    let txhash = payment.txhash_with_domain(&chain_id, domain).unwrap();
    assert_ne!(txid, txhash);
    assert_eq!(chronik.broadcast_tx(raw.clone()).await.unwrap().txid, txid);
    let pending = retry_index_read(|| {
        chronik.native_script_history(
            NativeScript::Branch(recipient_root),
            ScriptHistory::Unconfirmed,
            None,
            None,
        )
    })
    .await
    .unwrap();
    let indexed_pending = pending.txs.iter().find(|tx| tx.txid == txid).unwrap();
    assert!(indexed_pending.block.is_none());
    assert_eq!(
        indexed_pending.outputs[0].sats,
        i64::try_from(amount).unwrap()
    );
    assert!(indexed_pending.outputs[0].token.is_none());

    let [block]: [String; 1] = rpc
        .call("generatetoaddress", json!([1, sender.encode()]))
        .await
        .unwrap();
    let rpc_txid = hash_text_order.format(&txid);
    let confirmed: Value = rpc
        .call("getrawtransaction", json!([rpc_txid, true, block]))
        .await
        .unwrap();
    assert_eq!(confirmed["confirmations"], 1);
    assert_eq!(confirmed["hex"], hex::encode(&raw));
    let summary: Value = rpc
        .call(
            "getblockstats",
            json!([block, ["txs", "totalfee", "total_out"]]),
        )
        .await
        .unwrap();
    assert_eq!(summary["txs"], 2);
    assert_eq!(decimal_atoms(&summary["totalfee"]), u128::from(fee));
    assert_eq!(
        decimal_atoms(&summary["total_out"]),
        u128::from(previous.value - fee)
    );

    let raw_block = rpc.getblock(&block, 0).await.unwrap();
    let bytes = hex::decode(raw_block.as_str().unwrap()).unwrap();
    let decoded = Block::decode_with_profile(&bytes, profile).unwrap();
    let [coinbase, mined] = decoded.transactions.as_slice() else {
        panic!("expected only the coinbase and payment");
    };
    assert_eq!(mined.transaction, payment);
    assert_eq!(mined.transaction.outputs[0], recipient_output);
    let reward: u128 = coinbase
        .transaction
        .outputs
        .iter()
        .map(|output| u128::from(output.value))
        .sum();

    let height = rpc.getblockcount().await.unwrap();
    let indexed = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let status = chronik.status().await.unwrap();
            if status
                .indexed_anchor
                .is_some_and(|anchor| anchor.height == height)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        chronik
            .core_block_by_height(height)
            .await
            .unwrap()
            .block_info
            .unwrap()
    })
    .await
    .expect("Chronik indexed the mined payment block");
    assert_eq!(indexed.hash, hash_text_order.parse(&block).unwrap());
    assert_eq!(indexed.num_txs, 2);
    assert_eq!(indexed.sum_input_sats, previous.value.to_string());
    assert_eq!(indexed.sum_coinbase_output_sats, reward.to_string());
    assert_eq!(
        indexed.sum_normal_output_sats,
        (previous.value - fee).to_string()
    );
    assert_eq!(indexed.sum_burned_sats, "0");

    let native_block = retry_index_read(|| chronik.block_by_height(height, None))
        .await
        .unwrap();
    let digest = hex::encode(&indexed.hash);
    let same_block = chronik
        .block_by_id(&digest, Some(&native_block.snapshot_token))
        .await
        .unwrap();
    assert_eq!(same_block, native_block);
    let native_detail = same_block.block.unwrap();
    assert_eq!(native_detail.header_wire, decoded.header);
    assert_eq!(native_detail.header.unwrap().height, height);

    let native_id = hex::encode(txid);
    let native_hash = hex::encode(txhash);
    let output = retry_index_read(|| chronik.output_by_outpoint(&native_id, 0, None))
        .await
        .unwrap()
        .output
        .unwrap();
    assert_eq!(output.txid, txid);
    assert_eq!(output.out_idx, 0);
    assert_eq!(output.value, recipient_output.value);
    assert_eq!(output.branches, recipient_output.branches);
    assert_eq!(output.creation.unwrap().height, height);

    let by_id = retry_index_read(|| chronik.transaction_by_id(&native_id, None))
        .await
        .unwrap();
    let by_hash = retry_index_read(|| chronik.transaction_by_hash(&native_hash, None))
        .await
        .unwrap();
    for response in [by_id, by_hash] {
        let summary = response.tx.unwrap().summary.unwrap();
        assert_eq!(summary.txid, txid);
        assert_eq!(summary.txhash, txhash);
        assert_eq!(summary.location.unwrap().height, height);
        assert_eq!(summary.confirmations, 1);
    }
    println!("Verified native output, transaction by ID, and transaction by hash");
    println!(
        "Rust mined {rpc_txid} at height {height}: {amount} atoms, {fee} fee atoms, {size} bytes"
    );
    println!(
        "Bound quote: relay {}, floor {}, dust {}. Block atoms: spent {}, reward {}, normal {}, burned {}",
        rates.relay_atoms_per_kcu,
        rates.floor_atoms_per_kcu,
        rates.dust_limit_atoms,
        indexed.sum_input_sats,
        indexed.sum_coinbase_output_sats,
        indexed.sum_normal_output_sats,
        indexed.sum_burned_sats,
    );
}

async fn retry_index_read<T, F>(mut read: impl FnMut() -> F) -> Result<T, ChronikError>
where
    F: Future<Output = Result<T, ChronikError>>,
{
    for _ in 0..3 {
        match read().await {
            Err(error)
                if matches!(&error, ChronikError::Unavailable { code, .. }
                    if code.as_deref() == Some("index_unavailable")) =>
            {
                eprintln!("Retrying the same Chronik read after {error:?}");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            result => return result,
        }
    }
    read().await
}
