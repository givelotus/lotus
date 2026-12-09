/// Canonical compiled `lotus/contract-artifact/2` template for `gift_claim.lotus`.
///
/// Source: `tools/lotus-compiler/fixtures/gift-claim-template.json`.
/// Loaded via `ContractArtifact.fromJson` and instantiated on-device with
/// `instantiateContractArtifact` from `package:lotus_dart/contract_runtime.dart`.
library;

import 'dart:convert';

import 'package:lotus_dart/contract_runtime.dart';

const String giftClaimTemplateJsonString = r'''
{
  "schema": "lotus/contract-artifact/2",
  "target": "P01-P02-P03-candidate-2026-10-14",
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
      "leaf": "b3728b5b16d4cc71300b66ed357208fd8f342ef43935c26e4ea5c7f543a38036",
      "proof": [
        "9044975e8c434a48bdb538bad5b2287542f1fb2c17149dfa203ff8b394fd090d"
      ],
      "root": "666dfb0fce7f1a3ba94904a3b4a139ae0cc6cbb2e0bdfe5bcf3a3ba8fa143f2f",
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
      "leaf": "9044975e8c434a48bdb538bad5b2287542f1fb2c17149dfa203ff8b394fd090d",
      "proof": [
        "b3728b5b16d4cc71300b66ed357208fd8f342ef43935c26e4ea5c7f543a38036"
      ],
      "root": "666dfb0fce7f1a3ba94904a3b4a139ae0cc6cbb2e0bdfe5bcf3a3ba8fa143f2f",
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
      "666dfb0fce7f1a3ba94904a3b4a139ae0cc6cbb2e0bdfe5bcf3a3ba8fa143f2f"
    ],
    "paths": [
      [
        0
      ]
    ],
    "root": "666dfb0fce7f1a3ba94904a3b4a139ae0cc6cbb2e0bdfe5bcf3a3ba8fa143f2f",
    "treeRecipe": "sorted-leaves-largest-power-split-v1"
  },
  "compiler": {
    "name": "@givelotus/compiler",
    "version": "0.2.0",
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
