import { describe, expect, it } from "vitest";
import { pairedMedianDifference, quantile, summarize } from "./benchmark-filters.mjs";

// scripts/benchmark-filters.mjs reports the median and p95 of the times it
// takes; these are its statistics. The requests need a running stack.
describe("summarize", () => {
  it("reports the median and p95 by nearest rank, whatever order the samples came in", () => {
    const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(summarize(samples)).toEqual({ n: 100, median: 50, p95: 95, mean: 50.5, min: 1, max: 100 });
  });

  it("takes the one sample for every statistic", () => {
    expect(summarize([7])).toEqual({ n: 1, median: 7, p95: 7, mean: 7, min: 7, max: 7 });
  });

  it("does not change the list it is given", () => {
    const samples = [3, 1, 2];
    summarize(samples);
    expect(samples).toEqual([3, 1, 2]);
  });

  it("rounds a rank up, so p95 of twenty is the nineteenth", () => {
    expect(quantile(Array.from({ length: 20 }, (_, i) => i + 1), 0.95)).toBe(19);
  });

  it("refuses an empty list", () => {
    expect(() => summarize([])).toThrow("no samples");
  });
});

describe("pairedMedianDifference", () => {
  it("is the median of the differences, with an interval that holds it", () => {
    const a = [10, 12, 11, 15, 9];
    const b = [9, 10, 11, 12, 9];
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const result = pairedMedianDifference(a, b, { resamples: 500, random });
    expect(result.median).toBe(1);
    expect(result.low).toBeLessThanOrEqual(1);
    expect(result.high).toBeGreaterThanOrEqual(1);
  });

  it("puts 0 inside the interval for samples that differ only by noise", () => {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const a = Array.from({ length: 200 }, () => 10 + random());
    const b = Array.from({ length: 200 }, () => 10 + random());
    const { low, high } = pairedMedianDifference(a, b, { random });
    expect(low).toBeLessThan(0);
    expect(high).toBeGreaterThan(0);
  });

  it("excludes 0 from the interval for a real shift", () => {
    let seed = 3;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const b = Array.from({ length: 200 }, () => 10 + random());
    const a = b.map((value) => value + 5 + (random() - 0.5) * 0.2);
    const { median, low, high } = pairedMedianDifference(a, b, { random });
    expect(median).toBeCloseTo(5, 0);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeGreaterThan(low);
  });

  it("refuses lists that are empty or of different lengths", () => {
    expect(() => pairedMedianDifference([], [])).toThrow("paired");
    expect(() => pairedMedianDifference([1], [1, 2])).toThrow("paired");
  });
});
