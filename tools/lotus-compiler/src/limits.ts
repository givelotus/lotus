/** Chain limits shared by modules that must stay free of the compiler's heavier imports. */

/** C16a: MAX_MONEY = 2^62 atoms bounds every amount, native or token. */
export const MAX_MONEY = 1n << 62n;
