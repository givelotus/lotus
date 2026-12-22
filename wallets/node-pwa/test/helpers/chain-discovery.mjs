export function chainDiscovery({ native = false, reset = false, nativeMessageSigning = false, network = 'regtest', genesis = 'ab'.repeat(32), cashaddr = true } = {}) {
  const kind = native ? 'lotus-v2' : 'ecash';
  const chainKind = native && reset ? 'lotus' : kind;
  const algorithm = native ? `${chainKind}-blockid` : 'sha256d';
  const chainid = native ? '00'.repeat(32) : undefined;
  return { version: 1,
    chain: { family: 'bitcoin', kind: chainKind, network, identifier: `${chainKind}-${network}:${genesis}`, genesis, ...(native ? { chainid } : {}) },
    currency: { ticker: native ? 'XPI' : 'XEC', atomsperunit: native ? '1000000' : '100', rpcdecimals: native ? 6 : 2, displaydecimals: 2 },
    address: { format: cashaddr ? 'cashaddr' : 'base58check', hrp: network === 'regtest' ? 'ecregtest' : 'ecash', types: [0, 1], acceptedformats: ['cashaddr', 'base58check', ...(native ? ['xpiaddr'] : [])], ...(native ? { nativehrp: ({ main: 'xpi', test: 'txpi', regtest: 'rxpi' })[network] } : {}), base58prefixes: { pubkeyhash: '6f', scripthash: 'c4' } },
    mining: { testgeneration: network === 'regtest', pow: { version: 1, algorithm, headerbytes: native ? 134 : 80, nonceoffset: native ? 42 : 76, noncebytes: native ? 8 : 4, noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big', ...(native ? { chainid } : {}), template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock' } },
    features: {
      legacytransactions: true, nativetransactions: native,
      message_signing: nativeMessageSigning ? 'lotus-chain-bound-compact-ecdsa-v1' : 'legacy-p2pkh',
      ...(nativeMessageSigning ? {
        native_keyhash_message_signing: true,
        message_address: {
          format: 'xpiaddr', hrp: ({ main: 'xpi', test: 'txpi', regtest: 'rxpi' })[network],
          types: [1], keyhash: 'blake3-xonly32',
        },
      } : {}),
    }, node: { client: native ? 'Lotus' : 'Bitcoin ABC', version: 340100 },
  };
}
