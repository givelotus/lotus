# Specification tools

- [`opcodes.json`](opcodes.json) is the opcode byte allocation as data. The compiler and the reference VM read it; P03 gives the semantics.
- [`render_html.py`](render_html.py) renders these Markdown files into the HTML site in `../site/`: `python3 docs/lotus-v2/tools/render_html.py`.
- [`asert_sim.py`](asert_sim.py) simulates ASERT difficulty adjustment (standard library only).
- [`psbt_profile_checks.py`](psbt_profile_checks.py) builds and checks the PSBT profile's framing vectors in [`../examples/psbt-profile-vectors.json`](../examples/psbt-profile-vectors.json).
- [`check_network_identity.py`](check_network_identity.py) checks the network identity vectors and compares a pinned daemon's RPC and native Chronik. [`smoke_network_identity.sh`](smoke_network_identity.sh) exercises identity and checkpoint admission before and after a restart. See the [network identity contract](../network-identity.md).

Executable checks of the consensus rules live in the reference package, [`tools/lotus-v2-reference`](../../../tools/lotus-v2-reference/README.md), not here. Its `lotus_v2_reference.calibration` module computes the D10 issuance tables in the [calibration note](../research/plans/lotus-v2-issuance-calibration.md).
