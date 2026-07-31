/**
 * The statistics feat-019's verdict rests on, checked against values that can
 * be computed by hand.
 *
 * A wrong p-value here does not fail loudly — it produces a confident sentence
 * in a README. So every case below is one whose answer is arithmetic rather
 * than a library's opinion: `2/C(2k, k)` for a perfectly separated task, `1`
 * for a table with no signal, `2 × 2^-d` for a clean sweep of d tasks.
 */

import { describe, expect, test } from "bun:test";
import { choose, fisherExact, holm, signTest } from "../evals/stats";

describe("choose", () => {
  test("the values k = 3 and k = 5 turn on", () => {
    expect(choose(6, 3)).toBe(20n);
    expect(choose(10, 5)).toBe(252n);
    expect(choose(8, 4)).toBe(70n);
  });

  test("degenerate arguments do not throw or wrap", () => {
    expect(choose(5, 0)).toBe(1n);
    expect(choose(5, 5)).toBe(1n);
    expect(choose(5, 6)).toBe(0n);
    expect(choose(5, -1)).toBe(0n);
  });
});

describe("fisherExact", () => {
  test("a task perfectly separated at k = 3 is p = 0.1 — which is why k = 3 is too thin", () => {
    // A/3 vs 0/3 is the strongest signal one task can carry at k = 3, and it
    // still does not clear 0.05. This single number is feat-019's whole reason
    // for raising k.
    expect(fisherExact(3, 0, 0, 3)).toBeCloseTo(2 / 20, 10);
  });

  test("a task perfectly separated at k = 5 clears 0.05", () => {
    expect(fisherExact(5, 0, 0, 5)).toBeCloseTo(2 / 252, 10);
    expect(fisherExact(5, 0, 0, 5)).toBeLessThan(0.05);
  });

  test("k = 4 is the smallest k at which perfect separation clears 0.05", () => {
    expect(fisherExact(3, 0, 0, 3)).toBeGreaterThan(0.05);
    expect(fisherExact(4, 0, 0, 4)).toBeCloseTo(2 / 70, 10);
    expect(fisherExact(4, 0, 0, 4)).toBeLessThan(0.05);
  });

  test("k = 6 is the smallest k at which a task can survive Holm over 14 tasks", () => {
    // This is why feat-019's sweep is k = 6 and not k = 5, and it was found by
    // a dry run over synthetic results rather than by the real ones. The
    // comparison tests 14 tasks per model, so a per-task claim must clear
    // 0.05/14 = 0.00357. k = 5's *best possible* result does not.
    const holmFloor = 0.05 / 14;
    expect(fisherExact(5, 0, 0, 5)).toBeGreaterThan(holmFloor);
    expect(fisherExact(6, 0, 0, 6)).toBeCloseTo(2 / 924, 10);
    expect(fisherExact(6, 0, 0, 6)).toBeLessThan(holmFloor);
  });

  test("identical arms are p = 1, whatever the pass rate", () => {
    expect(fisherExact(5, 0, 5, 0)).toBeCloseTo(1, 10);
    expect(fisherExact(0, 5, 0, 5)).toBeCloseTo(1, 10);
    expect(fisherExact(3, 2, 3, 2)).toBeCloseTo(1, 10);
  });

  test("it is two-sided: swapping the arms does not change the answer", () => {
    expect(fisherExact(5, 0, 1, 4)).toBeCloseTo(fisherExact(1, 4, 5, 0), 10);
    expect(fisherExact(4, 1, 2, 3)).toBeCloseTo(fisherExact(2, 3, 4, 1), 10);
  });

  test("a one-run difference at k = 5 is nowhere near significant", () => {
    // The case the noise caveat exists for: 5/5 against 4/5 looks like a
    // difference and is not one.
    expect(fisherExact(5, 0, 4, 1)).toBeGreaterThan(0.05);
  });

  test("an empty table is p = 1 rather than a crash", () => {
    expect(fisherExact(0, 0, 0, 0)).toBe(1);
  });
});

describe("signTest", () => {
  test("no disagreement is p = 1", () => {
    expect(signTest(0, 0)).toBe(1);
  });

  test("a clean sweep is 2 / 2^d", () => {
    expect(signTest(1, 1)).toBeCloseTo(1, 10);
    expect(signTest(2, 2)).toBeCloseTo(2 / 4, 10);
    expect(signTest(3, 3)).toBeCloseTo(2 / 8, 10);
    expect(signTest(5, 5)).toBeCloseTo(2 / 32, 10);
    // Six discordant tasks all going one way is the first clean sweep that
    // clears 0.05.
    expect(signTest(6, 6)).toBeCloseTo(2 / 64, 10);
    expect(signTest(6, 6)).toBeLessThan(0.05);
    expect(signTest(5, 5)).toBeGreaterThan(0.05);
  });

  test("an even split is p = 1", () => {
    expect(signTest(2, 4)).toBeCloseTo(1, 10);
    expect(signTest(3, 6)).toBeCloseTo(1, 10);
  });

  test("it is two-sided: which arm won does not change the answer", () => {
    expect(signTest(6, 7)).toBeCloseTo(signTest(1, 7), 10);
    expect(signTest(8, 9)).toBeCloseTo(signTest(1, 9), 10);
  });
});

describe("holm", () => {
  test("one test is plain alpha", () => {
    expect(holm([0.04])).toEqual([true]);
    expect(holm([0.06])).toEqual([false]);
  });

  test("the smallest p is judged against alpha/m, not alpha", () => {
    // 0.02 would pass on its own and does not survive a family of 14 — which
    // is the whole point, since feat-019 tests 14 tasks per model.
    const ps = [0.02, ...Array.from({ length: 13 }, () => 0.9)];
    expect(holm(ps)[0]).toBe(false);
    expect(holm([0.003, ...Array.from({ length: 13 }, () => 0.9)])[0]).toBe(true);
  });

  test("it is a step-down: once one is retained, every larger p is retained too", () => {
    // Both raw p's are under 0.05 and neither survives, because the smallest is
    // judged against 0.05/2 = 0.025 and fails — at which point Holm stops. This
    // is the property that makes the correction valid, and it is the reason a
    // task with p = 0.03 does not get quoted as a finding.
    expect(holm([0.03, 0.031], 0.05)).toEqual([false, false]);

    // And the ordering really is by p, not by position: the small one leads.
    expect(holm([0.4, 0.001, 0.002], 0.05)).toEqual([false, true, true]);
  });

  test("results come back in input order, not sorted order", () => {
    const survives = holm([0.9, 0.001, 0.5], 0.05);
    expect(survives).toEqual([false, true, false]);
  });
});
