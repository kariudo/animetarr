import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentSeason, isFarAhead, neighbour, parseSeason, seasonLabel } from "./season";

const on = (month: number) => new Date(2026, month - 1, 15);

describe("currentSeason", () => {
  it.each([
    [1, "Winter 2026"],
    [2, "Winter 2026"],
    [3, "Spring 2026"],
    [5, "Spring 2026"],
    [6, "Summer 2026"],
    [8, "Summer 2026"],
    [9, "Fall 2026"],
    [11, "Fall 2026"],
    [12, "Winter 2027"],
  ])("in month %i is %s", (month, expected) => {
    expect(seasonLabel(currentSeason(on(month)))).toBe(expected);
  });
});

describe("isFarAhead", () => {
  it("warns of seasons after the next one, also in the same year", () => {
    const winter = on(1);
    expect(isFarAhead({ year: 2026, name: "spring" }, winter)).toBe(false);
    expect(isFarAhead({ year: 2026, name: "summer" }, winter)).toBe(true);
    expect(isFarAhead({ year: 2026, name: "fall" }, winter)).toBe(true);
  });

  it("does not warn of the next season when that is next year", () => {
    const fall = on(10);
    expect(isFarAhead({ year: 2027, name: "winter" }, fall)).toBe(false);
    expect(isFarAhead({ year: 2027, name: "spring" }, fall)).toBe(true);
    expect(isFarAhead({ year: 2020, name: "fall" }, fall)).toBe(false);
  });
});

describe("the available seasons", () => {
  beforeEach(() => void vi.useFakeTimers({ now: on(12), toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("go from one to the next across years, up to the end", () => {
    expect(neighbour({ year: 2026, name: "fall" }, 1)).toEqual({ year: 2027, name: "winter" });
    expect(neighbour({ year: 2026, name: "winter" }, -1)).toEqual({ year: 2025, name: "fall" });
    expect(neighbour({ year: 1940, name: "winter" }, -1)).toBeUndefined();
    expect(neighbour({ year: 2028, name: "fall" }, 1)).toBeUndefined();
  });

  it("are recognised in an address", () => {
    expect(parseSeason("2026", "Fall")).toEqual({ year: 2026, name: "fall" });
    for (const [year, name] of [["2026", "autumn"], ["1939", "fall"], ["2029", "fall"], ["x", "fall"]]) {
      expect(parseSeason(year, name)).toBeUndefined();
    }
  });
});
