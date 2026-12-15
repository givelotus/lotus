// P04 candidate nonce search for wgpu (Vulkan / DirectX 12 / Metal).
//
// Reuses the BLAKE3 compression function from wallets/node-pwa/src/mining/blake3.wgsl
// and follows the same batched looping shape as miner/kernels/lotus_v2_search.cl:
// each invocation loads the 72 template words once, loops `iters` nonces
// `start + lane + k * stride`, splices nonce and WorkHash words directly without
// byte loops, and records only hits whose BlockID <= target. Every hit is
// re-verified on the CPU by the host.

struct Params {
    start_lo: u32,
    start_hi: u32,
    iters: u32,
    stride: u32,
    total_nonces_lo: u32,
    total_nonces_hi: u32,
    _pad0: u32,
    _pad1: u32,
}

struct HitOutput {
    hit_count: atomic<u32>,
    hits_lo: array<u32, 64>,
    hits_hi: array<u32, 64>,
}

// templates: [0..16) work block 0, [16..32) work block 1,
//            [32..48) id block 0,  [48..64) id block 1, [64..72) target words.
@group(0) @binding(0) var<storage, read> templates: array<u32, 72>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read_write> hit_out: HitOutput;

const IV0: u32 = 0x6a09e667u;
const IV1: u32 = 0xbb67ae85u;
const IV2: u32 = 0x3c6ef372u;
const IV3: u32 = 0xa54ff53au;
const IV4: u32 = 0x510e527fu;
const IV5: u32 = 0x9b05688cu;
const IV6: u32 = 0x1f83d9abu;
const IV7: u32 = 0x5be0cd19u;

const IV = array<u32, 8>(IV0, IV1, IV2, IV3, IV4, IV5, IV6, IV7);

const CHUNK_START: u32 = 1u;
const CHUNK_END_ROOT: u32 = 10u; // CHUNK_END (2) | ROOT (8)
const MAX_HITS: u32 = 64u;

// Adapted from wallets/node-pwa/src/mining/blake3.wgsl (unrolled register state).
fn compress(cv: array<u32, 8>, block: array<u32, 16>, block_len: u32, flags: u32) -> array<u32, 8> {
    var v0 = cv[0]; var v1 = cv[1]; var v2 = cv[2]; var v3 = cv[3];
    var v4 = cv[4]; var v5 = cv[5]; var v6 = cv[6]; var v7 = cv[7];
    var v8 = IV0;   var v9 = IV1;   var v10 = IV2;  var v11 = IV3;
    var v12 = 0u;   var v13 = 0u;   var v14 = block_len; var v15 = flags;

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
fn search_nonces(
    @builtin(global_invocation_id) gid: vec3<u32>,
    @builtin(num_workgroups) groups: vec3<u32>,
) {
    let lane = gid.x + gid.y * groups.x * 64u;
    if (lane >= params.stride) {
        return;
    }

    var work0 = array<u32, 16>(
        templates[0], templates[1], templates[2], templates[3],
        templates[4], templates[5], templates[6], templates[7],
        templates[8], templates[9], templates[10], templates[11],
        templates[12], templates[13], templates[14], templates[15]
    );
    let work1 = array<u32, 16>(
        templates[16], templates[17], templates[18], templates[19],
        templates[20], templates[21], templates[22], templates[23],
        templates[24], templates[25], templates[26], templates[27],
        templates[28], templates[29], templates[30], templates[31]
    );
    var id0 = array<u32, 16>(
        templates[32], templates[33], templates[34], templates[35],
        templates[36], templates[37], templates[38], templates[39],
        templates[40], templates[41], templates[42], templates[43],
        templates[44], templates[45], templates[46], templates[47]
    );
    var id1 = array<u32, 16>(
        templates[48], templates[49], templates[50], templates[51],
        templates[52], templates[53], templates[54], templates[55],
        templates[56], templates[57], templates[58], templates[59],
        templates[60], templates[61], templates[62], templates[63]
    );
    let tgt = array<u32, 8>(
        templates[64], templates[65], templates[66], templates[67],
        templates[68], templates[69], templates[70], templates[71]
    );
    let i11 = id0[11];

    // Current nonce = start + lane, incremented by params.stride each iteration.
    var cur_lo = params.start_lo + lane;
    var cur_hi = params.start_hi + select(0u, 1u, cur_lo < params.start_lo);

    for (var k = 0u; k < params.iters; k++) {
        work0[7] = cur_lo;
        work0[8] = cur_hi;

        let cv_w = compress(IV, work0, 64u, CHUNK_START);
        let h = compress(cv_w, work1, 4u, CHUNK_END_ROOT);

        id0[11] = i11 | (h[0] << 16u);
        id0[12] = (h[0] >> 16u) | (h[1] << 16u);
        id0[13] = (h[1] >> 16u) | (h[2] << 16u);
        id0[14] = (h[2] >> 16u) | (h[3] << 16u);
        id0[15] = (h[3] >> 16u) | (h[4] << 16u);
        id1[0]  = (h[4] >> 16u) | (h[5] << 16u);
        id1[1]  = (h[5] >> 16u) | (h[6] << 16u);
        id1[2]  = (h[6] >> 16u) | (h[7] << 16u);
        id1[3]  = h[7] >> 16u;

        let cv_i = compress(IV, id0, 64u, CHUNK_START);
        let id = compress(cv_i, id1, 14u, CHUNK_END_ROOT);

        var ok = true;
        for (var i = 8u; i > 0u; i--) {
            let w = id[i - 1u];
            let t = tgt[i - 1u];
            if (w != t) {
                ok = w < t;
                break;
            }
        }
        if (ok) {
            let slot = atomicAdd(&hit_out.hit_count, 1u);
            if (slot < MAX_HITS) {
                hit_out.hits_lo[slot] = cur_lo;
                hit_out.hits_hi[slot] = cur_hi;
            }
        }

        let next_lo = cur_lo + params.stride;
        cur_hi = cur_hi + select(0u, 1u, next_lo < cur_lo);
        cur_lo = next_lo;
    }
}
