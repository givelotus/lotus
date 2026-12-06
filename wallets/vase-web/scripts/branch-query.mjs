export const MAX_NATIVE_BRANCH_ROOTS = 64;
export const MAX_NATIVE_BRANCH_BODY_BYTES = 8_192;

export function validBranchQuery(body, native) {
  try {
    const query = JSON.parse(body.toString('utf8'));
    if (!query || typeof query !== 'object' || Array.isArray(query)) return false;
    const allowedKeys = native
      ? ['any_branch', 'page_size', 'cursor', 'include_burn']
      : ['any_branch', 'page_size', 'cursor'];
    const maxRoots = native ? MAX_NATIVE_BRANCH_ROOTS : 1;
    return Object.keys(query).every((key) => allowedKeys.includes(key))
      && Array.isArray(query.any_branch)
      && query.any_branch.length >= 1
      && query.any_branch.length <= maxRoots
      && query.any_branch.every((root) => typeof root === 'string' && /^[0-9a-f]{64}$/.test(root))
      && (native ? typeof query.page_size === 'string' && /^(?:[1-9][0-9]?|100)$/.test(query.page_size)
        : Number.isInteger(query.page_size) && query.page_size > 0 && query.page_size <= 100)
      && (query.cursor === undefined || (typeof query.cursor === 'string' && query.cursor.length <= (native ? 2_048 : 1_024)))
      && (query.include_burn === undefined || typeof query.include_burn === 'boolean');
  } catch {
    return false;
  }
}
