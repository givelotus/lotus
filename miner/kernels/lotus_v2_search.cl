// P04 candidate nonce search: tagged BLAKE3 WorkHash and BlockID per nonce.
//
// The host supplies both preimages as BLAKE3 message words with the nonce and
// WorkHash bytes zeroed. Each work item hashes `iters` nonces
// start + k * global_size + lane and records the nonces whose BlockID, read as
// a little-endian 256-bit integer, is <= target. The host re-verifies every hit.
//
// Work preimage (71 bytes): "Lotus/v2/header/work" 00 | bits | time | nonce |
// BodyHash; the nonce is bytes 31..38 (words 7..9 of block 0).
// BlockID preimage (81 bytes): "Lotus/v2/blockid" 00 | prev_id | WorkHash;
// WorkHash is bytes 49..80 (words 12..15 of block 0, words 0..4 of block 1).

#define ROTR(x, n) rotate((x), (uint)(32 - (n)))

#define G(a, b, c, d, x, y)                                                    \
    a = a + b + (x);                                                           \
    d = ROTR(d ^ a, 16);                                                       \
    c = c + d;                                                                 \
    b = ROTR(b ^ c, 12);                                                       \
    a = a + b + (y);                                                           \
    d = ROTR(d ^ a, 8);                                                        \
    c = c + d;                                                                 \
    b = ROTR(b ^ c, 7);

#define ROUND(m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, \
              m15)                                                             \
    G(v0, v4, v8, v12, m0, m1);                                                \
    G(v1, v5, v9, v13, m2, m3);                                                \
    G(v2, v6, v10, v14, m4, m5);                                               \
    G(v3, v7, v11, v15, m6, m7);                                               \
    G(v0, v5, v10, v15, m8, m9);                                               \
    G(v1, v6, v11, v12, m10, m11);                                             \
    G(v2, v7, v8, v13, m12, m13);                                              \
    G(v3, v4, v9, v14, m14, m15);

#define IV0 0x6a09e667u
#define IV1 0xbb67ae85u
#define IV2 0x3c6ef372u
#define IV3 0xa54ff53au
#define IV4 0x510e527fu
#define IV5 0x9b05688cu
#define IV6 0x1f83d9abu
#define IV7 0x5be0cd19u

// One BLAKE3 compression with chunk counter zero. cv and m are read, out
// receives the eight-word chaining value.
inline void compress(const uint cv[8], const uint m[16], uint block_len,
                     uint flags, uint out[8]) {
    uint v0 = cv[0], v1 = cv[1], v2 = cv[2], v3 = cv[3];
    uint v4 = cv[4], v5 = cv[5], v6 = cv[6], v7 = cv[7];
    uint v8 = IV0, v9 = IV1, v10 = IV2, v11 = IV3;
    uint v12 = 0, v13 = 0, v14 = block_len, v15 = flags;
    // Message schedule per round (the BLAKE3 permutation applied 0..6 times).
    ROUND(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10],
          m[11], m[12], m[13], m[14], m[15]);
    ROUND(m[2], m[6], m[3], m[10], m[7], m[0], m[4], m[13], m[1], m[11], m[12],
          m[5], m[9], m[14], m[15], m[8]);
    ROUND(m[3], m[4], m[10], m[12], m[13], m[2], m[7], m[14], m[6], m[5], m[9],
          m[0], m[11], m[15], m[8], m[1]);
    ROUND(m[10], m[7], m[12], m[9], m[14], m[3], m[13], m[15], m[4], m[0],
          m[11], m[2], m[5], m[8], m[1], m[6]);
    ROUND(m[12], m[13], m[9], m[11], m[15], m[10], m[14], m[8], m[7], m[2],
          m[5], m[3], m[0], m[1], m[6], m[4]);
    ROUND(m[9], m[14], m[11], m[5], m[8], m[12], m[15], m[1], m[13], m[3],
          m[0], m[10], m[2], m[6], m[4], m[7]);
    ROUND(m[11], m[15], m[5], m[0], m[1], m[9], m[8], m[6], m[14], m[10], m[2],
          m[12], m[3], m[4], m[7], m[13]);
    out[0] = v0 ^ v8;
    out[1] = v1 ^ v9;
    out[2] = v2 ^ v10;
    out[3] = v3 ^ v11;
    out[4] = v4 ^ v12;
    out[5] = v5 ^ v13;
    out[6] = v6 ^ v14;
    out[7] = v7 ^ v15;
}

#define CHUNK_START 1u
#define CHUNK_END 2u
#define ROOT 8u
#define MAX_HITS 64u

// templates: [0..16) work block 0, [16..32) work block 1,
//            [32..48) id block 0,  [48..64) id block 1, [64..72) target words.
__kernel void search_nonces(__constant const uint *templates, ulong start_nonce,
                            uint iters, __global volatile uint *hit_count,
                            __global ulong *hits) {
    const uint iv[8] = {IV0, IV1, IV2, IV3, IV4, IV5, IV6, IV7};
    const ulong lane = get_global_id(0);
    const ulong stride = get_global_size(0);

    uint work0[16], work1[16], id0[16], id1[16], target[8];
    for (uint i = 0; i < 16; ++i) {
        work0[i] = templates[i];
        work1[i] = templates[16 + i];
        id0[i] = templates[32 + i];
        id1[i] = templates[48 + i];
    }
    for (uint i = 0; i < 8; ++i) target[i] = templates[64 + i];
    const uint w7 = work0[7], w9 = work0[9], i12 = id0[12];

    for (uint k = 0; k < iters; ++k) {
        const ulong nonce = start_nonce + lane + (ulong)k * stride;
        work0[7] = w7 | ((uint)nonce << 24);
        work0[8] = (uint)(nonce >> 8);
        work0[9] = w9 | (uint)(nonce >> 40);

        uint cv[8], h[8], id[8];
        compress(iv, work0, 64, CHUNK_START, cv);
        compress(cv, work1, 7, CHUNK_END | ROOT, h);

        id0[12] = i12 | (h[0] << 8);
        id0[13] = (h[0] >> 24) | (h[1] << 8);
        id0[14] = (h[1] >> 24) | (h[2] << 8);
        id0[15] = (h[2] >> 24) | (h[3] << 8);
        id1[0] = (h[3] >> 24) | (h[4] << 8);
        id1[1] = (h[4] >> 24) | (h[5] << 8);
        id1[2] = (h[5] >> 24) | (h[6] << 8);
        id1[3] = (h[6] >> 24) | (h[7] << 8);
        id1[4] = h[7] >> 24;
        compress(iv, id0, 64, CHUNK_START, cv);
        compress(cv, id1, 17, CHUNK_END | ROOT, id);

        // Most significant little-endian word first; equality passes.
        bool ok = true;
        for (int i = 7; i >= 0; --i) {
            if (id[i] != target[i]) {
                ok = id[i] < target[i];
                break;
            }
        }
        if (ok) {
            uint slot = atomic_inc(hit_count);
            if (slot < MAX_HITS) hits[slot] = nonce;
        }
    }
}
