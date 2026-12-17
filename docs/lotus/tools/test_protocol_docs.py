"""Check published protocol and miner instructions."""

from pathlib import Path
import unittest

DOCS = Path(__file__).resolve().parents[1]


class ProtocolDocsTest(unittest.TestCase):
    def test_protocol_constants(self):
        for name in ("serialization.md", "site/serialization.html"):
            self.assertIn("src/node/protocol_version.h", (DOCS / name).read_text())
