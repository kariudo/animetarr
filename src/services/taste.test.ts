import { describe, expect, it } from "vitest";

import { Taste } from "./taste";
import type { Traits } from "./traits";

const show = (genres: string[], tags: string[] = [], studios: number[] = []): Traits => ({
  genres,
  tags: tags.map((name) => [name, 90]),
  studios,
  source: "MANGA",
  isSettled: true,
});
const times = (count: number, one: Traits) => Array.from({ length: count }, () => one);

const CALM = show(["Slice of Life"], ["Iyashikei", "Male Protagonist"], [2]);
const SPACE = show(["Sci-Fi", "Action"], ["Space", "Male Protagonist"]);
const ACTION = show(["Action", "Comedy"], ["Male Protagonist"]);

describe("Taste", () => {
  it("goes by what is more common than usual, and not by what is most common", () => {
    // Action and comedy are in most of them, but also in most shows anywhere.
    const calm = new Taste([...times(30, ACTION), ...times(25, CALM)]);
    const space = new Taste([...times(30, ACTION), ...times(25, SPACE)]);
    expect(calm.rate(CALM).fit).toBeGreaterThan(calm.rate(ACTION).fit + 0.1);
    expect(calm.rate(ACTION).fit).toBeGreaterThan(calm.rate(SPACE).fit);
    expect(space.rate(SPACE).fit).toBeGreaterThan(space.rate(CALM).fit + 0.2);
  });

  it("tells what they have in common, and how many have all of it", () => {
    const taste = new Taste([...times(30, ACTION), ...times(20, CALM), ...times(9, show(["Slice of Life"]))]);
    const { common, studios } = taste.rate(CALM);
    expect(common?.names.toSorted()).toEqual(["Iyashikei", "Slice of Life"]);
    expect(common?.count).toBe(20);
    expect(studios).toEqual([{ id: 2, count: 20 }]);
  });

  it("claims nothing for a show that nothing is known about, or because of one or two", () => {
    const taste = new Taste([...times(40, ACTION), ...times(2, CALM)]);
    expect(taste.rate({ ...show([]), source: null })).toEqual({ fit: 0.5, common: null, studios: [] });
    expect(taste.rate(CALM)).toMatchObject({ common: null, studios: [] });
  });
});
