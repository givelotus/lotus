"""Exercise a generated Python schema-2 wrapper against a public fixture."""
import importlib.util
import json
import sys

generated_path, fixture_path = sys.argv[1:]
spec = importlib.util.spec_from_file_location('generated_contract_payment', generated_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
with open(fixture_path, encoding='utf-8') as file:
    fixture = json.load(file)
from dataclasses import replace
test_rates = {"relayAtomsPerKcu": 1000, "floorAtomsPerKcu": 250, "dustLimitAtoms": 500}

source = fixture['context']
output = lambda o: dict(flags=0, value=int(o['valueAtoms']), branches=o['branches'], paths=o['paths'])
# The fixture pays 1,000 atoms, enough at these test rates.
context = {'chainId': source['chainId'], 'prevTxid': source['prevTxid'], 'prevIndex': source['prevIndex'],
           'sequence': source['sequence'], 'coin': output(source['coin']),
           'outputs': [output(o) for o in source['outputs']],
           'fee': {'parameters': test_rates}}
client = module.Payment(fixture['artifact'])
plan = client.prepareSpend(context, {'signature': None})
signature = {plan.requests[0]['key']: bytes.fromhex(fixture['valid']['signature'])}
result = client.finalizeSpend(plan, signature)
higher_rates = {**test_rates, 'relayAtomsPerKcu': 8000, 'floorAtomsPerKcu': 2000}
try:
    client.prepareSpend({**context, 'fee': {'parameters': higher_rates}}, {'signature': None})
except ValueError as error:
    if 'below the required' not in str(error):
        raise
else:
    raise AssertionError('generated binding accepted a fee below the required amount')
other = {**plan.intent, 'inputs': [{**i, 'witnesses': [{**w, 'methodName': 'other'} for w in i['witnesses']]}
                                   for i in plan.intent['inputs']]}
try:
    client.finalizeSpend(replace(plan, intent=other), signature)
except ValueError as error:
    if str(error) != 'method plan mismatch':
        raise
else:
    raise AssertionError('generated method guard did not reject another method plan')
print(json.dumps({'wire': result['wire'].hex(), 'txid': result['txid'], 'txhash': result['txhash'],
                  'digest': plan.requests[0]['digest'], 'leaf': plan.requests[0]['leaf'],
                  'feeAtoms': str(plan.requests[0]['feeAtoms'])}))
