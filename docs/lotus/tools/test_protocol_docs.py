"""Check published protocol and miner instructions."""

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
