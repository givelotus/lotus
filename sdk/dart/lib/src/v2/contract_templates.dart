/// Audited parameterized P03 bytecode templates for verified plain-English
/// contract approval headlines (D3). Generated from
/// `sdk/typescript/browser-connect/vectors/contract-approval-templates.json`.
///
/// Browser-safe and pure Dart (no `dart:io`, no compiler dependency).
library;

import 'dart:typed_data';

import 'package:hex/hex.dart';

import 'contract_abi.dart' show encodeLotusInt128;
import 'hash.dart' show branchLeaf, branchNode, stateHash;

/// Canonical root of `StandardTransferRules` (edition 2026.2, optimizer v1).
const String universalStandardTransferRulesRootHexConst =
    '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32';

enum KnownContractTemplateKind { indexedLimitOrder, nftAuctionLc2 }

class ContractTemplateSlot {
  final String name;
  final String type;
  final int byteStart;
  final int byteEnd;

  const ContractTemplateSlot({
    required this.name,
    required this.type,
    required this.byteStart,
    required this.byteEnd,
  });
}

class ContractTemplateMethod {
  final String name;
  final String scriptHex;
  final List<ContractTemplateSlot> templateSlots;

  const ContractTemplateMethod({
    required this.name,
    required this.scriptHex,
    required this.templateSlots,
  });
}

class ContractTemplateParam {
  final String name;
  final String type;

  const ContractTemplateParam({required this.name, required this.type});
}

class ContractApprovalTemplate {
  final String id;
  final KnownContractTemplateKind kind;
  final String contract;
  final String source;
  final String sourceSha256;
  final List<ContractTemplateParam> constructorParams;
  final List<ContractTemplateMethod> methods;

  const ContractApprovalTemplate({
    required this.id,
    required this.kind,
    required this.contract,
    required this.source,
    required this.sourceSha256,
    required this.constructorParams,
    required this.methods,
  });
}

class VerifiedKnownContractTemplate {
  final String templateId;
  final KnownContractTemplateKind kind;
  final String contract;
  final String root;

  const VerifiedKnownContractTemplate({
    required this.templateId,
    required this.kind,
    required this.contract,
    required this.root,
  });
}

const List<ContractApprovalTemplate>
contractApprovalTemplates = <ContractApprovalTemplate>[
  ContractApprovalTemplate(
    id: 'indexed-limit-order-v1',
    kind: KnownContractTemplateKind.indexedLimitOrder,
    contract: 'IndexedLimitOrder',
    source: 'std/defi/indexed-limit-order',
    sourceSha256:
        'd46accdf39221c4ba168d26803b3c0a8526334d72d0ac5c2b100e0cfa17f9948',
    constructorParams: <ContractTemplateParam>[
      ContractTemplateParam(name: 'maker', type: 'PublicKey'),
      ContractTemplateParam(name: 'maker_payout', type: 'ContractRootHash'),
      ContractTemplateParam(name: 'quote_token', type: 'TokenId'),
      ContractTemplateParam(name: 'quote_rules', type: 'BranchRoot'),
      ContractTemplateParam(name: 'price_num', type: 'Int'),
      ContractTemplateParam(name: 'price_den', type: 'Int'),
      ContractTemplateParam(name: 'min_fill', type: 'Amount'),
    ],
    methods: <ContractTemplateMethod>[
      ContractTemplateMethod(
        name: 'fill',
        scriptHex:
            '100500000000000000000000000000000000aa65100600000000000000000000000000000000aa654f7d00aa654f7d1007000000000000000000000000000000ac654f7dd0d6ab65d0d6507d9f7a00ab9c617a1007000000000000000000000000000000ac634e64654f7d4fd0a0924e7d4fd0a04e9e924f7de2200303030303030303030303030303030303030303030303030303030303030303924f7de051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a91614f7de34e924f7de54e924f7d200202020202020202020202020202020202020202020202020202020202020202e965634f7de34f924f7d00e4200404040404040404040404040404040404040404040404040404040404040404924f7d4ee4200202020202020202020202020202020202020202020202020202020202020202924f7d200404040404040404040404040404040404040404040404040404040404040404e8654f7d200202020202020202020202020202020202020202020202020202020202020202e865644f7de11006000000000000000000000000000000a0517d1005000000000000000000000000000000a0ac657a00aa614e7de2d0d7924e7de14e7d924e7de051a14fa200924e7df2ea656364797979794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'price_num',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'price_den',
            type: 'Int',
            byteStart: 20,
            byteEnd: 37,
          ),
          ContractTemplateSlot(
            name: 'min_fill',
            type: 'Amount',
            byteStart: 47,
            byteEnd: 64,
          ),
          ContractTemplateSlot(
            name: 'min_fill',
            type: 'Amount',
            byteStart: 83,
            byteEnd: 100,
          ),
          ContractTemplateSlot(
            name: 'quote_token',
            type: 'TokenId',
            byteStart: 122,
            byteEnd: 155,
          ),
          ContractTemplateSlot(
            name: 'quote_rules',
            type: 'BranchRoot',
            byteStart: 165,
            byteEnd: 198,
          ),
          ContractTemplateSlot(
            name: 'maker_payout',
            type: 'ContractRootHash',
            byteStart: 235,
            byteEnd: 268,
          ),
          ContractTemplateSlot(
            name: 'quote_rules',
            type: 'BranchRoot',
            byteStart: 280,
            byteEnd: 313,
          ),
          ContractTemplateSlot(
            name: 'maker_payout',
            type: 'ContractRootHash',
            byteStart: 318,
            byteEnd: 351,
          ),
          ContractTemplateSlot(
            name: 'quote_rules',
            type: 'BranchRoot',
            byteStart: 354,
            byteEnd: 387,
          ),
          ContractTemplateSlot(
            name: 'maker_payout',
            type: 'ContractRootHash',
            byteStart: 391,
            byteEnd: 424,
          ),
          ContractTemplateSlot(
            name: 'price_den',
            type: 'Int',
            byteStart: 430,
            byteEnd: 447,
          ),
          ContractTemplateSlot(
            name: 'price_num',
            type: 'Int',
            byteStart: 450,
            byteEnd: 467,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'cancel',
        scriptHex:
            '2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc4e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'maker',
            type: 'PublicKey',
            byteStart: 0,
            byteEnd: 33,
          ),
        ],
      ),
    ],
  ),
  ContractApprovalTemplate(
    id: 'nft-auction-lc2-v1',
    kind: KnownContractTemplateKind.nftAuctionLc2,
    contract: 'NftAuctionLc2',
    source: 'covenants/profile-b/nft-auction-lc2.lotus',
    sourceSha256:
        'ddbe40dd2796c1669777f69680a62d7515c140bdbe536f21028ab9d4e26c57fb',
    constructorParams: <ContractTemplateParam>[
      ContractTemplateParam(name: 'seller_pubkey', type: 'PublicKey'),
      ContractTemplateParam(name: 'seller_payout', type: 'ContractRootHash'),
      ContractTemplateParam(name: 'nft_token', type: 'TokenId'),
      ContractTemplateParam(name: 'nft_rules', type: 'BranchRoot'),
      ContractTemplateParam(name: 'auction_kind', type: 'Int'),
      ContractTemplateParam(name: 'start_price', type: 'Amount'),
      ContractTemplateParam(name: 'reserve_price', type: 'Amount'),
      ContractTemplateParam(name: 'min_increment', type: 'Amount'),
      ContractTemplateParam(name: 'start_time', type: 'Int'),
      ContractTemplateParam(name: 'end_time', type: 'Int'),
      ContractTemplateParam(name: 'settle_delay', type: 'Int'),
    ],
    methods: <ContractTemplateMethod>[
      ContractTemplateMethod(
        name: 'bid',
        scriptHex:
            '10050000000000000000000000000000000092d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa65100800000000000000000000000000000000aa65100a0000000000000000000000000000001009000000000000000000000000000000aa65100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab654f1009000000000000000000000000000000f37a8c7b1020000000000000000000000000000000927a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65507d00ac6500c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a517d00ab61d0ee00008a880010200000000000000000000000000000008a927a4e924f7d1007000000000000000000000000000000ac6563d0ee527d5d8a527d4fc3927a4f924f7d1007000000000000000000000000000000ac654f7d527d10080000000000000000000000000000009eac654ed14ea74ed700008a880010200000000000000000000000000000008a924ed6527d924ef2dd654fe200008a880010200000000000000000000000000000008a924fe1527d924fe051a14fa200924f517de965644f7d5d8a4f7d4fc300e22003030303030303030303030303030303030303030303030303030303030303039200e14eac6500e14eab6500f2ea6500ef4e7d9210290000000000000000000000000000004e8a4e558a8800528a4e4f8a884e7d200303030303030303030303030303030303030303030303030303030303030303884e7d517d88887a4eeb4e4e7e794e7e794e7e79654ee200008a880010200000000000000000000000000000008a924ee1517d924ee051a14fa200924ef2e9654eef00008a880010200000000000000000000000000000008a927979797979794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 22,
            byteEnd: 55,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 83,
            byteEnd: 116,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 127,
            byteEnd: 144,
          ),
          ContractTemplateSlot(
            name: 'min_increment',
            type: 'Amount',
            byteStart: 147,
            byteEnd: 164,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 167,
            byteEnd: 184,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 184,
            byteEnd: 201,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 203,
            byteEnd: 220,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 223,
            byteEnd: 240,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 260,
            byteEnd: 277,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 332,
            byteEnd: 365,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 437,
            byteEnd: 454,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 473,
            byteEnd: 490,
          ),
          ContractTemplateSlot(
            name: 'min_increment',
            type: 'Amount',
            byteStart: 496,
            byteEnd: 513,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 610,
            byteEnd: 643,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 695,
            byteEnd: 728,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'dutch_buy',
        scriptHex:
            '10050000000000000000000000000000004e92d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa6510060000000000000000000000000000001007000000000000000000000000000000ac65100a0000000000000000000000000000001009000000000000000000000000000000aa657a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924f507df34f7d1009000000000000000000000000000000ac65100a00000000000000000000000000000010090000000000000000000000000000009f507d10090000000000000000000000000000009f4e7dad100600000000000000000000000000000010070000000000000000000000000000009f00e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a916100527de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee4527d9200200404040404040404040404040404040404040404040404040404040404040404e86500527de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee051a14fa200924e200202020202020202020202020202020202020202020202020202020202020202e9654ee17a1007000000000000000000000000000000ac657a1006000000000000000000000000000000a96110060000000000000000000000000000004e7d9f517da04f7d517da0ab656364797979797979794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 22,
            byteEnd: 55,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 83,
            byteEnd: 116,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 127,
            byteEnd: 144,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 147,
            byteEnd: 164,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 164,
            byteEnd: 181,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 183,
            byteEnd: 200,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 200,
            byteEnd: 217,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 252,
            byteEnd: 285,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 351,
            byteEnd: 368,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 370,
            byteEnd: 387,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 387,
            byteEnd: 404,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 407,
            byteEnd: 424,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 428,
            byteEnd: 445,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 445,
            byteEnd: 462,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 465,
            byteEnd: 498,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 507,
            byteEnd: 540,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 578,
            byteEnd: 611,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 619,
            byteEnd: 652,
          ),
          ContractTemplateSlot(
            name: 'seller_payout',
            type: 'ContractRootHash',
            byteStart: 705,
            byteEnd: 738,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 743,
            byteEnd: 760,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 763,
            byteEnd: 780,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 782,
            byteEnd: 799,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'settle',
        scriptHex:
            '10050000000000000000000000000000000092100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab65d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab654e7d00aa65d0ee4f7d5d8a4f7d4fc3924f100a000000000000000000000000000000f34f100b000000000000000000000000000000f400c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4f924ed14ea74ed700008a880010200000000000000000000000000000008a924ed6507d924ef2dd6500e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a9161004f7de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee44f7d9200200404040404040404040404040404040404040404040404040404040404040404e865004f7de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee1507d924ee051a14fa200924e200202020202020202020202020202020202020202020202020202020202020202e9657979794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 19,
            byteEnd: 36,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 39,
            byteEnd: 56,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 78,
            byteEnd: 111,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 139,
            byteEnd: 172,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 200,
            byteEnd: 217,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 219,
            byteEnd: 236,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 309,
            byteEnd: 342,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 351,
            byteEnd: 384,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 422,
            byteEnd: 455,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 463,
            byteEnd: 496,
          ),
          ContractTemplateSlot(
            name: 'seller_payout',
            type: 'ContractRootHash',
            byteStart: 554,
            byteEnd: 587,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'cancel',
        scriptHex:
            'd0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924e7d2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc79794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 3,
            byteEnd: 36,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 64,
            byteEnd: 97,
          ),
          ContractTemplateSlot(
            name: 'seller_pubkey',
            type: 'PublicKey',
            byteStart: 167,
            byteEnd: 200,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'release_bid',
        scriptHex:
            '10050000000000000000000000000000000092d000919c65d0d700008a880010200000000000000000000000000000008a9200d14ea700d72003030303030303030303030303030303030303030303030303030303030303039200f2dd6500d2d0d29200d300924e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 56,
            byteEnd: 89,
          ),
        ],
      ),
    ],
  ),
  ContractApprovalTemplate(
    id: 'nft-auction-lc2-v2-a2',
    kind: KnownContractTemplateKind.nftAuctionLc2,
    contract: 'NftAuctionLc2',
    source: 'covenants/profile-b/nft-auction-lc2.lotus#a2-strict-payout',
    sourceSha256:
        'd5ee8b179e79995c2b66b48e2e4efad52aeaa74834a015dd91d744f6520d9390',
    constructorParams: <ContractTemplateParam>[
      ContractTemplateParam(name: 'seller_pubkey', type: 'PublicKey'),
      ContractTemplateParam(name: 'seller_payout', type: 'ContractRootHash'),
      ContractTemplateParam(name: 'nft_token', type: 'TokenId'),
      ContractTemplateParam(name: 'nft_rules', type: 'BranchRoot'),
      ContractTemplateParam(name: 'auction_kind', type: 'Int'),
      ContractTemplateParam(name: 'start_price', type: 'Amount'),
      ContractTemplateParam(name: 'reserve_price', type: 'Amount'),
      ContractTemplateParam(name: 'min_increment', type: 'Amount'),
      ContractTemplateParam(name: 'start_time', type: 'Int'),
      ContractTemplateParam(name: 'end_time', type: 'Int'),
      ContractTemplateParam(name: 'settle_delay', type: 'Int'),
    ],
    methods: <ContractTemplateMethod>[
      ContractTemplateMethod(
        name: 'bid',
        scriptHex:
            '10050000000000000000000000000000000092d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa65100800000000000000000000000000000000aa65100a0000000000000000000000000000001009000000000000000000000000000000aa65100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab654f1009000000000000000000000000000000f37a8c7b1020000000000000000000000000000000927a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65507d00ac6500c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a517d00ab61d0ee00008a880010200000000000000000000000000000008a927a4e924f7d1007000000000000000000000000000000ac6563d0ee527d5d8a527d4fc3927a4f924f7d1007000000000000000000000000000000ac654f7d527d10080000000000000000000000000000009eac654ed14ea74ed700008a880010200000000000000000000000000000008a924ed6527d924ef2dd654fe200008a880010200000000000000000000000000000008a924fe1527d924fe051a14fa200924fe34e924fe54e924f517de965644f7d5d8a4f7d4fc300e22003030303030303030303030303030303030303030303030303030303030303039200e14eac6500e14eab6500f2ea6500ef4e7d9210290000000000000000000000000000004e8a4e558a8800528a4e4f8a884e7d200303030303030303030303030303030303030303030303030303030303030303884e7d517d88887a4eeb4e4e7e794e7e794e7e79654ee200008a880010200000000000000000000000000000008a924ee1517d924ee051a14fa200924ef2e9654eef00008a880010200000000000000000000000000000008a927979797979794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 22,
            byteEnd: 55,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 83,
            byteEnd: 116,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 127,
            byteEnd: 144,
          ),
          ContractTemplateSlot(
            name: 'min_increment',
            type: 'Amount',
            byteStart: 147,
            byteEnd: 164,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 167,
            byteEnd: 184,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 184,
            byteEnd: 201,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 203,
            byteEnd: 220,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 223,
            byteEnd: 240,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 260,
            byteEnd: 277,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 332,
            byteEnd: 365,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 437,
            byteEnd: 454,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 473,
            byteEnd: 490,
          ),
          ContractTemplateSlot(
            name: 'min_increment',
            type: 'Amount',
            byteStart: 496,
            byteEnd: 513,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 618,
            byteEnd: 651,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 703,
            byteEnd: 736,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'dutch_buy',
        scriptHex:
            '10050000000000000000000000000000004e92d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65100700000000000000000000000000000000aa6510060000000000000000000000000000001007000000000000000000000000000000ac65100a0000000000000000000000000000001009000000000000000000000000000000aa657a00008a880010200000000000000000000000000000008a919c657af2919c657a200404040404040404040404040404040404040404040404040404040404040404919c65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924f507df34f7d1009000000000000000000000000000000ac65100a00000000000000000000000000000010090000000000000000000000000000009f507d10090000000000000000000000000000009f4e7dad100600000000000000000000000000000010070000000000000000000000000000009f00e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a916100e34e9200e54e9200527de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee4527d9200200404040404040404040404040404040404040404040404040404040404040404e86500527de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee051a14fa200924ee34e924ee54e924e200202020202020202020202020202020202020202020202020202020202020202e9654ee17a1007000000000000000000000000000000ac657a1006000000000000000000000000000000a96110060000000000000000000000000000004e7d9f517da04f7d517da0ab656364797979797979794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 22,
            byteEnd: 55,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 83,
            byteEnd: 116,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 127,
            byteEnd: 144,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 147,
            byteEnd: 164,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 164,
            byteEnd: 181,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 183,
            byteEnd: 200,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 200,
            byteEnd: 217,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 252,
            byteEnd: 285,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 351,
            byteEnd: 368,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 370,
            byteEnd: 387,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 387,
            byteEnd: 404,
          ),
          ContractTemplateSlot(
            name: 'start_time',
            type: 'Int',
            byteStart: 407,
            byteEnd: 424,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 428,
            byteEnd: 445,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 445,
            byteEnd: 462,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 465,
            byteEnd: 498,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 507,
            byteEnd: 540,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 586,
            byteEnd: 619,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 627,
            byteEnd: 660,
          ),
          ContractTemplateSlot(
            name: 'seller_payout',
            type: 'ContractRootHash',
            byteStart: 721,
            byteEnd: 754,
          ),
          ContractTemplateSlot(
            name: 'reserve_price',
            type: 'Amount',
            byteStart: 759,
            byteEnd: 776,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 779,
            byteEnd: 796,
          ),
          ContractTemplateSlot(
            name: 'start_price',
            type: 'Amount',
            byteStart: 798,
            byteEnd: 815,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'settle',
        scriptHex:
            '10050000000000000000000000000000000092100b0000000000000000000000000000004eac65100b00000000000000000000000000000010ffff0000000000000000000000000000ab65d0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab654e7d00aa65d0ee4f7d5d8a4f7d4fc3924f100a000000000000000000000000000000f34f100b000000000000000000000000000000f400c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4f924ed14ea74ed700008a880010200000000000000000000000000000008a924ed6507d924ef2dd6500e22003030303030303030303030303030303030303030303030303030303030303039200e051a14fa2009220040404040404040404040404040404040404040404040404040404040404040400008a880010200000000000000000000000000000008a916100e34e9200e54e92004f7de9656300e34f920000e420040404040404040404040404040404040404040404040404040404040404040492004ee44f7d9200200404040404040404040404040404040404040404040404040404040404040404e865004f7de8656400e14eac6500e14eab654ee200008a880010200000000000000000000000000000008a924ee1507d924ee051a14fa200924ee34e924ee54e924e200202020202020202020202020202020202020202020202020202020202020202e9657979794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 19,
            byteEnd: 36,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 39,
            byteEnd: 56,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 78,
            byteEnd: 111,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 139,
            byteEnd: 172,
          ),
          ContractTemplateSlot(
            name: 'end_time',
            type: 'Int',
            byteStart: 200,
            byteEnd: 217,
          ),
          ContractTemplateSlot(
            name: 'settle_delay',
            type: 'Int',
            byteStart: 219,
            byteEnd: 236,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 309,
            byteEnd: 342,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 351,
            byteEnd: 384,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 430,
            byteEnd: 463,
          ),
          ContractTemplateSlot(
            name: 'nft_rules',
            type: 'BranchRoot',
            byteStart: 471,
            byteEnd: 504,
          ),
          ContractTemplateSlot(
            name: 'seller_payout',
            type: 'ContractRootHash',
            byteStart: 570,
            byteEnd: 603,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'cancel',
        scriptHex:
            'd0009220030303030303030303030303030303030303030303030303030303030303030300008a880010200000000000000000000000000000008a919c65d0d720030303030303030303030303030303030303030303030303030303030303030392d0d64eac65d0d64eab65d0ee00008a880010200000000000000000000000000000008a9200c9697ad14ea6617af2dd630064614e7d4e9e4f7e794e7e6364796a7a4e924e7d2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc79794e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 3,
            byteEnd: 36,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 64,
            byteEnd: 97,
          ),
          ContractTemplateSlot(
            name: 'seller_pubkey',
            type: 'PublicKey',
            byteStart: 167,
            byteEnd: 200,
          ),
        ],
      ),
      ContractTemplateMethod(
        name: 'release_bid',
        scriptHex:
            '10050000000000000000000000000000000092d000919c65d0d700008a880010200000000000000000000000000000008a9200d14ea700d72003030303030303030303030303030303030303030303030303030303030303039200f2dd6500d2d0d29200d300924e',
        templateSlots: <ContractTemplateSlot>[
          ContractTemplateSlot(
            name: 'auction_kind',
            type: 'Int',
            byteStart: 0,
            byteEnd: 17,
          ),
          ContractTemplateSlot(
            name: 'nft_token',
            type: 'TokenId',
            byteStart: 56,
            byteEnd: 89,
          ),
        ],
      ),
    ],
  ),
];

final RegExp _tplHex64Pattern = RegExp(r'^[0-9a-fA-F]{64}$');
final RegExp _tplEvenHexPattern = RegExp(r'^(?:[0-9a-fA-F]{2})+$');
final RegExp _tplCanonicalIntPattern = RegExp(r'^(?:0|-?[1-9][0-9]*)$');
final BigInt _tplMinInt128 = -(BigInt.one << 127);
final BigInt _tplMaxInt128 = (BigInt.one << 127) - BigInt.one;
const Set<String> _tplFixed32Types = <String>{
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
};

Uint8List? _decodeHexOrNull(String hexStr) {
  if (hexStr.isEmpty ||
      hexStr.length.isOdd ||
      !_tplEvenHexPattern.hasMatch(hexStr)) {
    return null;
  }
  try {
    return Uint8List.fromList(HEX.decode(hexStr));
  } on FormatException {
    return null;
  }
}

Uint8List? _encodeTemplateBindingPush(String type, Object? value) {
  if (type == 'Int' || type == 'Amount') {
    BigInt? parsed;
    if (value is BigInt) {
      parsed = value;
    } else if (value is int) {
      parsed = BigInt.from(value);
    } else if (value is String && _tplCanonicalIntPattern.hasMatch(value)) {
      parsed = BigInt.tryParse(value);
    }
    if (parsed == null || parsed < _tplMinInt128 || parsed > _tplMaxInt128) {
      return null;
    }
    final encoded = encodeLotusInt128(parsed);
    return Uint8List.fromList(<int>[0x10, ...encoded]);
  }
  if (type == 'Bool') {
    if (value is! bool) return null;
    final encoded = encodeLotusInt128(value ? BigInt.one : BigInt.zero);
    return Uint8List.fromList(<int>[0x10, ...encoded]);
  }
  if (_tplFixed32Types.contains(type)) {
    if (value is! String || !_tplHex64Pattern.hasMatch(value)) return null;
    final raw = _decodeHexOrNull(value);
    if (raw == null || raw.length != 32) return null;
    return Uint8List.fromList(<int>[0x20, ...raw]);
  }
  return null;
}

int _compareLe32(Uint8List a, Uint8List b) {
  for (var i = 31; i >= 0; i--) {
    if (a[i] != b[i]) return a[i] - b[i];
  }
  return 0;
}

Uint8List _largestPowerTreeRoot(List<Uint8List> sortedLeaves) {
  if (sortedLeaves.length == 1) return sortedLeaves.single;
  var k = 1;
  while (k * 2 < sortedLeaves.length) {
    k *= 2;
  }
  return branchNode(
    _largestPowerTreeRoot(sortedLeaves.sublist(0, k)),
    _largestPowerTreeRoot(sortedLeaves.sublist(k)),
  );
}

Uint8List? _spliceTemplateMethod(
  ContractTemplateMethod method,
  Map<String, Uint8List> encodedPushes,
) {
  final base = _decodeHexOrNull(method.scriptHex);
  if (base == null) return null;
  final out = BytesBuilder(copy: false);
  var cursor = 0;
  for (final slot in method.templateSlots) {
    if (slot.byteStart < cursor ||
        slot.byteEnd <= slot.byteStart ||
        slot.byteEnd > base.length) {
      return null;
    }
    final push = encodedPushes[slot.name];
    if (push == null) return null;
    if (slot.byteStart > cursor) {
      out.add(base.sublist(cursor, slot.byteStart));
    }
    out.add(push);
    cursor = slot.byteEnd;
  }
  if (cursor < base.length) {
    out.add(base.sublist(cursor));
  }
  return out.toBytes();
}

/// Cryptographically verify that a contract artifact's compiled method scripts
/// and MAST policy root are an EXACT instantiation of an audited PadmaSwap/std
/// covenant template (`IndexedLimitOrder` or `NftAuctionLc2`).
VerifiedKnownContractTemplate? verifyKnownContractTemplate({
  required String contract,
  String? root,
  List<String>? methods,
  Map<String, String>? methodScripts,
  required Map<String, Object?> bindings,
}) {
  if (root == null || !_tplHex64Pattern.hasMatch(root)) return null;
  if (methodScripts == null || methodScripts.isEmpty) return null;
  final expectedRoot = root.toLowerCase();

  final providedScripts = <String, String>{};
  for (final entry in methodScripts.entries) {
    if (!_tplEvenHexPattern.hasMatch(entry.value)) return null;
    providedScripts[entry.key] = entry.value.toLowerCase();
  }
  if (methods != null && methods.isNotEmpty) {
    if (methods.length != providedScripts.length) return null;
    final seen = <String>{};
    for (final m in methods) {
      if (!seen.add(m) || !providedScripts.containsKey(m)) return null;
    }
  }

  for (final tpl in contractApprovalTemplates) {
    if (contract != tpl.contract) continue;
    if (providedScripts.length != tpl.methods.length) continue;
    if (bindings.length != tpl.constructorParams.length) continue;

    final encodedPushes = <String, Uint8List>{};
    var bindingsOk = true;
    for (final param in tpl.constructorParams) {
      if (!bindings.containsKey(param.name)) {
        bindingsOk = false;
        break;
      }
      final push = _encodeTemplateBindingPush(param.type, bindings[param.name]);
      if (push == null) {
        bindingsOk = false;
        break;
      }
      encodedPushes[param.name] = push;
    }
    if (!bindingsOk) continue;

    final leaves = <Uint8List>[];
    var scriptsMatch = true;
    for (final m in tpl.methods) {
      final actualHex = providedScripts[m.name];
      if (actualHex == null) {
        scriptsMatch = false;
        break;
      }
      final expectedScript = _spliceTemplateMethod(m, encodedPushes);
      if (expectedScript == null ||
          HEX.encode(expectedScript).toLowerCase() != actualHex) {
        scriptsMatch = false;
        break;
      }
      leaves.add(branchLeaf(expectedScript));
    }
    if (!scriptsMatch || leaves.isEmpty) continue;

    leaves.sort(_compareLe32);
    final computedRoot = HEX
        .encode(_largestPowerTreeRoot(leaves))
        .toLowerCase();
    if (computedRoot == expectedRoot) {
      return VerifiedKnownContractTemplate(
        templateId: tpl.id,
        kind: tpl.kind,
        contract: tpl.contract,
        root: computedRoot,
      );
    }
  }

  return null;
}

/// Compute `state_hash(num2bin(bidAtoms, 16), bytes32(bidderRootHex))`
/// matching `NftAuctionLc2` and the node's `ContractStateHash`.
String? computeNftAuctionStateRoot(BigInt bidAtoms, String bidderRootHex) {
  if (!_tplHex64Pattern.hasMatch(bidderRootHex)) return null;
  if (bidAtoms < _tplMinInt128 || bidAtoms > _tplMaxInt128) return null;
  final bidderBytes = _decodeHexOrNull(bidderRootHex);
  if (bidderBytes == null || bidderBytes.length != 32) return null;
  final bidBytes = encodeLotusInt128(bidAtoms);
  return HEX
      .encode(stateHash(<List<int>>[bidBytes, bidderBytes]))
      .toLowerCase();
}

/// The mint script of std `MetadataFungibleToken<issuer, metadata_hash, transfer_rules>`.
final RegExp _metadataTokenMintScript = RegExp(
  r'^4e7d20[0-9a-f]{64}bc4f7d20([0-9a-f]{64})92ca697ae2f291617a20([0-9a-f]{64})e8657a20\2e99c656364796a7979794e$',
);

/// The metadata hash in the mint script of a std `MetadataFungibleToken`, or
/// null if the script is another one or not that of [tokenId]: such a token has
/// one method, so its id is the leaf.
String? metadataHashOfMintScript(Object? scriptHex, String tokenId) {
  if (scriptHex is! String) return null;
  final hash = _metadataTokenMintScript
      .firstMatch(scriptHex.toLowerCase())
      ?.group(1);
  if (hash == null) return null;
  final root = HEX.encode(branchLeaf(HEX.decode(scriptHex.toLowerCase())));
  return root == tokenId.toLowerCase() ? hash : null;
}

/// Check whether a compiled P03 script pushes [targetHexLower] via an actual
/// 32-byte push opcode (`PUSH_32` = `0x20` or `PUSHDATA` = `0x4c 0x20`)
/// at a true opcode boundary.
bool scriptPushes32ByteConstant(List<int> scriptBytes, String targetHexLower) {
  if (!_tplHex64Pattern.hasMatch(targetHexLower)) return false;
  final target = _decodeHexOrNull(targetHexLower);
  if (target == null || target.length != 32) return false;

  var pos = 0;
  final total = scriptBytes.length;
  while (pos < total) {
    final op = scriptBytes[pos] & 0xff;
    if (op >= 0x01 && op <= 0x4b) {
      final end = pos + 1 + op;
      if (end > total) return false;
      if (op == 32) {
        var eq = true;
        for (var i = 0; i < 32; i++) {
          if ((scriptBytes[pos + 1 + i] & 0xff) != target[i]) {
            eq = false;
            break;
          }
        }
        if (eq) return true;
      }
      pos = end;
    } else if (op == 0x4c) {
      if (pos + 1 >= total) return false;
      final b = scriptBytes[pos + 1] & 0xff;
      final int len;
      final int hdr;
      if (b < 0xfd) {
        len = b;
        hdr = 2;
      } else if (b == 0xfd) {
        if (pos + 4 > total) return false;
        len =
            (scriptBytes[pos + 2] & 0xff) |
            ((scriptBytes[pos + 3] & 0xff) << 8);
        hdr = 4;
      } else if (b == 0xfe) {
        if (pos + 6 > total) return false;
        len =
            (scriptBytes[pos + 2] & 0xff) |
            ((scriptBytes[pos + 3] & 0xff) << 8) |
            ((scriptBytes[pos + 4] & 0xff) << 16) |
            ((scriptBytes[pos + 5] & 0xff) << 24);
        hdr = 6;
      } else {
        return false;
      }
      final dataStart = pos + hdr;
      final end = dataStart + len;
      if (end > total) return false;
      if (len == 32) {
        var eq = true;
        for (var i = 0; i < 32; i++) {
          if ((scriptBytes[dataStart + i] & 0xff) != target[i]) {
            eq = false;
            break;
          }
        }
        if (eq) return true;
      }
      pos = end;
    } else {
      pos += 1;
    }
  }
  return false;
}

const Map<String, String> _confusableMap = <String, String>{
  '0': 'o',
  '\u03bf': 'o',
  '\u043e': 'o',
  '\u0585': 'o',
  '1': 'i',
  'l': 'i',
  'i': 'i',
  '|': 'i',
  '!': 'i',
  '\u0131': 'i',
  '\u01c0': 'i',
  '\u03b9': 'i',
  '\u0456': 'i',
  '\u0457': 'i',
  '\u04cf': 'i',
  '\u2113': 'i',
  '\u2223': 'i',
  '5': 's',
  '\u0455': 's',
  '7': 't',
  '\u03c4': 't',
  '\u0442': 't',
  'x': 'x',
  '\u00d7': 'x',
  '\u03c7': 'x',
  '\u0445': 'x',
  '\u2179': 'x',
  'p': 'p',
  '\u03c1': 'p',
  '\u0440': 'p',
  'u': 'u',
  '\u03c5': 'u',
  '\u057d': 'u',
  'r': 'r',
  '\u0433': 'r',
  '\u0491': 'r',
  '\u03b1': 'a',
  '\u0430': 'a',
  '\u03b5': 'e',
  '\u0435': 'e',
  '\u03f2': 'c',
  '\u0441': 'c',
};

const Set<String> _nativeCurrencySkeletons = <String>{
  'xpi',
  'txpi',
  'rxpi',
  'iotus',
  'iotusxpi',
  'xpiiotus',
};

final RegExp _ignoredSkeletonCharPattern = RegExp(
  r'[\s\u00a0\u00ad\u0300-\u036f\u061c\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff\-_.,\x27"\x60/\\·•:;$()\[\]{}~^*+=?#@%&]',
);

/// Returns `true` when a token symbol or name is identical to or visually
/// confusable with native Lotus (`XPI`, `tXPI`, `rXPI`, `Lotus`, `XPl`,
/// `XP1`, Cyrillic `ХРІ`, Greek `ΧΡΙ`, `L0tus`, etc.).
bool isNativeCurrencyLookalike(String label) {
  if (label.isEmpty) return false;
  final buf = StringBuffer();
  for (final code in label.runes) {
    final ch = (code >= 0xff01 && code <= 0xff5e)
        ? String.fromCharCode(code - 0xfee0).toLowerCase()
        : String.fromCharCode(code).toLowerCase();
    if (_ignoredSkeletonCharPattern.hasMatch(ch)) continue;
    buf.write(_confusableMap[ch] ?? ch);
  }
  return _nativeCurrencySkeletons.contains(buf.toString());
}
