// P04 candidate nonce search: tagged BLAKE3 WorkHash and BlockID per nonce.
//
// The host supplies both preimages as BLAKE3 message words with the nonce and
// WorkHash bytes zeroed, plus precomputed Round-0 invariant states for work0
// and id0. Each work item hashes `iters` nonces
// start + k * global_size + lane and records the nonces whose BlockID, read as
// a little-endian 256-bit integer, is <= target. The host re-verifies every hit.
//
// Work preimage (68 bytes): "Lotus/header/work" 00 | bits | time | nonce |
// BodyHash; the nonce is bytes 28..35 (words 7 and 8 of block 0).
// BlockID preimage (78 bytes): "Lotus/blockid" 00 | prev_id | WorkHash;
// WorkHash is bytes 46..77 (the high half of word 11 and words 12..15 of
// block 0, words 0..3 of block 1).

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

#define GX(a, b, c, d, x)                                                      \
    a = a + b + (x);                                                           \
    d = ROTR(d ^ a, 16);                                                       \
    c = c + d;                                                                 \
    b = ROTR(b ^ c, 12);                                                       \
    a = a + b;                                                                 \
    d = ROTR(d ^ a, 8);                                                        \
    c = c + d;                                                                 \
    b = ROTR(b ^ c, 7);

#define GY(a, b, c, d, y)                                                      \
    a = a + b;                                                                 \
    d = ROTR(d ^ a, 16);                                                       \
    c = c + d;                                                                 \
    b = ROTR(b ^ c, 12);                                                       \
    a = a + b + (y);                                                           \
    d = ROTR(d ^ a, 8);                                                        \
    c = c + d;                                                                 \
    b = ROTR(b ^ c, 7);

#define G0(a, b, c, d)                                                         \
    a = a + b;                                                                 \
    d = ROTR(d ^ a, 16);                                                       \
    c = c + d;                                                                 \
    b = ROTR(b ^ c, 12);                                                       \
    a = a + b;                                                                 \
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

#define ROUNDS_1_TO_6(m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12,   \
                      m13, m14, m15)                                           \
    ROUND(m2, m6, m3, m10, m7, m0, m4, m13, m1, m11, m12, m5, m9, m14, m15,    \
          m8);                                                                 \
    ROUND(m3, m4, m10, m12, m13, m2, m7, m14, m6, m5, m9, m0, m11, m15, m8,    \
          m1);                                                                 \
    ROUND(m10, m7, m12, m9, m14, m3, m13, m15, m4, m0, m11, m2, m5, m8, m1,    \
          m6);                                                                 \
    ROUND(m12, m13, m9, m11, m15, m10, m14, m8, m7, m2, m5, m3, m0, m1, m6,    \
          m4);                                                                 \
    ROUND(m9, m14, m11, m5, m8, m12, m15, m1, m13, m3, m0, m10, m2, m6, m4,    \
          m7);                                                                 \
    ROUND(m11, m15, m5, m0, m1, m9, m8, m6, m14, m10, m2, m12, m3, m4, m7,     \
          m13);

#define IV0 0x6a09e667u
#define IV1 0xbb67ae85u
#define IV2 0x3c6ef372u
#define IV3 0xa54ff53au
#define IV4 0x510e527fu
#define IV5 0x9b05688cu
#define IV6 0x1f83d9abu
#define IV7 0x5be0cd19u

#define CHUNK_START 1u
#define CHUNK_END 2u
#define ROOT 8u
#define MAX_HITS 64u

// Specialized tail compression when only m[0] is non-zero (m[1..15] == 0).
#define COMPRESS_TAIL1(c0, c1, c2, c3, c4, c5, c6, c7, m0, block_len, flags,   \
                       o0, o1, o2, o3, o4, o5, o6, o7)                         \
    do {                                                                       \
        uint v0 = (c0), v1 = (c1), v2 = (c2), v3 = (c3);                       \
        uint v4 = (c4), v5 = (c5), v6 = (c6), v7 = (c7);                       \
        uint v8 = IV0, v9 = IV1, v10 = IV2, v11 = IV3;                         \
        uint v12 = 0u, v13 = 0u, v14 = (block_len), v15 = (flags);             \
        /* Round 0 */                                                          \
        GX(v0, v4, v8, v12, m0);                                               \
        G0(v1, v5, v9, v13);                                                   \
        G0(v2, v6, v10, v14);                                                  \
        G0(v3, v7, v11, v15);                                                  \
        G0(v0, v5, v10, v15);                                                  \
        G0(v1, v6, v11, v12);                                                  \
        G0(v2, v7, v8, v13);                                                   \
        G0(v3, v4, v9, v14);                                                   \
        /* Round 1 */                                                          \
        G0(v0, v4, v8, v12);                                                   \
        G0(v1, v5, v9, v13);                                                   \
        GY(v2, v6, v10, v14, m0);                                              \
        G0(v3, v7, v11, v15);                                                  \
        G0(v0, v5, v10, v15);                                                  \
        G0(v1, v6, v11, v12);                                                  \
        G0(v2, v7, v8, v13);                                                   \
        G0(v3, v4, v9, v14);                                                   \
        /* Round 2 */                                                          \
        G0(v0, v4, v8, v12);                                                   \
        G0(v1, v5, v9, v13);                                                   \
        G0(v2, v6, v10, v14);                                                  \
        G0(v3, v7, v11, v15);                                                  \
        G0(v0, v5, v10, v15);                                                  \
        GY(v1, v6, v11, v12, m0);                                              \
        G0(v2, v7, v8, v13);                                                   \
        G0(v3, v4, v9, v14);                                                   \
        /* Round 3 */                                                          \
        G0(v0, v4, v8, v12);                                                   \
        G0(v1, v5, v9, v13);                                                   \
        G0(v2, v6, v10, v14);                                                  \
        G0(v3, v7, v11, v15);                                                  \
        GY(v0, v5, v10, v15, m0);                                              \
        G0(v1, v6, v11, v12);                                                  \
        G0(v2, v7, v8, v13);                                                   \
        G0(v3, v4, v9, v14);                                                   \
        /* Round 4 */                                                          \
        G0(v0, v4, v8, v12);                                                   \
        G0(v1, v5, v9, v13);                                                   \
        G0(v2, v6, v10, v14);                                                  \
        G0(v3, v7, v11, v15);                                                  \
        G0(v0, v5, v10, v15);                                                  \
        G0(v1, v6, v11, v12);                                                  \
        GX(v2, v7, v8, v13, m0);                                               \
        G0(v3, v4, v9, v14);                                                   \
        /* Round 5 */                                                          \
        G0(v0, v4, v8, v12);                                                   \
        G0(v1, v5, v9, v13);                                                   \
        G0(v2, v6, v10, v14);                                                  \
        G0(v3, v7, v11, v15);                                                  \
        G0(v0, v5, v10, v15);                                                  \
        GX(v1, v6, v11, v12, m0);                                              \
        G0(v2, v7, v8, v13);                                                   \
        G0(v3, v4, v9, v14);                                                   \
        /* Round 6 */                                                          \
        G0(v0, v4, v8, v12);                                                   \
        GY(v1, v5, v9, v13, m0);                                               \
        G0(v2, v6, v10, v14);                                                  \
        G0(v3, v7, v11, v15);                                                  \
        G0(v0, v5, v10, v15);                                                  \
        G0(v1, v6, v11, v12);                                                  \
        G0(v2, v7, v8, v13);                                                   \
        G0(v3, v4, v9, v14);                                                   \
        o0 = v0 ^ v8;                                                          \
        o1 = v1 ^ v9;                                                          \
        o2 = v2 ^ v10;                                                         \
        o3 = v3 ^ v11;                                                         \
        o4 = v4 ^ v12;                                                         \
        o5 = v5 ^ v13;                                                         \
        o6 = v6 ^ v14;                                                         \
        o7 = v7 ^ v15;                                                         \
    } while (0)

// templates layout (104 uints):
//   [0..16)   work block 0
//   [16..32)  work block 1 (only [16] is non-zero)
//   [32..48)  id block 0
//   [48..64)  id block 1 (unused, zero)
//   [64..72)  target words (little-endian)
//   [72..88)  precomputed work0 Round 0 state (after cols 0..2 + col 3 half 1)
//   [88..104) precomputed id0 Round 0 state (after cols 0..3 + diag 0 + diag 1 half 1)
__kernel void search_nonces(__constant const uint *templates, ulong start_nonce,
                            uint iters, __global volatile uint *hit_count,
                            __global ulong *hits) {
    const ulong lane = get_global_id(0);
    const ulong stride = get_global_size(0);

    const uint w0_0 = templates[0], w0_1 = templates[1], w0_2 = templates[2],
               w0_3 = templates[3], w0_4 = templates[4], w0_5 = templates[5],
               w0_6 = templates[6], w0_9 = templates[9], w0_10 = templates[10],
               w0_11 = templates[11], w0_12 = templates[12],
               w0_13 = templates[13], w0_14 = templates[14],
               w0_15 = templates[15];
    const uint w1_0 = templates[16];
    const uint i0_0 = templates[32], i0_1 = templates[33], i0_2 = templates[34],
               i0_3 = templates[35], i0_4 = templates[36], i0_5 = templates[37],
               i0_6 = templates[38], i0_7 = templates[39], i0_8 = templates[40],
               i0_9 = templates[41], i0_10 = templates[42];
    const uint i11 = templates[32 + 11];
    const uint target7 = templates[64 + 7];

    ulong nonce = start_nonce + lane;
    for (uint k = 0; k < iters; ++k, nonce += stride) {
        const uint nonce_lo = (uint)nonce;
        const uint nonce_hi = (uint)(nonce >> 32);

        // WorkHash block 0: resume Round 0 from precomputed invariant state.
        uint cv0, cv1, cv2, cv3, cv4, cv5, cv6, cv7;
        {
            uint v0 = templates[72], v1 = templates[73], v2 = templates[74],
                 v3 = templates[75];
            uint v4 = templates[76], v5 = templates[77], v6 = templates[78],
                 v7 = templates[79];
            uint v8 = templates[80], v9 = templates[81], v10 = templates[82],
                 v11 = templates[83];
            uint v12 = templates[84], v13 = templates[85], v14 = templates[86],
                 v15 = templates[87];
            // Second half of column 3 G(v3, v7, v11, v15, templates[6], nonce_lo)
            v3 = v3 + v7 + nonce_lo;
            v15 = ROTR(v15 ^ v3, 8);
            v11 = v11 + v15;
            v7 = ROTR(v7 ^ v11, 7);
            // Round 0 diagonals
            G(v0, v5, v10, v15, nonce_hi, w0_9);
            G(v1, v6, v11, v12, w0_10, w0_11);
            G(v2, v7, v8, v13, w0_12, w0_13);
            G(v3, v4, v9, v14, w0_14, w0_15);
            ROUNDS_1_TO_6(w0_0, w0_1, w0_2, w0_3, w0_4, w0_5, w0_6, nonce_lo,
                          nonce_hi, w0_9, w0_10, w0_11, w0_12, w0_13, w0_14,
                          w0_15);
            cv0 = v0 ^ v8;
            cv1 = v1 ^ v9;
            cv2 = v2 ^ v10;
            cv3 = v3 ^ v11;
            cv4 = v4 ^ v12;
            cv5 = v5 ^ v13;
            cv6 = v6 ^ v14;
            cv7 = v7 ^ v15;
        }

        // WorkHash block 1 (4 bytes: only w1_0 is non-zero).
        uint h0, h1, h2, h3, h4, h5, h6, h7;
        COMPRESS_TAIL1(cv0, cv1, cv2, cv3, cv4, cv5, cv6, cv7, w1_0, 4u,
                       CHUNK_END | ROOT, h0, h1, h2, h3, h4, h5, h6, h7);

        const uint id0_11 = i11 | (h0 << 16);
        const uint id0_12 = (h0 >> 16) | (h1 << 16);
        const uint id0_13 = (h1 >> 16) | (h2 << 16);
        const uint id0_14 = (h2 >> 16) | (h3 << 16);
        const uint id0_15 = (h3 >> 16) | (h4 << 16);
        const uint m0 = (h4 >> 16) | (h5 << 16);
        const uint m1 = (h5 >> 16) | (h6 << 16);
        const uint m2 = (h6 >> 16) | (h7 << 16);
        const uint m3 = h7 >> 16;

        // BlockID block 0: resume Round 0 from precomputed invariant state.
        {
            uint v0 = templates[88], v1 = templates[89], v2 = templates[90],
                 v3 = templates[91];
            uint v4 = templates[92], v5 = templates[93], v6 = templates[94],
                 v7 = templates[95];
            uint v8 = templates[96], v9 = templates[97], v10 = templates[98],
                 v11 = templates[99];
            uint v12 = templates[100], v13 = templates[101],
                 v14 = templates[102], v15 = templates[103];
            // Second half of diagonal 1 G(v1, v6, v11, v12, templates[42], id0_11)
            v1 = v1 + v6 + id0_11;
            v12 = ROTR(v12 ^ v1, 8);
            v11 = v11 + v12;
            v6 = ROTR(v6 ^ v11, 7);
            // Round 0 diagonals 2 and 3
            G(v2, v7, v8, v13, id0_12, id0_13);
            G(v3, v4, v9, v14, id0_14, id0_15);
            ROUNDS_1_TO_6(i0_0, i0_1, i0_2, i0_3, i0_4, i0_5, i0_6, i0_7, i0_8,
                          i0_9, i0_10, id0_11, id0_12, id0_13, id0_14, id0_15);
            cv0 = v0 ^ v8;
            cv1 = v1 ^ v9;
            cv2 = v2 ^ v10;
            cv3 = v3 ^ v11;
            cv4 = v4 ^ v12;
            cv5 = v5 ^ v13;
            cv6 = v6 ^ v14;
            cv7 = v7 ^ v15;
        }

        // BlockID block 1 (14 bytes: m0..m3 non-zero, m4..m15 == 0)
        // with early exit on the most significant word id[7] = v7 ^ v15.
        uint v0 = cv0, v1 = cv1, v2 = cv2, v3 = cv3;
        uint v4 = cv4, v5 = cv5, v6 = cv6, v7 = cv7;
        uint v8 = IV0, v9 = IV1, v10 = IV2, v11 = IV3;
        uint v12 = 0u, v13 = 0u, v14 = 14u, v15 = CHUNK_END | ROOT;
        // Round 0
        G(v0, v4, v8, v12, m0, m1);
        G(v1, v5, v9, v13, m2, m3);
        G0(v2, v6, v10, v14);
        G0(v3, v7, v11, v15);
        G0(v0, v5, v10, v15);
        G0(v1, v6, v11, v12);
        G0(v2, v7, v8, v13);
        G0(v3, v4, v9, v14);
        // Round 1
        GX(v0, v4, v8, v12, m2);
        GX(v1, v5, v9, v13, m3);
        GY(v2, v6, v10, v14, m0);
        G0(v3, v7, v11, v15);
        GX(v0, v5, v10, v15, m1);
        G0(v1, v6, v11, v12);
        G0(v2, v7, v8, v13);
        G0(v3, v4, v9, v14);
        // Round 2
        GX(v0, v4, v8, v12, m3);
        G0(v1, v5, v9, v13);
        GY(v2, v6, v10, v14, m2);
        G0(v3, v7, v11, v15);
        G0(v0, v5, v10, v15);
        GY(v1, v6, v11, v12, m0);
        G0(v2, v7, v8, v13);
        GY(v3, v4, v9, v14, m1);
        // Round 3
        G0(v0, v4, v8, v12);
        G0(v1, v5, v9, v13);
        GY(v2, v6, v10, v14, m3);
        G0(v3, v7, v11, v15);
        GY(v0, v5, v10, v15, m0);
        GY(v1, v6, v11, v12, m2);
        G0(v2, v7, v8, v13);
        GX(v3, v4, v9, v14, m1);
        // Round 4
        G0(v0, v4, v8, v12);
        G0(v1, v5, v9, v13);
        G0(v2, v6, v10, v14);
        G0(v3, v7, v11, v15);
        GY(v0, v5, v10, v15, m2);
        GY(v1, v6, v11, v12, m3);
        G(v2, v7, v8, v13, m0, m1);
        G0(v3, v4, v9, v14);
        // Round 5
        G0(v0, v4, v8, v12);
        G0(v1, v5, v9, v13);
        G0(v2, v6, v10, v14);
        GY(v3, v7, v11, v15, m1);
        GY(v0, v5, v10, v15, m3);
        GX(v1, v6, v11, v12, m0);
        GX(v2, v7, v8, v13, m2);
        G0(v3, v4, v9, v14);
        // Round 6 columns
        G0(v0, v4, v8, v12);
        GY(v1, v5, v9, v13, m0);
        GX(v2, v6, v10, v14, m1);
        G0(v3, v7, v11, v15);
        // Round 6 diagonal 0 (partial: enough to obtain final v15)
        v0 = v0 + v5;
        v15 = ROTR(v15 ^ v0, 16);
        v10 = v10 + v15;
        v5 = ROTR(v5 ^ v10, 12);
        v0 = v0 + v5;
        v15 = ROTR(v15 ^ v0, 8);
        // Round 6 diagonal 2 (obtains final v7)
        GX(v2, v7, v8, v13, m3);

        const uint id7 = v7 ^ v15;
        if (id7 <= target7) {
            bool ok = true;
            if (id7 == target7) {
                // Finish diagonal 0, plus diagonals 1 and 3.
                v10 = v10 + v15;
                v5 = ROTR(v5 ^ v10, 7);
                GX(v1, v6, v11, v12, m2);
                G0(v3, v4, v9, v14);
                const uint id[7] = {v0 ^ v8,  v1 ^ v9,  v2 ^ v10, v3 ^ v11,
                                    v4 ^ v12, v5 ^ v13, v6 ^ v14};
                for (int i = 6; i >= 0; --i) {
                    const uint ti = templates[64 + i];
                    if (id[i] != ti) {
                        ok = id[i] < ti;
                        break;
                    }
                }
            }
            if (ok) {
                uint slot = atomic_inc(hit_count);
                if (slot < MAX_HITS) hits[slot] = nonce;
            }
        }
    }
}
