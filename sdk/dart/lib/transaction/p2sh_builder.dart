import 'package:hex/hex.dart';
import 'package:sprintf/sprintf.dart';

import '../exceptions.dart';
import './signed_unlock_builder.dart';
import './locking_script_builder.dart';
import './unlocking_script_builder.dart';
import '../script/bchscript.dart';
import '../signature.dart';
import '../encoding/utils.dart';

/// ** P2PMS (multisig) locking Script (output script / scriptPubkey) ***
mixin P2SHLockMixin on P2SHLockBuilderBase implements LockingScriptBuilder {
  @override
  BCHScript getScriptPubkey() {
    // OP_HASH160 <the script hash> OP_EQUAL
    if (scriptHash.isEmpty) {
      return BCHScript();
    }

    var hashHex = HEX.decode(scriptHash);
    var script = sprintf('OP_HASH160 %s 0x%s OP_EQUAL', [
      hashHex.length,
      scriptHash,
    ]);

    return BCHScript.fromString(script);
  }
}

abstract class P2SHLockBuilderBase implements LockingScriptBuilder {
  String scriptHash;

  P2SHLockBuilderBase(this.scriptHash);

  /// In this case our fromScript() method won't assume that we are being passed
  /// a P2SH formatted script. I.e. the usual format of `OP_HASH160 <hash> OP_EQUAL`
  /// won't be assumed.
  ///
  /// [script] - Arbitrary script for which we want to generate a P2SH locking script
  @override
  void fromScript(BCHScript script) {
    // create a hash of the serialized script
    var hash = hash160(HEX.decode(script.toHex()));

    scriptHash = HEX.encode(hash);
  }
}

class P2SHLockBuilder extends P2SHLockBuilderBase with P2SHLockMixin {
  P2SHLockBuilder(super.hash);
}

/// P2SH unlocking Script
mixin P2SHUnlockMixin on P2SHUnlockBuilderBase
    implements UnlockingScriptBuilder {
  @override
  BCHScript? getScriptSig() {
    return script;
  }
}

/// Signatures are injected by the framework when you call Transaction().signInput()
/// Make consecutive calls to the signInput() function to had the signatures
/// added to the [SignedUnlockBuilder] instance associated with the [Transaction].
///
abstract class P2SHUnlockBuilderBase extends SignedUnlockBuilder
    implements UnlockingScriptBuilder {
  @override
  List<BCHSignature> signatures = <BCHSignature>[];

  BCHScript? script;

  P2SHUnlockBuilderBase();

  @override
  void fromScript(BCHScript? script) {
    if (script != null) {
      this.script = script;
    } else {
      throw ScriptException('Invalid Script or Malformed Script.');
    }
  }

  BCHScript? get scriptSig => getScriptSig();
}

class P2SHUnlockBuilder extends P2SHUnlockBuilderBase with P2SHUnlockMixin {
  P2SHUnlockBuilder() : super();
}
