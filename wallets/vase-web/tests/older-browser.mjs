/** Runs `run` as in Safari before 17.4, Chrome before 116 and Firefox before 124, which Vase is built for too: they have no `AbortSignal.any`. */
export async function withoutAnySignal(run) {
  const { any } = AbortSignal;
  AbortSignal.any = undefined;
  try {
    await run();
  } finally {
    AbortSignal.any = any;
  }
}
