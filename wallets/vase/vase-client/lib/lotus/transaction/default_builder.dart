import 'signed_unlock_builder.dart';
import 'locking_script_builder.dart';
import 'unlocking_script_builder.dart';
import '../script/bchscript.dart';
import '../signature.dart';

mixin DefaultLockMixin on DefaultLockBuilderBase
    implements LockingScriptBuilder {
  @override
  BCHScript getScriptPubkey() {
    return script;
  }
}

abstract class DefaultLockBuilderBase implements LockingScriptBuilder {
  BCHScript _script = BCHScript();
  DefaultLockBuilderBase();

  BCHScript get scriptPubkey => getScriptPubkey();

  @override
  void fromScript(BCHScript script) {
    _script = script;
  }

  BCHScript get script => _script;
}

class DefaultLockBuilder extends DefaultLockBuilderBase with DefaultLockMixin {
  DefaultLockBuilder() : super();
}

mixin DefaultUnlockMixin on DefaultUnlockBuilderBase
    implements UnlockingScriptBuilder {
  @override
  BCHScript? getScriptSig() {
    return script;
  }
}

abstract class DefaultUnlockBuilderBase extends SignedUnlockBuilder
    implements UnlockingScriptBuilder {
  BCHScript? _script = BCHScript();

  DefaultUnlockBuilderBase();

  @override
  List<BCHSignature> signatures = <BCHSignature>[];

  BCHScript? get scriptSig => getScriptSig();

  @override
  void fromScript(BCHScript? script) {
    _script = script;
  }

  BCHScript? get script => _script;
}

class DefaultUnlockBuilder extends DefaultUnlockBuilderBase
    with DefaultUnlockMixin {
  DefaultUnlockBuilder() : super();
}
