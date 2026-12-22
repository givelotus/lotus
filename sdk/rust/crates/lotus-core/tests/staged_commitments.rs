use lotus_core::tx::{InputAuth, Transaction};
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
fn native_input_sequences_follow_the_wire_rules() {
    let fixture = shared_vectors();
    let rows = fixture["vectors"].as_array().unwrap();
    let input = |kind| {
        let row = rows
            .iter()
            .find(|row| row["transaction_kind"] == kind)
            .unwrap();
        Transaction::decode(&decode_hex(&row["transaction_hex"])).unwrap()
    };

    let mut payment = input("keyhash-payment-1in-2out");
    for sequence in [0, u16::MAX.into(), (1 << 22) | 1, u32::MAX] {
        payment.inputs[0].sequence = sequence;
        let wire = payment.encode().unwrap();
        assert_eq!(Transaction::decode(&wire).unwrap(), payment);
    }
    payment.inputs[0].sequence = 1 << 16;
    assert!(payment.encode().is_err());

    let mut mint = input("token-mint");
    let mint_input = mint
        .inputs
        .iter_mut()
        .find(|i| matches!(i.auth, InputAuth::Mint { .. }))
        .unwrap();
    mint_input.sequence = 1;
    assert!(mint.validate_structure().is_err());
}
