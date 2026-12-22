import 'lotus_index.pb.dart';

void requireCompleteConfirmedCoverage(BranchQueryResponse page) {
  final coverage = page.coverage;
  if (!page.hasSnapshot() ||
      !page.hasCoverage() ||
      !coverage.complete ||
      coverage.scope != 'canonical_confirmed' ||
      !coverage.fromHeight.isZero ||
      coverage.throughHeight != page.snapshot.height) {
    throw StateError('Chronik returned incomplete payment data');
  }
}
