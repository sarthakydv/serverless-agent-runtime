/**
 * The three statistics feat-019 is allowed to quote, and nothing else.
 *
 * Written **before the sweep ran**, for the same reason feat-018 wrote its
 * checkers before its tasks: a test chosen after seeing the numbers is a test
 * chosen because of the numbers. What is here is what the comparison gets to
 * say; if none of it clears, the finding is "within noise" and that is the
 * finding.
 *
 * Everything is exact integer arithmetic over `BigInt`. There is no normal
 * approximation anywhere: n is 15 tasks and k is single digits, which is
 * exactly the regime where an approximation is both unnecessary and wrong.
 */

/** n choose r, exactly. */
export function choose(n: number, r: number): bigint {
  if (r < 0 || r > n) return 0n;
  const k = Math.min(r, n - r);
  let out = 1n;
  for (let i = 0n; i < BigInt(k); i++) {
    out = (out * (BigInt(n) - i)) / (i + 1n);
  }
  return out;
}

/**
 * Two-sided Fisher exact p for one task's 2×2 table.
 *
 *              passed  failed
 *   arm A         a       b
 *   arm B         c       d
 *
 * This is the right test for *one task*: the k runs of a task in one arm are
 * independent repetitions of the same Bernoulli trial, which is precisely
 * Fisher's model. It is **not** valid pooled across tasks — 15 tasks are not
 * 15 draws from one urn — and {@link signTest} is what is used there instead.
 *
 * Two-sided by summing every table at least as extreme as the observed one,
 * measured by hypergeometric probability. That is the conventional definition
 * and it is stated because the one-sided version would be a choice made in
 * feat-019's favour.
 */
export function fisherExact(a: number, b: number, c: number, d: number): number {
  const rowA = a + b;
  const rowB = c + d;
  const colPass = a + c;
  const total = rowA + rowB;
  if (total === 0) return 1;

  const denominator = choose(total, colPass);
  if (denominator === 0n) return 1;

  const probabilityOf = (x: number): number => {
    const numerator = choose(rowA, x) * choose(rowB, colPass - x);
    return Number(numerator) / Number(denominator);
  };

  const observed = probabilityOf(a);
  // A floating tolerance, because `probabilityOf` divides two exact BigInts
  // into a double and two mathematically equal tables can land a few ulps
  // apart. Without it a symmetric table's mirror image is sometimes excluded
  // and the p halves.
  const tolerance = observed * 1e-9;

  let p = 0;
  const low = Math.max(0, colPass - rowB);
  const high = Math.min(rowA, colPass);
  for (let x = low; x <= high; x++) {
    const probability = probabilityOf(x);
    if (probability <= observed + tolerance) p += probability;
  }
  return Math.min(1, p);
}

/**
 * Two-sided exact sign test over the tasks the two arms disagreed on.
 *
 * The arm-level question is "did arm A win more tasks than arm B", and the unit
 * of independence is the **task**, not the run: the same task run k times in
 * one arm is one measurement repeated, and pooling its runs into a 2×2 would
 * count k correlated observations as k independent ones and manufacture
 * significance out of nothing. So ties are discarded, the discordant tasks are
 * counted, and the null is that each is a coin flip.
 *
 * `wins` is how many of `discordant` went to one named arm.
 */
export function signTest(wins: number, discordant: number): number {
  if (discordant === 0) return 1;
  const total = 2 ** discordant;
  const extreme = Math.min(wins, discordant - wins);
  let tail = 0n;
  for (let i = 0; i <= extreme; i++) tail += choose(discordant, i);
  return Math.min(1, (2 * Number(tail)) / total);
}

/**
 * Holm–Bonferroni: which of `pValues` survive at `alpha` once the family is
 * accounted for.
 *
 * feat-019 tests up to 14 tasks per model. At alpha = 0.05 and 14 independent
 * tests, the chance of at least one false positive is 1 − 0.95¹⁴ ≈ 51 %, so an
 * uncorrected "this task differs significantly" is close to a coin flip. Holm
 * rather than plain Bonferroni because it is uniformly more powerful and no
 * less valid.
 *
 * Returns a boolean per input p, in the input's order.
 */
export function holm(pValues: number[], alpha = 0.05): boolean[] {
  const order = pValues
    .map((p, index) => ({ p, index }))
    .sort((x, y) => x.p - y.p);
  const survives = new Array<boolean>(pValues.length).fill(false);
  const m = pValues.length;
  for (let rank = 0; rank < m; rank++) {
    const entry = order[rank]!;
    if (entry.p <= alpha / (m - rank)) {
      survives[entry.index] = true;
    } else {
      // Holm stops at the first failure; everything less significant fails too.
      break;
    }
  }
  return survives;
}
