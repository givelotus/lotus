"""Regression checks for keeping old identities separate during a devnet reset."""

from copy import deepcopy
from datetime import datetime, timedelta
import unittest

from check_network_identity import PROFILE_DIR, IdentityError, load_json, reference_observation, validate_identity
from development_genesis import H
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


class PublicTestnetRotationTest(unittest.TestCase):
    def setUp(self):
        self.inputs = load_json(PROFILE_DIR / "inputs.json")
        self.proposal = load_json(PROFILE_DIR / "release-testnet-review/profiles-v1.json")["profiles"][
            "lotus-v2-public-testnet-1"
        ]

    def fixture(self, revision, byte):
        genesis = byte * 32
        return {
            **self.proposal,
            "id": f"lotus-v2-public-testnet-{revision}",
            "status": "qualified-daemon",
            "owner_approved": True,
            "release_eligible": True,
            "source_commit": "ca" * 20,
            "source_tree": "fe" * 20,
            "genesis_chronik_hex": genesis,
            "signing_chain_id_hex": byte * 31 + "31",
            "block_1_rpc_hex": byte * 31 + "41",
            "daemon_sha256": byte * 31 + "59",
            "chronik_index_profile_id": H("Lotus/v2/header/body", bytes.fromhex(genesis)).hex(),
        }

    def test_pending_proposal_or_malformed_promotion_cannot_enter_canonical_registry(self):
        valid = self.fixture(1, "aa")
        for entry, message in (
            ({**self.proposal, "id": valid["id"]}, "owner-approved"),
            ({**valid, "owner_approved": False}, "owner-approved"),
            ({**valid, "release_eligible": False}, "owner-approved"),
            ({**valid, "extension_signing_enabled": True}, "disabled extension signing"),
            ({**valid, "block_1_rpc_hex": None}, "block_1_rpc_hex"),
            ({**valid, "daemon_sha256": None}, "daemon_sha256"),
            ({**valid, "chronik_index_profile_id": "ff" * 32}, "does not bind the genesis"),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(IdentityError, message):
                build_registry({**self.inputs, "testnets": [entry]})

    def test_rotation_requires_a_new_identity_and_preserves_the_old_checkpoint(self):
        first, second = self.fixture(1, "aa"), self.fixture(2, "bb")
        first_id, second_id = first["id"], second["id"]
        previous, _ = build_registry({**self.inputs, "testnets": [first]})
        self.assertEqual(previous["active_profiles"]["testnet"], first_id)
        with self.assertRaisesRegex(IdentityError, "duplicate caip2"):
            build_registry({**self.inputs, "testnets": [first, {**first, "id": second_id}]})
        current, _ = build_registry({**self.inputs, "testnets": [first, second]})
        guard_revision_history(previous, current)
        self.assertEqual(current["active_profiles"]["testnet"], second_id)
        old, active = (current["profiles"][name] for name in (first_id, second_id))
        self.assertEqual(old["status"], "retired-testnet")
        self.assertFalse(old["release_eligible"])
        self.assertEqual(old["block_1_rpc_hex"], first["block_1_rpc_hex"])
        self.assertTrue(active["release_eligible"])
        self.assertEqual(active["daemon_sha256"], second["daemon_sha256"])
        self.assertTrue(any(vector["name"].startswith(f"retired network {first_id} ")
                            for vector in make_vectors(current)["vectors"]))
        with self.assertRaisesRegex(IdentityError, "genesis differs"):
            validate_identity(active, reference_observation(old))
        self.assertFalse(validate_identity(active, reference_observation(active)))
        substituted, _ = build_registry({**self.inputs, "testnets": [{**first, "block_1_rpc_hex": "ab" * 32}]})
        with self.assertRaisesRegex(IdentityError, "append a new revision"):
            guard_revision_history(previous, substituted)


if __name__ == "__main__":
    unittest.main()
