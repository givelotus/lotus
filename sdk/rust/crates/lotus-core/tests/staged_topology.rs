use lotus_core::block::{Block, BlockError};
use lotus_core::hash::{encode_compact_size, CommitmentDomain, Hash32};
use lotus_core::tx::{
    BranchWitness, CoinOutput, Input, InputAuth, OutPoint, Output, SigMode, Transaction,
    TransactionWireProfile, TxError, OUTPUT_FLAG_HAS_STATE, OUTPUT_FLAG_HAS_TOKEN, TX_VERSION_V7,
};

const PROFILE: TransactionWireProfile = TransactionWireProfile::Staged;

fn transaction() -> Transaction {
    // Topology from the node's output boundary test: one 4-index path,
    // four 3-index paths, and one 2-index path give the longest output.
    let output = Output {
        flags: OUTPUT_FLAG_HAS_TOKEN | OUTPUT_FLAG_HAS_STATE,
        value: 1_000,
        token_id: Some([1; 32]),
        state_root: Some([2; 32]),
        branches: (0..4).map(|index| [index; 32]).collect(),
        paths: vec![
            vec![0, 1],
            vec![0, 1, 2],
            vec![0, 1, 2, 3],
            vec![0, 1, 3],
            vec![0, 2, 3],
            vec![1, 2, 3],
        ],
    };
    let witness = BranchWitness {
        script: vec![0x51],
        siblings: vec![],
        args: vec![],
    };
    Transaction {
        version: TX_VERSION_V7,
        lock: 0,
        inputs: vec![Input {
            prev_out: OutPoint {
                txid: [3; 32],
                index: 0,
            },
            sequence: u32::MAX,
            auth: InputAuth::Spend {
                path_index: 2,
                witnesses: vec![witness; 4],
            },
        }],
        outputs: vec![output],
    }
}

fn block_with_transaction(wire: &[u8]) -> Vec<u8> {
    let mut block = vec![0; 134];
    block.extend_from_slice(&1u32.to_le_bytes());
    encode_compact_size(wire.len() as u64, &mut block);
    block.extend_from_slice(wire);
    let size = block.len() as u64;
    block[54..62].copy_from_slice(&size.to_le_bytes());
    block
}

fn digest(
    transaction: &Transaction,
    mode: SigMode,
    branch: u32,
    coin: &CoinOutput,
    domain: CommitmentDomain,
) -> Result<Hash32, TxError> {
    transaction.signature_message_with_domain(
        &[0; 32],
        mode,
        0,
        branch,
        &domain.branch_leaf(&[0x51]),
        &[Some(coin.clone())],
        domain,
    )
}

#[test]
fn staged_wire_profile_accepts_the_node_topology_boundary() {
    let mut transaction = transaction();
    assert_eq!(transaction.outputs[0].encode_to_vec().unwrap().len(), 227);
    let coin = CoinOutput::Native(transaction.outputs[0].clone());
    let wire = transaction.encode_with_profile(PROFILE).unwrap();
    assert_eq!(wire, transaction.encode().unwrap());
    assert_eq!(
        Transaction::decode_with_profile(&wire, PROFILE).unwrap(),
        transaction
    );
    let framed = block_with_transaction(&wire);
    let block = Block::decode_with_profile(&framed, PROFILE).unwrap();
    assert_eq!(block.transactions[0].transaction, transaction);
    assert!(digest(
        &transaction,
        SigMode::Full,
        3,
        &coin,
        CommitmentDomain::Staged
    )
    .is_ok());

    let InputAuth::Spend {
        path_index,
        witnesses,
    } = &mut transaction.inputs[0].auth
    else {
        unreachable!();
    };
    *path_index = 5;
    witnesses.truncate(3);
    let wire = transaction.encode_with_profile(PROFILE).unwrap();
    assert_eq!(
        Transaction::decode_with_profile(&wire, PROFILE).unwrap(),
        transaction
    );
}

#[test]
fn staged_wire_and_signing_reject_topologies_the_commissioned_codec_can_read() {
    let valid = transaction();
    let coin = CoinOutput::Native(valid.outputs[0].clone());
    let mut branches = valid.clone();
    branches.outputs[0].branches.push([4; 32]);
    let mut paths = valid.clone();
    paths.outputs[0].paths.push(vec![2, 3]);
    let mut spend_path = valid.clone();
    let InputAuth::Spend { path_index, .. } = &mut spend_path.inputs[0].auth else {
        unreachable!();
    };
    *path_index = 6;
    let mut spend_witnesses = valid.clone();
    let InputAuth::Spend { witnesses, .. } = &mut spend_witnesses.inputs[0].auth else {
        unreachable!();
    };
    witnesses.push(witnesses[0].clone());
    let mut empty_spend = valid.clone();
    let InputAuth::Spend { witnesses, .. } = &mut empty_spend.inputs[0].auth else {
        unreachable!();
    };
    witnesses.clear();

    for (transaction, error) in [
        (branches, TxError::LimitExceeded { value: 5, max: 4 }),
        (paths, TxError::LimitExceeded { value: 7, max: 6 }),
        (spend_path, TxError::LimitExceeded { value: 6, max: 5 }),
        (spend_witnesses, TxError::LimitExceeded { value: 5, max: 4 }),
        (empty_spend, TxError::EmptySpendWitnesses),
    ] {
        let archived = transaction.encode().unwrap();
        assert_eq!(Transaction::decode(&archived).unwrap(), transaction);
        assert_eq!(transaction.encode_with_profile(PROFILE), Err(error.clone()));
        assert_eq!(
            Transaction::decode_with_profile(&archived, PROFILE),
            Err(error.clone())
        );
        let framed = block_with_transaction(&archived);
        assert!(Block::decode(&framed).is_ok());
        assert_eq!(
            Block::decode_with_profile(&framed, PROFILE),
            Err(BlockError::Wire(error.clone())),
        );
        assert!(digest(
            &transaction,
            SigMode::Full,
            3,
            &coin,
            CommitmentDomain::Commissioned
        )
        .is_ok());
        assert_eq!(
            digest(
                &transaction,
                SigMode::Full,
                3,
                &coin,
                CommitmentDomain::Staged
            ),
            Err(error),
        );
    }
}

#[test]
fn every_staged_signature_mode_rejects_an_out_of_profile_coin_or_selector() {
    let transaction = transaction();
    let mut oversized = transaction.outputs[0].clone();
    oversized.branches.push([4; 32]);
    let oversized = CoinOutput::Native(oversized);
    let valid = CoinOutput::Native(transaction.outputs[0].clone());
    for mode in [
        SigMode::Full,
        SigMode::OwnInputAllOutputs,
        SigMode::OwnInputOneOutput,
    ] {
        assert_eq!(
            digest(&transaction, mode, 3, &oversized, CommitmentDomain::Staged),
            Err(TxError::LimitExceeded { value: 5, max: 4 }),
        );
        assert_eq!(
            digest(&transaction, mode, 4, &valid, CommitmentDomain::Staged),
            Err(TxError::LimitExceeded { value: 4, max: 3 }),
        );
    }
}
