// One candidate per invocation. Input and output words are packed
// little-endian bytes. params = [nonceLow, count, nonceHigh, reserved].
// Search appends eight words for its target. Bound count and buffers on the host.
//
// Avoids ptr<function, array<...>>, 256-byte by-value arrays, and implicit
// zero-initialization so Safari/WebKit's WGSL->MSL compiler and Apple Silicon
// Metal do not miscompile helper calls with constant indices.
// Four layout words followed by two padded 128-byte hash inputs.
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

fn candidateDigest(index: u32) -> array<u32, 8> {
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
  let result = candidateDigest(index);
  for (var i = 0u; i < 8u; i++) {
    output[index * 8u + i] = result[i];
  }
}

fn meetsSearchTarget(digest: array<u32, 8>) -> bool {
  for (var i = 8u; i > 0u; i--) {
    let word = digest[i - 1u];
    let targetWord = params[i + 3u];
    if (word != targetWord) { return word < targetWord; }
  }
  return true;
}

// Clear hitCount before dispatch. A count larger than the output capacity
// signals that the host must retry the nonce range in smaller batches.
@compute @workgroup_size(64)
fn search(@builtin(global_invocation_id) gid: vec3<u32>,
          @builtin(num_workgroups) groups: vec3<u32>) {
  let index = gid.x + gid.y * groups.x * 64u;
  if (index >= params[1]) { return; }
  let digest = candidateDigest(index);
  if (index == 0u) { searchOutput.firstDigest = digest; }
  if (meetsSearchTarget(digest)) {
    let slot = atomicAdd(&searchOutput.hitCount, 1u);
    if (slot < arrayLength(&searchOutput.offsets)) {
      searchOutput.offsets[slot] = index;
    }
  }
}
