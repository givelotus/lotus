//! Use the loopback fixture documented in launch_payment.rs with a fresh node:
//! cargo test -p lotus-chronik --test coin_expiry -- --ignored --nocapture

mod common;

use std::time::Duration;

use common::{decimal_atoms, fee_vectors, LocalNode};
use lotus_chronik::{LotusOutputRecord, QueryOptions};
use lotus_core::{
    address::{Address, Network},
    block::Block,
    fees::FeeRates,
    hash::{keyhash, keyhash_program, CommitmentDomain, Hash32, NODE_HASH_TEXT_ORDER},
    schnorr::SecretKey,
    tx::{
        BranchWitness, CoinOutput, Input, InputAuth, OutPoint, Output, SigMode, Transaction,
        TransactionWireProfile, INPUT_FLAG_EXPIRED_SPEND, TX_VERSION_V7,
    },
};
use serde_json::{json, Value};

const DOMAIN: CommitmentDomain = CommitmentDomain::Staged;
const PROFILE: TransactionWireProfile = TransactionWireProfile::Staged;

struct ExpiryQuote {
    rates: FeeRates,
    min_blocks: u64,
    max_blocks: u64,
    rent_q32: u128,
}

impl ExpiryQuote {
    async fn read(node: &LocalNode, height: u64) -> Self {
        let status = node.chronik.status().await.unwrap();
        let quote = status
            .fee_quote_for(&node.binding)
            .expect("bound expiry quote");
        assert_eq!(quote.tip_height, height);
        let lifespan = status.coin_lifespan.unwrap();
        assert_eq!(lifespan.height, height);
        let rent_text = status.rent_atoms_per_block_q32.unwrap();
        let rent_q32 = rent_text.parse().unwrap();
        assert!(rent_q32 > 0);
        let rpc: Value = node.rpc.call("getfeerateinfo", json!([])).await.unwrap();
        assert_eq!(rpc["rent_atoms_per_block_q32"], rent_text);
        assert_eq!(rpc["rent_height"], height);
        assert_eq!(rpc["rent_min_blocks"], lifespan.min_blocks);
        assert_eq!(rpc["rent_max_blocks"], lifespan.max_blocks);
        assert_eq!(
            rpc["indexed_feerate_per_kcu"],
            quote.rates.relay_atoms_per_kcu
        );
        assert_eq!(
            rpc["floor_feerate_per_kcu"],
            quote.rates.floor_atoms_per_kcu
        );
        assert_eq!(rpc["dust_limit"], quote.rates.dust_limit_atoms);
        Self {
            rates: quote.rates,
            min_blocks: lifespan.min_blocks,
            max_blocks: lifespan.max_blocks,
            rent_q32,
        }
    }

    fn expiry(&self, mined_height: u64, fee: u64, outputs: u64) -> u64 {
        let extension = (u128::from(fee / outputs) << 32) / self.rent_q32;
        let lifespan = u128::from(self.min_blocks) + extension;
        mined_height + u64::try_from(lifespan.min(u128::from(self.max_blocks))).unwrap()
    }

    fn fee(&self, wire_bytes: usize, script_cost: u64, outputs: u16) -> u64 {
        let cost = u64::try_from(wire_bytes).unwrap() * 2 + script_cost;
        let fee = self.rates.relay_fee(cost, 0, 1, outputs);
        let expected =
            (u128::from(cost) * u128::from(self.rates.relay_atoms_per_kcu)).div_ceil(1000);
        assert_eq!(fee, expected);
        u64::try_from(fee).unwrap()
    }
}

fn signed_spend(
    chain_id: &Hash32,
    previous: &Output,
    outpoint: OutPoint,
    owner: &SecretKey,
    outputs: Vec<Output>,
) -> Transaction {
    let public = owner.xonly_public_key();
    let script = keyhash_program(&keyhash(public.as_bytes()));
    let leaf = DOMAIN.branch_leaf(&script);
    assert_eq!(previous.branches, [leaf]);
    let mut spend = Transaction {
        version: TX_VERSION_V7,
        lock: 0,
        inputs: vec![Input {
            prev_out: outpoint,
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
        outputs,
    };
    let message = spend
        .signature_message_with_domain(
            chain_id,
            SigMode::Full,
            0,
            0,
            &leaf,
            &[Some(CoinOutput::Native(previous.clone()))],
            DOMAIN,
        )
        .unwrap();
    let InputAuth::Spend { witnesses, .. } = &mut spend.inputs[0].auth else {
        unreachable!()
    };
    witnesses[0].args = vec![
        owner.sign(&message).unwrap().to_vec(),
        public.as_bytes().to_vec(),
    ];
    spend
}

fn unsigned_claim(outpoint: OutPoint, output: Output) -> Transaction {
    Transaction {
        version: TX_VERSION_V7,
        lock: 0,
        inputs: vec![Input {
            prev_out: outpoint,
            sequence: u32::MAX,
            auth: InputAuth::ExpiredSpend,
        }],
        outputs: vec![output],
    }
}

async fn wait_for_index(node: &LocalNode, height: u64) {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let status = node.chronik.status().await.unwrap();
            if status.ready
                && status
                    .indexed_anchor
                    .is_some_and(|anchor| anchor.height == height)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Chronik reached the mined height");
}

async fn mine(node: &LocalNode, address: &str, count: u64) -> Vec<String> {
    let mut blocks = Vec::new();
    let mut remaining = count;
    while remaining > 0 {
        // Keep each request within the client's RPC timeout as the test chain grows.
        let batch = remaining.min(125);
        let mined: Vec<String> = node
            .rpc
            .call("generatetoaddress", json!([batch, address]))
            .await
            .unwrap();
        assert_eq!(mined.len() as u64, batch);
        blocks.extend(mined);
        remaining -= batch;
    }
    blocks
}

async fn confirm(node: &LocalNode, tx: &Transaction, miner: &str, fee: u64) -> (Hash32, u64) {
    let txid = tx.txid_with_domain(&node.chain_id, DOMAIN).unwrap();
    let raw = tx.encode_with_profile(PROFILE).unwrap();
    assert_eq!(
        node.chronik.broadcast_tx(raw.clone()).await.unwrap().txid,
        txid
    );
    let blocks = mine(node, miner, 1).await;
    let block = &blocks[0];
    let rpc_txid = NODE_HASH_TEXT_ORDER.format(&txid);
    let decoded: Value = node
        .rpc
        .call("getrawtransaction", json!([rpc_txid, true, block]))
        .await
        .unwrap();
    assert_eq!(decoded["hex"], hex::encode(&raw));
    assert_eq!(decoded["confirmations"], 1);
    let stats: Value = node
        .rpc
        .call("getblockstats", json!([block, ["txs", "totalfee"]]))
        .await
        .unwrap();
    assert_eq!(stats["txs"], 2);
    assert_eq!(decimal_atoms(&stats["totalfee"]), u128::from(fee));
    let height = node.rpc.getblockcount().await.unwrap();
    wait_for_index(node, height).await;
    let totals = node
        .chronik
        .core_block_by_height(height)
        .await
        .unwrap()
        .block_info
        .unwrap();
    assert_eq!(
        totals.sum_input_sats.parse::<u128>().unwrap()
            - totals.sum_normal_output_sats.parse::<u128>().unwrap(),
        u128::from(fee),
    );
    (txid, height)
}

async fn output(node: &LocalNode, txid: &Hash32, index: u32) -> LotusOutputRecord {
    node.chronik
        .output_by_outpoint(&hex::encode(txid), index, None)
        .await
        .unwrap()
        .output
        .unwrap()
}

async fn check_unspent(
    node: &LocalNode,
    txid: &Hash32,
    index: u32,
    expected: &Output,
    expiry: u64,
) {
    let row = output(node, txid, index).await;
    assert_eq!(row.value, expected.value);
    assert_eq!(row.branches, expected.branches);
    assert_eq!(row.expiry_height, Some(expiry));
    assert!(row.spend.is_none());
    let rpc_id = NODE_HASH_TEXT_ORDER.format(txid);
    let rpc = node
        .rpc
        .gettxout(&rpc_id, index, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rpc["expiryheight"], expiry);
}

fn destination(key: &SecretKey) -> Address {
    Address::from_xonly_pubkey(Network::Regtest, key.xonly_public_key().as_bytes())
}

#[tokio::test]
#[ignore = "requires a fresh disposable loopback regtest node with launch rules, Chronik and standard transaction policy"]
async fn renews_owned_coin_and_claims_separate_expired_coin() {
    let node = LocalNode::connect().await;
    let owner = SecretKey::from_bytes([1; 32]).unwrap();
    let change = SecretKey::from_bytes([2; 32]).unwrap();
    let claim_payee = SecretKey::from_bytes([3; 32]).unwrap();
    let sender = destination(&owner);
    let miner = destination(&claim_payee).encode();
    let change_root = destination(&change).branch_root_with_domain(DOMAIN);
    let claimant_root = destination(&claim_payee).branch_root_with_domain(DOMAIN);
    let separate_root =
        destination(&SecretKey::from_bytes([4; 32]).unwrap()).branch_root_with_domain(DOMAIN);

    let funding_block = &mine(&node, &sender.encode(), 101).await[0];
    let block = node.rpc.getblock(funding_block, 0).await.unwrap();
    let raw = hex::decode(block.as_str().unwrap()).unwrap();
    let funding = Block::decode_with_profile(&raw, PROFILE)
        .unwrap()
        .transactions
        .remove(0)
        .transaction;
    let funded = &funding.outputs[0];
    let funded_outpoint = OutPoint {
        txid: funding.txid_with_domain(&node.chain_id, DOMAIN).unwrap(),
        index: 0,
    };

    let vectors = fee_vectors();
    let vector = vectors["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "keyhash-payment-1in-2out" && row["scenario"] == "I=1")
        .unwrap();
    let payment_bytes = usize::try_from(vector["size_bytes"].as_u64().unwrap()).unwrap();
    let key_charge = vector["cost"]["invocation_charges_cu"][0].as_u64().unwrap();
    let fees = ExpiryQuote::read(&node, 101).await;
    let setup_fee = fees.fee(payment_bytes, key_charge, 2);
    assert_eq!(setup_fee.to_string(), vector["relay_fee_atoms"]);
    let original = Output::native_payment(4_567_891, sender.branch_root_with_domain(DOMAIN));
    let separate = Output::native_payment(funded.value - original.value - setup_fee, separate_root);
    let setup = signed_spend(
        &node.chain_id,
        funded,
        funded_outpoint,
        &owner,
        vec![original.clone(), separate.clone()],
    );
    assert_eq!(
        setup.encode_with_profile(PROFILE).unwrap().len(),
        payment_bytes
    );
    let (setup_txid, creation) = confirm(&node, &setup, &miner, setup_fee).await;
    let expiry = fees.expiry(creation, setup_fee, 2);
    check_unspent(&node, &setup_txid, 0, &original, expiry).await;
    check_unspent(&node, &setup_txid, 1, &separate, expiry).await;

    let late_tip = expiry - 2;
    assert!(late_tip > creation && late_tip - creation < 10_000);
    mine(&node, &miner, late_tip - creation).await;
    let fees = ExpiryQuote::read(&node, late_tip).await;
    let separate_outpoint = OutPoint {
        txid: setup_txid,
        index: 1,
    };
    let provisional_claim = unsigned_claim(
        separate_outpoint.clone(),
        Output::native_payment(separate.value, claimant_root),
    );
    let claim_size = provisional_claim
        .encode_with_profile(PROFILE)
        .unwrap()
        .len();
    let preflight_fee = fees.fee(claim_size, 0, 1);
    let early_claim = unsigned_claim(
        separate_outpoint.clone(),
        Output::native_payment(separate.value - preflight_fee, claimant_root),
    );
    let premature = node
        .rpc
        .testmempoolaccept(&[&hex::encode(
            early_claim.encode_with_profile(PROFILE).unwrap(),
        )])
        .await
        .unwrap();
    assert_eq!(premature[0]["allowed"], false);
    assert!(premature[0]["reject-reason"]
        .as_str()
        .unwrap()
        .contains("bad-txns-input-not-expired"));

    let due = OutPoint {
        txid: setup_txid,
        index: 0,
    };
    let prototype = signed_spend(
        &node.chain_id,
        &original,
        due.clone(),
        &owner,
        vec![Output::native_payment(original.value, change_root)],
    );
    let renewal_size = prototype.encode_with_profile(PROFILE).unwrap().len();
    let renewal_fee = fees.fee(renewal_size, key_charge, 1);
    let change_output = Output::native_payment(original.value - renewal_fee, change_root);
    let renewal = signed_spend(
        &node.chain_id,
        &original,
        due,
        &owner,
        vec![change_output.clone()],
    );
    assert_eq!(
        renewal.encode_with_profile(PROFILE).unwrap().len(),
        renewal_size
    );
    let (renewal_id, renewal_height) = confirm(&node, &renewal, &miner, renewal_fee).await;
    assert_eq!(renewal_height, expiry - 1);
    let renewed_expiry = fees.expiry(renewal_height, renewal_fee, 1);
    check_unspent(&node, &renewal_id, 0, &change_output, renewed_expiry).await;
    let spent = output(&node, &setup_txid, 0).await;
    assert_eq!(spent.expiry_height, None);
    let spend = spent.spend.unwrap();
    assert!(!spend.expired);
    assert_eq!(spend.transaction.unwrap().txid, renewal_id);
    assert!(renewed_expiry > expiry);
    println!("Renewed at {renewal_height} before expiry {expiry}: fee {renewal_fee}, owned output {}, next expiry {renewed_expiry}", change_output.value);

    mine(&node, &miner, 1).await;
    wait_for_index(&node, expiry).await;
    check_unspent(&node, &setup_txid, 1, &separate, expiry).await;
    let fees = ExpiryQuote::read(&node, expiry).await;
    let claim_fee = fees.fee(claim_size, 0, 1);
    let claimed_value = separate.value - claim_fee;
    let claim_output = Output::native_payment(claimed_value, claimant_root);
    let claim = unsigned_claim(separate_outpoint, claim_output.clone());
    let bytes = claim.encode_with_profile(PROFILE).unwrap();
    assert_eq!(bytes.len(), claim_size);
    assert_eq!(
        bytes[claim.header_core().len() + 40],
        INPUT_FLAG_EXPIRED_SPEND
    );
    let decoded = Transaction::decode_with_profile(&bytes, PROFILE).unwrap();
    assert_eq!(decoded.inputs[0].auth, InputAuth::ExpiredSpend);
    assert_eq!(decoded.inputs[0].witness_count(), 0);
    let (claim_id, claim_height) = confirm(&node, &claim, &miner, claim_fee).await;
    assert_eq!(claim_height, expiry + 1);
    let claimed = output(&node, &setup_txid, 1).await;
    assert_eq!(claimed.expiry_height, None);
    let spend = claimed.spend.unwrap();
    assert!(spend.expired);
    assert_eq!(spend.transaction.unwrap().txid, claim_id);
    let core = node.chronik.core_tx_by_digest(&claim_id).await.unwrap();
    assert!(core.inputs[0].expired_spend);
    let native = node
        .chronik
        .transaction_inputs(&hex::encode(claim_id), QueryOptions::default())
        .await
        .unwrap();
    assert_eq!(native.items[0].kind, "expired_spend");
    assert_eq!(native.items[0].witness_count, 0);
    check_unspent(
        &node,
        &claim_id,
        0,
        &claim_output,
        fees.expiry(claim_height, claim_fee, 1),
    )
    .await;
    println!("Claimed at {claim_height} after expiry {expiry}: {claimed_value} atoms, fee {claim_fee}, {claim_size} bytes, expired-spend confirmed");
}
