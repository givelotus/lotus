fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo:rerun-if-changed=proto/chronik.proto");
    println!("cargo:rerun-if-changed=proto/lotus_index.proto");
    prost_build::compile_protos(
        &["proto/chronik.proto", "proto/lotus_index.proto"],
        &["proto"],
    )?;
    Ok(())
}
