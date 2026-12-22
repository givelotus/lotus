use lotus_core::hash::{branch_leaf, legacy_bridge_leaf, Hash32};
use lotus_core::schnorr::{SecretKey, XOnlyPublicKey};
use lotus_core::tx::{CoinOutput, Cursor, InputAuth, SigMode, Transaction};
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

fn sign_full_spends(
    tx: &mut Transaction,
    chain_id: &Hash32,
    coins: &[Option<CoinOutput>],
    signers: &[SecretKey],
) -> Vec<Hash32> {
    let mut digests = Vec::new();
    for (index, signer) in signers.iter().enumerate() {
        let InputAuth::Spend { witnesses, .. } = &mut tx.inputs[index].auth else {
            panic!("expected a spend input");
        };
        let witness = &mut witnesses[0];
        witness.args[0].clear();
        let leaf = match coins[index].as_ref().unwrap() {
            CoinOutput::Native(_) => branch_leaf(&witness.script),
            CoinOutput::Legacy(coin) => legacy_bridge_leaf(&coin.script_pub_key, &witness.script),
        };
        let digest = tx
            .signature_message(chain_id, SigMode::Full, index, 0, &leaf, coins)
            .unwrap();
        let signature = signer.sign(&digest).unwrap();
        let InputAuth::Spend { witnesses, .. } = &mut tx.inputs[index].auth else {
            unreachable!("spend input was checked");
        };
        witnesses[0].args[0] = signature.to_vec();
        digests.push(digest);
    }
    digests
}

#[test]
fn staged_signed_payment_matches_reference_txhash_and_all_spend_modes() {
    // The reference tests/test_signing.py and the staging node's PaymentFixture
    // use the same wire and digest constants for a signed payment.
    let wire = hex::decode(concat!(
        "07000000000000000000000001000100",
        "1111111111111111111111111111111111111111111111111111111111111111",
        "00000000ffffffff0100012220f9308a019258c31049344f85f89d5229b531c845",
        "836f99b08601f113bce036f9bb000140",
        "09e6e53f26ae3e88e7285ccd2b575765701337b6768ba6d3101ccd313160d97850",
        "36a837fcf9870de0bf5f32bdd94a016518ada0623ccfd164ef9a0f85f63ae0",
        "00e803000000000000015a4ea0e3643f8db37b6c44cf8b43426a4b54cabaa6e460",
        "bd25f2dc9e454facd3010100"
    ))
    .unwrap();
    let coin_wire = hex::decode(concat!(
        "00d007000000000000015a4ea0e3643f8db37b6c44cf8b43426a4b54cabaa6e460",
        "bd25f2dc9e454facd3010100"
    ))
    .unwrap();
    let coins = [Some(decode_coin(&coin_wire))];
    let chain_id = std::array::from_fn(|index| index as u8);
    let mut tx = Transaction::decode(&wire).unwrap();
    let txhash = tx.txhash(&chain_id).unwrap();
    assert_eq!(
        hex::encode(txhash),
        "0a0dfbd034cdce04156c16f0d75a9b3485f2e85c7bf2cdb8b0f4127784d1b8c9"
    );

    let InputAuth::Spend { witnesses, .. } = &tx.inputs[0].auth else {
        panic!("expected a spend input");
    };
    let script = &witnesses[0].script;
    let signature = witnesses[0].args[0].as_slice().try_into().unwrap();
    let public = XOnlyPublicKey::from_bytes(script[1..33].try_into().unwrap()).unwrap();
    let leaf = branch_leaf(script);
    let mode_cases = [
        (
            SigMode::Full,
            "551c4c733bda31a7e540bda0f31461371fa904806781bc580916c0f56099fb23",
        ),
        (
            SigMode::OwnInputAllOutputs,
            "826bd8a58b98bf02c9d6af113a348712ca8089faa0df79aec7b86c8856668e25",
        ),
        (
            SigMode::OwnInputOneOutput,
            "9cd2a435cde30597191fc4cb8193a648bcdf4fb930fd7020876777aee122e522",
        ),
    ];
    for (mode, expected) in mode_cases {
        let digest = tx
            .signature_message(&chain_id, mode, 0, 0, &leaf, &coins)
            .unwrap();
        assert_eq!(hex::encode(digest), expected);
        if mode == SigMode::Full {
            public.verify(&digest, signature).unwrap();
        }
    }

    let txid = tx.txid(&chain_id).unwrap();
    let InputAuth::Spend { witnesses, .. } = &mut tx.inputs[0].auth else {
        panic!("expected a spend input");
    };
    witnesses[0].args[0][0] ^= 1;
    assert_eq!(tx.txid(&chain_id).unwrap(), txid);
    assert_ne!(tx.txhash(&chain_id).unwrap(), txhash);
}

#[test]
fn staged_checkmultisig_messages_match_shared_vectors() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../tools/lotus-v2-reference/vectors/checkmultisig_vectors.json"
    ))
    .unwrap();
    let chain_id: Hash32 = decode_hex(&fixture["chain_id"]).try_into().unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert!(!cases.is_empty());

    let modes = [
        SigMode::Full,
        SigMode::OwnInputAllOutputs,
        SigMode::OwnInputOneOutput,
    ];
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let wire = decode_hex(&case["transaction"]);
        let tx = Transaction::decode(&wire).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(tx.encode().unwrap(), wire, "{name}");
        let coins = [Some(decode_coin(&decode_hex(&case["coin"])))];
        let InputAuth::Spend { witnesses, .. } = &tx.inputs[0].auth else {
            panic!("{name}: expected a spend input");
        };
        let [witness] = witnesses.as_slice() else {
            panic!("{name}: expected one branch witness");
        };
        let leaf = branch_leaf(&witness.script);

        let messages = case["messages"].as_array().unwrap();
        assert_eq!(messages.len(), modes.len(), "{name}");
        for (mode, expected) in modes.into_iter().zip(messages) {
            let digest = tx
                .signature_message(&chain_id, mode, 0, 0, &leaf, &coins)
                .unwrap_or_else(|error| panic!("{name} {mode:?}: {error}"));
            assert_eq!(
                hex::encode(digest),
                expected.as_str().unwrap(),
                "{name} {mode:?}"
            );
        }
    }
}

#[test]
fn staged_shared_signed_payment_wires_are_reproducible() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
    ))
    .unwrap();
    assert_eq!(fixture["schema"], "lotus/fee-vectors/11");
    let chain_id = decode_hex(&fixture["profile"]["chain_id"])
        .try_into()
        .unwrap();
    for (name, scalar) in [
        ("keyhash-payment-1in-2out", 1),
        ("keyhash-payment-2in-2out", 1),
        ("legacy-p2pkh-1in-2out", 4),
    ] {
        let row = fixture["vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == name)
            .unwrap();
        let wire = decode_hex(&row["transaction_hex"]);
        let mut tx = Transaction::decode(&wire).unwrap();
        let coins: Vec<_> = row["spent_coins"]
            .as_array()
            .unwrap()
            .iter()
            .map(|coin| Some(decode_coin(&decode_hex(&coin["coin_output_hex"]))))
            .collect();
        // These are the public test scalars used by the shared vector generator.
        let mut secret = [0; 32];
        secret[31] = scalar;
        let signers = vec![SecretKey::from_bytes(secret).unwrap(); tx.inputs.len()];
        sign_full_spends(&mut tx, &chain_id, &coins, &signers);
        assert_eq!(tx.encode().unwrap(), wire, "{name}");
    }
}
