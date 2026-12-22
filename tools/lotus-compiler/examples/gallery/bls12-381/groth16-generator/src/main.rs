//! A real Groth16 proof on BLS12-381 for the gallery's verifier contract.
//! Circuit: knowledge of x with x^3 + x + 5 = y, y public. The setup and the
//! proof are drawn from a fixed seed, so the output is reproducible. Points
//! are written in the compressed Zcash/IETF form (arkworks 0.5 serializes
//! BLS12-381 that way); scalars as decimal integers.
use ark_bls12_381::{Bls12_381, Fr};
use ark_ec::AffineRepr;
use ark_ff::{BigInteger, PrimeField};
use ark_groth16::Groth16;
use ark_relations::r1cs::{ConstraintSynthesizer, ConstraintSystemRef, LinearCombination, SynthesisError, Variable};
use ark_serialize::CanonicalSerialize;
use ark_snark::SNARK;
use rand_chacha::rand_core::SeedableRng;

#[derive(Clone)]
struct Cubic {
    x: Option<Fr>,
}

impl ConstraintSynthesizer<Fr> for Cubic {
    fn generate_constraints(self, cs: ConstraintSystemRef<Fr>) -> Result<(), SynthesisError> {
        let x_val = self.x;
        let x2_val = x_val.map(|x| x * x);
        let x3_val = x2_val.zip(x_val).map(|(a, b)| a * b);
        let y_val = x3_val.zip(x_val).map(|(a, b)| a + b + Fr::from(5u64));
        let y = cs.new_input_variable(|| y_val.ok_or(SynthesisError::AssignmentMissing))?;
        let x = cs.new_witness_variable(|| x_val.ok_or(SynthesisError::AssignmentMissing))?;
        let x2 = cs.new_witness_variable(|| x2_val.ok_or(SynthesisError::AssignmentMissing))?;
        let x3 = cs.new_witness_variable(|| x3_val.ok_or(SynthesisError::AssignmentMissing))?;
        let lc = |v: Variable| LinearCombination::from(v);
        cs.enforce_constraint(lc(x), lc(x), lc(x2))?;
        cs.enforce_constraint(lc(x2), lc(x), lc(x3))?;
        // (x3 + x + 5) * 1 = y
        cs.enforce_constraint(
            lc(x3) + lc(x) + (Fr::from(5u64), Variable::One),
            lc(Variable::One),
            lc(y),
        )?;
        Ok(())
    }
}

fn hex<T: CanonicalSerialize>(v: &T) -> String {
    let mut out = Vec::new();
    v.serialize_compressed(&mut out).unwrap();
    out.iter().map(|b| format!("{b:02x}")).collect()
}

fn dec(f: &Fr) -> String {
    let bytes = f.into_bigint().to_bytes_be();
    let mut n = num(&bytes);
    if n.is_empty() {
        n = "0".into();
    }
    n
}

// Big-endian bytes to decimal, without a bignum dependency.
fn num(bytes: &[u8]) -> String {
    let mut digits: Vec<u8> = vec![];
    for &b in bytes {
        let mut carry = b as u32;
        for d in digits.iter_mut() {
            let v = (*d as u32) * 256 + carry;
            *d = (v % 10) as u8;
            carry = v / 10;
        }
        while carry > 0 {
            digits.push((carry % 10) as u8);
            carry /= 10;
        }
    }
    while digits.len() > 1 && *digits.last().unwrap() == 0 {
        digits.pop();
    }
    digits.iter().rev().map(|d| (b'0' + d) as char).collect()
}

fn main() {
    let mut rng = rand_chacha::ChaCha20Rng::seed_from_u64(0x4c6f747573);
    let (pk, vk) = Groth16::<Bls12_381>::circuit_specific_setup(Cubic { x: None }, &mut rng).unwrap();
    let x = Fr::from(3u64);
    let y = x * x * x + x + Fr::from(5u64);
    let proof = Groth16::<Bls12_381>::prove(&pk, Cubic { x: Some(x) }, &mut rng).unwrap();
    assert!(Groth16::<Bls12_381>::verify(&vk, &[y], &proof).unwrap());
    let ic: Vec<String> = vk.gamma_abc_g1.iter().map(hex).collect();
    assert!(!vk.alpha_g1.is_zero());
    println!("{{");
    println!("  \"circuit\": \"x^3 + x + 5 = y, y public, x = 3\",");
    println!("  \"generator\": \"groth16-generator (arkworks 0.5, ChaCha20 seed 0x4c6f747573)\",");
    println!("  \"public_inputs\": [\"{}\"],", dec(&y));
    println!("  \"vk\": {{");
    println!("    \"alpha_g1\": \"{}\",", hex(&vk.alpha_g1));
    println!("    \"beta_g2\": \"{}\",", hex(&vk.beta_g2));
    println!("    \"gamma_g2\": \"{}\",", hex(&vk.gamma_g2));
    println!("    \"delta_g2\": \"{}\",", hex(&vk.delta_g2));
    println!("    \"ic\": [{}]", ic.iter().map(|s| format!("\"{s}\"")).collect::<Vec<_>>().join(", "));
    println!("  }},");
    println!("  \"proof\": {{");
    println!("    \"a\": \"{}\",", hex(&proof.a));
    println!("    \"b\": \"{}\",", hex(&proof.b));
    println!("    \"c\": \"{}\"", hex(&proof.c));
    println!("  }}");
    println!("}}");
}
