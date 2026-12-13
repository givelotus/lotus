import 'transaction.dart' show maxOutputBranches, maxOutputPaths;

const _maxOutputBytes = 227;

String? resetOutputTopologyError(int branches, int paths, int bytes) {
  if (branches > maxOutputBranches) return 'reset output branch count';
  if (paths > maxOutputPaths) return 'reset output path count';
  if (bytes > _maxOutputBytes) return 'reset output bytes';
  return null;
}

String? resetSpendTopologyError(int pathIndex, int witnesses) {
  if (pathIndex < 0 || pathIndex >= maxOutputPaths) {
    return 'reset spend path index';
  }
  if (witnesses < 1 || witnesses > maxOutputBranches) {
    return 'reset spend witness count';
  }
  return null;
}
