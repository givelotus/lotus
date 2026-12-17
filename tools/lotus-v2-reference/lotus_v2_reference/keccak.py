"""Keccak-256 as Ethereum uses it, written from the Keccak reference.

Keccak-f[1600] with rate 1,088 bits and capacity 512, padding pad10*1 with
the original Keccak domain byte 0x01 (SHA3-256 uses 0x06). The round
constants and rotation offsets are derived here from their definitions
(the LFSR rc(t) and the (x, y) -> (y, 2x + 3y) walk) rather than copied, so
this module shares nothing with the node's C++ tables.
"""

RATE_BYTES = 136
_MASK = (1 << 64) - 1


def _rc_bit(t: int) -> int:
    if t % 255 == 0:
        return 1
    r = 0x01
    for _ in range(t % 255):
        r <<= 1
        if r & 0x100:
            r ^= 0x171
    return r & 1


def _round_constants() -> list[int]:
    constants = []
    for round_index in range(24):
        value = 0
        for j in range(7):
            if _rc_bit(j + 7 * round_index):
                value |= 1 << ((1 << j) - 1)
        constants.append(value)
    return constants


def _rotation_offsets() -> list[list[int]]:
    offsets = [[0] * 5 for _ in range(5)]
    x, y = 1, 0
    for t in range(24):
        offsets[x][y] = ((t + 1) * (t + 2) // 2) % 64
        x, y = y, (2 * x + 3 * y) % 5
    return offsets


_RC = _round_constants()
_ROT = _rotation_offsets()


def _rotl(value: int, shift: int) -> int:
    shift %= 64
    return ((value << shift) | (value >> (64 - shift))) & _MASK if shift else value


def keccak_f(lanes: list[list[int]]) -> None:
    """Permute lanes[x][y] (64-bit words) in place."""
    for rc in _RC:
        c = [lanes[x][0] ^ lanes[x][1] ^ lanes[x][2] ^ lanes[x][3] ^ lanes[x][4]
             for x in range(5)]
        d = [c[(x - 1) % 5] ^ _rotl(c[(x + 1) % 5], 1) for x in range(5)]
        for x in range(5):
            for y in range(5):
                lanes[x][y] ^= d[x]
        b = [[0] * 5 for _ in range(5)]
        for x in range(5):
            for y in range(5):
                b[y][(2 * x + 3 * y) % 5] = _rotl(lanes[x][y], _ROT[x][y])
        for x in range(5):
            for y in range(5):
                lanes[x][y] = b[x][y] ^ ((~b[(x + 1) % 5][y]) & b[(x + 2) % 5][y])
        lanes[0][0] ^= rc


def _sponge(data: bytes, domain_byte: int) -> bytes:
    padded = bytearray(data)
    padded.append(domain_byte)
    while len(padded) % RATE_BYTES:
        padded.append(0)
    padded[-1] |= 0x80
    lanes = [[0] * 5 for _ in range(5)]
    for offset in range(0, len(padded), RATE_BYTES):
        block = padded[offset:offset + RATE_BYTES]
        for i in range(RATE_BYTES // 8):
            x, y = i % 5, i // 5
            lanes[x][y] ^= int.from_bytes(block[8 * i:8 * i + 8], "little")
        keccak_f(lanes)
    return b"".join(lanes[i % 5][i // 5].to_bytes(8, "little") for i in range(4))


def keccak256(data: bytes) -> bytes:
    return _sponge(data, 0x01)


def sha3_256(data: bytes) -> bytes:
    """FIPS 202 SHA3-256 (domain padding 0x06..0x80)."""
    return _sponge(data, 0x06)
