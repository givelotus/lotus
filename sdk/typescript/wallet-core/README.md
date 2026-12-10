# `@givelotus/wallet-core`

Thin discriminated-union `ChainWalletAdapter` contract separating chain `family`
(`'bitcoin' | 'evm' | 'solana' | 'cardano' | (string & {})`) from protocol `kind`
(`'lotus-v2' | 'bitcoin-utxo' | 'cardano-eutxo' | 'evm' | 'solana' | (string & {})`).

Zero runtime dependencies; ships dual ESM (`dist/`) + CJS (`dist/cjs/`).
