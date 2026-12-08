// One candidate per invocation. Header words and output digest words are packed
// little-endian bytes. params = [nonceLow, count, nonceHigh, reserved].
// Dispatch ceil(count/64) workgroups; bound count and buffers on the host.
//
// Avoids ptr<function, array<...>>, 256-byte by-value arrays, and implicit
// zero-initialization so Safari/WebKit's WGSL->MSL compiler and Apple Silicon
// Metal do not miscompile helper calls with constant indices.
@group(0) @binding(0) var<storage, read> header: array<u32>;
@group(0) @binding(1) var<storage, read> params: array<u32>;
@group(0) @binding(2) var<storage, read_write> output: array<u32>;
@group(0) @binding(3) var<storage, read> chain: array<u32>;

const IV0: u32 = 0x6a09e667u;
const IV1: u32 = 0xbb67ae85u;
const IV2: u32 = 0x3c6ef372u;
const IV3: u32 = 0xa54ff53au;
const IV4: u32 = 0x510e527fu;
const IV5: u32 = 0x9b05688cu;
const IV6: u32 = 0x1f83d9abu;
const IV7: u32 = 0x5be0cd19u;

const IV = array<u32, 8>(IV0, IV1, IV2, IV3, IV4, IV5, IV6, IV7);

fn headerByte(offset: u32) -> u32 {
  return (header[offset >> 2u] >> ((offset & 3u) * 8u)) & 255u;
}

fn headerWord(offset: u32) -> u32 {
  return headerByte(offset)
    | (headerByte(offset + 1u) << 8u)
    | (headerByte(offset + 2u) << 16u)
    | (headerByte(offset + 3u) << 24u);
}

fn compress(cv: array<u32, 8>, block: array<u32, 16>, blockLen: u32, flags: u32) -> array<u32, 8> {
  var v0 = cv[0]; var v1 = cv[1]; var v2 = cv[2]; var v3 = cv[3];
  var v4 = cv[4]; var v5 = cv[5]; var v6 = cv[6]; var v7 = cv[7];
  var v8 = IV0;   var v9 = IV1;   var v10 = IV2;  var v11 = IV3;
  var v12 = 0u;   var v13 = 0u;   var v14 = blockLen; var v15 = flags;

  var m0 = block[0];   var m1 = block[1];   var m2 = block[2];   var m3 = block[3];
  var m4 = block[4];   var m5 = block[5];   var m6 = block[6];   var m7 = block[7];
  var m8 = block[8];   var m9 = block[9];   var m10 = block[10]; var m11 = block[11];
  var m12 = block[12]; var m13 = block[13]; var m14 = block[14]; var m15 = block[15];

  for (var r = 0u; r < 7u; r++) {
    // Column step
    v0 = v0 + v4 + m0;  v12 = v12 ^ v0;  v12 = (v12 >> 16u) | (v12 << 16u); v8 = v8 + v12;  v4 = v4 ^ v8;  v4 = (v4 >> 12u) | (v4 << 20u);
    v0 = v0 + v4 + m1;  v12 = v12 ^ v0;  v12 = (v12 >> 8u)  | (v12 << 24u); v8 = v8 + v12;  v4 = v4 ^ v8;  v4 = (v4 >> 7u)  | (v4 << 25u);

    v1 = v1 + v5 + m2;  v13 = v13 ^ v1;  v13 = (v13 >> 16u) | (v13 << 16u); v9 = v9 + v13;  v5 = v5 ^ v9;  v5 = (v5 >> 12u) | (v5 << 20u);
    v1 = v1 + v5 + m3;  v13 = v13 ^ v1;  v13 = (v13 >> 8u)  | (v13 << 24u); v9 = v9 + v13;  v5 = v5 ^ v9;  v5 = (v5 >> 7u)  | (v5 << 25u);

    v2 = v2 + v6 + m4;  v14 = v14 ^ v2;  v14 = (v14 >> 16u) | (v14 << 16u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 12u) | (v6 << 20u);
    v2 = v2 + v6 + m5;  v14 = v14 ^ v2;  v14 = (v14 >> 8u)  | (v14 << 24u); v10 = v10 + v14; v6 = v6 ^ v10; v6 = (v6 >> 7u)  | (v6 << 25u);

    v3 = v3 + v7 + m6;  v15 = v15 ^ v3;  v15 = (v15 >> 16u) | (v15 << 16u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 12u) | (v7 << 20u);
    v3 = v3 + v7 + m7;  v15 = v15 ^ v3;  v15 = (v15 >> 8u)  | (v15 << 24u); v11 = v11 + v15; v7 = v7 ^ v11; v7 = (v7 >> 7u)  | (v7 << 25u);

    // Diagonal step
    v0 = v0 + v5 + m8;  v15 = v15 ^ v0;  v15 = (v15 >> 16u) | (v15 << 16u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 12u) | (v5 << 20u);
    v0 = v0 + v5 + m9;  v15 = v15 ^ v0;  v15 = (v15 >> 8u)  | (v15 << 24u); v10 = v10 + v15; v5 = v5 ^ v10; v5 = (v5 >> 7u)  | (v5 << 25u);

    v1 = v1 + v6 + m10; v12 = v12 ^ v1;  v12 = (v12 >> 16u) | (v12 << 16u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 12u) | (v6 << 20u);
    v1 = v1 + v6 + m11; v12 = v12 ^ v1;  v12 = (v12 >> 8u)  | (v12 << 24u); v11 = v11 + v12; v6 = v6 ^ v11; v6 = (v6 >> 7u)  | (v6 << 25u);

    v2 = v2 + v7 + m12; v13 = v13 ^ v2;  v13 = (v13 >> 16u) | (v13 << 16u); v8 = v8 + v13;  v7 = v7 ^ v8;  v7 = (v7 >> 12u) | (v7 << 20u);
    v2 = v2 + v7 + m13; v13 = v13 ^ v2;  v13 = (v13 >> 8u)  | (v13 << 24u); v8 = v8 + v13;  v7 = v7 ^ v8;  v7 = (v7 >> 7u)  | (v7 << 25u);

    v3 = v3 + v4 + m14; v14 = v14 ^ v3;  v14 = (v14 >> 16u) | (v14 << 16u); v9 = v9 + v14;  v4 = v4 ^ v9;  v4 = (v4 >> 12u) | (v4 << 20u);
    v3 = v3 + v4 + m15; v14 = v14 ^ v3;  v14 = (v14 >> 8u)  | (v14 << 24u); v9 = v9 + v14;  v4 = v4 ^ v9;  v4 = (v4 >> 7u)  | (v4 << 25u);

    // Message schedule permutation
    let n0 = m2;  let n1 = m6;   let n2 = m3;   let n3 = m10;
    let n4 = m7;  let n5 = m0;   let n6 = m4;   let n7 = m13;
    let n8 = m1;  let n9 = m11;  let n10 = m12; let n11 = m5;
    let n12 = m9; let n13 = m14; let n14 = m15; let n15 = m8;
    m0 = n0;   m1 = n1;   m2 = n2;   m3 = n3;
    m4 = n4;   m5 = n5;   m6 = n6;   m7 = n7;
    m8 = n8;   m9 = n9;   m10 = n10; m11 = n11;
    m12 = n12; m13 = n13; m14 = n14; m15 = n15;
  }

  return array<u32, 8>(
    v0 ^ v8, v1 ^ v9, v2 ^ v10, v3 ^ v11,
    v4 ^ v12, v5 ^ v13, v6 ^ v14, v7 ^ v15
  );
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let index = gid.x;
  if (index >= params[1]) { return; }
  let low = params[0] + index;
  let high = params[2] + select(0u, 1u, low < params[0]);

  // 1. bodyHash = BLAKE3("Lotus/v2/header/body\0" || chain[0..32] || header[50..134]) (137 bytes)
  let c0 = chain[0]; let c1 = chain[1]; let c2 = chain[2]; let c3 = chain[3];
  let c4 = chain[4]; let c5 = chain[5]; let c6 = chain[6]; let c7 = chain[7];
  let b0 = array<u32, 16>(
    0x75746f4cu, 0x32762f73u, 0x6165682fu, 0x2f726564u, 0x79646f62u,
    c0 << 8u,
    (c0 >> 24u) | (c1 << 8u),
    (c1 >> 24u) | (c2 << 8u),
    (c2 >> 24u) | (c3 << 8u),
    (c3 >> 24u) | (c4 << 8u),
    (c4 >> 24u) | (c5 << 8u),
    (c5 >> 24u) | (c6 << 8u),
    (c6 >> 24u) | (c7 << 8u),
    (c7 >> 24u) | (headerByte(50u) << 8u) | (headerByte(51u) << 16u) | (headerByte(52u) << 24u),
    headerWord(53u),
    headerWord(57u)
  );
  let b1 = array<u32, 16>(
    headerWord(61u),  headerWord(65u),  headerWord(69u),  headerWord(73u),
    headerWord(77u),  headerWord(81u),  headerWord(85u),  headerWord(89u),
    headerWord(93u),  headerWord(97u),  headerWord(101u), headerWord(105u),
    headerWord(109u), headerWord(113u), headerWord(117u), headerWord(121u)
  );
  let b2 = array<u32, 16>(
    headerWord(125u), headerWord(129u), headerByte(133u), 0u,
    0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u
  );
  var cv = compress(IV, b0, 64u, 1u);
  cv = compress(cv, b1, 64u, 0u);
  let bodyHash = compress(cv, b2, 9u, 10u);

  // 2. workHash = BLAKE3("Lotus/v2/header/work\0" || header[32..42] || nonce[0..8] || bodyHash[0..32]) (71 bytes)
  let bh0 = bodyHash[0]; let bh1 = bodyHash[1]; let bh2 = bodyHash[2]; let bh3 = bodyHash[3];
  let bh4 = bodyHash[4]; let bh5 = bodyHash[5]; let bh6 = bodyHash[6]; let bh7 = bodyHash[7];
  let w0 = array<u32, 16>(
    0x75746f4cu, 0x32762f73u, 0x6165682fu, 0x2f726564u, 0x6b726f77u,
    (headerByte(32u) << 8u) | (headerByte(33u) << 16u) | (headerByte(34u) << 24u),
    headerWord(35u),
    headerByte(39u) | (headerByte(40u) << 8u) | (headerByte(41u) << 16u) | ((low & 255u) << 24u),
    (low >> 8u) | ((high & 255u) << 24u),
    (high >> 8u) | ((bh0 & 255u) << 24u),
    (bh0 >> 8u) | ((bh1 & 255u) << 24u),
    (bh1 >> 8u) | ((bh2 & 255u) << 24u),
    (bh2 >> 8u) | ((bh3 & 255u) << 24u),
    (bh3 >> 8u) | ((bh4 & 255u) << 24u),
    (bh4 >> 8u) | ((bh5 & 255u) << 24u),
    (bh5 >> 8u) | ((bh6 & 255u) << 24u)
  );
  let w1 = array<u32, 16>(
    (bh6 >> 8u) | ((bh7 & 255u) << 24u),
    bh7 >> 8u,
    0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u
  );
  cv = compress(IV, w0, 64u, 1u);
  let workHash = compress(cv, w1, 7u, 10u);

  // 3. blockHash = BLAKE3("Lotus/v2/blockid\0" || header[0..32] || workHash[0..32]) (81 bytes)
  let h0 = header[0]; let h1 = header[1]; let h2 = header[2]; let h3 = header[3];
  let h4 = header[4]; let h5 = header[5]; let h6 = header[6]; let h7 = header[7];
  let wh0 = workHash[0]; let wh1 = workHash[1]; let wh2 = workHash[2]; let wh3 = workHash[3];
  let wh4 = workHash[4]; let wh5 = workHash[5]; let wh6 = workHash[6]; let wh7 = workHash[7];
  let id0 = array<u32, 16>(
    0x75746f4cu, 0x32762f73u, 0x6f6c622fu, 0x64696b63u,
    h0 << 8u,
    (h0 >> 24u) | (h1 << 8u),
    (h1 >> 24u) | (h2 << 8u),
    (h2 >> 24u) | (h3 << 8u),
    (h3 >> 24u) | (h4 << 8u),
    (h4 >> 24u) | (h5 << 8u),
    (h5 >> 24u) | (h6 << 8u),
    (h6 >> 24u) | (h7 << 8u),
    (h7 >> 24u) | (wh0 << 8u),
    (wh0 >> 24u) | (wh1 << 8u),
    (wh1 >> 24u) | (wh2 << 8u),
    (wh2 >> 24u) | (wh3 << 8u)
  );
  let id1 = array<u32, 16>(
    (wh3 >> 24u) | (wh4 << 8u),
    (wh4 >> 24u) | (wh5 << 8u),
    (wh5 >> 24u) | (wh6 << 8u),
    (wh6 >> 24u) | (wh7 << 8u),
    wh7 >> 24u,
    0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u
  );
  cv = compress(IV, id0, 64u, 1u);
  let result = compress(cv, id1, 17u, 10u);

  for (var i = 0u; i < 8u; i++) {
    output[index * 8u + i] = result[i];
  }
}
