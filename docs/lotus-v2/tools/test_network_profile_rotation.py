"""Regression checks for keeping old identities separate during a devnet reset."""

from copy import deepcopy
from datetime import datetime, timedelta
import unittest

from check_network_identity import PROFILE_DIR, IdentityError, load_json, reference_observation, validate_identity
from generate_network_profiles import build_registry, guard_revision_history, make_vectors


class DevnetRotationTest(unittest.TestCase):
    def setUp(self):
        self.inputs = load_json(PROFILE_DIR / "inputs.json")
        self.previous, self.previous_artifacts = build_registry(self.inputs)
        self.old_name = self.previous["active_profiles"]["devnet"]

    def advance_time(self, entry):
        time = datetime.fromisoformat(entry["genesis_time"])
        entry["genesis_time"] = (time + timedelta(seconds=1)).isoformat()

    def test_append_revision_keeps_old_identity_and_rekeys_network(self):
        new = deepcopy(self.inputs["devnets"][-1])
        new["id"] += "-ci-reset"
        self.advance_time(new)
        self.inputs["devnets"].append(new)
        current, artifacts = build_registry(self.inputs)
        guard_revision_history(self.previous, current)
        active = current["active_profiles"]["devnet"]
        self.assertEqual(active, new["id"])
        self.assertEqual(artifacts["revisions"][self.old_name],
                         self.previous_artifacts["revisions"][self.old_name])
        old, profile = (current["profiles"][name] for name in (self.old_name, active))
        self.assertEqual(old["status"], "retired-devnet")
        for field in ("signing_chain_id_hex", "genesis_rpc_hex", "caip2"):
            self.assertNotEqual(old[field], profile[field])
        self.assertFalse(validate_identity(profile, reference_observation(profile)))
        self.assertTrue(any(vector["name"].startswith(f"retired network {self.old_name} ")
                            for vector in make_vectors(current)["vectors"]))
        with self.assertRaisesRegex(IdentityError, "genesis differs"):
            validate_identity(profile, reference_observation(old))

    def test_existing_name_cannot_acquire_new_genesis(self):
        self.advance_time(self.inputs["devnets"][-1])
        current, _ = build_registry(self.inputs)
        with self.assertRaisesRegex(IdentityError, "append a new revision"):
            guard_revision_history(self.previous, current)


if __name__ == "__main__":
    unittest.main()
