// P05 primitive cost harness for the Lotus V2 resource calibration.
// Times the lotus_v2 VM (lotusd 080ad66f2c, exported read-only) and the
// libraries it calls. Prints one TSV row per measurement:
//   name  ns_per_op(median of trials)  ns_min  reps  note
#include "vm.h"
#include "incremental_utxo.h"
#include "sparse_state.h"
#include "tagged_hash.h"
#include "vendor/blake3/blake3.h"

#include <openssl/bn.h>
#include <openssl/ec.h>
#include <openssl/ecdsa.h>
#include <openssl/evp.h>
#include <openssl/obj_mac.h>
#include <openssl/rand.h>
#include <secp256k1.h>
#include <secp256k1_extrakeys.h>
#include <secp256k1_schnorrsig.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <functional>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>

using namespace lotus::v2;
using Clock = std::chrono::steady_clock;

static volatile uint64_t g_sink = 0;
static int g_trials = 7;

static void Row(const std::string &name, double med, double mn, uint64_t reps,
                const std::string &note = "") {
    std::printf("%s\t%.1f\t%.1f\t%llu\t%s\n", name.c_str(), med, mn,
                (unsigned long long)reps, note.c_str());
    std::fflush(stdout);
}

// Calibrate reps to ~target_ms per trial, then take median/min of trials.
static void Bench(const std::string &name, const std::function<void()> &fn,
                  const std::string &note = "", double target_ms = 150) {
    fn(); // warm
    uint64_t reps = 1;
    for (;;) {
        auto t0 = Clock::now();
        for (uint64_t i = 0; i < reps; ++i) fn();
        double ms = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
        if (ms > target_ms / 4 || reps > (1ull << 30)) {
            reps = std::max<uint64_t>(1, uint64_t(reps * target_ms / std::max(ms, 1e-3)));
            break;
        }
        reps *= 4;
    }
    std::vector<double> per;
    for (int t = 0; t < g_trials; ++t) {
        auto t0 = Clock::now();
        for (uint64_t i = 0; i < reps; ++i) fn();
        per.push_back(std::chrono::duration<double, std::nano>(Clock::now() - t0).count() / reps);
    }
    std::sort(per.begin(), per.end());
    Row(name, per[per.size() / 2], per[0], reps, note);
}

static VmBytes Num(uint64_t v, size_t width = 16) {
    VmBytes b(width, 0);
    for (size_t i = 0; i < 8 && i < width; ++i) b[i] = uint8_t(v >> (8 * i));
    return b;
}
// Positive number filling `width` bytes (top byte below 0x80).
static VmBytes Big(size_t width, uint8_t fill) {
    VmBytes b(width, fill);
    b.back() = fill & 0x1f;
    if (b.back() == 0) b.back() = 1;
    return b;
}
static VmBytes PushNum(uint64_t v) {
    VmBytes s{0x10};
    auto n = Num(v);
    s.insert(s.end(), n.begin(), n.end());
    return s;
}
static VmBytes Cat(std::initializer_list<VmBytes> parts) {
    VmBytes out;
    for (auto &p : parts) out.insert(out.end(), p.begin(), p.end());
    return out;
}

static const VmProfile WIDE{8192, 64, 8192, 256, 256, 1048576, 64, 400000000};

static void Vm(const std::string &name, const VmBytes &script,
               const std::vector<VmBytes> &args, const std::string &note = "") {
    auto check = EvaluateVm(script, args, WIDE, 256, 256);
    if (check.status != VmStatus::Success) {
        Row("vm/" + name, -1, -1, 0, "FAILED: " + check.error);
        return;
    }
    Bench("vm/" + name, [&] {
        auto r = EvaluateVm(script, args, WIDE, 256, 256);
        g_sink += r.final_stack.size();
    }, note);
}

static secp256k1_context *Secp() {
    static secp256k1_context *ctx = secp256k1_context_create(SECP256K1_CONTEXT_NONE);
    return ctx;
}

struct Sigs {
    VmBytes msg = VmBytes(32, 0x42);
    VmBytes bip340_sig, bip340_key;
    VmBytes k1_sig, k1_key;
    VmBytes p256_sig, p256_key;
    VmBytes ed_sig, ed_key;
};

static void LowS(VmBytes &s, const char *order_hex) {
    BIGNUM *n = nullptr, *half = BN_new(), *v = BN_bin2bn(s.data(), 32, nullptr);
    BN_hex2bn(&n, order_hex);
    BN_rshift1(half, n);
    if (BN_cmp(v, half) > 0) BN_sub(v, n, v);
    s.assign(32, 0);
    BN_bn2binpad(v, s.data(), 32);
    BN_free(n); BN_free(half); BN_free(v);
}

static Sigs MakeSigs() {
    Sigs s;
    unsigned char seckey[32];
    for (int i = 0; i < 32; ++i) seckey[i] = uint8_t(i + 7);
    // BIP340
    secp256k1_keypair kp;
    if (!secp256k1_keypair_create(Secp(), &kp, seckey)) throw std::runtime_error("kp");
    secp256k1_xonly_pubkey xpk;
    if (!secp256k1_keypair_xonly_pub(Secp(), &xpk, nullptr, &kp)) throw std::runtime_error("x");
    s.bip340_key.resize(32);
    secp256k1_xonly_pubkey_serialize(Secp(), s.bip340_key.data(), &xpk);
    s.bip340_sig.resize(64);
    secp256k1_schnorrsig_sign32(Secp(), s.bip340_sig.data(), s.msg.data(), &kp, nullptr);
    // ECDSA secp256k1, compact r||s, low-S
    secp256k1_pubkey pk;
    secp256k1_ec_pubkey_create(Secp(), &pk, seckey);
    s.k1_key.resize(33);
    size_t len = 33;
    secp256k1_ec_pubkey_serialize(Secp(), s.k1_key.data(), &len, &pk, SECP256K1_EC_COMPRESSED);
    secp256k1_ecdsa_signature sig;
    secp256k1_ecdsa_sign(Secp(), &sig, s.msg.data(), seckey, nullptr, nullptr);
    secp256k1_ecdsa_signature_normalize(Secp(), &sig, &sig);
    s.k1_sig.resize(64);
    secp256k1_ecdsa_signature_serialize_compact(Secp(), s.k1_sig.data(), &sig);
    // P-256 via OpenSSL low-level EC (sign only; the VM verifies with EVP).
    EC_KEY *ec = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
    EC_KEY_generate_key(ec);
    s.p256_key.resize(33);
    EC_POINT_point2oct(EC_KEY_get0_group(ec), EC_KEY_get0_public_key(ec),
                       POINT_CONVERSION_COMPRESSED, s.p256_key.data(), 33, nullptr);
    ECDSA_SIG *es = ECDSA_do_sign(s.msg.data(), 32, ec);
    const BIGNUM *r, *ss;
    ECDSA_SIG_get0(es, &r, &ss);
    VmBytes rb(32), sb(32);
    BN_bn2binpad(r, rb.data(), 32);
    BN_bn2binpad(ss, sb.data(), 32);
    LowS(sb, "FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");
    s.p256_sig = Cat({rb, sb});
    ECDSA_SIG_free(es);
    EC_KEY_free(ec);
    // Ed25519 via OpenSSL (pure Ed25519 over the 32-byte message).
    EVP_PKEY *ed = nullptr;
    EVP_PKEY_CTX *pc = EVP_PKEY_CTX_new_id(EVP_PKEY_ED25519, nullptr);
    EVP_PKEY_keygen_init(pc);
    EVP_PKEY_keygen(pc, &ed);
    EVP_PKEY_CTX_free(pc);
    s.ed_key.resize(32);
    len = 32;
    EVP_PKEY_get_raw_public_key(ed, s.ed_key.data(), &len);
    EVP_MD_CTX *md = EVP_MD_CTX_new();
    EVP_DigestSignInit(md, nullptr, nullptr, nullptr, ed);
    s.ed_sig.resize(64);
    len = 64;
    EVP_DigestSign(md, s.ed_sig.data(), &len, s.msg.data(), 32);
    EVP_MD_CTX_free(md);
    EVP_PKEY_free(ed);
    return s;
}

static void Hashes() {
    for (size_t n : {0, 32, 64, 65, 67, 112, 128, 256, 1024, 8192, 65536}) {
        VmBytes buf(n, 0xab);
        uint8_t out[32];
        Bench("blake3/" + std::to_string(n), [&] {
            blake3_hasher h;
            blake3_hasher_init(&h);
            blake3_hasher_update(&h, buf.data(), buf.size());
            blake3_hasher_finalize(&h, out, 32);
            g_sink += out[0];
        });
        Bench("sha256/" + std::to_string(n), [&] {
            unsigned int l = 0;
            EVP_Digest(buf.data(), buf.size(), out, &l, EVP_sha256(), nullptr);
            g_sink += out[0];
        });
        Bench("memcpy/" + std::to_string(n), [&] {
            VmBytes copy(buf);
            g_sink += copy.size();
        }, "vector copy incl. allocation");
    }
    for (size_t n : {0, 36, 67, 130}) {
        VmBytes buf(n, 0xcd);
        Bench("tagged/" + std::to_string(n), [&] {
            auto h = TaggedHash(HashDomain::Utxo, buf);
            g_sink += h[0];
        }, "TaggedHash(UtxoNode,...)");
    }
}

static void Crypto(const Sigs &s) {
    secp256k1_xonly_pubkey xpk;
    secp256k1_xonly_pubkey_parse(Secp(), &xpk, s.bip340_key.data());
    Bench("raw/bip340_verify", [&] {
        g_sink += secp256k1_schnorrsig_verify(Secp(), s.bip340_sig.data(), s.msg.data(), 32, &xpk);
    }, "libsecp256k1, parsed key");
    Bench("raw/bip340_parse_verify", [&] {
        secp256k1_xonly_pubkey k;
        secp256k1_xonly_pubkey_parse(Secp(), &k, s.bip340_key.data());
        g_sink += secp256k1_schnorrsig_verify(Secp(), s.bip340_sig.data(), s.msg.data(), 32, &k);
    }, "libsecp256k1 incl. key parse");
    Bench("raw/ecdsa_k1_verify", [&] {
        secp256k1_pubkey pk;
        secp256k1_ecdsa_signature sig;
        secp256k1_ec_pubkey_parse(Secp(), &pk, s.k1_key.data(), 33);
        secp256k1_ecdsa_signature_parse_compact(Secp(), &sig, s.k1_sig.data());
        g_sink += secp256k1_ecdsa_verify(Secp(), &sig, s.msg.data(), &pk);
    }, "libsecp256k1 incl. parse");
    {
        EVP_PKEY *ed = EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, nullptr, s.ed_key.data(), 32);
        Bench("raw/ed25519_openssl_verify", [&] {
            EVP_MD_CTX *md = EVP_MD_CTX_new();
            EVP_DigestVerifyInit(md, nullptr, nullptr, nullptr, ed);
            g_sink += EVP_DigestVerify(md, s.ed_sig.data(), 64, s.msg.data(), 32);
            EVP_MD_CTX_free(md);
        }, "OpenSSL EVP pure Ed25519 (cofactorless, no subgroup check)");
        EVP_PKEY_free(ed);
    }
    // VM CHECKDATASIG: args sig msg key N(alg); script `bd`.
    Vm("checkdatasig_0_bip340", {0xbd}, {s.bip340_sig, s.msg, s.bip340_key, Num(0)});
    Vm("checkdatasig_1_p256", {0xbd}, {s.p256_sig, s.msg, s.p256_key, Num(1)});
    Vm("checkdatasig_2_ed25519", {0xbd}, {s.ed_sig, s.msg, s.ed_key, Num(2)});
    Vm("checkdatasig_3_ecdsa_k1", {0xbd}, {s.k1_sig, s.msg, s.k1_key, Num(3)});
    // Empty-signature path (false without NULLFAIL), for the setup overhead.
    Vm("checkdatasig_0_empty", {0xbd, 0x9c}, {VmBytes{}, s.msg, s.bip340_key, Num(0)});
}

static void VmPrimitives() {
    Vm("baseline_one", {0x4e}, {}, "script ONE: evaluate overhead");
    Vm("baseline_drop_one", {0x79, 0x4e}, {Num(5)}, "one arg, DROP ONE");
    // Hashing opcodes on maximal operands.
    for (size_t n : {32, 1024, 8192}) {
        VmBytes a(n, 0x5a);
        Vm("blake3_" + std::to_string(n), {0xba, 0x79, 0x4e}, {a});
        Vm("sha256_" + std::to_string(n), {0xb8, 0x79, 0x4e}, {a});
        Vm("hash256_" + std::to_string(n), {0xb9, 0x79, 0x4e}, {a});
        Vm("leafhash_" + std::to_string(n), {0xbe, 0x79, 0x4e}, {a});
        Vm("drop_" + std::to_string(n), {0x79, 0x4e}, {a});
        Vm("dup2drop_" + std::to_string(n), {0x7a, 0x72, 0x4e}, {a}, "DUP 2DROP: one copy");
    }
    VmBytes h32(32, 0x11), h32b(32, 0x22);
    Vm("nodehash", {0xbf, 0x79, 0x4e}, {h32, h32b});
    // Byte operations at maximal sizes.
    VmBytes half(4096, 0x33), full(8192, 0x44), full2(8192, 0x45);
    Vm("cat_4096_4096", {0x88, 0x79, 0x4e}, {half, half});
    Vm("split_8192", Cat({PushNum(4096), {0x89, 0x72, 0x4e}}), {full});
    Vm("xor_8192", {0x90, 0x79, 0x4e}, {full, full2});
    Vm("invert_8192", {0x8d, 0x79, 0x4e}, {full});
    Vm("equal_8192", {0x91, 0x79, 0x4e}, {full, full});
    Vm("lessswap_8192", {0x93, 0x72, 0x4e}, {full, full2});
    Vm("rawleftbitshift_8192", {0x94, 0x79, 0x4e}, {full, Num(13)});
    Vm("num2bin_8192", Cat({{0x8a, 0x79, 0x4e}}), {Num(7), Num(8192)});
    // Numeric operations: 16-byte and worst 1024-byte operands.
    for (size_t w : {16, 128, 1024}) {
        auto a = w == 16 ? Num(0x0123456789abcdefull) : Big(w, 0x55);
        auto b = w == 16 ? Num(0x00fedcba98765432ull) : Big(w, 0x33);
        auto ws = std::to_string(w);
        Vm("add_" + ws, {0x9e, 0x79, 0x4e}, {a, b});
        Vm("mul_" + ws, {0xa0, 0x79, 0x4e}, {a, b});
        Vm("div_" + ws + "_by_" + ws, {0xa1, 0x79, 0x4e}, {a, b});
        Vm("div_" + ws + "_by_16", {0xa1, 0x79, 0x4e}, {a, Num(0x00fedcba98765432ull)});
        Vm("mod_" + ws + "_by_16", {0xa2, 0x79, 0x4e}, {a, Num(0x00fedcba98765432ull)});
        Vm("log_" + ws, {0xb3, 0x79, 0x4e}, {a});
        Vm("sqrt_" + ws, {0xb4, 0x79, 0x4e}, {a});
        Vm("mul128wide_" + ws, {0xb2, 0x72, 0x4e}, {a, b});
        Vm("addcarry_" + ws, {0xb0, 0x72, 0x4e}, {a, b, Num(1)});
        Vm("bin2num_" + ws, {0x8b, 0x79, 0x4e}, {a});
        Vm("lessthan_" + ws, {0xa9, 0x79, 0x4e}, {a, b});
    }
    // Merkle-root opcodes: 64 siblings, each hash family.
    VmBytes proof(32 * 64, 0x77);
    for (int alg = 0; alg < 4; ++alg) {
        Vm("merkleroot_sorted_64_alg" + std::to_string(alg), {0xc0, 0x79, 0x4e},
           {h32, proof, Num(alg)});
    }
    // Loop control: 256 x 256 iterations of a one-instruction body.
    VmBytes nested = Cat({PushNum(256), {0x69}, PushNum(256), {0x69, 0x79, 0x6a, 0x79, 0x6a, 0x4e}});
    Vm("loop_256x256_drop", nested, {}, "65,536 inner iterations (ENUMERATE index + DROP)");
    VmBytes nested_dup = Cat({PushNum(256), {0x69}, PushNum(256), {0x69, 0x7a, 0x72, 0x6a, 0x79, 0x6a, 0x4e}});
    Vm("loop_256x256_dup_2drop", nested_dup, {}, "65,536 inner iterations of DUP 2DROP");
    VmBytes nested_add = Cat({PushNum(256), {0x69}, PushNum(256), {0x69, 0x7a, 0x9e, 0x79, 0x6a, 0x79, 0x6a, 0x4e}});
    Vm("loop_256x256_dup_add_drop", nested_add, {}, "65,536 inner iterations of DUP ADD DROP");
    // 256 BLAKE3 of 8192 bytes inside a loop (the worst hashing invocation shape).
    VmBytes loop_hash = Cat({PushNum(256), {0x69, 0x79, 0x7a, 0xba, 0x79, 0x6a, 0x79, 0x4e}});
    Vm("loop_256_blake3_8192", loop_hash, {full}, "256 x BLAKE3(8192) on a DUP");
}

static void Checksig_loop(const Sigs &s) {
    // 64 CHECKDATASIG (BIP340) in one loop. Args sig msg key; body:
    // DROP(index) 3DUP N(0) CHECKDATASIG VERIFY.
    VmBytes loop = Cat({PushNum(64), {0x69, 0x79, 0x74, 0x00, 0xbd, 0x65, 0x6a, 0x72, 0x79, 0x4e}});
    Vm("loop_64_checkdatasig_bip340", loop, {s.bip340_sig, s.msg, s.bip340_key},
       "64 verifications in one invocation");
}

static void Batch(const Sigs &) {
    // Distinct keys/messages so the batch is realistic.
    for (size_t n : {64, 1024, 8192}) {
        BatchSigCollector col;
        col.Reserve(n);
        for (size_t i = 0; i < n; ++i) {
            unsigned char sk[32] = {0};
            sk[0] = 1; sk[1] = uint8_t(i); sk[2] = uint8_t(i >> 8); sk[3] = 9;
            secp256k1_keypair kp;
            if (!secp256k1_keypair_create(Secp(), &kp, sk)) throw std::runtime_error("kp");
            secp256k1_xonly_pubkey xpk;
            if (!secp256k1_keypair_xonly_pub(Secp(), &xpk, nullptr, &kp)) throw std::runtime_error("x");
            uint8_t key[32], sig[64];
            secp256k1_xonly_pubkey_serialize(Secp(), key, &xpk);
            Hash msg{};
            msg[0] = uint8_t(i); msg[1] = uint8_t(i >> 8); msg[5] = 3;
            if (!secp256k1_schnorrsig_sign32(Secp(), sig, msg.data(), &kp, nullptr)) throw std::runtime_error("s");
            if (!col.Add(key, sig, msg)) throw std::runtime_error("add");
        }
        if (!col.VerifyAll(1)) throw std::runtime_error("batch invalid");
        std::vector<double> per;
        for (int t = 0; t < g_trials; ++t) {
            auto t0 = Clock::now();
            int reps = int(std::max<size_t>(1, 16384 / n));
            for (int r = 0; r < reps; ++r) g_sink += col.VerifyAll(1);
            per.push_back(std::chrono::duration<double, std::nano>(Clock::now() - t0).count() / (reps * n));
        }
        std::sort(per.begin(), per.end());
        Row("raw/bip340_batch_per_sig_" + std::to_string(n), per[per.size() / 2], per[0], n,
            "BatchSigCollector::VerifyAll(1), one thread");
    }
}

static Coin MakeCoin(uint64_t i) {
    Coin c;
    Hash id{};
    for (int b = 0; b < 8; ++b) id[b] = uint8_t(i >> (8 * b));
    id[31] = uint8_t(i * 2654435761u);
    c.outpoint = Outpoint{TaggedHash(HashDomain::Utxo, id), uint32_t(i & 3)};
    c.output.flags = 0;
    c.output.value = 1000000 + i;
    c.output.branches = {id};
    c.output.paths = {{0}};
    c.creation_height = 10;
    return c;
}

static void State(size_t base) {
    IncrementalUtxoSet set;
    auto t0 = Clock::now();
    for (size_t i = 0; i < base; ++i) set.Insert(MakeCoin(i));
    auto root0 = set.Root();
    double build = std::chrono::duration<double, std::nano>(Clock::now() - t0).count() / base;
    Row("state/build_per_coin_" + std::to_string(base), build, build, base, "insert all then one Root()");
    g_sink += root0[0];
    // Steady block: insert k new coins, erase k old ones, recompute root.
    const size_t k = 20000;
    uint64_t next = base;
    std::vector<double> per;
    for (int t = 0; t < g_trials; ++t) {
        auto s0 = Clock::now();
        for (size_t i = 0; i < k; ++i) {
            set.Insert(MakeCoin(next));
            set.Erase(MakeCoin(next - base).outpoint);
            ++next;
        }
        auto r = set.Root();
        g_sink += r[0];
        per.push_back(std::chrono::duration<double, std::nano>(Clock::now() - s0).count() / (2 * k));
    }
    std::sort(per.begin(), per.end());
    Row("state/update_per_key_" + std::to_string(base), per[per.size() / 2], per[0], 2 * k,
        "one insert or erase incl. its share of Root(); includes MakeCoin's TaggedHash");
    Bench("state/makecoin_overhead", [&] { auto c = MakeCoin(next++); g_sink += c.outpoint.tx_id[0]; });
}

int main(int argc, char **argv) {
    std::string only = argc > 1 ? argv[1] : "all";
    std::printf("# name\tns_median\tns_min\treps\tnote\n");
    if (only == "all" || only == "hash") Hashes();
    Sigs s = MakeSigs();
    if (only == "all" || only == "crypto") { Crypto(s); Checksig_loop(s); Batch(s); }
    if (only == "all" || only == "vm") VmPrimitives();
    if (only == "all" || only == "state") {
        State(1 << 20);
        State(1 << 22);
    }
    std::printf("# sink %llu\n", (unsigned long long)g_sink);
}
