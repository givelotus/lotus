// Harness-only shim for lotusd's random.h: GetStrongRandBytes via arc4random.
#pragma once
#include <cstdlib>
template <typename T> inline void GetStrongRandBytes(T &bytes) {
    arc4random_buf(bytes.data(), bytes.size());
}
