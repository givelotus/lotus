"""Check both GiftClaim commitment domains with the public exact fixtures."""

from copy import deepcopy
import json
from pathlib import Path
import unittest

from blake3 import blake3

from lotus_v2_transaction_runtime import (
    finalize_transaction_call,
    instantiate_contract_artifact,
    prepare_transaction_call,
)


COMPILER = Path(__file__).resolve().parents[1]


def fixture(path):
    return json.loads((COMPILER / path).read_text(encoding='utf-8'))


def reset_template(commissioned, expected_root):
    """Rebuild the two original template leaves from the fixture's unchanged scripts."""
    template = deepcopy(commissioned)
    claim, refund = template['methods']
    scripts = [bytes.fromhex(method['scriptHex']) for method in (claim, refund)]
    # Both fixture scripts use a one-byte CompactSize length.
    assert all(len(script) < 253 for script in scripts)
    leaves = [blake3(b'Lotus/branch\0' + bytes([0, len(script)]) + script).digest() for script in scripts]
    pair = sorted(leaves, key=lambda leaf: leaf[::-1])
    root = blake3(b'Lotus/branch\0\x01' + b''.join(pair)).hexdigest()
    assert root == expected_root
    template['commitmentProfile'] = 'reset'
    template['policy'].update(root=root, branches=[root])
    for method, leaf, sibling in zip((claim, refund), leaves, reversed(leaves)):
        method.update(leaf=leaf.hex(), proof=[sibling.hex()], root=root)
    return template


def gift_intent(vectors, artifact, method):
    case = vectors[method]
    intent = {
        'profile': vectors['profile'],
        'chainId': vectors['chainId'],
        'fee': {'parameters': {name: int(value) for name, value in vectors['feeParameters'].items()}},
        'inputs': [{
            'kind': 'spend',
            'prevTxid': case['prevTxid'],
            'prevIndex': case['prevIndex'],
            'sequence': case['sequence'],
            'pathIndex': 0,
            'coin': {'flags': 0, 'value': int(case['giftValueAtoms']),
                     'branches': [artifact['policy']['root']], 'paths': [[0]]},
            'witnesses': [{'artifact': artifact, 'methodName': method, 'args': {'signature': 'FULL'}}],
        }],
        'outputs': [],
        'change': {'output': {'flags': 0, 'branches': [case['recipientBranchRoot']], 'paths': [[0]]}},
    }
    if case['lock'] != '0':
        intent['lock'] = int(case['lock'])
    return intent


class GiftClaimTemplateProfiles(unittest.TestCase):
    def setUp(self):
        self.commissioned = fixture('fixtures/gift-claim-template.json')
        self.commissioned_vectors = fixture('fixtures/gift-claim-runtime.json')
        self.reset_vectors = fixture('test/fixtures/reset-gift-claim.json')
        self.reset = reset_template(self.commissioned, self.reset_vectors['templateRoot'])

    def test_both_profiles_match_exact_bytes_in_one_process(self):
        for template, vectors, context_profile in (
            (self.commissioned, self.commissioned_vectors, None),
            (self.reset, self.reset_vectors, 'reset'),
            (self.commissioned, self.commissioned_vectors, 'commissioned'),
        ):
            with self.subTest(context_profile=context_profile):
                for name in ('instance', 'secondInstance'):
                    expected = vectors[name]
                    artifact = instantiate_contract_artifact(template, expected['bindings'])
                    self.assertEqual(artifact.get('commitmentProfile'), template.get('commitmentProfile'))
                    self.assertEqual(artifact['policy']['root'], expected['policyRoot'])
                    if 'methods' in expected:
                        for method, reference in zip(artifact['methods'], expected['methods'], strict=True):
                            self.assertEqual({key: method[key] for key in reference}, reference)

                artifact = instantiate_contract_artifact(template, vectors['instance']['bindings'])
                for method in ('claim', 'refund'):
                    intent = gift_intent(vectors, artifact, method)
                    if context_profile is not None:
                        intent['commitmentProfile'] = context_profile
                    expected = vectors[method]
                    plan = prepare_transaction_call(intent)
                    self.assertEqual(plan.projected_full_bytes, expected['projectedFullBytes'])
                    self.assertEqual(plan.unsigned_wire.hex(), expected['unsignedWireHex'])
                    self.assertEqual(str(plan.fee_atoms), expected['feeAtoms'])
                    self.assertEqual(str(plan.minimum_fee_atoms), expected['minimumFeeAtoms'])
                    self.assertEqual(str(plan.required_fee_atoms), expected['requiredFeeAtoms'])
                    self.assertEqual(str(plan.fee_requirement['requiredFeeAtoms']), expected['requiredFeeAtoms'])
                    self.assertEqual(str(plan.intent['outputs'][0]['value']), expected['outputValueAtoms'])
                    self.assertEqual(plan.requests[0]['digest'], expected['request']['digest'])
                    signature = bytes.fromhex(expected['signatureHex'])
                    final = finalize_transaction_call(plan, {plan.requests[0]['key']: signature})
                    self.assertEqual(final['wire'].hex(), expected['wireHex'])
                    self.assertEqual(final['txid'], expected['txid'])
                    self.assertEqual(final['txhash'], expected['txhash'])

    def test_rejects_wrong_domains_and_changed_template_bytes(self):
        bindings = self.reset_vectors['instance']['bindings']
        missing = deepcopy(self.reset)
        del missing['commitmentProfile']
        with self.assertRaisesRegex(ValueError, 'proof or root mismatch'):
            instantiate_contract_artifact(missing, bindings)
        with self.assertRaisesRegex(ValueError, 'proof or root mismatch'):
            instantiate_contract_artifact({**self.commissioned, 'commitmentProfile': 'reset'}, bindings)
        with self.assertRaisesRegex(ValueError, 'unsupported commitment profile'):
            instantiate_contract_artifact({**self.reset, 'commitmentProfile': 'unknown'}, bindings)
        with self.assertRaisesRegex(ValueError, 'single-file artifact'):
            instantiate_contract_artifact({**self.reset, 'links': [{'name': 'other'}]}, bindings)

        changed = deepcopy(self.reset)
        changed['methods'][0]['proof'][0] = '00' * 32
        with self.assertRaisesRegex(ValueError, 'proof or root mismatch'):
            instantiate_contract_artifact(changed, bindings)
        changed = deepcopy(self.reset)
        script = changed['methods'][0]['scriptHex']
        changed['methods'][0]['scriptHex'] = script[:-2] + '00'
        with self.assertRaisesRegex(ValueError, 'proof or root mismatch'):
            instantiate_contract_artifact(changed, bindings)
        changed = deepcopy(self.reset)
        changed['methods'][0]['templateSlots'][0]['byteStart'] = 1
        with self.assertRaisesRegex(ValueError, 'slot does not match the committed push'):
            instantiate_contract_artifact(changed, bindings)

        artifact = instantiate_contract_artifact(self.reset, bindings)
        intent = gift_intent(self.reset_vectors, artifact, 'claim')
        for context in (intent, {**intent, 'commitmentProfile': 'commissioned'}):
            with self.assertRaisesRegex(ValueError, 'commitment profile does not match'):
                prepare_transaction_call(context)


if __name__ == '__main__':
    unittest.main()
