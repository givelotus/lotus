// Audited parameterized P03 bytecode templates for verified plain-English contract
// approval headlines (D3). Generated from vectors/contract-approval-templates.json.
// Zero compiler or Node.js dependencies — safe for browser, extension, and Node.

import { blake3 } from '@noble/hashes/blake3.js'

export const UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT =
  '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32' as const

export type KnownContractTemplateKind = 'indexed_limit_order' | 'nft_auction_lc2'

export interface ContractTemplateSlot {
  readonly name: string
  readonly type: string
  readonly byteStart: number
  readonly byteEnd: number
}

export interface ContractTemplateMethod {
  readonly name: string
  readonly scriptHex: string
  readonly templateSlots: readonly ContractTemplateSlot[]
}

export interface ContractTemplateParam {
  readonly name: string
  readonly type: string
}

export interface ContractApprovalTemplate {
  readonly id: string
  readonly kind: KnownContractTemplateKind
  readonly contract: string
  readonly source: string
  readonly sourceSha256: string
  readonly constructor: readonly ContractTemplateParam[]
  readonly methods: readonly ContractTemplateMethod[]
}

export interface ContractTemplateCandidate {
  readonly contract: string
  readonly root?: string
  readonly methods?: readonly string[]
  readonly methodScripts?: Readonly<Record<string, string>>
  readonly bindings?: Readonly<Record<string, string | boolean>>
}

export interface VerifiedKnownContractTemplate {
  readonly templateId: string
  readonly kind: KnownContractTemplateKind
  readonly contract: string
  readonly root: string
}

export const CONTRACT_APPROVAL_TEMPLATES: readonly ContractApprovalTemplate[] =
  Object.freeze([
  {
    "id": "indexed-limit-order-v1",
    "kind": "indexed_limit_order",
    "contract": "IndexedLimitOrder",
    "source": "std/defi/indexed-limit-order",
    "sourceSha256": "d46accdf39221c4ba168d26803b3c0a8526334d72d0ac5c2b100e0cfa17f9948",
    "constructor": [
      {
        "name": "maker",
        "type": "PublicKey"
      },
      {
        "name": "maker_payout",
        "type": "ContractRootHash"
      },
      {
        "name": "quote_token",
        "type": "TokenId"
      },
      {
        "name": "quote_rules",
        "type": "BranchRoot"
      },
      {
        "name": "price_num",
        "type": "Int"
      },
      {
        "name": "price_den",
        "type": "Int"
      },
      {
        "name": "min_fill",
        "type": "Amount"
      }
    ],
    "methods": [
      {
        "name": "fill",
        "scriptHex": "100500000000000000000000000000000000aa65100600000000000000000000000000000000aa654f7d00aa654f7d1007000000000000000000000000000000ac654f7dd0d6ab65d0d6507d9f7a00ab9c617a1007000000000000000000000000000000ac634e64654f7d4fd0a0924e7d4fd0a04e9e924f7de2200303030303030303030303030303030303030303030303030303030303030303924f7de051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a91614f7de34e924f7de54e924f7d200202020202020202020202020202020202020202020202020202020202020202e965634f7de34f924f7d00e4200404040404040404040404040404040404040404040404040404040404040404924f7d4ee4200202020202020202020202020202020202020202020202020202020202020202924f7d200404040404040404040404040404040404040404040404040404040404040404e8654f7d200202020202020202020202020202020202020202020202020202020202020202e865644f7de11006000000000000000000000000000000a0517d1005000000000000000000000000000000a0ac657a00aa614e7de2d0d7924e7de14e7d924e7de051a14fa200924e7df2ea656364797979794e",
        "templateSlots": [
          {
            "name": "price_num",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "price_den",
            "type": "Int",
            "byteStart": 20,
            "byteEnd": 37
          },
          {
            "name": "min_fill",
            "type": "Amount",
            "byteStart": 47,
            "byteEnd": 64
          },
          {
            "name": "min_fill",
            "type": "Amount",
            "byteStart": 83,
            "byteEnd": 100
          },
          {
            "name": "quote_token",
            "type": "TokenId",
            "byteStart": 122,
            "byteEnd": 155
          },
          {
            "name": "quote_rules",
            "type": "BranchRoot",
            "byteStart": 165,
            "byteEnd": 198
          },
          {
            "name": "maker_payout",
            "type": "ContractRootHash",
            "byteStart": 235,
            "byteEnd": 268
          },
          {
            "name": "quote_rules",
            "type": "BranchRoot",
            "byteStart": 280,
            "byteEnd": 313
          },
          {
            "name": "maker_payout",
            "type": "ContractRootHash",
            "byteStart": 318,
            "byteEnd": 351
          },
          {
            "name": "quote_rules",
            "type": "BranchRoot",
            "byteStart": 354,
            "byteEnd": 387
          },
          {
            "name": "maker_payout",
            "type": "ContractRootHash",
            "byteStart": 391,
            "byteEnd": 424
          },
          {
            "name": "price_den",
            "type": "Int",
            "byteStart": 430,
            "byteEnd": 447
          },
          {
            "name": "price_num",
            "type": "Int",
            "byteStart": 450,
            "byteEnd": 467
          }
        ]
      },
      {
        "name": "cancel",
        "scriptHex": "2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc4e",
        "templateSlots": [
          {
            "name": "maker",
            "type": "PublicKey",
            "byteStart": 0,
            "byteEnd": 33
          }
        ]
      }
    ]
  },
  {
    "id": "nft-auction-lc2-v1",
    "kind": "nft_auction_lc2",
    "contract": "NftAuctionLc2",
    "source": "covenants/profile-b/nft-auction-lc2.lotus",
    "sourceSha256": "ddbe40dd2796c1669777f69680a62d7515c140bdbe536f21028ab9d4e26c57fb",
    "constructor": [
      {
        "name": "seller_pubkey",
        "type": "PublicKey"
      },
      {
        "name": "seller_payout",
        "type": "ContractRootHash"
      },
      {
        "name": "nft_token",
        "type": "TokenId"
      },
      {
        "name": "nft_rules",
        "type": "BranchRoot"
      },
      {
        "name": "auction_kind",
        "type": "Int"
      },
      {
        "name": "start_price",
        "type": "Amount"
      },
      {
        "name": "reserve_price",
        "type": "Amount"
      },
      {
        "name": "min_increment",
        "type": "Amount"
      },
      {
        "name": "start_time",
        "type": "Int"
      },
      {
        "name": "end_time",
        "type": "Int"
      },
      {
        "name": "settle_delay",
        "type": "Int"
      }
    ],
    "methods": [
      {
        "name": "bid",
        "scriptHex": "10050000000000000000000000000000000092d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa65100800000000000000000000000000000000aa65100a0000000000000000000000000000001009000000000000000000000000000000aa65100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab654f1009000000000000000000000000000000f37a8c7b1020000000000000000000000000000000927a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65507d00ac6500c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a517d00ab61d0ee00008a880010200000000000000000000000000000008a927a4e924f7d1007000000000000000000000000000000ac6563d0ee527d5d8a527d4fc3927a4f924f7d1007000000000000000000000000000000ac654f7d527d10080000000000000000000000000000009eac654ed14ea74ed700008a880010200000000000000000000000000000008a924ed6527d924ef2dd654fe200008a880010200000000000000000000000000000008a924fe1527d924fe051a14fa200924f517de965644f7d5d8a4f7d4fc300e22003030303030303030303030303030303030303030303030303030303030303039200e14eac6500e14eab6500f2ea6500ef4e7d9210290000000000000000000000000000004e8a4e558a8800528a4e4f8a884e7d200303030303030303030303030303030303030303030303030303030303030303884e7d517d88887a4eeb4e4e7e794e7e794e7e79654ee200008a880010200000000000000000000000000000008a924ee1517d924ee051a14fa200924ef2e9654eef00008a880010200000000000000000000000000000008a927979797979794e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 22,
            "byteEnd": 55
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 83,
            "byteEnd": 116
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 127,
            "byteEnd": 144
          },
          {
            "name": "min_increment",
            "type": "Amount",
            "byteStart": 147,
            "byteEnd": 164
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 167,
            "byteEnd": 184
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 184,
            "byteEnd": 201
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 203,
            "byteEnd": 220
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 223,
            "byteEnd": 240
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 260,
            "byteEnd": 277
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 332,
            "byteEnd": 365
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 437,
            "byteEnd": 454
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 473,
            "byteEnd": 490
          },
          {
            "name": "min_increment",
            "type": "Amount",
            "byteStart": 496,
            "byteEnd": 513
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 610,
            "byteEnd": 643
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 695,
            "byteEnd": 728
          }
        ]
      },
      {
        "name": "dutch_buy",
        "scriptHex": "10050000000000000000000000000000004e92d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa6510060000000000000000000000000000001007000000000000000000000000000000ac65100a0000000000000000000000000000001009000000000000000000000000000000aa657a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924f507df34f7d1009000000000000000000000000000000ac65100a00000000000000000000000000000010090000000000000000000000000000009f507d10090000000000000000000000000000009f4e7dad100600000000000000000000000000000010070000000000000000000000000000009f00e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a916100527de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee4527d9200200404040404040404040404040404040404040404040404040404040404040404e86500527de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee051a14fa200924e200202020202020202020202020202020202020202020202020202020202020202e9654ee17a1007000000000000000000000000000000ac657a1006000000000000000000000000000000a96110060000000000000000000000000000004e7d9f517da04f7d517da0ab656364797979797979794e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 22,
            "byteEnd": 55
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 83,
            "byteEnd": 116
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 127,
            "byteEnd": 144
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 147,
            "byteEnd": 164
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 164,
            "byteEnd": 181
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 183,
            "byteEnd": 200
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 200,
            "byteEnd": 217
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 252,
            "byteEnd": 285
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 351,
            "byteEnd": 368
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 370,
            "byteEnd": 387
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 387,
            "byteEnd": 404
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 407,
            "byteEnd": 424
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 428,
            "byteEnd": 445
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 445,
            "byteEnd": 462
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 465,
            "byteEnd": 498
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 507,
            "byteEnd": 540
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 578,
            "byteEnd": 611
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 619,
            "byteEnd": 652
          },
          {
            "name": "seller_payout",
            "type": "ContractRootHash",
            "byteStart": 705,
            "byteEnd": 738
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 743,
            "byteEnd": 760
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 763,
            "byteEnd": 780
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 782,
            "byteEnd": 799
          }
        ]
      },
      {
        "name": "settle",
        "scriptHex": "10050000000000000000000000000000000092100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab65d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab654e7d00aa65d0ee4f7d5d8a4f7d4fc3924f100a000000000000000000000000000000f34f100b000000000000000000000000000000f400c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4f924ed14ea74ed700008a880010200000000000000000000000000000008a924ed6507d924ef2dd6500e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a9161004f7de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee44f7d9200200404040404040404040404040404040404040404040404040404040404040404e865004f7de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee1507d924ee051a14fa200924e200202020202020202020202020202020202020202020202020202020202020202e9657979794e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 19,
            "byteEnd": 36
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 39,
            "byteEnd": 56
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 78,
            "byteEnd": 111
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 139,
            "byteEnd": 172
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 200,
            "byteEnd": 217
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 219,
            "byteEnd": 236
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 309,
            "byteEnd": 342
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 351,
            "byteEnd": 384
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 422,
            "byteEnd": 455
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 463,
            "byteEnd": 496
          },
          {
            "name": "seller_payout",
            "type": "ContractRootHash",
            "byteStart": 554,
            "byteEnd": 587
          }
        ]
      },
      {
        "name": "cancel",
        "scriptHex": "d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924e7d2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc79794e",
        "templateSlots": [
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 3,
            "byteEnd": 36
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 64,
            "byteEnd": 97
          },
          {
            "name": "seller_pubkey",
            "type": "PublicKey",
            "byteStart": 167,
            "byteEnd": 200
          }
        ]
      },
      {
        "name": "release_bid",
        "scriptHex": "10050000000000000000000000000000000092d000919c65d0d700008a880010200000000000000000000000000000008a9200d14ea700d72003030303030303030303030303030303030303030303030303030303030303039200f2dd6500d2d0d29200d300924e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 56,
            "byteEnd": 89
          }
        ]
      }
    ]
  },
  {
    "id": "nft-auction-lc2-v2-a2",
    "kind": "nft_auction_lc2",
    "contract": "NftAuctionLc2",
    "source": "covenants/profile-b/nft-auction-lc2.lotus#a2-strict-payout",
    "sourceSha256": "d5ee8b179e79995c2b66b48e2e4efad52aeaa74834a015dd91d744f6520d9390",
    "constructor": [
      {
        "name": "seller_pubkey",
        "type": "PublicKey"
      },
      {
        "name": "seller_payout",
        "type": "ContractRootHash"
      },
      {
        "name": "nft_token",
        "type": "TokenId"
      },
      {
        "name": "nft_rules",
        "type": "BranchRoot"
      },
      {
        "name": "auction_kind",
        "type": "Int"
      },
      {
        "name": "start_price",
        "type": "Amount"
      },
      {
        "name": "reserve_price",
        "type": "Amount"
      },
      {
        "name": "min_increment",
        "type": "Amount"
      },
      {
        "name": "start_time",
        "type": "Int"
      },
      {
        "name": "end_time",
        "type": "Int"
      },
      {
        "name": "settle_delay",
        "type": "Int"
      }
    ],
    "methods": [
      {
        "name": "bid",
        "scriptHex": "10050000000000000000000000000000000092d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa65100800000000000000000000000000000000aa65100a0000000000000000000000000000001009000000000000000000000000000000aa65100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab654f1009000000000000000000000000000000f37a8c7b1020000000000000000000000000000000927a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65507d00ac6500c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a517d00ab61d0ee00008a880010200000000000000000000000000000008a927a4e924f7d1007000000000000000000000000000000ac6563d0ee527d5d8a527d4fc3927a4f924f7d1007000000000000000000000000000000ac654f7d527d10080000000000000000000000000000009eac654ed14ea74ed700008a880010200000000000000000000000000000008a924ed6527d924ef2dd654fe200008a880010200000000000000000000000000000008a924fe1527d924fe051a14fa200924fe34e924fe54e924f517de965644f7d5d8a4f7d4fc300e22003030303030303030303030303030303030303030303030303030303030303039200e14eac6500e14eab6500f2ea6500ef4e7d9210290000000000000000000000000000004e8a4e558a8800528a4e4f8a884e7d200303030303030303030303030303030303030303030303030303030303030303884e7d517d88887a4eeb4e4e7e794e7e794e7e79654ee200008a880010200000000000000000000000000000008a924ee1517d924ee051a14fa200924ef2e9654eef00008a880010200000000000000000000000000000008a927979797979794e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 22,
            "byteEnd": 55
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 83,
            "byteEnd": 116
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 127,
            "byteEnd": 144
          },
          {
            "name": "min_increment",
            "type": "Amount",
            "byteStart": 147,
            "byteEnd": 164
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 167,
            "byteEnd": 184
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 184,
            "byteEnd": 201
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 203,
            "byteEnd": 220
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 223,
            "byteEnd": 240
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 260,
            "byteEnd": 277
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 332,
            "byteEnd": 365
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 437,
            "byteEnd": 454
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 473,
            "byteEnd": 490
          },
          {
            "name": "min_increment",
            "type": "Amount",
            "byteStart": 496,
            "byteEnd": 513
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 618,
            "byteEnd": 651
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 703,
            "byteEnd": 736
          }
        ]
      },
      {
        "name": "dutch_buy",
        "scriptHex": "10050000000000000000000000000000004e92d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa6510060000000000000000000000000000001007000000000000000000000000000000ac65100a0000000000000000000000000000001009000000000000000000000000000000aa657a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924f507df34f7d1009000000000000000000000000000000ac65100a00000000000000000000000000000010090000000000000000000000000000009f507d10090000000000000000000000000000009f4e7dad100600000000000000000000000000000010070000000000000000000000000000009f00e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a916100e34e9200e54e9200527de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee4527d9200200404040404040404040404040404040404040404040404040404040404040404e86500527de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee051a14fa200924ee34e924ee54e924e200202020202020202020202020202020202020202020202020202020202020202e9654ee17a1007000000000000000000000000000000ac657a1006000000000000000000000000000000a96110060000000000000000000000000000004e7d9f517da04f7d517da0ab656364797979797979794e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 22,
            "byteEnd": 55
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 83,
            "byteEnd": 116
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 127,
            "byteEnd": 144
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 147,
            "byteEnd": 164
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 164,
            "byteEnd": 181
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 183,
            "byteEnd": 200
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 200,
            "byteEnd": 217
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 252,
            "byteEnd": 285
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 351,
            "byteEnd": 368
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 370,
            "byteEnd": 387
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 387,
            "byteEnd": 404
          },
          {
            "name": "start_time",
            "type": "Int",
            "byteStart": 407,
            "byteEnd": 424
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 428,
            "byteEnd": 445
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 445,
            "byteEnd": 462
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 465,
            "byteEnd": 498
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 507,
            "byteEnd": 540
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 586,
            "byteEnd": 619
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 627,
            "byteEnd": 660
          },
          {
            "name": "seller_payout",
            "type": "ContractRootHash",
            "byteStart": 721,
            "byteEnd": 754
          },
          {
            "name": "reserve_price",
            "type": "Amount",
            "byteStart": 759,
            "byteEnd": 776
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 779,
            "byteEnd": 796
          },
          {
            "name": "start_price",
            "type": "Amount",
            "byteStart": 798,
            "byteEnd": 815
          }
        ]
      },
      {
        "name": "settle",
        "scriptHex": "10050000000000000000000000000000000092100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab65d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab654e7d00aa65d0ee4f7d5d8a4f7d4fc3924f100a000000000000000000000000000000f34f100b000000000000000000000000000000f400c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4f924ed14ea74ed700008a880010200000000000000000000000000000008a924ed6507d924ef2dd6500e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a916100e34e9200e54e92004f7de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee44f7d9200200404040404040404040404040404040404040404040404040404040404040404e865004f7de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee1507d924ee051a14fa200924ee34e924ee54e924e200202020202020202020202020202020202020202020202020202020202020202e9657979794e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 19,
            "byteEnd": 36
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 39,
            "byteEnd": 56
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 78,
            "byteEnd": 111
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 139,
            "byteEnd": 172
          },
          {
            "name": "end_time",
            "type": "Int",
            "byteStart": 200,
            "byteEnd": 217
          },
          {
            "name": "settle_delay",
            "type": "Int",
            "byteStart": 219,
            "byteEnd": 236
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 309,
            "byteEnd": 342
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 351,
            "byteEnd": 384
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 430,
            "byteEnd": 463
          },
          {
            "name": "nft_rules",
            "type": "BranchRoot",
            "byteStart": 471,
            "byteEnd": 504
          },
          {
            "name": "seller_payout",
            "type": "ContractRootHash",
            "byteStart": 570,
            "byteEnd": 603
          }
        ]
      },
      {
        "name": "cancel",
        "scriptHex": "d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924e7d2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc79794e",
        "templateSlots": [
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 3,
            "byteEnd": 36
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 64,
            "byteEnd": 97
          },
          {
            "name": "seller_pubkey",
            "type": "PublicKey",
            "byteStart": 167,
            "byteEnd": 200
          }
        ]
      },
      {
        "name": "release_bid",
        "scriptHex": "10050000000000000000000000000000000092d000919c65d0d700008a880010200000000000000000000000000000008a9200d14ea700d72003030303030303030303030303030303030303030303030303030303030303039200f2dd6500d2d0d29200d300924e",
        "templateSlots": [
          {
            "name": "auction_kind",
            "type": "Int",
            "byteStart": 0,
            "byteEnd": 17
          },
          {
            "name": "nft_token",
            "type": "TokenId",
            "byteStart": 56,
            "byteEnd": 89
          }
        ]
      }
    ]
  }
]) as readonly ContractApprovalTemplate[]

const HEX_32_RE = /^[0-9a-fA-F]{64}$/
const EVEN_HEX_RE = /^(?:[0-9a-fA-F]{2})+$/
const CANONICAL_INT_RE = /^(?:0|-?[1-9][0-9]*)$/
const MIN_INT128 = -(1n << 127n)
const MAX_INT128 = (1n << 127n) - 1n
const TWO_128 = 1n << 128n
const FIXED_32_TYPES: ReadonlySet<string> = new Set([
  'PublicKey',
  'ContractRootHash',
  'TokenId',
  'BranchRoot',
  'Bytes32',
  'TxId',
  'StateRoot',
  'ChainId',
  'SigHash',
  'MethodLeafHash',
])

const utf8Encoder = new TextEncoder()
const BRANCH_TAG = utf8Encoder.encode('Lotus/branch\0')
const CONTRACT_STATE_TAG = utf8Encoder.encode('Lotus/contractstate\0')

function bytesToHexLower(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function hexToBytes(hexStr: string): Uint8Array | null {
  if (hexStr.length === 0 || hexStr.length % 2 !== 0 || !EVEN_HEX_RE.test(hexStr)) {
    return null
  }
  const out = new Uint8Array(hexStr.length / 2)
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hexStr.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function encodeCompactSize(n: number): Uint8Array {
  if (n < 0xfd) return Uint8Array.of(n)
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, (n >>> 8) & 0xff)
  return Uint8Array.of(
    0xfe,
    n & 0xff,
    (n >>> 8) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 24) & 0xff,
  )
}

function encodeSignedInt128LE(value: bigint): Uint8Array | null {
  if (value < MIN_INT128 || value > MAX_INT128) return null
  let u = value < 0n ? TWO_128 + value : value
  const out = new Uint8Array(16)
  for (let i = 0; i < 16; i += 1) {
    out[i] = Number(u & 0xffn)
    u >>= 8n
  }
  return out
}

function encodeTemplateBindingPush(
  type: string,
  value: string | boolean | undefined,
): Uint8Array | null {
  if (type === 'Int' || type === 'Amount') {
    if (typeof value !== 'string' || !CANONICAL_INT_RE.test(value)) return null
    const encoded = encodeSignedInt128LE(BigInt(value))
    if (!encoded) return null
    const push = new Uint8Array(17)
    push[0] = 0x10
    push.set(encoded, 1)
    return push
  }
  if (type === 'Bool') {
    if (typeof value !== 'boolean') return null
    const encoded = encodeSignedInt128LE(value ? 1n : 0n)
    if (!encoded) return null
    const push = new Uint8Array(17)
    push[0] = 0x10
    push.set(encoded, 1)
    return push
  }
  if (FIXED_32_TYPES.has(type)) {
    if (typeof value !== 'string' || !HEX_32_RE.test(value)) return null
    const raw = hexToBytes(value)
    if (!raw || raw.length !== 32) return null
    const push = new Uint8Array(33)
    push[0] = 0x20
    push.set(raw, 1)
    return push
  }
  return null
}

function branchLeafHash(script: Uint8Array): Uint8Array {
  const cs = encodeCompactSize(script.length)
  const payload = new Uint8Array(BRANCH_TAG.length + 1 + cs.length + script.length)
  let off = 0
  payload.set(BRANCH_TAG, off)
  off += BRANCH_TAG.length
  payload[off++] = 0x00
  payload.set(cs, off)
  off += cs.length
  payload.set(script, off)
  return blake3(payload)
}

function compareLE32(a: Uint8Array, b: Uint8Array): number {
  for (let i = 31; i >= 0; i -= 1) {
    if (a[i] !== b[i]) return a[i]! - b[i]!
  }
  return 0
}

function branchNodeHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  const [low, high] = compareLE32(a, b) <= 0 ? [a, b] : [b, a]
  const payload = new Uint8Array(BRANCH_TAG.length + 1 + 64)
  let off = 0
  payload.set(BRANCH_TAG, off)
  off += BRANCH_TAG.length
  payload[off++] = 0x01
  payload.set(low, off)
  off += 32
  payload.set(high, off)
  return blake3(payload)
}

function largestPowerTreeRoot(sortedLeaves: readonly Uint8Array[]): Uint8Array {
  if (sortedLeaves.length === 1) return sortedLeaves[0]!
  let k = 1
  while (k * 2 < sortedLeaves.length) k *= 2
  return branchNodeHash(
    largestPowerTreeRoot(sortedLeaves.slice(0, k)),
    largestPowerTreeRoot(sortedLeaves.slice(k)),
  )
}

function spliceTemplateMethod(
  method: ContractTemplateMethod,
  encodedPushes: ReadonlyMap<string, Uint8Array>,
): Uint8Array | null {
  const base = hexToBytes(method.scriptHex)
  if (!base) return null
  const chunks: Uint8Array[] = []
  let totalLen = 0
  let cursor = 0
  for (const slot of method.templateSlots) {
    if (slot.byteStart < cursor || slot.byteEnd <= slot.byteStart || slot.byteEnd > base.length) {
      return null
    }
    const push = encodedPushes.get(slot.name)
    if (!push) return null
    if (slot.byteStart > cursor) {
      const prefix = base.subarray(cursor, slot.byteStart)
      chunks.push(prefix)
      totalLen += prefix.length
    }
    chunks.push(push)
    totalLen += push.length
    cursor = slot.byteEnd
  }
  if (cursor < base.length) {
    const tail = base.subarray(cursor)
    chunks.push(tail)
    totalLen += tail.length
  }
  const out = new Uint8Array(totalLen)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

/**
 * Cryptographically verify that a contract artifact's compiled method scripts
 * and MAST policy root are an EXACT instantiation of an audited PadmaSwap/std
 * covenant template (`IndexedLimitOrder` or `NftAuctionLc2`).
 *
 * Returns `null` if any method is added, missing, altered, placeholder-padded,
 * or if the recomputed P02 MAST root does not match `desc.root`.
 */
export function verifyKnownContractTemplate(
  desc: ContractTemplateCandidate | undefined,
): VerifiedKnownContractTemplate | null {
  if (!desc) return null
  if (typeof desc.root !== 'string' || !HEX_32_RE.test(desc.root)) return null
  if (!desc.methodScripts || !desc.bindings) return null
  const expectedRoot = desc.root.toLowerCase()

  const providedScriptEntries = Object.entries(desc.methodScripts)
  if (providedScriptEntries.length === 0) return null
  const providedScripts = new Map<string, string>()
  for (const [name, scriptHex] of providedScriptEntries) {
    if (typeof scriptHex !== 'string' || !EVEN_HEX_RE.test(scriptHex)) return null
    providedScripts.set(name, scriptHex.toLowerCase())
  }
  if (desc.methods !== undefined) {
    if (desc.methods.length !== providedScripts.size) return null
    const seenMethods = new Set<string>()
    for (const m of desc.methods) {
      if (seenMethods.has(m) || !providedScripts.has(m)) return null
      seenMethods.add(m)
    }
  }

  const bindingKeys = Object.keys(desc.bindings)

  for (const tpl of CONTRACT_APPROVAL_TEMPLATES) {
    if (desc.contract !== tpl.contract) continue
    if (providedScripts.size !== tpl.methods.length) continue
    if (bindingKeys.length !== tpl.constructor.length) continue

    const encodedPushes = new Map<string, Uint8Array>()
    let bindingsOk = true
    for (const param of tpl.constructor) {
      if (!Object.prototype.hasOwnProperty.call(desc.bindings, param.name)) {
        bindingsOk = false
        break
      }
      const push = encodeTemplateBindingPush(param.type, desc.bindings[param.name])
      if (!push) {
        bindingsOk = false
        break
      }
      encodedPushes.set(param.name, push)
    }
    if (!bindingsOk) continue

    const leaves: Uint8Array[] = []
    let scriptsMatch = true
    for (const m of tpl.methods) {
      const actualHex = providedScripts.get(m.name)
      if (actualHex === undefined) {
        scriptsMatch = false
        break
      }
      const expectedScript = spliceTemplateMethod(m, encodedPushes)
      if (!expectedScript || bytesToHexLower(expectedScript) !== actualHex) {
        scriptsMatch = false
        break
      }
      leaves.push(branchLeafHash(expectedScript))
    }
    if (!scriptsMatch || leaves.length === 0) continue

    leaves.sort(compareLE32)
    const computedRoot = bytesToHexLower(largestPowerTreeRoot(leaves))
    if (computedRoot === expectedRoot) {
      return Object.freeze({
        templateId: tpl.id,
        kind: tpl.kind,
        contract: tpl.contract,
        root: computedRoot,
      })
    }
  }

  return null
}

/** The mint script of std `MetadataFungibleToken<issuer, metadata_hash, transfer_rules>`. */
const METADATA_TOKEN_MINT_SCRIPT_RE =
  /^4e7d20[0-9a-f]{64}bc4f7d20([0-9a-f]{64})92ca697ae2f291617a20([0-9a-f]{64})e8657a20\2e99c656364796a7979794e$/

/**
 * The metadata hash in the mint script of a std `MetadataFungibleToken`, or `null` if the script
 * is another one or not that of `tokenId`: such a token has one method, so its id is the leaf.
 */
export function metadataHashOfMintScript(scriptHex: unknown, tokenId: string): string | null {
  if (typeof scriptHex !== 'string') return null
  const hash = METADATA_TOKEN_MINT_SCRIPT_RE.exec(scriptHex.toLowerCase())?.[1]
  if (!hash) return null
  const root = bytesToHexLower(branchLeafHash(hexToBytes(scriptHex)!))
  return root === tokenId.toLowerCase() ? hash : null
}

/**
 * Compute `state_hash(num2bin(bidAtoms, 16), bytes32(bidderRootHex))` exactly as
 * `NftAuctionLc2` and the node's `ContractStateHash` compute it.
 */
export function computeNftAuctionStateRoot(
  bidAtoms: bigint,
  bidderRootHex: string,
): string | null {
  if (typeof bidderRootHex !== 'string' || !HEX_32_RE.test(bidderRootHex)) return null
  const bidBytes = encodeSignedInt128LE(bidAtoms)
  const bidderBytes = hexToBytes(bidderRootHex)
  if (!bidBytes || !bidderBytes || bidderBytes.length !== 32) return null
  const payload = new Uint8Array(CONTRACT_STATE_TAG.length + 1 + 1 + 16 + 1 + 32)
  let off = 0
  payload.set(CONTRACT_STATE_TAG, off)
  off += CONTRACT_STATE_TAG.length
  payload[off++] = 0x02 // 2 items
  payload[off++] = 0x10 // 16 bytes
  payload.set(bidBytes, off)
  off += 16
  payload[off++] = 0x20 // 32 bytes
  payload.set(bidderBytes, off)
  return bytesToHexLower(blake3(payload))
}

/**
 * Check whether a compiled P03 script contains an actual 32-byte push opcode
 * (`PUSH_32` = `0x20` or `PUSHDATA` = `0x4c 0x20`) whose exact 32-byte operand
 * equals `targetHexLower` at a real instruction boundary.
 */
export function scriptPushes32ByteConstant(
  scriptHex: string,
  targetHexLower: string,
): boolean {
  if (typeof scriptHex !== 'string' || typeof targetHexLower !== 'string') return false
  if (!HEX_32_RE.test(targetHexLower)) return false
  const bytes = hexToBytes(scriptHex)
  const target = hexToBytes(targetHexLower)
  if (!bytes || !target || target.length !== 32) return false

  let pos = 0
  while (pos < bytes.length) {
    const op = bytes[pos]!
    if (op >= 0x01 && op <= 0x4b) {
      const end = pos + 1 + op
      if (end > bytes.length) return false
      if (op === 32) {
        let eq = true
        for (let i = 0; i < 32; i += 1) {
          if (bytes[pos + 1 + i] !== target[i]) {
            eq = false
            break
          }
        }
        if (eq) return true
      }
      pos = end
    } else if (op === 0x4c) {
      if (pos + 1 >= bytes.length) return false
      const b = bytes[pos + 1]!
      let len: number
      let hdr: number
      if (b < 0xfd) {
        len = b
        hdr = 2
      } else if (b === 0xfd) {
        if (pos + 4 > bytes.length) return false
        len = bytes[pos + 2]! | (bytes[pos + 3]! << 8)
        hdr = 4
      } else if (b === 0xfe) {
        if (pos + 6 > bytes.length) return false
        len =
          (bytes[pos + 2]! |
            (bytes[pos + 3]! << 8) |
            (bytes[pos + 4]! << 16) |
            (bytes[pos + 5]! << 24)) >>>
          0
        hdr = 6
      } else {
        return false
      }
      const dataStart = pos + hdr
      const end = dataStart + len
      if (end > bytes.length) return false
      if (len === 32) {
        let eq = true
        for (let i = 0; i < 32; i += 1) {
          if (bytes[dataStart + i] !== target[i]) {
            eq = false
            break
          }
        }
        if (eq) return true
      }
      pos = end
    } else {
      pos += 1
    }
  }
  return false
}

const CONFUSABLE_MAP: Readonly<Record<string, string>> = Object.freeze({
  '0': 'o',
  '\u03bf': 'o', // Greek omicron
  '\u043e': 'o', // Cyrillic o
  '\u0585': 'o', // Armenian o
  '1': 'i',
  l: 'i',
  i: 'i',
  '|': 'i',
  '!': 'i',
  '\u0131': 'i', // Latin dotless i
  '\u01c0': 'i', // Latin dental click
  '\u03b9': 'i', // Greek iota
  '\u0456': 'i', // Cyrillic i
  '\u0457': 'i', // Cyrillic yi
  '\u04cf': 'i', // Cyrillic palochka
  '\u2113': 'i', // Script small l
  '\u2223': 'i', // Divides
  '5': 's',
  '\u0455': 's', // Cyrillic dze
  '7': 't',
  '\u03c4': 't', // Greek tau
  '\u0442': 't', // Cyrillic te
  x: 'x',
  '\u00d7': 'x', // Multiplication sign
  '\u03c7': 'x', // Greek chi
  '\u0445': 'x', // Cyrillic ha
  '\u2179': 'x', // Small Roman numeral ten
  p: 'p',
  '\u03c1': 'p', // Greek rho
  '\u0440': 'p', // Cyrillic er
  u: 'u',
  '\u03c5': 'u', // Greek upsilon
  '\u057d': 'u', // Armenian se
  r: 'r',
  '\u0433': 'r', // Cyrillic ghe
  '\u0491': 'r', // Cyrillic ghe with upturn
  '\u03b1': 'a', // Greek alpha
  '\u0430': 'a', // Cyrillic a
  '\u03b5': 'e', // Greek epsilon
  '\u0435': 'e', // Cyrillic ie
  '\u03f2': 'c', // Greek lunate sigma
  '\u0441': 'c', // Cyrillic es
})

const NATIVE_CURRENCY_SKELETONS: ReadonlySet<string> = new Set([
  'xpi',
  'txpi',
  'rxpi',
  'iotus',
  'iotusxpi',
  'xpiiotus',
])

const IGNORED_ASCII_PUNCT: ReadonlySet<string> = new Set([
  '-',
  '_',
  '.',
  ',',
  "'",
  '"',
  '`',
  '/',
  '\\',
  '·',
  '•',
  ':',
  ';',
  '$',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '~',
  '^',
  '*',
  '+',
  '=',
  '?',
  '#',
  '@',
  '%',
  '&',
])

function isIgnoredSkeletonChar(ch: string, code: number): boolean {
  if (/\s/.test(ch) || IGNORED_ASCII_PUNCT.has(ch)) return true
  return (
    code === 0x00a0 ||
    code === 0x00ad ||
    (code >= 0x0300 && code <= 0x036f) ||
    code === 0x061c ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x2000 && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    (code >= 0x205f && code <= 0x206f) ||
    code === 0x3000 ||
    code === 0xfeff
  )
}

/**
 * Returns `true` when a token symbol or name is identical to or visually
 * confusable with native Lotus (`XPI`, `tXPI`, `rXPI`, `Lotus`, `XPl`, `XP1`,
 * Cyrillic `ХРІ`, Greek `ΧΡΙ`, `L0tus`, etc.), so the wallet ALWAYS appends
 * the short token ID to disambiguate it from native XPI.
 */
export function isNativeCurrencyLookalike(label: string): boolean {
  if (typeof label !== 'string' || label.length === 0) return false
  let skeleton = ''
  for (const rawCh of label) {
    const rawCode = rawCh.codePointAt(0)!
    const normCode = rawCode >= 0xff01 && rawCode <= 0xff5e ? rawCode - 0xfee0 : rawCode
    const ch = String.fromCodePoint(normCode).toLowerCase()
    if (isIgnoredSkeletonChar(ch, normCode)) continue
    skeleton += CONFUSABLE_MAP[ch] ?? ch
  }
  return NATIVE_CURRENCY_SKELETONS.has(skeleton)
}
