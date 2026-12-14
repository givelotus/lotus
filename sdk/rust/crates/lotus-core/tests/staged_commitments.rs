use lotus_core::address::{Address, Network};
use lotus_core::hash::{CommitmentDomain, Hash32};
use lotus_core::tx::{CoinOutput, Cursor, InputAuth, Transaction, TransactionWireProfile};
use serde_json::Value;

fn shared_vectors() -> Value {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
    ))
    .unwrap();
    assert_eq!(fixture["schema"], "lotus/fee-vectors/11");
    fixture
}

fn decode_hex(field: &Value) -> Vec<u8> {
    hex::decode(field.as_str().unwrap()).unwrap()
}

#[test]
fn staged_txids_and_native_branch_proofs_match_shared_fee_vectors() {
    let fixture = shared_vectors();
    let chain_id: Hash32 = decode_hex(&fixture["profile"]["chain_id"])
        .try_into()
        .unwrap();
    let domain = CommitmentDomain::Staged;
    let profile = TransactionWireProfile::Staged;
    let rows = fixture["vectors"].as_array().unwrap();
    assert!(rows.len() >= 30);

    let mut checked_sibling_proofs = 0;
    let mut checked_mints = 0;
    for row in rows {
        let name = row["name"].as_str().unwrap();
        let wire = decode_hex(&row["transaction_hex"]);
        let tx = Transaction::decode_with_profile(&wire, profile)
            .unwrap_or_else(|error| panic!("{name}: {error}"));
        let txid = tx.txid_with_domain(&chain_id, domain).unwrap();
        let commissioned_txid = tx.txid(&chain_id).unwrap();
        assert_eq!(
            tx.encode_with_profile(profile).unwrap(),
            wire,
            "{name} wire round trip"
        );
        assert_eq!(hex::encode(txid), row["txid"].as_str().unwrap(), "{name}");
        assert_eq!(
            commissioned_txid,
            tx.txid_with_domain(&chain_id, CommitmentDomain::Commissioned)
                .unwrap(),
            "{name} commissioned identity"
        );
        assert_ne!(commissioned_txid, txid, "{name} domain separation");

        let spent = row["spent_coins"].as_array().unwrap();
        assert_eq!(spent.len(), tx.inputs.len(), "{name} spent coin count");
        for (input, coin) in tx.inputs.iter().zip(spent) {
            match (&input.auth, coin["kind"].as_str().unwrap()) {
                (
                    InputAuth::Spend {
                        path_index,
                        witnesses,
                    },
                    "v2",
                ) => {
                    let wire = decode_hex(&coin["coin_output_hex"]);
                    let mut cursor = Cursor::new(&wire);
                    let CoinOutput::Native(output) = CoinOutput::decode(&mut cursor).unwrap()
                    else {
                        panic!("{name} expected a native coin");
                    };
                    cursor.finish().unwrap();
                    let path = &output.paths[*path_index as usize];
                    assert_eq!(path.len(), witnesses.len(), "{name} authorization path");
                    for (&branch, witness) in path.iter().zip(witnesses) {
                        let leaf = domain.branch_leaf(&witness.script);
                        let root = domain.branch_proof_root(&leaf, &witness.siblings);
                        assert_eq!(root, output.branches[branch as usize], "{name} branch root");
                        checked_sibling_proofs += usize::from(!witness.siblings.is_empty());
                    }
                }
                (InputAuth::Mint { witness }, "mint") => {
                    let leaf = domain.branch_leaf(&witness.script);
                    let root = domain.branch_proof_root(&leaf, &witness.siblings);
                    assert_eq!(root, input.prev_out.txid, "{name} mint input root");
                    assert_eq!(hex::encode(root), coin["token_id"].as_str().unwrap());
                    checked_mints += 1;
                }
                (InputAuth::Spend { .. }, "legacy") => {}
                _ => panic!("{name} unexpected input kind"),
            }
        }
    }
    assert!(checked_sibling_proofs > 0);
    assert!(checked_mints > 0);
}

#[test]
fn native_input_sequences_follow_the_wire_rules() {
    let fixture = shared_vectors();
    let rows = fixture["vectors"].as_array().unwrap();
    let input = |kind| {
        let row = rows
            .iter()
            .find(|row| row["transaction_kind"] == kind)
            .unwrap();
        Transaction::decode_with_profile(
            &decode_hex(&row["transaction_hex"]),
            TransactionWireProfile::Staged,
        )
        .unwrap()
    };

    let mut payment = input("keyhash-payment-1in-2out");
    for profile in [
        TransactionWireProfile::Commissioned,
        TransactionWireProfile::Staged,
    ] {
        for sequence in [0, u16::MAX.into(), (1 << 22) | 1, u32::MAX] {
            payment.inputs[0].sequence = sequence;
            let wire = payment.encode_with_profile(profile).unwrap();
            assert_eq!(
                Transaction::decode_with_profile(&wire, profile).unwrap(),
                payment
            );
        }
        payment.inputs[0].sequence = 1 << 16;
        assert!(payment.encode_with_profile(profile).is_err());
    }

    let mut mint = input("token-mint");
    let mint_input = mint
        .inputs
        .iter_mut()
        .find(|i| matches!(i.auth, InputAuth::Mint { .. }))
        .unwrap();
    mint_input.sequence = 1;
    assert!(mint.validate_structure().is_err());
}

#[test]
fn staged_keyhash_address_resolves_to_the_shared_spent_coin_branch() {
    let fixture = shared_vectors();
    let row = fixture["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "keyhash-payment-1in-2out")
        .unwrap();
    let tx = Transaction::decode(&decode_hex(&row["transaction_hex"])).unwrap();
    let InputAuth::Spend { witnesses, .. } = &tx.inputs[0].auth else {
        panic!("expected a native spend");
    };
    let keyhash: Hash32 = witnesses[0].script[3..35].try_into().unwrap();
    let wire = decode_hex(&row["spent_coins"][0]["coin_output_hex"]);
    let CoinOutput::Native(output) = CoinOutput::decode(&mut Cursor::new(&wire)).unwrap() else {
        panic!("expected a native coin");
    };
    let address = Address::from_keyhash(Network::Mainnet, keyhash);
    let root = output.branches[0];
    assert_eq!(
        address.branch_root_with_domain(CommitmentDomain::Staged),
        root
    );
    assert_ne!(address.branch_root(), root);
    assert_eq!(
        address.branch_root_with_domain(CommitmentDomain::Commissioned),
        address.branch_root()
    );
    let direct_address = Address::from_branch_root(Network::Mainnet, root);
    assert_eq!(
        direct_address.branch_root_with_domain(CommitmentDomain::Staged),
        root
    );
    assert_eq!(direct_address.branch_root(), root);
}
