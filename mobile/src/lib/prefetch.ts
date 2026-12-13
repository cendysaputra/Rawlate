// Reader prefetch window

/** Pages around the current one, nearest first. */
export function nearbyPages(indices: number[], current: number, ahead = 3, behind = 1): number[] {
  const pos = indices.indexOf(current);
  if (pos < 0) return indices.slice(0, ahead + 1);
  const out: number[] = [indices[pos]];
  for (let step = 1; step <= Math.max(ahead, behind); step++) {
    if (step <= ahead && pos + step < indices.length) out.push(indices[pos + step]);
    if (step <= behind && pos - step >= 0) out.push(indices[pos - step]);
  }
  return out;
}
