const MAX_BLOCKS_WHILE_READING = 100;

/**
 * Decides whether a reading whose view has expired may start again. Anyone can send coins to an address,
 * so reading them can take longer than the time to the next block, and a block ends the view that all pages
 * belong to. A new view is a new block, and the reading starts again. Only a node that shows no new view
 * uses up the `attempts`.
 */
export function readAgain(attempts) {
  let last;
  let left = attempts;
  let blocks = 0;
  return (view) => {
    if (view !== undefined && view !== last) {
      last = view;
      left = attempts;
      blocks += 1;
    }
    left -= 1;
    return left > 0 && blocks <= MAX_BLOCKS_WHILE_READING;
  };
}
