"""Native status and the RPC expose different byte orders."""
import runpy
import unittest
from pathlib import Path

local = runpy.run_path(str(Path(__file__).with_name("check-v2-local-nodes.py")))


class ProfileDigestOrder(unittest.TestCase):
    def test_native_status_preserves_digest_bytes(self):
        raw = bytes(range(32))
        self.assertEqual(local["native_profile_digest"]({"profile_digest": raw.hex()}), raw)
        with self.assertRaises(AssertionError):
            local["native_profile_digest"]({"profile_digest": raw[:-1].hex()})
