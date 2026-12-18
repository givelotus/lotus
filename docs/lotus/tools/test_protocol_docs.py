"""Check published protocol and miner instructions."""

import re
from pathlib import Path
import unittest

DOCS = Path(__file__).resolve().parents[1]


class ProtocolDocsTest(unittest.TestCase):
    def test_protocol_constants(self):
        for name in ("serialization.md", "site/serialization.html"):
            self.assertIn("src/node/protocol_version.h", (DOCS / name).read_text())

    def test_pool_jobs_keep_their_target(self):
        guide = (DOCS / "guides/mining.md").read_text()
        self.assertNotIn("tightens after every", guide)
        self.assertIn("target issued with the job", guide)

    def test_miner_uses_http_pool(self):
        for page in (DOCS / "guides/mining.md", DOCS.parents[1] / "miner/V2-MINING.md"):
            text = page.read_text()
            self.assertIn("--pool-url", text)
            self.assertNotIn("--v2-mode solo", text)
            self.assertNotIn("Solo mode", text)

    def test_pool_protocol_limits(self):
        text = (DOCS / "mining-pool.md").read_text()
        for term in ("30,000", "75%", "time-out-of-range", "64 shares", "time and nonce"):
            with self.subTest(term=term):
                self.assertIn(term, text)
        self.assertNotIn("64-slot ring", text)
        self.assertNotIn("answers these routes with HTTP 404", text)

    def test_vm_reference_notes(self):
        import json

        entries = json.loads((DOCS / "tools/opcodes.json").read_text())["opcodes"]
        reference = DOCS.parents[1] / "tools/lotus-v2-reference/lotus_v2_reference/vm.py"
        self.assertIn(f"{len(entries)} assigned bytes", reference.read_text().splitlines()[2])
        self.assertNotIn("rule rule", (DOCS / "conformance.md").read_text())
        self.assertNotIn("modular surcharge below", (DOCS / "scripts.md").read_text())
        self.assertIn("no result bytes", (DOCS / "costs-and-fees.md").read_text())

    def test_snowstorm_admits_reader_of_frozen_spend(self):
        for name in ("transactions.md", "site/transactions.html"):
            text = (DOCS / name).read_text()
            self.assertNotIn("Snowstorm refuses a new reader of a coin that a frozen batch spends", text)
            self.assertIn("admits a new reader of a coin that a frozen batch spends", text)
        for name in ("rationale.md", "site/rationale.html"):
            text = (DOCS / name).read_text()
            self.assertNotIn("Snowstorm refuses a reader of a coin a frozen batch spends", text)
        for name in ("conformance.md", "site/conformance.html"):
            self.assertNotIn("rejection of read-only inputs", (DOCS / name).read_text())

    def test_spent_and_read_coin_metering_docs(self):
        for name in ("costs-and-fees.md", "site/costs-and-fees.html"):
            text = (DOCS / name).read_text()
            self.assertNotIn("by the static pass and by the metered execution alike", text)
            self.assertIn("informational metered execution charges the actual pushed byte length", text)
        for name in ("conformance.md", "site/conformance.html"):
            text = (DOCS / name).read_text()
            self.assertNotIn("by the static pass and in execution", text)
            self.assertIn("actual pushed byte length in metered execution", text)


class CurrentExamplesTest(unittest.TestCase):
    def test_signature_test_description_uses_current_instruction(self):
        source = DOCS.parents[1] / "tools/lotus-compiler/test/shrincs.test.mjs"
        description = source.read_text().split("import ", 1)[0]
        self.assertNotIn("CHECKSHRINCS", description)
        self.assertIn("CHECKDATASIG", description)

    def test_genesis_results_example_uses_current_vectors(self):
        source = DOCS.parents[1] / "miner/lotus-miner-lib/src/genesis.rs"
        text = source.read_text()
        vectors = text.split("pub const MAINNET_VECTORS", 1)[1].split("];", 1)[0]

        ids = re.findall(r'"([a-f0-9]{64})"', vectors)
        self.assertLess(ids[1], ids[0])
        for first, zero in re.findall(
            r"nonce 1 starts with ([a-f0-9]+), nonce 0 with ([a-f0-9]+)", text
        ):
            self.assertTrue(ids[1].startswith(first))
            self.assertTrue(ids[0].startswith(zero))
