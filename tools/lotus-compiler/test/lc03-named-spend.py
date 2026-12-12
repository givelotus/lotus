"""Run the named-spend parity cases from the shared compiler test harness."""

import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'python'))
from lotus_v2_policy_lc03 import (
    build_policy,
    canonical_policy_json,
    prepare_policy_spend,
    select_policy_witnesses,
    spend_policy_branch,
)
from lotus_v2_transaction_runtime import finalize_transaction_call


def check(case):
    policy, witnesses, context = (case[key] for key in ('policy', 'witnesses', 'context'))
    try:
        if 'spec' in case:
            spec = case['spec']
            artifacts = {witness['branchName']: witness['artifact'] for witness in witnesses}
            branches = [
                spend_policy_branch(branch['name'], branch['index'], artifacts[branch['name']])
                if branch['kind'] == 'spend' else branch
                for branch in spec['branches']
            ]
            built = build_policy({**spec, 'branches': branches}, case['metadata'])
            assert canonical_policy_json(built) == canonical_policy_json(policy)
        plan = prepare_policy_spend(policy, 'both', witnesses, context)
        if 'spec' not in case:
            raise AssertionError('invalid named spend was accepted')
        selection = select_policy_witnesses(
            policy, 'both', witnesses, context.get('commitmentProfile', 'commissioned')
        )
        signatures = {key: bytes.fromhex(value) for key, value in case['signatures'].items()}
        final = finalize_transaction_call(plan, signatures)
        return {
            'policyJson': canonical_policy_json(built),
            'selection': selection,
            'intent': plan.intent,
            'requests': plan.requests,
            'projectedFullBytes': plan.projected_full_bytes,
            'unsignedWire': plan.unsigned_wire.hex(),
            'wire': final['wire'].hex(),
            'txid': final['txid'],
            'txhash': final['txhash'],
        }
    except ValueError as error:
        return {'error': str(error)}


if __name__ == '__main__':
    print(json.dumps([check(case) for case in json.load(sys.stdin)]))
