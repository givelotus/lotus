"""Exercise one generated Python wrapper against public signed fixtures."""

from dataclasses import replace
import importlib.util
import json
import sys

from lotus_v2_transaction_runtime import prepare_transaction_call
from lotus_v2_call_runtime import finalize_call, prepare_call


generated_path, *fixture_paths = sys.argv[1:]
spec = importlib.util.spec_from_file_location('generated_contract_payment', generated_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
test_rates = {"relayAtomsPerKcu": 1000, "floorAtomsPerKcu": 250, "dustLimitAtoms": 500}


def output(value):
    return dict(flags=0, value=int(value['valueAtoms']), branches=value['branches'], paths=value['paths'])


def expect_failure(call, message):
    try:
        call()
    except ValueError as error:
        if message not in str(error):
            raise
    else:
        raise AssertionError(f'expected rejection: {message}')


def run(fixture_path):
    with open(fixture_path, encoding='utf-8') as file:
        fixture = json.load(file)
    source = fixture['context']
    context = {
        'chainId': source['chainId'], 'prevTxid': source['prevTxid'], 'prevIndex': source['prevIndex'],
        'sequence': source['sequence'], 'coin': output(source['coin']),
        'outputs': [output(value) for value in source['outputs']],
        'fee': {'parameters': test_rates},
    }
    if 'commitmentProfile' in source:
        context['commitmentProfile'] = source['commitmentProfile']
    client = module.Payment(fixture['artifact'])
    args = {'signature': None}
    plan = client.prepareSpend(context, args)
    signature = {plan.requests[0]['key']: bytes.fromhex(fixture['valid']['signature'])}
    result = client.finalizeSpend(plan, signature)
    direct = prepare_call(fixture['artifact'], 'spend', {**context, 'profile': source['profile']}, args)
    assert direct.requests[0]['digest'] == plan.requests[0]['digest']
    direct_result = finalize_call(direct, {'signature': bytes.fromhex(fixture['valid']['signature'])})
    assert direct_result['wire'] == result['wire']
    assert direct_result['txid'] == result['txid']
    assert direct_result['txhash'] == result['txhash']

    higher_rates = {**test_rates, 'relayAtomsPerKcu': 8000, 'floorAtomsPerKcu': 2000}
    expect_failure(
        lambda: client.prepareSpend({**context, 'fee': {'parameters': higher_rates}}, args),
        'below the required',
    )
    mismatch = 'commissioned' if context.get('commitmentProfile') == 'reset' else 'reset'
    expect_failure(
        lambda: client.prepareSpend({**context, 'commitmentProfile': mismatch}, args),
        'commitment profile',
    )
    other = {**plan.intent, 'inputs': [
        {**item, 'witnesses': [{**witness, 'methodName': 'other'} for witness in item['witnesses']]}
        for item in plan.intent['inputs']
    ]}
    expect_failure(lambda: client.finalizeSpend(replace(plan, intent=other), signature), 'method plan mismatch')
    return plan, {
        'wire': result['wire'].hex(), 'txid': result['txid'], 'txhash': result['txhash'],
        'digest': plan.requests[0]['digest'], 'leaf': plan.requests[0]['leaf'],
        'feeAtoms': str(plan.requests[0]['feeAtoms']),
    }


runs = [run(path) for path in fixture_paths]
commissioned, reset = (runs[index][0] for index in (0, 1))
mixed = {**commissioned.intent, 'inputs': [
    *commissioned.intent['inputs'], {**reset.intent['inputs'][0], 'prevIndex': 1},
]}
expect_failure(lambda: prepare_transaction_call(mixed), 'commitment profile')
print(json.dumps([result for _, result in runs]))
