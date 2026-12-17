import 'package:hex/hex.dart';
import 'package:sprintf/sprintf.dart';

import '../exceptions.dart';
import './signed_unlock_builder.dart';
import './locking_script_builder.dart';
import './unlocking_script_builder.dart';
import '../script/bchscript.dart';
import '../signature.dart';
import '../publickey.dart';

mixin P2PKLockMixin on P2PKLockBuilderBase implements LockingScriptBuilder {
  @override
  BCHScript getScriptPubkey() {
    var pubKeySize = HEX.decode(signerPubkey.toString()).length;
    var scriptString = sprintf('%s 0x%s OP_CHECKSIG', [
      pubKeySize,
      signerPubkey.toString(),
    ]);

    return BCHScript.fromString(scriptString);
  }
}

abstract class P2PKLockBuilderBase implements LockingScriptBuilder {
  BCHPublicKey signerPubkey;

  P2PKLockBuilderBase(this.signerPubkey);

  // BCHScript get scriptPubkey => getScriptPubkey();

  @override
  void fromScript(BCHScript script) {
    var chunkList = script.chunks;

    if (chunkList.length != 2) {
      throw ScriptException(
        'Wrong number of data elements for P2PK ScriptPubkey',
      );
    }

    signerPubkey = BCHPublicKey.fromDER(chunkList[0].buf);
  }
}

class P2PKLockBuilder extends P2PKLockBuilderBase with P2PKLockMixin {
  P2PKLockBuilder(super.signerPubkey);
}

mixin P2PKUnlockMixin on P2PKUnlockBuilderBase
    implements UnlockingScriptBuilder {
  @override
  BCHScript getScriptSig() {
    if (signatures.isEmpty) {
      return BCHScript();
    }

    var signatureSize = HEX.decode(signatures[0].toTxFormat()).length;
    var scriptString = sprintf('%s 0x%s', [
      signatureSize,
      signatures[0].toTxFormat(),
    ]);

    return BCHScript.fromString(scriptString);
  }
}

abstract class P2PKUnlockBuilderBase extends SignedUnlockBuilder
    implements UnlockingScriptBuilder {
  P2PKUnlockBuilderBase();

  @override
  List<BCHSignature> signatures = <BCHSignature>[];

  BCHScript? get scriptSig => getScriptSig();

  @override
  void fromScript(BCHScript? script) {
    throw UnimplementedError();
  }
}

class P2PKUnlockBuilder extends P2PKUnlockBuilderBase with P2PKUnlockMixin {
  P2PKUnlockBuilder() : super();
}
