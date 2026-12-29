import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UpstreamError } from "../errors";
import { anichartMediaSchema, type MatchTarget, type ShowResult } from "../models";
import { anilistShow } from "../testing/anilistShow";
import { type Database, openDatabase } from "./db";
import type { MappedIds } from "./idMap";
import { toMedia } from "./media";
import { KeyValueStore, MatchOverrides } from "./repositories";
import type { LibraryIds } from "./schedule";
import { Suggestions } from "./suggestions";
import type { ShowTraits } from "./traits";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

const OK = { status: "ok" } as const;
const calm = (id: number): ShowTraits => ({
  id,
  traits: { genres: ["Slice of Life"], tags: [["Iyashikei", 90]], studios: [], source: null, isSettled: true },
});

/** The AniList id is that of the series in the library, plus 1000. */
const mapping = new Map<number, MappedIds>(
  Array.from({ length: 60 }, (_, index) => [index + 1001, { tvdbId: index + 1, season: 1 }])
);

function libraryOf(count: number): LibraryIds {
  const series = Array.from({ length: count }, (_, index) => ({
    tvdbId: index + 1,
    monitored: true,
    monitorNewItems: "all" as const,
    status: null,
    seasons: null,
  }));
  return { series: new Map(series.map((one) => [one.tvdbId, one])) };
}

function result(id: number, media: object = {}, overrides: Partial<ShowResult> = {}): ShowResult {
  return {
    media: toMedia(anichartMediaSchema.parse(anilistShow(id, `Show ${id}`, media))),
    match: { status: "unmatched", target: null, confidence: 0, method: "none", reasons: [], candidates: [] },
    inLibrary: null,
    librarySeason: null,
    libraryMovie: null,
    blockedBy: null,
    isContinuing: false,
    ...overrides,
  };
}

const matchedTo = (target: MatchTarget): Pick<ShowResult, "match" | "inLibrary"> => ({
  match: {
    status: "matched",
    target,
    title: "A series",
    description: null,
    confidence: 100,
    method: "mapping",
    reasons: [],
    candidates: [],
  },
  inLibrary: true,
});

const related = (relationType: string, id: number) => ({
  relations: {
    edges: [
      {
        relationType,
        node: {
          id,
          title: { english: `Show ${id}`, romaji: null, native: null },
          siteUrl: null,
          type: "ANIME",
          format: "TV",
        },
      },
    ],
  },
});

function setUp({ isOn = true } = {}) {
  const kv = new KeyValueStore(db);
  const turn = (suggestions: boolean) => kv.set("preferences", { suggestions });
  turn(isOn);
  const getTraits = vi.fn((ids: number[]) => Promise.resolve(ids.map(calm)));
  const create = () =>
    new Suggestions({
      anilist: { getTraits },
      db,
      kv,
      idMap: { getAll: () => mapping },
      overrides: new MatchOverrides(db),
      pauseMs: 0,
    });
  /** Ask, wait for what is looked up, and ask again. */
  const settle = async (service: Suggestions, shows: ShowResult[], library = libraryOf(30)) => {
    service.rate(shows, library, OK);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return service.rate(shows, library, OK);
  };
  return { create, getTraits, settle, turn };
}

describe("Suggestions", () => {
  it("does nothing while they are off, and stops once they are turned off", async () => {
    const { create, getTraits, turn } = setUp({ isOn: false });
    const service = create();
    expect(service.rate([result(1)], libraryOf(60), OK)).toBeUndefined();
    expect(getTraits).not.toHaveBeenCalled();

    turn(true);
    expect(service.rate([result(1)], libraryOf(60), OK)?.state.status).toBe("preparing");
    turn(false);
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The first of two pages was on its way.
    expect(getTraits).toHaveBeenCalledOnce();
  });

  it("looks up the library and the season in the background, once", async () => {
    const { create, getTraits, settle } = setUp();
    const service = create();
    const shows = [result(1, { genres: ["Slice of Life"] }), result(2, { genres: ["Horror"] })];
    expect(service.rate(shows, libraryOf(30), OK)).toEqual({
      state: { status: "preparing", libraryCount: 0, known: 0, total: 32 },
      shows: new Map(),
    });
    const rated = await settle(service, shows);
    expect(rated?.state).toEqual({ status: "ready", libraryCount: 30 });
    expect(rated?.shows.get(1)).toMatchObject({
      reasons: ["Like 30 others in your library: Iyashikei, Slice of Life"],
      isDismissed: false,
    });
    expect(rated?.shows.get(1)?.score).toBeGreaterThan(rated?.shows.get(2)?.score ?? 100);

    // Also after a restart.
    expect(create().rate(shows, libraryOf(30), OK)?.state.status).toBe("ready");
    expect(getTraits).toHaveBeenCalledOnce();
  });

  it("has what belongs to the library first, and says how", async () => {
    const { create, settle } = setUp();
    const calmOnes = { genres: ["Slice of Life"] };
    const rated = await settle(create(), [
      result(1, calmOnes),
      result(2, { ...calmOnes, ...related("PREQUEL", 1003) }),
      result(3, { ...calmOnes, ...related("PREQUEL", 5) }),
      result(4, calmOnes, { ...matchedTo({ kind: "series", tvdbId: 4, season: 2 }), librarySeason: "not-listed" }),
    ]);
    const scoreOf = (id: number) => rated?.shows.get(id)?.score ?? NaN;
    expect(scoreOf(2)).toBeGreaterThan(scoreOf(1));
    expect(scoreOf(4)).toBeGreaterThan(scoreOf(1));
    expect(scoreOf(3)).toBeLessThan(scoreOf(1));
    expect(rated?.shows.get(2)?.reasons[0]).toBe("Sequel to “Show 1003”, whose series is in your library");
    expect(rated?.shows.get(3)?.reasons.at(-1)).toBe("Continues a show that was not found in your library");
    expect(rated?.shows.get(4)?.reasons[0]).toBe("Another season of “A series”, which is in your library");
    // The library has 30 of them, but one is the series itself.
    expect(rated?.shows.get(1)?.reasons).toEqual(["Like 30 others in your library: Iyashikei, Slice of Life"]);
    for (const id of [2, 4]) expect(rated?.shows.get(id)?.reasons[1]).toMatch(/^Like 29 others/);
  });

  it("leaves out what is there already, hidden, blocked or music", async () => {
    const { create, settle } = setUp();
    const rated = await settle(create(), [
      result(1, {}, { ...matchedTo({ kind: "series", tvdbId: 4, season: 1 }), librarySeason: "monitored" }),
      result(2, {}, { blockedBy: { id: 9, name: "A franchise", reason: "" } }),
      result(3, { format: "MUSIC" }),
      result(4, {}, {
        match: {
          status: "hidden",
          target: null,
          confidence: 0,
          method: "none",
          reasons: [],
          candidates: [],
          restores: null,
        },
      }),
      result(5),
    ]);
    expect([...(rated?.shows.keys() ?? [])]).toEqual([5]);
  });

  it("says why there are none", async () => {
    const { create, getTraits, settle } = setUp();
    const service = create();
    const small = service.rate([result(1)], libraryOf(19), OK);
    expect(small).toEqual({ state: { status: "not-enough", libraryCount: 19, needed: 20 }, shows: new Map() });
    const down = service.rate([result(1)], {}, { status: "error", message: "Sonarr is down." });
    expect(down?.state).toEqual({ status: "unavailable", message: "Sonarr is down." });
    expect(getTraits).not.toHaveBeenCalled();

    getTraits.mockRejectedValue(new UpstreamError("AniList", "unreachable", "AniList could not be reached."));
    const waiting = await settle(service, [result(1)]);
    expect(waiting?.state).toMatchObject({ status: "preparing", problem: "AniList could not be reached." });
    // It is left alone for a while.
    expect(getTraits).toHaveBeenCalledOnce();
  });

  it("remembers what is not for the user, and can take it back", async () => {
    const { create, settle } = setUp();
    const service = create();
    service.dismiss(1);
    service.dismiss(1);
    const rated = await settle(service, [result(1), result(2)]);
    expect([...(rated?.shows.values() ?? [])].map((one) => one.isDismissed)).toEqual([true, false]);
    service.restore(1);
    expect((await settle(create(), [result(1)]))?.shows.get(1)?.isDismissed).toBe(false);
  });
});
