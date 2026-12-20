# Security Policy

## Official Domains & Downloads

Always verify you are using authentic Lotus (`XPI`) properties before downloading software or interacting with wallets:

- **Official website:** `https://lotus.net/` (`wallet.lotus.net`, `explorer.lotus.net`, `samples.lotus.net`)
- **Official source & releases:** `https://github.com/givelotus` (`givelotus/lotus`, `givelotus/lotusd`, `givelotus/ecashd`)
- **Official X / Twitter:** `https://x.com/givelotusa` (`@givelotusa`)
- **Official Telegram chat:** `https://t.me/TheLotusNetwork` (`@TheLotusNetwork`)
- **Official compiler package:** `https://www.npmjs.com/package/@givelotus/compiler`
- **Full domain notice:** `https://lotus.net/domain-notice/`

### Unaffiliated, Hostile & Separate Domains / Tokens

- **`givelotus.org` and `lotusia.network` are NOT official.** `givelotus.org` expired and is held by an unaffiliated third party, and `lotusia.network` is an unaffiliated hostile fork. Never download binaries, install wallets, or enter Recovery Codes or private keys on either domain.
- **`lotusia.org` / `LotusiaStewardship`** are community-maintained projects continuing the older Lotus Legacy (v1) chain (`lotus_` addresses), separate from both `lotusia.network` and the current Lotus (`xpi1...`) protocol maintained under `lotus.net` and `github.com/givelotus`.
- **Not an ERC-20 token:** Lotus (`XPI`) is a standalone Proof-of-Work UTXO blockchain with no Ethereum contract address, unrelated to ERC-20 tokens named `LOTUS` (such as White Lotus).

Always verify `SHA256SUMS` for any published binary release from `github.com/givelotus/lotusd/releases` or `github.com/givelotus/lotus/releases`.

## Reporting a Vulnerability

Please do **not** open public GitHub issues for undisclosed consensus, cryptographic, wallet, or infrastructure vulnerabilities.

Report security issues privately via GitHub Security Advisories on the affected repository under `https://github.com/givelotus` (e.g. `https://github.com/givelotus/lotus/security/advisories/new` or `https://github.com/givelotus/lotusd/security/advisories/new`). Include reproduction steps, affected commit/release version, and impact assessment.
