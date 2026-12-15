use lotus_core::block::Block;
use lotus_core::hash::{encode_compact_size, tagged_hash, NodeHashTextOrder};
use lotus_core::tx::InputAuth;
use serde::Deserialize;

#[derive(Deserialize)]
struct ArchivedBlocks {
    blocks: Vec<ArchivedBlock>,
}

#[derive(Deserialize)]
struct ArchivedBlock {
    height: u64,
    wire: String,
    txids: Vec<String>,
}

#[test]
fn round_trips_archived_regtest_blocks() {
    // These blocks predate delayed coinbase insertion. The fixture records their TxIDs
    // in digest order and covers framing and transaction order.
    let fixtures: ArchivedBlocks = serde_json::from_str(include_str!(
        "../../../../../tools/lotus-v2-reference/fixtures/regtest_node_blocks.json"
    ))
    .unwrap();
    assert!(!fixtures.blocks.is_empty());
    let chain_id = tagged_hash("Lotus/chain", b"Lotus regtest");

    for fixture in fixtures.blocks {
        let wire = hex::decode(&fixture.wire).unwrap();
        let block = Block::decode(&wire)
            .unwrap_or_else(|error| panic!("block {}: {error}", fixture.height));
        assert_eq!(Block::decode(&wire).unwrap(), block);
        assert_eq!(block.header, &wire[..134]);
        assert_eq!(
            u64::from_le_bytes(block.header[62..70].try_into().unwrap()),
            fixture.height
        );
        assert_eq!(block.transactions.len(), fixture.txids.len());
        assert!(matches!(
            block.transactions[0].transaction.inputs[0].auth,
            InputAuth::Coinbase { .. }
        ));
        // Compare little-endian digests by their most significant bytes first.
        assert!(fixture.txids[1..]
            .iter()
            .map(|id| NodeHashTextOrder::Digest.parse(id).unwrap())
            .is_sorted_by(|a, b| a.iter().rev().cmp(b.iter().rev()).is_lt()));

        let mut encoded = wire[..138].to_vec();
        for (frame, expected_id) in block.transactions.iter().zip(fixture.txids) {
            let bytes = frame.transaction.encode().unwrap();
            encode_compact_size(bytes.len() as u64, &mut encoded);
            assert_eq!((frame.offset, frame.length), (encoded.len(), bytes.len()));
            encoded.extend_from_slice(&bytes);
            let id = frame.transaction.txid(&chain_id).unwrap();
            assert_eq!(NodeHashTextOrder::Digest.format(&id), expected_id);
        }
        assert_eq!(encoded, wire, "block {}", fixture.height);
    }
}
