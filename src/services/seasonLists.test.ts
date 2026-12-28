import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UpstreamError } from "../errors";
import { type AnichartMedia, anichartMediaSchema, Season } from "../models";
import { anilistShow } from "../testing/anilistShow";
import { type Database, openDatabase } from "./db";
import type { Priority } from "./rateLimiter";
import { KeyValueStore } from "./repositories";
import { findStoredShow, SeasonLists } from "./seasonLists";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 10, 15);
const signal = new AbortController().signal;
const show = (id: number, overrides?: object) => anichartMediaSchema.parse(anilistShow(id, `Show ${id}`, overrides));

let db: Database;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  db = openDatabase(":memory:");
});
afterEach(() => {
  db.close();
  vi.useRealTimers();
});

function setUp(kv = new KeyValueStore(db)) {
  const ask = vi
    .fn<(year: number, season: Season, signal?: AbortSignal, priority?: Priority) => Promise<AnichartMedia[]>>()
    .mockResolvedValue([show(1)]);
  const lists = new SeasonLists({ getSeasonMedia: ask, getMusic: ask, getContinuingMedia: ask }, kv);
  const open = (year = 2026, season = Season.fall) => lists.get("season", year, season, signal);
  /** Let what runs in the background end. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { ask, lists, open, settle, kv };
}

const down = () => Promise.reject(new UpstreamError("AniList", "unreachable", "AniList could not be reached."));

describe("SeasonLists", () => {
  it.each([
    ["this season", 2026, Season.fall, 12 * HOUR],
    ["the next one", 2027, Season.winter, 12 * HOUR],
    ["one further ahead", 2027, Season.spring, DAY],
    ["one that has just ended", 2026, Season.summer, 7 * DAY],
    ["one that ended over a year ago", 2025, Season.summer, 30 * DAY],
  ])("renews the list of %s when it is old enough", async (_name, year, season, freshness) => {
    const { ask, open, settle } = setUp();
    await open(year, season);
    vi.setSystemTime(NOW + freshness - 1);
    await open(year, season);
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW + freshness);
    ask.mockResolvedValue([show(2)]);
    // The stored one is used at once, and the new one the next time.
    expect(await open(year, season)).toMatchObject({ fetchedAt: NOW, shows: [{ id: 1 }] });
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.lastCall?.[3]?.level).toBe("low");
    expect(await open(year, season)).toMatchObject({ fetchedAt: NOW + freshness, shows: [{ id: 2 }] });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("uses an old list while AniList is down, and doesn't ask each time", async () => {
    const { ask, open, settle } = setUp();
    await open();
    ask.mockImplementation(down);
    vi.setSystemTime(NOW + 60 * DAY);
    await Promise.all([open(), open()]);
    await settle();
    expect(await open()).toMatchObject({
      fetchedAt: NOW,
      refreshError: "AniList could not be reached.",
      shows: [{ id: 1 }],
    });
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);

    vi.setSystemTime(NOW + 60 * DAY + 15 * 60 * 1000);
    ask.mockResolvedValue([show(2)]);
    await open();
    await settle();
    const { refreshError, shows } = await open();
    expect({ refreshError, id: shows[0].id }).toEqual({ refreshError: undefined, id: 2 });
  });

  it("fails if there is no list, and asks again the next time", async () => {
    const { ask, open } = setUp();
    ask.mockImplementationOnce(down);
    await expect(open()).rejects.toThrow("AniList could not be reached.");
    expect(await open()).toMatchObject({ shows: [{ id: 1 }] });
  });

  it("keeps the shows if a new list is empty", async () => {
    const { ask, open, settle } = setUp();
    await open();
    ask.mockResolvedValue([]);
    vi.setSystemTime(NOW + DAY);
    await open();
    await settle();
    expect(await open()).toMatchObject({ fetchedAt: NOW, shows: [{ id: 1 }] });
  });

  it("renews a list from the future, since the clock was set back", async () => {
    const { ask, open, settle } = setUp();
    await open();
    vi.setSystemTime(NOW - DAY);
    await open();
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("leaves out a next episode that has aired since", async () => {
    const { ask, open } = setUp();
    const airingAt = NOW / 1000 + 60;
    ask.mockResolvedValue([show(1, { nextAiringEpisode: { episode: 3, airingAt } })]);
    expect((await open()).shows[0].nextAiringEpisode).toEqual({ episode: 3, airingAt });
    vi.setSystemTime(NOW + 60_000);
    expect((await open()).shows[0].nextAiringEpisode).toBeNull();
  });

  it("forgets the lists that were not opened for the longest time", async () => {
    const { ask, open, settle } = setUp();
    for (let year = 1941; year <= 2030; year++) {
      vi.setSystemTime(NOW + year);
      await open(year);
    }
    vi.setSystemTime(NOW + 2 * DAY);
    await open(1941);
    await open(1940);
    await settle();
    ask.mockClear();
    await open(1941);
    expect(ask).not.toHaveBeenCalled();
    await open(1942);
    expect(ask).toHaveBeenCalledTimes(1);

    // The others go by themselves after 90 days.
    vi.setSystemTime(NOW + 91 * DAY);
    expect(await open(1941)).toMatchObject({ fetchedAt: NOW + 1941 });
    expect(await open(1950)).toMatchObject({ fetchedAt: NOW + 91 * DAY });
    await settle();
  });

  it("removes what the version before has stored", async () => {
    const { open, kv } = setUp();
    kv.set("anilist:2:season:2026:FALL", [show(9)], HOUR);
    vi.setSystemTime(NOW + HOUR);
    expect((await open()).shows).toMatchObject([{ id: 1 }]);
    expect(db.prepare("SELECT key FROM kv").all()).toEqual([{ key: "anilist:3:season:2026:FALL" }]);
  });
});

describe("findStoredShow", () => {
  it("finds a show itself, and not where another one is related to it", async () => {
    const { ask, open, kv } = setUp();
    const { title } = show(7);
    const node = { id: 7, title, siteUrl: null, type: "ANIME", format: "TV" };
    ask.mockResolvedValue([show(1, { relations: { edges: [{ relationType: "SEQUEL", node }] } })]);
    await open();
    expect(findStoredShow(kv, 1)?.id).toBe(1);
    expect(findStoredShow(kv, 7)).toBeUndefined();
  });
});
