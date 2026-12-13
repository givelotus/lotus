use lotus_core::hash::{CommitmentDomain, Hash32};
use lotus_core::schnorr::{SecretKey, XOnlyPublicKey};
use lotus_core::tx::{
    CoinOutput, Cursor, InputAuth, Output, SigMode, Transaction, TransactionWireProfile,
};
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
    domain: CommitmentDomain,
) -> Vec<Hash32> {
    let mut digests = Vec::new();
    for (index, signer) in signers.iter().enumerate() {
        let InputAuth::Spend { witnesses, .. } = &mut tx.inputs[index].auth else {
            panic!("expected a spend input");
        };
        let witness = &mut witnesses[0];
        witness.args[0].clear();
        let leaf = match coins[index].as_ref().unwrap() {
            CoinOutput::Native(_) => domain.branch_leaf(&witness.script),
            CoinOutput::Legacy(coin) => {
                domain.legacy_bridge_leaf(&coin.script_pub_key, &witness.script)
            }
        };
        let digest = tx
            .signature_message_with_domain(chain_id, SigMode::Full, index, 0, &leaf, coins, domain)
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
    let mut tx = Transaction::decode_with_profile(&wire, TransactionWireProfile::Staged).unwrap();
    let staged = CommitmentDomain::Staged;
    let commissioned = CommitmentDomain::Commissioned;
    let txhash = tx.txhash_with_domain(&chain_id, staged).unwrap();
    assert_eq!(
        hex::encode(txhash),
        "0a0dfbd034cdce04156c16f0d75a9b3485f2e85c7bf2cdb8b0f4127784d1b8c9"
    );
    assert_ne!(tx.txhash(&chain_id).unwrap(), txhash);

    let InputAuth::Spend { witnesses, .. } = &tx.inputs[0].auth else {
        panic!("expected a spend input");
    };
    let script = &witnesses[0].script;
    let signature = witnesses[0].args[0].as_slice().try_into().unwrap();
    let public = XOnlyPublicKey::from_bytes(script[1..33].try_into().unwrap()).unwrap();
    let staged_leaf = staged.branch_leaf(script);
    let commissioned_leaf = commissioned.branch_leaf(script);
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
            .signature_message_with_domain(&chain_id, mode, 0, 0, &staged_leaf, &coins, staged)
            .unwrap();
        assert_eq!(hex::encode(digest), expected);
        let other = tx
            .signature_message(&chain_id, mode, 0, 0, &commissioned_leaf, &coins)
            .unwrap();
        assert_ne!(digest, other);
        if mode == SigMode::Full {
            public.verify(&digest, signature).unwrap();
            assert!(public.verify(&other, signature).is_err());
        }
    }

    let txid = tx.txid_with_domain(&chain_id, staged).unwrap();
    let InputAuth::Spend { witnesses, .. } = &mut tx.inputs[0].auth else {
        panic!("expected a spend input");
    };
    witnesses[0].args[0][0] ^= 1;
    assert_eq!(tx.txid_with_domain(&chain_id, staged).unwrap(), txid);
    assert_ne!(tx.txhash_with_domain(&chain_id, staged).unwrap(), txhash);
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

    let profile = TransactionWireProfile::Staged;
    let domain = CommitmentDomain::Staged;
    let modes = [
        SigMode::Full,
        SigMode::OwnInputAllOutputs,
        SigMode::OwnInputOneOutput,
    ];
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let wire = decode_hex(&case["transaction"]);
        let tx = Transaction::decode_with_profile(&wire, profile)
            .unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(tx.encode_with_profile(profile).unwrap(), wire, "{name}");
        let coins = [Some(decode_coin(&decode_hex(&case["coin"])))];
        let InputAuth::Spend { witnesses, .. } = &tx.inputs[0].auth else {
            panic!("{name}: expected a spend input");
        };
        let [witness] = witnesses.as_slice() else {
            panic!("{name}: expected one branch witness");
        };
        let leaf = domain.branch_leaf(&witness.script);

        let messages = case["messages"].as_array().unwrap();
        assert_eq!(messages.len(), modes.len(), "{name}");
        for (mode, expected) in modes.into_iter().zip(messages) {
            let digest = tx
                .signature_message_with_domain(&chain_id, mode, 0, 0, &leaf, &coins, domain)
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
fn staged_schema_nine_signed_payment_wires_are_reproducible() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
    ))
    .unwrap();
    assert_eq!(fixture["schema"], "lotus/fee-vectors/9");
    let chain_id = decode_hex(&fixture["profile"]["chain_id"])
        .try_into()
        .unwrap();
    let profile = TransactionWireProfile::Staged;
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
        let mut tx = Transaction::decode_with_profile(&wire, profile).unwrap();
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
        sign_full_spends(
            &mut tx,
            &chain_id,
            &coins,
            &signers,
            CommitmentDomain::Staged,
        );
        assert_eq!(tx.encode_with_profile(profile).unwrap(), wire, "{name}");
    }
}

#[test]
fn commissioned_full_hashes_digests_and_signed_wires_match_the_reference() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../fixtures/vase-v2-regtest/v2_transactions.json"
    ))
    .unwrap();
    for scenario in fixture["scenarios"].as_array().unwrap() {
        let chain_id = decode_hex(&scenario["chain_id"]).try_into().unwrap();
        let wire = decode_hex(&scenario["wire"]);
        let mut tx = Transaction::decode(&wire).unwrap();
        let inputs = scenario["inputs"].as_array().unwrap();
        let coins: Vec<_> = inputs
            .iter()
            .map(|input| {
                let root = decode_hex(&input["coin_root"]).try_into().unwrap();
                let value = input["value"].as_str().unwrap().parse().unwrap();
                Some(CoinOutput::Native(Output::native_payment(value, root)))
            })
            .collect();
        let signers: Vec<_> = inputs
            .iter()
            .map(|input| {
                SecretKey::from_bytes(decode_hex(&input["secret"]).try_into().unwrap()).unwrap()
            })
            .collect();

        let domain = CommitmentDomain::Commissioned;
        let digests = sign_full_spends(&mut tx, &chain_id, &coins, &signers, domain);
        assert_eq!(tx.encode().unwrap(), wire);
        assert_eq!(
            tx.txhash(&chain_id).unwrap(),
            tx.txhash_with_domain(&chain_id, domain).unwrap()
        );
        assert_eq!(
            hex::encode(tx.txhash(&chain_id).unwrap()),
            scenario["txhash"].as_str().unwrap()
        );
        for (digest, expected) in digests.iter().zip(scenario["digests"].as_array().unwrap()) {
            assert_eq!(hex::encode(digest), expected.as_str().unwrap());
        }
    }
}
