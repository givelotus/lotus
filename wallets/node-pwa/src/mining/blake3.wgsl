// Shared Lotus BLAKE3 WebGPU/wgpu mining kernel used by both wallets/node-pwa
// (browser WebGPU) and miner/lotus-miner-lib (native wgpu fallback).
//
// Input and output words are packed little-endian bytes.
// params = [nonceLow, count, nonceHigh, iters, target[0..8]] (iters=0 -> 1).
// Search appends eight target words at params[4..12].
//
// Avoids ptr<function, array<...>>, 256-byte by-value arrays, and implicit
// zero-initialization so Safari/WebKit's WGSL->MSL compiler and Apple Silicon
// Metal do not miscompile helper calls with constant indices.
//
// Four layout words [workNonceOff, workLen, idWorkOff, idLen] followed by two
// padded 128-byte hash inputs (work = words 4..36, id = words 36..68).
@group(0) @binding(0) var<storage, read> preimages: array<u32>;
@group(0) @binding(1) var<storage, read> params: array<u32>;
@group(0) @binding(2) var<storage, read_write> output: array<u32>;

struct SearchOutput {
  firstDigest: array<u32, 8>,
  hitCount: atomic<u32>,
  offsets: array<u32>,
}

@group(0) @binding(3) var<storage, read_write> searchOutput: SearchOutput;

const IV0: u32 = 0x6a09e667u;
const IV1: u32 = 0xbb67ae85u;
const IV2: u32 = 0x3c6ef372u;
const IV3: u32 = 0xa54ff53au;
const IV4: u32 = 0x510e527fu;
const IV5: u32 = 0x9b05688cu;
const IV6: u32 = 0x1f83d9abu;
const IV7: u32 = 0x5be0cd19u;

const IV = array<u32, 8>(IV0, IV1, IV2, IV3, IV4, IV5, IV6, IV7);

fn readBlock(offset: u32) -> array<u32, 16> {
  return array<u32, 16>(
    preimages[offset], preimages[offset + 1u], preimages[offset + 2u], preimages[offset + 3u],
    preimages[offset + 4u], preimages[offset + 5u], preimages[offset + 6u], preimages[offset + 7u],
    preimages[offset + 8u], preimages[offset + 9u], preimages[offset + 10u], preimages[offset + 11u],
    preimages[offset + 12u], preimages[offset + 13u], preimages[offset + 14u], preimages[offset + 15u]
  );
}

// Fully unrolled 7-round BLAKE3 compression (no per-round schedule copies).
fn compress(cv: array<u32, 8>, m: array<u32, 16>, blockLen: u32, flags: u32) -> array<u32, 8> {
  var v0 = cv[0]; var v1 = cv[1]; var v2 = cv[2]; var v3 = cv[3];
  var v4 = cv[4]; var v5 = cv[5]; var v6 = cv[6]; var v7 = cv[7];
  var v8 = IV0;   var v9 = IV1;   var v10 = IV2;  var v11 = IV3;
  var v12 = 0u;   var v13 = 0u;   var v14 = blockLen; var v15 = flags;

  // Round 0: 0,1,2,3,4,5,6,7, 8,9,10,11,12,13,14,15
  v0 = v0 + v4 + m[0];  v12 = v12 ^ v0; v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 12u) | (v4 << 20u);
  v0 = v0 + v4 + m[1];  v12 = v12 ^ v0; v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 7u)  | (v4 << 25u);
  v1 = v1 + v5 + m[2];  v13 = v13 ^ v1; v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 12u) | (v5 << 20u);
  v1 = v1 + v5 + m[3];  v13 = v13 ^ v1; v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 7u)  | (v5 << 25u);
  v2 = v2 + v6 + m[4];  v14 = v14 ^ v2; v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
  v2 = v2 + v6 + m[5];  v14 = v14 ^ v2; v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);
  v3 = v3 + v7 + m[6];  v15 = v15 ^ v3; v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
  v3 = v3 + v7 + m[7];  v15 = v15 ^ v3; v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);
  v0 = v0 + v5 + m[8];  v15 = v15 ^ v0; v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
  v0 = v0 + v5 + m[9];  v15 = v15 ^ v0; v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);
  v1 = v1 + v6 + m[10]; v12 = v12 ^ v1; v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
  v1 = v1 + v6 + m[11]; v12 = v12 ^ v1; v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);
  v2 = v2 + v7 + m[12]; v13 = v13 ^ v2; v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 12u) | (v7 << 20u);
  v2 = v2 + v7 + m[13]; v13 = v13 ^ v2; v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 7u)  | (v7 << 25u);
  v3 = v3 + v4 + m[14]; v14 = v14 ^ v3; v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 12u) | (v4 << 20u);
  v3 = v3 + v4 + m[15]; v14 = v14 ^ v3; v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 7u)  | (v4 << 25u);

  // Round 1: 2,6,3,10,7,0,4,13, 1,11,12,5,9,14,15,8
  v0 = v0 + v4 + m[2];  v12 = v12 ^ v0; v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 12u) | (v4 << 20u);
  v0 = v0 + v4 + m[6];  v12 = v12 ^ v0; v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 7u)  | (v4 << 25u);
  v1 = v1 + v5 + m[3];  v13 = v13 ^ v1; v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 12u) | (v5 << 20u);
  v1 = v1 + v5 + m[10]; v13 = v13 ^ v1; v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 7u)  | (v5 << 25u);
  v2 = v2 + v6 + m[7];  v14 = v14 ^ v2; v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
  v2 = v2 + v6 + m[0];  v14 = v14 ^ v2; v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);
  v3 = v3 + v7 + m[4];  v15 = v15 ^ v3; v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
  v3 = v3 + v7 + m[13]; v15 = v15 ^ v3; v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);
  v0 = v0 + v5 + m[1];  v15 = v15 ^ v0; v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
  v0 = v0 + v5 + m[11]; v15 = v15 ^ v0; v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);
  v1 = v1 + v6 + m[12]; v12 = v12 ^ v1; v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
  v1 = v1 + v6 + m[5];  v12 = v12 ^ v1; v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);
  v2 = v2 + v7 + m[9];  v13 = v13 ^ v2; v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 12u) | (v7 << 20u);
  v2 = v2 + v7 + m[14]; v13 = v13 ^ v2; v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 7u)  | (v7 << 25u);
  v3 = v3 + v4 + m[15]; v14 = v14 ^ v3; v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 12u) | (v4 << 20u);
  v3 = v3 + v4 + m[8];  v14 = v14 ^ v3; v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 7u)  | (v4 << 25u);

  // Round 2: 3,4,10,12,13,2,7,14, 6,5,9,0,11,15,8,1
  v0 = v0 + v4 + m[3];  v12 = v12 ^ v0; v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 12u) | (v4 << 20u);
  v0 = v0 + v4 + m[4];  v12 = v12 ^ v0; v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 7u)  | (v4 << 25u);
  v1 = v1 + v5 + m[10]; v13 = v13 ^ v1; v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 12u) | (v5 << 20u);
  v1 = v1 + v5 + m[12]; v13 = v13 ^ v1; v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 7u)  | (v5 << 25u);
  v2 = v2 + v6 + m[13]; v14 = v14 ^ v2; v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
  v2 = v2 + v6 + m[2];  v14 = v14 ^ v2; v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);
  v3 = v3 + v7 + m[7];  v15 = v15 ^ v3; v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
  v3 = v3 + v7 + m[14]; v15 = v15 ^ v3; v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);
  v0 = v0 + v5 + m[6];  v15 = v15 ^ v0; v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
  v0 = v0 + v5 + m[5];  v15 = v15 ^ v0; v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);
  v1 = v1 + v6 + m[9];  v12 = v12 ^ v1; v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
  v1 = v1 + v6 + m[0];  v12 = v12 ^ v1; v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);
  v2 = v2 + v7 + m[11]; v13 = v13 ^ v2; v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 12u) | (v7 << 20u);
  v2 = v2 + v7 + m[15]; v13 = v13 ^ v2; v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 7u)  | (v7 << 25u);
  v3 = v3 + v4 + m[8];  v14 = v14 ^ v3; v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 12u) | (v4 << 20u);
  v3 = v3 + v4 + m[1];  v14 = v14 ^ v3; v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 7u)  | (v4 << 25u);

  // Round 3: 10,7,12,9,14,3,13,15, 4,0,11,2,5,8,1,6
  v0 = v0 + v4 + m[10]; v12 = v12 ^ v0; v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 12u) | (v4 << 20u);
  v0 = v0 + v4 + m[7];  v12 = v12 ^ v0; v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 7u)  | (v4 << 25u);
  v1 = v1 + v5 + m[12]; v13 = v13 ^ v1; v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 12u) | (v5 << 20u);
  v1 = v1 + v5 + m[9];  v13 = v13 ^ v1; v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 7u)  | (v5 << 25u);
  v2 = v2 + v6 + m[14]; v14 = v14 ^ v2; v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
  v2 = v2 + v6 + m[3];  v14 = v14 ^ v2; v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);
  v3 = v3 + v7 + m[13]; v15 = v15 ^ v3; v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
  v3 = v3 + v7 + m[15]; v15 = v15 ^ v3; v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);
  v0 = v0 + v5 + m[4];  v15 = v15 ^ v0; v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
  v0 = v0 + v5 + m[0];  v15 = v15 ^ v0; v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);
  v1 = v1 + v6 + m[11]; v12 = v12 ^ v1; v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
  v1 = v1 + v6 + m[2];  v12 = v12 ^ v1; v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);
  v2 = v2 + v7 + m[5];  v13 = v13 ^ v2; v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 12u) | (v7 << 20u);
  v2 = v2 + v7 + m[8];  v13 = v13 ^ v2; v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 7u)  | (v7 << 25u);
  v3 = v3 + v4 + m[1];  v14 = v14 ^ v3; v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 12u) | (v4 << 20u);
  v3 = v3 + v4 + m[6];  v14 = v14 ^ v3; v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 7u)  | (v4 << 25u);

  // Round 4: 12,13,9,11,15,10,14,8, 7,2,5,3,0,1,6,4
  v0 = v0 + v4 + m[12]; v12 = v12 ^ v0; v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 12u) | (v4 << 20u);
  v0 = v0 + v4 + m[13]; v12 = v12 ^ v0; v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 7u)  | (v4 << 25u);
  v1 = v1 + v5 + m[9];  v13 = v13 ^ v1; v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 12u) | (v5 << 20u);
  v1 = v1 + v5 + m[11]; v13 = v13 ^ v1; v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 7u)  | (v5 << 25u);
  v2 = v2 + v6 + m[15]; v14 = v14 ^ v2; v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
  v2 = v2 + v6 + m[10]; v14 = v14 ^ v2; v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);
  v3 = v3 + v7 + m[14]; v15 = v15 ^ v3; v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
  v3 = v3 + v7 + m[8];  v15 = v15 ^ v3; v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);
  v0 = v0 + v5 + m[7];  v15 = v15 ^ v0; v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
  v0 = v0 + v5 + m[2];  v15 = v15 ^ v0; v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);
  v1 = v1 + v6 + m[5];  v12 = v12 ^ v1; v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
  v1 = v1 + v6 + m[3];  v12 = v12 ^ v1; v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);
  v2 = v2 + v7 + m[0];  v13 = v13 ^ v2; v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 12u) | (v7 << 20u);
  v2 = v2 + v7 + m[1];  v13 = v13 ^ v2; v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 7u)  | (v7 << 25u);
  v3 = v3 + v4 + m[6];  v14 = v14 ^ v3; v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 12u) | (v4 << 20u);
  v3 = v3 + v4 + m[4];  v14 = v14 ^ v3; v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 7u)  | (v4 << 25u);

  // Round 5: 9,14,11,5,8,12,15,1, 13,3,0,10,2,6,4,7
  v0 = v0 + v4 + m[9];  v12 = v12 ^ v0; v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 12u) | (v4 << 20u);
  v0 = v0 + v4 + m[14]; v12 = v12 ^ v0; v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 7u)  | (v4 << 25u);
  v1 = v1 + v5 + m[11]; v13 = v13 ^ v1; v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 12u) | (v5 << 20u);
  v1 = v1 + v5 + m[5];  v13 = v13 ^ v1; v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 7u)  | (v5 << 25u);
  v2 = v2 + v6 + m[8];  v14 = v14 ^ v2; v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
  v2 = v2 + v6 + m[12]; v14 = v14 ^ v2; v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);
  v3 = v3 + v7 + m[15]; v15 = v15 ^ v3; v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
  v3 = v3 + v7 + m[1];  v15 = v15 ^ v3; v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);
  v0 = v0 + v5 + m[13]; v15 = v15 ^ v0; v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
  v0 = v0 + v5 + m[3];  v15 = v15 ^ v0; v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);
  v1 = v1 + v6 + m[0];  v12 = v12 ^ v1; v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
  v1 = v1 + v6 + m[10]; v12 = v12 ^ v1; v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);
  v2 = v2 + v7 + m[2];  v13 = v13 ^ v2; v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 12u) | (v7 << 20u);
  v2 = v2 + v7 + m[6];  v13 = v13 ^ v2; v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 7u)  | (v7 << 25u);
  v3 = v3 + v4 + m[4];  v14 = v14 ^ v3; v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 12u) | (v4 << 20u);
  v3 = v3 + v4 + m[7];  v14 = v14 ^ v3; v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 7u)  | (v4 << 25u);

  // Round 6: 11,15,5,0,1,9,8,6, 14,10,2,12,3,4,7,13
  v0 = v0 + v4 + m[11]; v12 = v12 ^ v0; v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 12u) | (v4 << 20u);
  v0 = v0 + v4 + m[15]; v12 = v12 ^ v0; v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12; v4 = v4 ^ v8; v4 = (v4 >> 7u)  | (v4 << 25u);
  v1 = v1 + v5 + m[5];  v13 = v13 ^ v1; v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 12u) | (v5 << 20u);
  v1 = v1 + v5 + m[0];  v13 = v13 ^ v1; v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13; v5 = v5 ^ v9; v5 = (v5 >> 7u)  | (v5 << 25u);
  v2 = v2 + v6 + m[1];  v14 = v14 ^ v2; v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
  v2 = v2 + v6 + m[9];  v14 = v14 ^ v2; v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);
  v3 = v3 + v7 + m[8];  v15 = v15 ^ v3; v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
  v3 = v3 + v7 + m[6];  v15 = v15 ^ v3; v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);
  v0 = v0 + v5 + m[14]; v15 = v15 ^ v0; v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
  v0 = v0 + v5 + m[10]; v15 = v15 ^ v0; v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);
  v1 = v1 + v6 + m[2];  v12 = v12 ^ v1; v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
  v1 = v1 + v6 + m[12]; v12 = v12 ^ v1; v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);
  v2 = v2 + v7 + m[3];  v13 = v13 ^ v2; v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 12u) | (v7 << 20u);
  v2 = v2 + v7 + m[4];  v13 = v13 ^ v2; v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13; v7 = v7 ^ v8; v7 = (v7 >> 7u)  | (v7 << 25u);
  v3 = v3 + v4 + m[7];  v14 = v14 ^ v3; v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 12u) | (v4 << 20u);
  v3 = v3 + v4 + m[13]; v14 = v14 ^ v3; v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14; v4 = v4 ^ v9; v4 = (v4 >> 7u)  | (v4 << 25u);

  return array<u32, 8>(
    v0 ^ v8, v1 ^ v9, v2 ^ v10, v3 ^ v11,
    v4 ^ v12, v5 ^ v13, v6 ^ v14, v7 ^ v15
  );
}

fn candidateDigestGeneric(index: u32) -> array<u32, 8> {
  let low = params[0] + index;
  let high = params[2] + select(0u, 1u, low < params[0]);

  var workFirst = readBlock(4u);
  var workLast = readBlock(20u);
  for (var i = 0u; i < 8u; i++) {
    let word = select(low, high, i >= 4u);
    let byte = (word >> ((i & 3u) * 8u)) & 255u;
    let offset = preimages[0] + i;
    let wordIndex = offset >> 2u;
    let payload = byte << ((offset & 3u) * 8u);
    if (wordIndex < 16u) {
      workFirst[wordIndex] |= payload;
    } else {
      workLast[wordIndex - 16u] |= payload;
    }
  }
  let workHash = compress(compress(IV, workFirst, 64u, 1u), workLast, preimages[1] - 64u, 10u);

  var idFirst = readBlock(36u);
  var idLast = readBlock(52u);
  for (var i = 0u; i < 32u; i++) {
    let byte = (workHash[i >> 2u] >> ((i & 3u) * 8u)) & 255u;
    let offset = preimages[2] + i;
    let wordIndex = offset >> 2u;
    let payload = byte << ((offset & 3u) * 8u);
    if (wordIndex < 16u) {
      idFirst[wordIndex] |= payload;
    } else {
      idLast[wordIndex - 16u] |= payload;
    }
  }
  return compress(compress(IV, idFirst, 64u, 1u), idLast, preimages[3] - 64u, 10u);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let index = gid.x;
  if (index >= params[1]) { return; }
  let result = candidateDigestGeneric(index);
  for (var i = 0u; i < 8u; i++) {
    output[index * 8u + i] = result[i];
  }
}

fn meetsSearchTarget(digest: array<u32, 8>) -> bool {
  if (digest[7] != params[11]) { return digest[7] < params[11]; }
  if (digest[6] != params[10]) { return digest[6] < params[10]; }
  if (digest[5] != params[9])  { return digest[5] < params[9]; }
  if (digest[4] != params[8])  { return digest[4] < params[8]; }
  if (digest[3] != params[7])  { return digest[3] < params[7]; }
  if (digest[2] != params[6])  { return digest[2] < params[6]; }
  if (digest[1] != params[5])  { return digest[1] < params[5]; }
  return digest[0] <= params[4];
}

// Clear hitCount before dispatch. A count larger than the output capacity
// signals that the host must retry the nonce range in smaller batches.
//
// Each invocation loads the template words once into registers and loops
// `iters = max(params[3], 1u)` nonces spaced by `stride`.
// Uses direct u32 word splicing on the standard Lotus header layout
// (workNonceOff == 28, workLen == 68, idWorkOff == 46, idLen == 78) with a
// generic fallback otherwise.
@compute @workgroup_size(64)
fn search(@builtin(global_invocation_id) gid: vec3<u32>,
          @builtin(num_workgroups) groups: vec3<u32>) {
  let lane = gid.x + gid.y * groups.x * 64u;
  let count = params[1];
  if (lane >= count) { return; }

  let iters = max(params[3], 1u);
  let stride = groups.x * groups.y * 64u;
  let startLo = params[0];
  let startHi = params[2];
  let tgt7 = params[11];

  let fastLayout = (preimages[0] == 28u) && (preimages[1] == 68u) && (preimages[2] == 46u) && (preimages[3] == 78u);
  if (fastLayout) {
    var workFirst = readBlock(4u);
    let workLast0 = preimages[20u];
    var idFirst = readBlock(36u);
    let i11 = idFirst[11];

    var index = lane;
    for (var k = 0u; k < iters; k++) {
      if (index >= count) { break; }
      let low = startLo + index;
      let high = startHi + select(0u, 1u, low < startLo);

      workFirst[7] = low;
      workFirst[8] = high;
      let h = compress(
        compress(IV, workFirst, 64u, 1u),
        array<u32, 16>(workLast0, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u),
        4u,
        10u,
      );

      idFirst[11] = i11 | (h[0] << 16u);
      idFirst[12] = (h[0] >> 16u) | (h[1] << 16u);
      idFirst[13] = (h[1] >> 16u) | (h[2] << 16u);
      idFirst[14] = (h[2] >> 16u) | (h[3] << 16u);
      idFirst[15] = (h[3] >> 16u) | (h[4] << 16u);
      let digest = compress(
        compress(IV, idFirst, 64u, 1u),
        array<u32, 16>(
          (h[4] >> 16u) | (h[5] << 16u),
          (h[5] >> 16u) | (h[6] << 16u),
          (h[6] >> 16u) | (h[7] << 16u),
          h[7] >> 16u,
          0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u,
        ),
        14u,
        10u,
      );

      if (index == 0u) { searchOutput.firstDigest = digest; }
      if (digest[7] <= tgt7 && meetsSearchTarget(digest)) {
        let slot = atomicAdd(&searchOutput.hitCount, 1u);
        if (slot < arrayLength(&searchOutput.offsets)) {
          searchOutput.offsets[slot] = index;
        }
      }
      index += stride;
    }
  } else {
    var index = lane;
    for (var k = 0u; k < iters; k++) {
      if (index >= count) { break; }
      let digest = candidateDigestGeneric(index);
      if (index == 0u) { searchOutput.firstDigest = digest; }
      if (digest[7] <= tgt7 && meetsSearchTarget(digest)) {
        let slot = atomicAdd(&searchOutput.hitCount, 1u);
        if (slot < arrayLength(&searchOutput.offsets)) {
          searchOutput.offsets[slot] = index;
        }
      }
      index += stride;
    }
  }
}
