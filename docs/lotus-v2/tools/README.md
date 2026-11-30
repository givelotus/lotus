# Specification tools

- [`opcodes.json`](opcodes.json) is the opcode byte allocation as data. The compiler and the reference VM read it; P03 gives the semantics.
- [`render_html.py`](render_html.py) renders these Markdown files into the HTML site in `../site/`: `python3 docs/lotus-v2/tools/render_html.py`.
- `generate_daemon_rpc_reference.mjs` generates the [daemon JSON-RPC reference](../daemon-rpc.md) from a checkout containing the exact candidate. From the repository root run:

  ```sh
  node docs/lotus-v2/tools/generate_daemon_rpc_reference.mjs /path/to/lotusd > docs/lotus-v2/daemon-rpc.md
  ```
- [`asert_sim.py`](asert_sim.py) simulates ASERT difficulty adjustment (standard library only).
- [`psbt_profile_checks.py`](psbt_profile_checks.py) builds and checks the PSBT profile's framing vectors in [`../examples/psbt-profile-vectors.json`](../examples/psbt-profile-vectors.json).

Executable checks of the consensus rules live in the reference package, [`tools/lotus-v2-reference`](../../../tools/lotus-v2-reference/README.md), not here. Its `lotus_v2_reference.calibration` module computes the D10 issuance tables in the [calibration note](../research/plans/lotus-v2-issuance-calibration.md).
