//! The unqualified API must reproduce what the node computes.

use lotus_core::address::{Address, Network};
use lotus_core::hash::{
    branch_leaf, branch_proof_root, keyhash_program, tagged_hash, Hash32, TAG_OUTPUT, TAG_TXROOT,
};
use lotus_core::tx::{CoinOutput, Cursor, InputAuth, Transaction};
use serde_json::Value;

fn decode_hex(field: &Value) -> Vec<u8> {
    hex::decode(field.as_str().unwrap()).unwrap()
}

fn decode_coin(wire: &[u8]) -> CoinOutput {
    let mut cursor = Cursor::new(wire);
    let coin = CoinOutput::decode(&mut cursor).unwrap();
    cursor.finish().unwrap();
    coin
}

#[test]
fn tags_match_node_tagged_hash_vectors() {
    // src/test/lotus_tagged_hash_tests.cpp in the node.
    assert_eq!(
        hex::encode(tagged_hash(TAG_TXROOT, &[])),
        "aaeafa04bd3527c4214ef0595ce6674640488d79b5cf34664a9e2ceb6f3091d7"
    );
    assert_eq!(
        hex::encode(tagged_hash(TAG_OUTPUT, b"abc")),
        "408fd9036f47a6df86f6b81c909c5e1dd15fb68b401e179ae281fd2234c88b3e"
    );
}

#[test]
fn default_codec_txids_and_branches_match_node_fee_vectors() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
    ))
    .unwrap();
    let chain_id: Hash32 = decode_hex(&fixture["profile"]["chain_id"])
        .try_into()
        .unwrap();
    let rows = fixture["vectors"].as_array().unwrap();
    assert!(rows.len() >= 30);
    let (mut mints, mut spends, mut addresses) = (0, 0, 0);
    for row in rows {
        let name = row["name"].as_str().unwrap();
        let wire = decode_hex(&row["transaction_hex"]);
        let tx = Transaction::decode(&wire).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(tx.encode().unwrap(), wire, "{name} wire round trip");
        assert_eq!(
            hex::encode(tx.txid(&chain_id).unwrap()),
            row["txid"].as_str().unwrap(),
            "{name} txid"
        );
        for (input, coin) in tx.inputs.iter().zip(row["spent_coins"].as_array().unwrap()) {
            match (&input.auth, coin["kind"].as_str().unwrap()) {
                (InputAuth::Mint { witness }, "mint") => {
                    let root = branch_proof_root(&branch_leaf(&witness.script), &witness.siblings);
                    assert_eq!(
                        hex::encode(root),
                        coin["token_id"].as_str().unwrap(),
                        "{name} token id"
                    );
                    mints += 1;
                }
                (
                    InputAuth::Spend {
                        path_index,
                        witnesses,
                    },
                    "v2",
                ) => {
                    let CoinOutput::Native(output) =
                        decode_coin(&decode_hex(&coin["coin_output_hex"]))
                    else {
                        panic!("{name} expected a native coin");
                    };
                    let path = &output.paths[*path_index as usize];
                    for (&branch, witness) in path.iter().zip(witnesses) {
                        let root =
                            branch_proof_root(&branch_leaf(&witness.script), &witness.siblings);
                        assert_eq!(root, output.branches[branch as usize], "{name} branch root");
                        spends += 1;
                        let script = &witness.script;
                        let keyhash: Option<Hash32> =
                            script.get(3..35).and_then(|bytes| bytes.try_into().ok());
                        if let Some(keyhash) =
                            keyhash.filter(|keyhash| script[..] == keyhash_program(keyhash))
                        {
                            let address = Address::from_keyhash(Network::Mainnet, keyhash);
                            assert_eq!(address.branch_root(), root, "{name} address root");
                            addresses += 1;
                        }
                    }
                }
                (InputAuth::Spend { .. }, "legacy") => {}
                _ => panic!("{name} unexpected input kind"),
            }
        }
    }
    assert!(mints > 0 && spends > 0 && addresses > 0);
}
