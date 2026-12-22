import 'dart:convert';

import '../exceptions.dart';
import '../script/opcodes.dart';
import '../script/bchscript.dart';
import './locking_script_builder.dart';
import 'dart:math';
import 'package:hex/hex.dart';
import 'package:sprintf/sprintf.dart';

mixin DataLockMixin on DataLockBuilderBase implements LockingScriptBuilder {
  @override
  BCHScript getScriptPubkey() {
    if (dataStack.isEmpty) {
      return BCHScript.fromString('OP_FALSE OP_RETURN');
    }

    var scriptPubkey = 'OP_FALSE OP_RETURN';

    for (final entry in dataStack) {
      if (HEX.encode(entry).isNotEmpty) {
        int opcodenum;
        var len = entry.length;

        if (len >= 0 && len < OpCodes.OP_PUSHDATA1) {
          opcodenum = len;
        } else if (len < pow(2, 8)) {
          opcodenum = OpCodes.OP_PUSHDATA1;
        } else if (len < pow(2, 16)) {
          opcodenum = OpCodes.OP_PUSHDATA2;
        } else if (len < pow(2, 32)) {
          opcodenum = OpCodes.OP_PUSHDATA4;
        } else {
          throw ScriptException("You can't push that much data");
        }

        var encodedData = HEX.encode(entry);

        if (len < OpCodes.OP_PUSHDATA1) {
          scriptPubkey = scriptPubkey + sprintf(' %s 0x%s', [len, encodedData]);
        } else {
          scriptPubkey =
              scriptPubkey +
              sprintf(' %s %s 0x%s', [opcodenum, len, encodedData]);
        }
      }
    }

    return BCHScript.fromString(scriptPubkey);
  }
}

/// Provides locking script (scriptPubkey) functionality for a
/// data output script. Data outputs are represented by a script
/// which makes an Output *permanently* unspendable, and the output script has
/// the following format:
///
///    `OP_FALSE OP_RETURN <pushdata block>`
///
abstract class DataLockBuilderBase implements LockingScriptBuilder {
  List<List<int>> dataStack = [];

  DataLockBuilderBase(List<int> dataBuffer) {
    dataStack.add(dataBuffer);
  }

  /// Deserializes a Data Output from the provided Script
  ///
  /// The Data Output is expected to have the format :
  ///    `OP_FALSE OP_RETURN <data 1> <data 2> <data n>`
  ///
  @override
  void fromScript(BCHScript script) {
    if (script.chunks.length == 3) {
      var chunks = script.chunks;

      // strip OP_FALSE OP_RETURN and add all data blocks to the stack
      if (chunks[0].opcodenum == OpCodes.OP_FALSE &&
          chunks[1].opcodenum == OpCodes.OP_RETURN) {
        for (var i = 2; i < chunks.length; i++) {
          if (chunks[i].opcodenum! > OpCodes.OP_PUSHDATA4) {
            throw ScriptException(
              'Only data pushes allowed. Consider doing '
              'a custom LockBuilder if you have a niche use case for data. ',
            );
          }

          dataStack.add(chunks[i].buf);
        }
      }
    } else {
      throw ScriptException('Invalid Script or Malformed Data Script.');
    }
  }

  void addText(String text) {
    dataStack.add(utf8.encode(text));
  }

  void addBuffer(List<int> buffer) {
    dataStack.add(buffer);
  }
}

class DataLockBuilder extends DataLockBuilderBase with DataLockMixin {
  DataLockBuilder(super.data);
}
