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
const tasteOf = (...library: Traits[]) => new Taste(new Map(library.entries()));

const CALM = show(["Slice of Life"], ["Iyashikei", "Male Protagonist"], [2]);
const SPACE = show(["Sci-Fi", "Action"], ["Space", "Male Protagonist"]);
const ACTION = show(["Action", "Comedy"], ["Male Protagonist"]);

describe("Taste", () => {
  it("goes by what is more common than usual, and not by what is most common", () => {
    // Action and comedy are in most of them, but also in most shows anywhere.
    const calm = tasteOf(...times(30, ACTION), ...times(25, CALM));
    const space = tasteOf(...times(30, ACTION), ...times(25, SPACE));
    expect(calm.rate(CALM).fit).toBeGreaterThan(calm.rate(ACTION).fit + 0.1);
    expect(calm.rate(ACTION).fit).toBeGreaterThan(calm.rate(SPACE).fit);
    expect(space.rate(SPACE).fit).toBeGreaterThan(space.rate(CALM).fit + 0.2);
  });

  it("tells what they have in common, and how many have all of it", () => {
    const taste = tasteOf(...times(30, ACTION), ...times(20, CALM), ...times(9, show(["Slice of Life"])));
    const { common, studios } = taste.rate(CALM);
    expect(common?.names.toSorted()).toEqual(["Iyashikei", "Slice of Life"]);
    expect(common?.count).toBe(20);
    expect(studios).toEqual([{ id: 2, count: 20 }]);
  });

  it("doesn't count what belongs to the same story among the others", () => {
    const taste = tasteOf(...times(4, CALM), ...times(30, ACTION));
    expect(taste.rate(CALM, new Set([0])).common?.count).toBe(3);
    // Two others are too few to tell.
    expect(taste.rate(CALM, new Set([0, 1]))).toMatchObject({ common: null, studios: [] });
  });

  it("never names what gives something away, although it counts", () => {
    const sad = show([], ["Tragedy", "Nudity"]);
    const taste = tasteOf(...times(20, sad), ...times(20, ACTION));
    expect(taste.rate(sad).fit).toBeGreaterThan(0.6);
    expect(taste.rate(sad).common).toBeNull();
  });

  it("claims nothing for a show that nothing is known about, or because of one or two", () => {
    const taste = tasteOf(...times(40, ACTION), ...times(2, CALM));
    expect(taste.rate({ ...show([]), source: null })).toEqual({ fit: 0.5, common: null, studios: [] });
    expect(taste.rate(CALM)).toMatchObject({ common: null, studios: [] });
  });
});
