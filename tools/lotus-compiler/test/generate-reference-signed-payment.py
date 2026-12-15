"""Regenerate fixtures/reference-signed-payment-v1.json from the Python reference alone.

The compiler is not used: the script, branch leaf, transaction, commitments and
signature come from tools/lotus-v2-reference, which hashes with the node's tags.

    PYTHONPATH=../lotus-v2-reference python test/generate-reference-signed-payment.py
"""
import json
from pathlib import Path

from coincurve import PrivateKey

from lotus_v2_reference.signing import (Input, Transaction, TxProfile, Witness, coins_root,
                                        encode_transaction, identity_digests, own_input_hash,
                                        signing_message, _branch_leaf, _coin_bytes)
from lotus_v2_reference.encoding import Output

secret = (3).to_bytes(32, 'big')  # Published BIP340 test scalar; no wallet or network key.
key = PrivateKey(secret)
public_key = key.public_key_xonly.format()
script = b'\x20' + public_key + b'\xbb'
leaf = _branch_leaf(script)
chain = bytes(range(32))
profile = TxProfile(16, 16, 16, 8192, 16, 8192, 64)
coin = Output(0, 2000, None, (leaf,), ((0,),))
output = Output(0, 1000, None, (leaf,), ((0,),))


def transaction(signature: bytes = b'') -> Transaction:
    witness = Witness(script, (), (signature,) if signature else ())
    return Transaction(0, (Input(b'\x11' * 32, 0, 0xffffffff, 1, 0, (witness,)),), (output,))


unsigned = transaction(b'\x00' * 64)
resolved = (coin,)
messages = [signing_message(unsigned, profile, chain, resolved, 0, 0, mode) for mode in range(3)]
signature = key.sign_schnorr(messages[0], bytes(32))
signed = transaction(signature)
ids = identity_digests(signed, profile, chain)
fixture = {
    'schema': 'lotus-v2-reference/signed-payment/v1',
    'scope': 'BIP340 signature and P01 commitments only; VM/accounting/full validity unverified',
    'chain_id': chain.hex(),
    'public_key': public_key.hex(),
    'resolved_coin': _coin_bytes(coin).hex(),
    'wire': encode_transaction(signed, profile).hex(),
    'txid': ids.txid.hex(),
    'txhash': ids.txhash.hex(),
    'coins_root': coins_root(signed, resolved).hex(),
    'own_input_hash': own_input_hash(signed, profile, resolved, 0).hex(),
    'signing_message_00': messages[0].hex(),
    'signing_message_01': messages[1].hex(),
    'signing_message_02': messages[2].hex(),
    'signature_00': signature.hex(),
}
path = Path(__file__).resolve().parent.parent / 'fixtures' / 'reference-signed-payment-v1.json'
old = json.loads(path.read_text())
if list(old) != list(fixture):
    raise SystemExit(f'fixture fields changed: {list(old)} != {list(fixture)}')
path.write_text(json.dumps(fixture, indent=2) + '\n')
