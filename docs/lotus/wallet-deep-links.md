# Wallet payment links (`lotus:` URI)

A payment link asks a wallet to pay one address, optionally an exact amount. This page specifies the `lotus:` and `xpi:` URI grammar that Lotus wallets and SDKs parse, the chain identifiers a link may name, and how a wallet registers the scheme. It is an application format, not a consensus rule.

## Grammar

```text
lotus:<address>[?amount=<decimal XPI>&label=<text>&message=<text>]
xpi:<address>[?amount=<decimal XPI>&label=<text>&message=<text>]
XPI:<UPPERCASE-ADDRESS>
```

This is the BIP 21 form of [addresses](addresses.md#uri-and-qr). The address is a typed Lotus address (`xpi1…`, `txpi1…`, `rxpi1…`) or a payment code.

## Parsing rules

- The scheme is `lotus`, `xpi`, `web+lotus` or `web+xpi`, matched case-insensitively.
- A `//` authority after the scheme is rejected (`lotus://<address>` is not a payment link).
- The whole URI is at most 2,048 UTF-8 bytes.
- Spaces, control characters, `0x7f` and a `#` fragment are rejected.
- An empty query string, an empty parameter and a parameter without `=` are rejected.
- A parameter name matches `[A-Za-z][A-Za-z0-9-]*`.
- A parameter name that repeats, compared case-insensitively, is rejected.
- A parameter whose name begins with `req-` is rejected.
- `amount`, `label` and `message` must be written in lowercase.
- Other values are percent-decoded; invalid percent-encoding is rejected.

## Amount

| Rule | Value |
| --- | --- |
| Unit | decimal XPI; 1 XPI = 1,000,000 atoms |
| Decimal places | at most 6 |
| Smallest amount | 0.000001 XPI (1 atom); zero is rejected |
| Largest amount | `MAX_MONEY` = 2^62 atoms (4611686018427.387904 XPI) |

A wallet shows the amount in XPI and in exact atoms before it pays.

## Chain identifiers

The address prefix selects the network. Applications that need a chain identifier use [CAIP-2](https://chainagnostic.org/CAIPs/caip-2), defined in [browser connect](browser-connect.md#caip-2-chain-identification): `bip122:` and the first 32 hex characters of the genesis block id as the node prints it (`getblockhash 0`, following the network profile's `rpc_genesis_byte_order`).

| Network | CAIP-2 | Address prefix | Chain id (32 bytes) |
| --- | --- | --- | --- |
| Mainnet | set at launch, from the mainnet genesis block id (`reverse-native`) | `xpi` | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` |
| Testnet | `bip122:5041555a85275ac0428b7aa9c65b65f7` (`preview.7`, `native`; switches to `bip122:00000003bcd153666757a5cfe795200b` when live testnet upgrades to `reverse-native`) | `txpi` | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` |
| Regtest | `bip122:40c4d549e3c74ebfafa991bdee3f79ef` | `rxpi` | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` |

The mainnet CAIP-2 value exists once the mainnet genesis block is mined. Standalone hashes in text forms (RPC, REST, Chronik URLs/JSON, WebSocket strings, logs, and `decodepsbt`) are byte-reversed, while binary forms (Chronik binary Protobuf, wire, disk, raw transaction/block/script/PSBT hex, keys, signatures, and addresses) stay raw; `preview.7` used digest order and live testnet switches via `rpc_genesis_byte_order` when upgraded.

## QR codes

- With no parameters, an encoder emits `XPI:` and the uppercase address, which fits QR alphanumeric mode.
- With parameters, an encoder emits the lowercase URI.

## Scheme registration

| Platform | Registration |
| --- | --- |
| Android | an intent filter with `<data android:scheme="lotus"/>`; with several Lotus wallets installed, Android shows a chooser |
| iOS | `CFBundleURLSchemes` lists `lotus`; iOS shows no chooser when several apps register it |
| macOS, Windows, Linux | the operating system's protocol handler for `lotus:` |

A wallet never hardcodes another wallet's package name or scheme.

## Implementations

- TypeScript: `decodeLotusPaymentUri`, `parseLotusPaymentUri`, `sdk/typescript/nakamoto/src/lotus/payment-uri.ts`.
- Dart: `parseV2PaymentUri`, `sdk/dart`.
- Vase: `wallets/vase/vase-client/lib/utils/payment.dart`; `AndroidManifest.xml` and `Info.plist` register `lotus`.

## References

1. [Addresses](addresses.md) — typed address encoding and the URI form.
2. [Browser connect](browser-connect.md) — CAIP-2 chain table.
3. BIP 21 — Nils Schneider, Matt Corallo, *"URI Scheme"*, January 2012.
4. CAIP-2 — *"Blockchain ID Specification"*, `https://chainagnostic.org/CAIPs/caip-2`.
