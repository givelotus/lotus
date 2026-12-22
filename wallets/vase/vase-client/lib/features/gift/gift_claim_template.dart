/// Canonical compiled `lotus/contract-artifact/2` template for `gift_claim.lotus`.
///
/// Source: `sdk/dart/test/fixtures/gift-claim-reset-template.json`, compiled
/// with the node's commitment tags.
/// Loaded via `ContractArtifact.fromJson` and instantiated on-device with
/// `instantiateContractArtifact` from `package:lotus_dart/contract_runtime.dart`.
library;

import 'dart:convert';

import 'package:lotus_dart/contract_runtime.dart';

const String giftClaimTemplateJsonString = r'''
{
  "schema": "lotus/contract-artifact/2",
  "target": "P01-P02-P03-candidate-2026-10-14",
  "commitmentProfile": "reset",
  "contract": "GiftClaim",
  "kind": "contract",
  "constructor": [
    {
      "name": "claim_key",
      "type": "PublicKey"
    },
    {
      "name": "refund_key",
      "type": "PublicKey"
    },
    {
      "name": "refund_height",
      "type": "Int"
    }
  ],
  "bindings": [
    {
      "name": "claim_key",
      "type": "PublicKey",
      "value": "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
    },
    {
      "name": "refund_key",
      "type": "PublicKey",
      "value": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"
    },
    {
      "name": "refund_height",
      "type": "Int",
      "value": "3"
    }
  ],
  "methods": [
    {
      "name": "claim",
      "invocation": "spend",
      "args": [
        {
          "name": "signature",
          "type": "Signature"
        }
      ],
      "scriptHex": "2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc4e",
      "leaf": "16b298a7599162a9234bce2ffb442f70a12f549288a06593160bec193fcd41b5",
      "proof": [
        "0a5e199ec3e4b656e5012825d861b7b16e6458961b6cab261766894d3ad3cf1d"
      ],
      "root": "2fa1395ff9c4e13c0bc4dd294b7098cfae2921bdc86df6bc414081b71e094418",
      "templateSlots": [
        {
          "name": "claim_key",
          "type": "PublicKey",
          "byteStart": 0,
          "byteEnd": 33
        }
      ],
      "sourceMap": [
        {
          "source": {
            "start": 165,
            "end": 174
          },
          "byteStart": 0,
          "byteEnd": 33,
          "op": "PUSH_32"
        },
        {
          "source": {
            "start": 137,
            "end": 177
          },
          "byteStart": 33,
          "byteEnd": 34,
          "op": "CHECKSIGVERIFY",
          "optimizedFrom": [
            {
              "op": "CHECKSIG",
              "source": {
                "start": 145,
                "end": 175
              }
            },
            {
              "op": "VERIFY",
              "source": {
                "start": 137,
                "end": 177
              }
            }
          ]
        },
        {
          "source": {
            "start": 99,
            "end": 183
          },
          "byteStart": 34,
          "byteEnd": 35,
          "op": "N(1)"
        }
      ],
      "staticResources": {
        "scriptBytes": 35,
        "opcodes": 3,
        "maxStackItems": 2,
        "helperExpansions": 0,
        "dynamicSignatureChecks": 1
      }
    },
    {
      "name": "refund",
      "invocation": "spend",
      "args": [
        {
          "name": "signature",
          "type": "Signature"
        }
      ],
      "scriptHex": "4e1003000000000000000000000000000000f37a20c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5bc794e",
      "leaf": "0a5e199ec3e4b656e5012825d861b7b16e6458961b6cab261766894d3ad3cf1d",
      "proof": [
        "16b298a7599162a9234bce2ffb442f70a12f549288a06593160bec193fcd41b5"
      ],
      "root": "2fa1395ff9c4e13c0bc4dd294b7098cfae2921bdc86df6bc414081b71e094418",
      "templateSlots": [
        {
          "name": "refund_height",
          "type": "Int",
          "byteStart": 1,
          "byteEnd": 18
        },
        {
          "name": "refund_key",
          "type": "PublicKey",
          "byteStart": 20,
          "byteEnd": 53
        }
      ],
      "sourceMap": [
        {
          "source": {
            "start": 256,
            "end": 257
          },
          "byteStart": 0,
          "byteEnd": 1,
          "op": "N(1)"
        },
        {
          "source": {
            "start": 259,
            "end": 272
          },
          "byteStart": 1,
          "byteEnd": 18,
          "op": "PUSH_16"
        },
        {
          "source": {
            "start": 245,
            "end": 273
          },
          "byteStart": 18,
          "byteEnd": 19,
          "op": "CHECKLOCKTIMEVERIFY"
        },
        {
          "source": {
            "start": 301,
            "end": 310
          },
          "byteStart": 19,
          "byteEnd": 20,
          "op": "DUP",
          "optimizedFrom": [
            {
              "op": "ZERO",
              "source": {
                "start": 301,
                "end": 310
              }
            },
            {
              "op": "PICK",
              "source": {
                "start": 301,
                "end": 310
              }
            }
          ]
        },
        {
          "source": {
            "start": 312,
            "end": 322
          },
          "byteStart": 20,
          "byteEnd": 53,
          "op": "PUSH_32"
        },
        {
          "source": {
            "start": 284,
            "end": 325
          },
          "byteStart": 53,
          "byteEnd": 54,
          "op": "CHECKSIGVERIFY",
          "optimizedFrom": [
            {
              "op": "CHECKSIG",
              "source": {
                "start": 292,
                "end": 323
              }
            },
            {
              "op": "VERIFY",
              "source": {
                "start": 284,
                "end": 325
              }
            }
          ]
        },
        {
          "source": {
            "start": 198,
            "end": 331
          },
          "byteStart": 54,
          "byteEnd": 55,
          "op": "DROP"
        },
        {
          "source": {
            "start": 198,
            "end": 331
          },
          "byteStart": 55,
          "byteEnd": 56,
          "op": "N(1)"
        }
      ],
      "staticResources": {
        "scriptBytes": 56,
        "opcodes": 8,
        "maxStackItems": 3,
        "helperExpansions": 0,
        "dynamicSignatureChecks": 1
      }
    }
  ],
  "policy": {
    "branches": [
      "2fa1395ff9c4e13c0bc4dd294b7098cfae2921bdc86df6bc414081b71e094418"
    ],
    "paths": [
      [
        0
      ]
    ],
    "root": "2fa1395ff9c4e13c0bc4dd294b7098cfae2921bdc86df6bc414081b71e094418",
    "treeRecipe": "sorted-leaves-largest-power-split-v1"
  },
  "compiler": {
    "name": "@givelotus/compiler",
    "version": "0.4.0",
    "edition": "2026.2",
    "optimizerVersion": "v1"
  },
  "source": {
    "text": "contract GiftClaim<claim_key: PublicKey, refund_key: PublicKey, refund_height: Int> {\n    function claim(signature: Signature) {\n        require(checksig(signature, claim_key));\n    }\n\n    function refund(signature: Signature) {\n        require(check_lock(1, refund_height));\n        require(checksig(signature, refund_key));\n    }\n}\n",
    "file": "examples/gallery/gift_claim.lotus",
    "bindings": {
      "GiftClaim": {
        "claim_key": "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
        "refund_key": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
        "refund_height": "3"
      }
    }
  }
}
''';

final ContractArtifact giftClaimTemplateArtifact = ContractArtifact.fromJson(
  jsonDecode(giftClaimTemplateJsonString) as Map<String, dynamic>,
);
