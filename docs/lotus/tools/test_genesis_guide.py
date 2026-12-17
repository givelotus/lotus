"""Exercise the published nonce selection example with display-order IDs."""

from pathlib import Path
import re
import subprocess
import sys
import unittest

DOCS = Path(__file__).resolve().parents[1]


class GenesisGuideTest(unittest.TestCase):
    def test_lowest_display_id_wins(self):
        guide = (DOCS / "guides/genesis-grind.md").read_text()
        snippet = guide.split("### Pick the winner")[1]
        script = re.search(r"python3 -c '(.*?)' genesis-slot", snippet, re.S)[1]
        low = "00" + "ab" * 30 + "ff"
        high = "ff" + "ab" * 30 + "00"
        result = subprocess.run(
            [sys.executable, "-c", script, "/dev/stdin"],
            input=f"# next 8 remaining 0\n6 {high}\n7 {low}\n",
            text=True, capture_output=True, check=True,
        )
        self.assertEqual(result.stdout.strip(), f"7 {low}")

    def test_work_and_resume_conventions(self):
        text = (DOCS / "guides/genesis-grind.md").read_text()
        for phrase in ("raw body hash", "raw work hash", "display-order block ID"):
            self.assertIn(phrase, text)

    def test_consensus_display_rule(self):
        page = (DOCS / "site/consensus.html").read_text()
        section = page.split("C04 — Primitive proposal.")[1].split("</p>")[0]
        self.assertIn('href="serialization.html"', section)
        self.assertNotIn("with no byte reversal", section)

    def test_mainnet_genesis_exception(self):
        for page in ("transactions", "state", "network-parameters"):
            with self.subTest(page=page):
                text = (DOCS / (page + ".md")).read_text()
                self.assertIn("Returned to sender", text)
                self.assertIn("version 1", text)
                self.assertNotIn("Its coinbase has zero total native value", text)
