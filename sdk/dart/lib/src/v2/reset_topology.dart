// These bounds apply when signing for the reset profile. The commissioned
// wire codec also reads transactions produced under the historical bounds.
const _maxOutputBranches = 4;
const _maxOutputPaths = 6;
const _maxOutputBytes = 227;

String? resetOutputTopologyError(int branches, int paths, int bytes) {
  if (branches > _maxOutputBranches) return 'reset output branch count';
  if (paths > _maxOutputPaths) return 'reset output path count';
  if (bytes > _maxOutputBytes) return 'reset output bytes';
  return null;
}

String? resetSpendTopologyError(int pathIndex, int witnesses) {
  if (pathIndex < 0 || pathIndex >= _maxOutputPaths) {
    return 'reset spend path index';
  }
  if (witnesses < 1 || witnesses > _maxOutputBranches) {
    return 'reset spend witness count';
  }
  return null;
}
