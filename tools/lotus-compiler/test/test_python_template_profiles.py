"""Check the GiftClaim template and runtime in Python against the public exact fixtures."""

from copy import deepcopy
import json
from pathlib import Path
import unittest


from lotus_v2_transaction_runtime import (
    finalize_transaction_call,
    instantiate_contract_artifact,
    prepare_transaction_call,
)


COMPILER = Path(__file__).resolve().parents[1]


def fixture(path):
    return json.loads((COMPILER / path).read_text(encoding='utf-8'))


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
        self.template = fixture('fixtures/gift-claim-template.json')
        self.vectors = fixture('fixtures/gift-claim-runtime.json')

    def test_matches_exact_bytes(self):
        for name in ('instance', 'secondInstance'):
            expected = self.vectors[name]
            artifact = instantiate_contract_artifact(self.template, expected['bindings'])
            self.assertEqual(artifact.get('commitmentProfile'), self.template.get('commitmentProfile'))
            self.assertEqual(artifact['policy']['root'], expected['policyRoot'])
            if 'methods' in expected:
                for method, reference in zip(artifact['methods'], expected['methods'], strict=True):
                    self.assertEqual({key: method[key] for key in reference}, reference)

        artifact = instantiate_contract_artifact(self.template, self.vectors['instance']['bindings'])
        for method in ('claim', 'refund'):
            intent = gift_intent(self.vectors, artifact, method)
            expected = self.vectors[method]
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

    def test_rejects_retired_profiles_and_changed_template_bytes(self):
        bindings = self.vectors['instance']['bindings']
        for profile in ('commissioned', 'unknown'):
            with self.assertRaisesRegex(ValueError, 'unsupported commitment profile'):
                instantiate_contract_artifact({**self.template, 'commitmentProfile': profile}, bindings)

        changed = deepcopy(self.template)
        changed['methods'][0]['proof'][0] = '00' * 32
        with self.assertRaisesRegex(ValueError, 'proof or root mismatch'):
            instantiate_contract_artifact(changed, bindings)
        changed = deepcopy(self.template)
        script = changed['methods'][0]['scriptHex']
        changed['methods'][0]['scriptHex'] = script[:-2] + '00'
        with self.assertRaisesRegex(ValueError, 'proof or root mismatch'):
            instantiate_contract_artifact(changed, bindings)
        changed = deepcopy(self.template)
        changed['methods'][0]['templateSlots'][0]['byteStart'] = 1
        with self.assertRaisesRegex(ValueError, 'slot does not match the committed push'):
            instantiate_contract_artifact(changed, bindings)

        artifact = instantiate_contract_artifact(self.template, bindings)
        intent = gift_intent(self.vectors, artifact, 'claim')
        with self.assertRaisesRegex(ValueError, 'unsupported commitment profile'):
            prepare_transaction_call({**intent, 'commitmentProfile': 'commissioned'})


if __name__ == '__main__':
    unittest.main()
