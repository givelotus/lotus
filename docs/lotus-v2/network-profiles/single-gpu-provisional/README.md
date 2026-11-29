# Provisional single-GPU Lotus V2 inputs

Use [profile-v1.json](profile-v1.json) for private reference and implementation qualification pending a separate decision on the temporary collaborator network, formal testnet and mainnet.

The profile selects the compact target corresponding to the measured 2.13 GH/s launch case and preserves the tail curve near the 15 TH/s economic reference. It records zero genesis issuance, a 490,000 XPI starting bootstrap reward with shift 22, and a 893.728731 XPI initial tail. The exact first non-genesis gross subsidy is 490,893.728731 XPI before deductions. [Rationale and hashrate simulations](../../../../daemon/audit/launch-v2-issuance-recommendation-2026-11-29.md)

Run the reference checks from the repository root.

```sh
PYTHONPATH=tools/lotus-v2-reference uv run --offline --no-project \
  --with-requirements tools/lotus-v2-reference/requirements.txt \
  python docs/lotus-v2/network-profiles/single-gpu-provisional/check.py
```

The check derives the compact target and work, verifies the genesis ASERT anchor, initializes the zero-issuance monetary state and exercises reserve debit, parent-work lag and one-atom overclaim rejection with synthetic accounting inputs. A host C++ harness compiled from the frozen V2 monetary engine independently matched the reference gross subsidy and synthetic coinbase cap. [Reference receipt](../../../../../lotus-release-artifacts/v2/single-gpu-genesis-20261129/profile-v1-reference-receipt.json) · [Native harness checksums](../../../../../lotus-release-artifacts/v2/single-gpu-genesis-20261129/NATIVE.SHA256SUMS)

A live chain still needs a versioned identity and mined genesis. The pinned daemon uses the inherited subsidy function for regular block assembly and reward validation, even though the native V2 monetary engine supports the reference computation in isolation. The profile is a machine-readable input for that work. The temporary collaborator network may use already verified disposable issuance with explicit labeling if the monetary integration is on a separate qualification path. [Daemon integration status](../../../../daemon/audit/launch-v2-next-gates-2026-11-29.md)
