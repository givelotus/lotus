import 'dart:io';

import 'package:flutter/services.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/utils/currency.dart';

const txCsvHeader =
    'date_utc,date_local,direction,amount_xpi,status,counterparty,tag,note,txid,reference_avu_per_xpi,value_avu,reference_avu_per_usd,reference_usd_per_xpi,value_usd';

const _shareChannel = MethodChannel('net.lotus.vase/share');
const _formulaPrefixChars = {'=', '+', '-', '@', '\t', '\r'};

/// Neutralizes spreadsheet formula injection (CSV injection) and applies
/// strict RFC 4180 quoting/escaping for commas, quotes, and newlines.
String escapeCsvField(String raw, {bool preventFormulaInjection = true}) {
  var value = raw;
  if (preventFormulaInjection &&
      value.isNotEmpty &&
      _formulaPrefixChars.contains(value[0])) {
    value = "'$value";
  }
  final needsQuotes =
      value.contains(',') ||
      value.contains('"') ||
      value.contains('\n') ||
      value.contains('\r');
  if (!needsQuotes) return value;
  final escaped = value.replaceAll('"', '""');
  return '"$escaped"';
}

String _formatSignedDecimalXpi(BigInt signedAtoms) {
  final negative = signedAtoms < BigInt.zero;
  final absAtoms = negative ? -signedAtoms : signedAtoms;
  final plain = satsToLotus(absAtoms);
  if (signedAtoms == BigInt.zero) return '0';
  return negative ? '-$plain' : plain;
}

String _formatReferenceRate(double rate) {
  final fixed = rate.toStringAsFixed(8).replaceFirst(RegExp(r'0+$'), '');
  return fixed.endsWith('.') ? fixed.substring(0, fixed.length - 1) : fixed;
}

/// Builds a tax-ready RFC 4180 CSV string with formula-injection protection.
String buildTransactionsCsv(
  List<WalletLedgerEntry> entries, {
  TxNotesStore? notesStore,
}) {
  final buffer = StringBuffer()..write('$txCsvHeader\r\n');
  for (final entry in entries) {
    final utcIso = entry.timestamp?.toUtc().toIso8601String() ?? '';
    final localIso = entry.timestamp?.toLocal().toIso8601String() ?? '';
    final direction = entry.amountAtoms >= BigInt.zero ? 'in' : 'out';
    final amountXpi = _formatSignedDecimalXpi(entry.amountAtoms);
    final status = entry.pending ? 'pending' : 'confirmed';
    final counterparty = entry.counterpartyLabel ?? '';
    final ann = notesStore?.annotationFor(entry.txid);
    final tag = ann?.tag ?? '';
    final note = ann?.note ?? entry.memo ?? '';
    final signedXpi = entry.amountAtoms.toDouble() / lotusUnit.toDouble();
    final avuPerXpi = ann?.referenceAvuPerXpi;
    final hasAvuPerXpi =
        avuPerXpi != null && avuPerXpi.isFinite && avuPerXpi > 0;
    final refAvuPerXpiStr = hasAvuPerXpi ? _formatReferenceRate(avuPerXpi) : '';
    final valueAvuStr = hasAvuPerXpi
        ? _formatReferenceRate(signedXpi * avuPerXpi)
        : '';

    final avuPerUsd = ann?.referenceAvuPerUsd;
    final hasAvuPerUsd =
        avuPerUsd != null && avuPerUsd.isFinite && avuPerUsd > 0;
    final refAvuPerUsdStr = hasAvuPerUsd ? _formatReferenceRate(avuPerUsd) : '';

    final usdPerXpi = ann?.effectiveUsdPerXpi;
    final hasUsdRate =
        usdPerXpi != null && usdPerXpi.isFinite && usdPerXpi > 0;
    final refUsdPerXpiStr = hasUsdRate ? _formatReferenceRate(usdPerXpi) : '';
    final valueUsdStr = hasUsdRate
        ? (signedXpi * usdPerXpi).toStringAsFixed(2)
        : '';

    final row = [
      escapeCsvField(utcIso, preventFormulaInjection: false),
      escapeCsvField(localIso, preventFormulaInjection: false),
      escapeCsvField(direction, preventFormulaInjection: false),
      escapeCsvField(amountXpi, preventFormulaInjection: false),
      escapeCsvField(status, preventFormulaInjection: false),
      escapeCsvField(counterparty),
      escapeCsvField(tag),
      escapeCsvField(note),
      escapeCsvField(entry.txid, preventFormulaInjection: false),
      escapeCsvField(refAvuPerXpiStr, preventFormulaInjection: false),
      escapeCsvField(valueAvuStr, preventFormulaInjection: false),
      escapeCsvField(refAvuPerUsdStr, preventFormulaInjection: false),
      escapeCsvField(refUsdPerXpiStr, preventFormulaInjection: false),
      escapeCsvField(valueUsdStr, preventFormulaInjection: false),
    ].join(',');
    buffer.write('$row\r\n');
  }
  return buffer.toString();
}

enum TxCsvExportMethod { shareSheet, clipboardFallback }

class TxCsvExportResult {
  const TxCsvExportResult({
    required this.method,
    required this.csv,
    this.filePath,
  });

  final TxCsvExportMethod method;
  final String csv;
  final String? filePath;
}

/// Writes the RFC 4180 CSV to a temporary file and opens the native OS Share
/// Sheet (for AirDrop / Files), falling back cleanly to copying CSV to the
/// clipboard when the platform share channel is unavailable.
Future<TxCsvExportResult> exportTransactionsCsv(
  List<WalletLedgerEntry> entries, {
  TxNotesStore? notesStore,
  Future<bool> Function(String filePath, String csv)? onShareFile,
  DateTime? now,
}) async {
  final csv = buildTransactionsCsv(entries, notesStore: notesStore);
  final ts = (now ?? DateTime.now()).toUtc();
  final stamp =
      '${ts.year}${ts.month.toString().padLeft(2, '0')}${ts.day.toString().padLeft(2, '0')}-'
      '${ts.hour.toString().padLeft(2, '0')}${ts.minute.toString().padLeft(2, '0')}${ts.second.toString().padLeft(2, '0')}';

  String? filePath;
  try {
    final file = File('${Directory.systemTemp.path}/vase-transactions-$stamp.csv');
    await file.writeAsString(csv, flush: true);
    filePath = file.path;
    final shared = onShareFile != null
        ? await onShareFile(filePath, csv)
        : (await _shareChannel.invokeMethod<bool>('shareFile', {
            'path': filePath,
            'mimeType': 'text/csv',
            'subject': 'Vase Lotus (XPI) Transactions',
          })) ==
              true;
    if (shared) {
      return TxCsvExportResult(
        method: TxCsvExportMethod.shareSheet,
        csv: csv,
        filePath: filePath,
      );
    }
  } catch (_) {
    // Fall back to clipboard when native share sheet is unavailable.
  }

  await Clipboard.setData(ClipboardData(text: csv));
  return TxCsvExportResult(
    method: TxCsvExportMethod.clipboardFallback,
    csv: csv,
    filePath: filePath,
  );
}
