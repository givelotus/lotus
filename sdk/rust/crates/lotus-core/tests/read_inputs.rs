//! Read inputs (flags 05) against the node's vector (lotusd
//! `src/lotus_v2/test_vm.cpp` ReadInputVector, branch feat/read-only-inputs).

use lotus_core::hash::{branch_leaf, Hash32};
use lotus_core::psbt::Psbt;
use lotus_core::tx::{
    encode_read_input, CoinOutput, Cursor, OutPoint, Output, SigMode, Transaction, TxError,
    READ_INPUT_BYTES,
};

const HEADER_3: &str = "07000000000000000000000003000100";
const SPEND: &str = concat!(
    "1111111111111111111111111111111111111111111111111111111111111111",
    "00000000ffffffff010001014e0000"
);
const READ_1: &str = concat!(
    "2222222222222222222222222222222222222222222222222222222222222222",
    "01000000ffffffff05"
);
const READ_2: &str = concat!(
    "3333333333333333333333333333333333333333333333333333333333333333",
    "02000000ffffffff05"
);
const OUTPUT: &str = concat!(
    "00e80300000000000001",
    "469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100"
);

fn chain_id() -> Hash32 {
    core::array::from_fn(|i| i as u8)
}

fn wire() -> String {
    format!("{HEADER_3}{SPEND}{READ_1}{READ_2}{OUTPUT}")
}

fn wire_no_reads() -> String {
    format!("07000000000000000000000001000100{SPEND}{OUTPUT}")
}

fn coin() -> Option<CoinOutput> {
    let bytes = hex::decode(concat!(
        "00d00700000000000001",
        "469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100"
    ))
    .unwrap();
    let mut cur = Cursor::new(&bytes);
    let coin = Output::decode(&mut cur).unwrap();
    cur.finish().unwrap();
    Some(CoinOutput::Native(coin))
}

fn sighashes(tx: &Transaction) -> Vec<String> {
    let leaf = branch_leaf(&[0x4e]);
    [
        SigMode::Full,
        SigMode::OwnInputAllOutputs,
        SigMode::OwnInputOneOutput,
    ]
    .into_iter()
    .map(|mode| {
        hex::encode(
            tx.signature_message(&chain_id(), mode, 0, 0, &leaf, &[coin()])
                .unwrap(),
        )
    })
    .collect()
}

fn decode(hex_wire: &str) -> Result<Transaction, TxError> {
    Transaction::decode(&hex::decode(hex_wire).unwrap())
}

#[test]
fn node_vector_wire_identities_reads_root_and_signatures() {
    let tx = decode(&wire()).unwrap();
    assert_eq!(tx.inputs.len(), 1);
    assert_eq!(
        tx.reads,
        vec![
            OutPoint {
                txid: [0x22; 32],
                index: 1
            },
            OutPoint {
                txid: [0x33; 32],
                index: 2
            },
        ]
    );
    let mut read = Vec::new();
    encode_read_input(&tx.reads[1], &mut read);
    assert_eq!(read.len(), READ_INPUT_BYTES);
    assert_eq!(hex::encode(read), READ_2);
    assert_eq!(hex::encode(tx.encode().unwrap()), wire());
    assert_eq!(
        hex::encode(tx.txid(&chain_id()).unwrap()),
        "73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7"
    );
    assert_eq!(
        hex::encode(tx.txhash(&chain_id()).unwrap()),
        "5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc"
    );
    assert_eq!(
        hex::encode(tx.reads_root().unwrap()),
        "3da5ae603c55a50b917c1180905d7a76a8989a29a26c612eaade38f6e59fb37d"
    );
    assert_eq!(
        sighashes(&tx),
        [
            "96c71d37bcd8fbe63b564fb0dfcca3e03a88d4c5190813dcbda4eb8d7a69ba18",
            "6e2c9291932a9953b16ca203e757de5a8dd4306b6bd5b3a1b3db5e9a55594028",
            "9bcd3ab39222ac3da1a3106f2a395beb19d982fb7b07d9ca3dd581a912a030aa",
        ]
    );
}

#[test]
fn without_reads_the_transaction_is_unchanged() {
    let mut tx = decode(&wire()).unwrap();
    tx.reads.clear();
    assert_eq!(hex::encode(tx.encode().unwrap()), wire_no_reads());
    assert_eq!(decode(&wire_no_reads()).unwrap(), tx);
    assert_eq!(
        hex::encode(tx.txid(&chain_id()).unwrap()),
        "7fec5dcfaf236d7e0a3d26f6cfdd2c5d441ff59b51a4299d6d0e112be5cfd666"
    );
    assert_eq!(tx.reads_root(), None);
    assert_eq!(
        sighashes(&tx),
        [
            "d9b061fa60971d9ee3b7b42b275d76d01e01ad518116ae31e12e5656c3e178ee",
            "ceb08021a20f4603065262153c83046888b0b2deefc8fc2f8ccfd59f7f073c94",
            "3fde237981bd371a9067a5869d7c27329cf065d1295bc5463845e74143af2729",
        ]
    );
}

#[test]
fn refuses_a_read_sequence_other_than_final() {
    let bad = READ_1.replace("01000000ffffffff05", "01000000feffffff05");
    assert_eq!(
        decode(&format!("{HEADER_3}{SPEND}{bad}{READ_2}{OUTPUT}")),
        Err(TxError::ReadInputSequence)
    );
}

#[test]
fn refuses_an_input_after_a_read() {
    assert_eq!(
        decode(&format!("{HEADER_3}{READ_1}{SPEND}{READ_2}{OUTPUT}")),
        Err(TxError::ReadInputOrder)
    );
}

#[test]
fn refuses_a_repeated_outpoint_across_inputs_and_reads() {
    assert_eq!(
        decode(&format!("{HEADER_3}{SPEND}{READ_1}{READ_1}{OUTPUT}")),
        Err(TxError::RepeatedOutpoint)
    );
    let spend_read = concat!(
        "1111111111111111111111111111111111111111111111111111111111111111",
        "00000000ffffffff05"
    );
    assert_eq!(
        decode(&format!("{HEADER_3}{SPEND}{spend_read}{READ_2}{OUTPUT}")),
        Err(TxError::RepeatedOutpoint)
    );
    let mut tx = decode(&wire()).unwrap();
    tx.reads.push(tx.reads[0]);
    assert_eq!(tx.encode(), Err(TxError::RepeatedOutpoint));
}

#[test]
fn refuses_reads_without_a_consuming_input() {
    assert_eq!(
        decode(&format!(
            "07000000000000000000000002000100{READ_1}{READ_2}{OUTPUT}"
        )),
        Err(TxError::InvalidInputCount(0))
    );
}

#[test]
fn refuses_reads_on_a_coinbase() {
    let coinbase = format!("{}05000000ffffffff0200", "00".repeat(32));
    assert_eq!(
        decode(&format!(
            "07000000000000000000000002000100{coinbase}{READ_1}{OUTPUT}"
        )),
        Err(TxError::CoinbaseShape)
    );
}

#[test]
fn reads_count_towards_the_input_cap() {
    let mut tx = decode(&wire()).unwrap();
    tx.reads = (0..256)
        .map(|index| OutPoint {
            txid: [0x44; 32],
            index,
        })
        .collect();
    assert_eq!(tx.encode(), Err(TxError::InvalidInputCount(257)));
}

#[test]
fn a_psbt_template_keeps_its_reads_and_one_map_per_consuming_input() {
    let tx = decode(&wire()).unwrap();
    let psbt = Psbt::from_template(chain_id(), tx.clone()).unwrap();
    assert_eq!(psbt.input_maps.len(), 1);
    let again = Psbt::decode(&psbt.encode()).unwrap();
    assert_eq!(again.tx_template, tx);
}
