import { describe, expect, test } from "bun:test";
import { groupByGap } from "../src/probe";

/**
 * TEMPORARY, with `src/probe.ts`. The grouping is the step that turns raw
 * arrivals into the "~16 KB block" claim, so it gets a test — a bug here would
 * invent or erase a block and the conclusion is load-bearing for feat-007.
 */
describe("groupByGap", () => {
  test("a smooth stream is one block per chunk only if gaps exceed the threshold", () => {
    const chunks = [
      { at: 0, bytes: 10 },
      { at: 300, bytes: 10 },
      { at: 600, bytes: 10 },
    ];
    expect(groupByGap(chunks, 50).map((b) => b.at)).toEqual([0, 300, 600]);
  });

  test("chunks within the threshold collapse into one block", () => {
    const chunks = [
      { at: 10, bytes: 100 },
      { at: 20, bytes: 200 },
      { at: 55, bytes: 300 },
    ];
    expect(groupByGap(chunks, 50)).toEqual([
      { at: 10, endedAt: 55, chunks: 3, bytes: 600 },
    ]);
  });

  test("the shape the local finding was read off: bursts separated by seconds", () => {
    const burst = (start: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ at: start + i, bytes: 128 }));
    const chunks = [...burst(9801, 120), ...burst(17131, 146)];

    const blocks = groupByGap(chunks, 50);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ at: 9801, chunks: 120, bytes: 15360 });
    expect(blocks[1]).toMatchObject({ at: 17131, chunks: 146, bytes: 18688 });
  });

  test("the gap is measured from the previous chunk, not the block start", () => {
    // A long slow drip is one block: each chunk is within 50 ms of the last,
    // even though the block spans 200 ms.
    const chunks = [
      { at: 0, bytes: 1 },
      { at: 40, bytes: 1 },
      { at: 80, bytes: 1 },
      { at: 200, bytes: 1 },
    ];
    expect(groupByGap(chunks, 50).map((b) => b.chunks)).toEqual([3, 1]);
  });

  test("no chunks, no blocks", () => {
    expect(groupByGap([], 50)).toEqual([]);
  });
});
