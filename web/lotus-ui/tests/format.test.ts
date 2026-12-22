import { describe, expect, it } from "vitest";
import {
  ATOMS_PER_XPI,
  atomsToXpiString,
  buildLotusUri,
  formatXpi,
  truncateAddress,
} from "../src/utils/format";

describe("Lotus formatting utilities", () => {
  it("converts atoms to XPI without leaking raw atoms", () => {
    expect(ATOMS_PER_XPI).toBe(1_000_000n);
    expect(atomsToXpiString(1_000_000n)).toBe("1");
    expect(atomsToXpiString(1_500_000n)).toBe("1.5");
    expect(atomsToXpiString(123_456)).toBe("0.123456");
    expect(atomsToXpiString("-2500000")).toBe("-2.5");
  });

  it("formats XPI amounts with unit, grouping, and sign", () => {
    expect(formatXpi({ atoms: 12_345_678_900n })).toBe("12,345.6789 XPI");
    expect(formatXpi({ atoms: 500_000n, showSign: true })).toBe("+0.5 XPI");
    expect(formatXpi({ xpi: 42, minDecimals: 2, maxDecimals: 2 })).toBe("42.00 XPI");
    expect(formatXpi({ atoms: 1_000_000n, showUnit: false })).toBe("1");
  });

  it("truncates xpi1 addresses while preserving prefix and checksum tail", () => {
    const addr = "xpi1q8z7x6c5v4b3n2m1k9j8h7g6f5d4s3a2p0o9i8u";
    const truncated = truncateAddress(addr, 10, 6);
    expect(truncated).toBe("xpi1q8z7x6…0o9i8u");
    expect(truncateAddress("xpi1short", 10, 6)).toBe("xpi1short");
  });

  it("builds valid lotus: deep-link URIs", () => {
    const addr = "xpi1q8z7x6c5v4b3n2m1k9j8h7g6f5d4s3a2p0o9i8u";
    expect(buildLotusUri(addr)).toBe(`lotus:${addr}`);
    expect(buildLotusUri(`lotus:${addr}`, 25.5)).toBe(`lotus:${addr}?amount=25.5`);
  });
});
