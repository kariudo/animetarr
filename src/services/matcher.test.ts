import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { UpstreamError } from "../errors";
import {
  type AnichartMedia,
  anichartMediaSchema,
  radarrMovieSchema,
  tvdbSeriesDetailsSchema,
  tvdbSeriesSchema,
} from "../models";
import { anilistShow } from "../testing/anilistShow";
import { radarrMovie } from "../testing/fakeRadarr";
import { stubMatcher } from "../testing/stubMatcher";
import { StorageError } from "./db";
import { TVDBLoginError } from "./tvdb";

const NOW = Date.UTC(2026, 11, 27);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  return () => void vi.useRealTimers();
});

const DATE = { year: 2026, month: 10, day: 4 };
const show = (id: number, title: string, overrides: object = {}): AnichartMedia =>
  anichartMediaSchema.parse(
    anilistShow(id, title, {
      startDate: DATE,
      ...overrides,
    })
  );
const related = (relationType: string, id: number, english: string) => ({
  relations: {
    edges: [
      {
        relationType,
        node: {
          id,
          title: { english, romaji: null, native: null },
          siteUrl: null,
          type: "ANIME",
          format: "TV",
        },
      },
    ],
  },
});

const found = (tvdbId: number, name: string, first_air_time: string | null = "2026-10-04") =>
  tvdbSeriesSchema.parse({ tvdb_id: tvdbId, name, country: "jpn", first_air_time });

/** @param seasons The dates of the episodes of season 1, 2 and so on. */
const details = (id: number, name: string, ...seasons: (string | null)[][]) =>
  tvdbSeriesDetailsSchema.parse({
    id,
    name,
    aliases: [],
    firstAired: seasons.flat().find((aired) => aired !== null) ?? null,
    originalCountry: "jpn",
    genres: [{ slug: "anime" }],
    defaultSeasonType: 1,
    seasons: seasons.map((_, index) => ({ number: index + 1, type: { id: 1 } })),
    episodes: seasons.flatMap((dates, index) =>
      dates.map((aired) => ({ seasonNumber: index + 1, aired }))
    ),
  });

const down = () => {
  throw new UpstreamError("TheTVDB", "timeout", "TheTVDB did not answer.");
};

describe("the user's decisions", () => {
  it("come before everything else, and only their texts are looked up", async () => {
    const { matcher, overrides, requests } = stubMatcher({ mapping: { 1: { tvdbId: 5 } } });
    overrides.set(1, { state: "matched", target: { kind: "series", tvdbId: 9, season: 2 } });
    overrides.set(2, { state: "matched", target: { kind: "movie", tmdbId: 7 } });
    overrides.set(3, { state: "not-listed", kind: "series" });
    overrides.set(4, { state: "hidden", kind: "series" });
    expect(await matcher.matchAll([1, 2, 3, 4].map((id) => show(id, "A")))).toMatchObject([
      {
        status: "matched",
        method: "override",
        confidence: 100,
        target: { tvdbId: 9, season: 2 },
      },
      { status: "matched", target: { kind: "movie", tmdbId: 7 } },
      { status: "not-listed", target: null },
      { status: "hidden", target: null },
    ]);
    // In the background.
    expect(requests).toEqual(["#9"]);
  });
});

describe("a series that the user chose without its season", () => {
  const DAY = 86_400_000;
  const third = (overrides: object = {}) => show(1, "A Show 3", { ...related("PREQUEL", 2, "A Show"), ...overrides });
  const first = ["2024-10-06"];
  const open = { status: "matched", method: "override", confidence: 100, target: { tvdbId: 9, season: null } };

  function choose(series: () => ReturnType<typeof details>, options: Parameters<typeof stubMatcher>[0] = {}) {
    const stub = stubMatcher({ ...options, series });
    stub.overrides.set(1, { state: "matched", target: { kind: "series", tvdbId: 9, season: null } });
    const match = async (media = third()) => (await stub.matcher.matchAll([media]))[0];
    return { ...stub, match };
  }

  it("gets its season once TheTVDB has it, which is looked for once a day", async () => {
    let series = details(9, "A Show", first);
    const { match, requests, matcher } = choose(() => series);
    expect(await match()).toMatchObject(open);
    series = details(9, "A Show", first, ["2025-10-05"], ["2026-10-04"]);
    expect(await match()).toMatchObject(open);
    expect(requests).toEqual(["#9"]);
    vi.setSystemTime(NOW + DAY + 1);
    const found = {
      status: "matched",
      method: "override",
      target: { tvdbId: 9, season: 3 },
      reasons: ["You chose this series.", "Season 3 started on 2026-10-04, like this show."],
    };
    expect(await match()).toMatchObject(found);
    expect(matcher.recall(third())).toMatchObject(found);
    expect(requests).toEqual(["#9", "#9"]);
  });

  it("never leaves the series, whatever the mapping says", async () => {
    const { match, requests } = choose(() => details(9, "X", first), { mapping: { 1: { tvdbId: 7, season: 1 } } });
    expect(await match()).toMatchObject(open);
    expect(requests).toEqual(["#9"]);
  });

  it("uses the mapping for the same series", async () => {
    const mapping = { 1: { tvdbId: 9, season: 3 } };
    const dated = choose(() => details(9, "X", first, [null], ["2026-10-04"]), { mapping });
    expect(await dated.match(show(1, "Other"))).toMatchObject({ status: "matched", target: { season: 3 } });
    // The title has the number too.
    const upcoming = { startDate: { year: 2027, month: 4, day: null } };
    const { match } = choose(() => details(9, "X", first, [null], [null]), { mapping });
    expect(await match(third(upcoming))).toMatchObject({ status: "matched", target: { season: 3 } });
  });

  it("asks if only the mapping, or only a date, speaks for the season", async () => {
    const upcoming = show(1, "Other", { startDate: { year: 2027, month: 4, day: null } });
    const mapped = choose(() => details(9, "X", first, [null]), { mapping: { 1: { tvdbId: 9, season: 2 } } });
    expect(await mapped.match(upcoming)).toMatchObject({ status: "needs-review", confidence: 80, target: { season: 2 } });
    const dated = choose(() => details(9, "X", first, ["2026-10-04"]));
    expect(await dated.match(show(1, "Other", { format: "ONA" }))).toMatchObject({ status: "needs-review", target: { season: 2 } });
  });

  it("doesn't get a season that Sonarr's order doesn't have", async () => {
    const other = { ...details(9, "A Show", first), defaultSeasonType: 2 };
    const { match } = choose(() => other, { mapping: { 1: { tvdbId: 9, season: 3 } } });
    expect(await match()).toMatchObject(open);
  });

  it("can still get another season than one that it is not", async () => {
    const series = details(9, "A Show", first, ["2026-10-04"], ["2026-10-06"]);
    const { match, overrides } = choose(() => series, { mapping: { 1: { tvdbId: 9, season: 2 } } });
    expect(await match()).toMatchObject({ target: { season: 2 } });
    overrides.setDeclined(1, 9, [2]);
    expect(await match()).toMatchObject({ status: "matched", target: { season: 3 } });
  });

  it("asks about a season that is only likely, and about specials", async () => {
    // It is dated within three months, and the only one.
    const { match, matcher } = choose(() => details(9, "X", ["2026-12-23"]));
    const single = show(1, "Something Else");
    expect(await match(single)).toMatchObject({ status: "needs-review", method: "override", target: { tvdbId: 9, season: 1 } });
    // So that accepting it doesn't need TheTVDB.
    expect(await matcher.found(single)).toMatchObject([{ target: { tvdbId: 9, season: 1 } }]);

    const special = {
      ...details(9, "X", first),
      seasons: [0, 1].map((number) => ({ number, type: { id: 1 } })),
      episodes: [{ seasonNumber: 0, aired: "2026-10-04" }, { seasonNumber: 1, aired: "2024-10-06" }],
    };
    expect(await choose(() => special).match()).toMatchObject({ status: "needs-review", target: { season: 0 } });
  });

  it("stays, with the season from before, while TheTVDB is down", async () => {
    let series: () => ReturnType<typeof details> = down;
    const { match } = choose(() => series());
    expect(await match()).toMatchObject(open);
    series = () => details(9, "A Show", first, ["2026-10-04"]);
    expect(await match()).toMatchObject({ target: { season: 2 } });
    vi.setSystemTime(NOW + 31 * DAY);
    series = down;
    expect(await match()).toMatchObject({ status: "matched", target: { season: 2 } });
  });

  it("is not looked at right after its season was accepted as unknown", async () => {
    const { match, matcher, requests } = choose(() => details(9, "X", first));
    matcher.postponeSeason(third(), { kind: "series", tvdbId: 9, season: null });
    expect(await match()).toMatchObject(open);
    // Only for the title, in the background.
    expect(requests.length).toBeLessThanOrEqual(1);
  });
});

describe("the mapping", () => {
  const match = async (season: number | undefined, series: ReturnType<typeof details>, media = show(1, "A Show")) =>
    (await stubMatcher({ mapping: { 1: { tvdbId: 9, season } }, series: () => series }).matcher.matchAll([media]))[0];
  const sequel = show(1, "A Show 2", related("PREQUEL", 2, "A Show"));

  it("is trusted, if the dates don't say otherwise", async () => {
    const expected = { status: "matched", confidence: 95, method: "mapping" };
    expect(await match(1, details(9, "X", ["2026-10-06"]))).toMatchObject({
      ...expected,
      target: { season: 1 },
      reasons: [expect.anything(), "The dates on TheTVDB confirm the season."],
    });
    const upcoming = show(1, "A Show", { startDate: { year: 2027, month: 4, day: null } });
    expect(await match(1, details(9, "X", [null]), upcoming)).toMatchObject({
      ...expected,
      target: { season: 1 },
    });
    // Nothing but the name is there yet.
    expect(await match(1, details(9, "X"), upcoming)).toMatchObject({
      ...expected,
      target: { season: null },
    });
    // One entry for a series with many seasons, which has no prequel.
    const weekly = ["2026-09-20", "2026-09-27", "2026-10-04", "2026-10-11"];
    expect(await match(undefined, details(9, "X", ["2020-01-01"], weekly))).toMatchObject({
      ...expected,
      target: { season: null },
      reasons: expect.arrayContaining(["Which season it is could not be determined."]) as unknown,
    });
  });

  it.each([
    ["starts next year", { year: 2027, month: 4, day: null }],
    ["has only a year", { year: 2027, month: null, day: null }],
    ["has just started", { year: 2026, month: 12, day: 20 }],
    ["started long ago", { year: 2024, month: 4, day: 1 }],
  ])("needs a review if the season aired at another time and the show %s", async (_case, startDate) => {
    const old = details(9, "X", ["2022-01-01", "2022-01-08"]);
    for (const season of [1, undefined]) {
      expect(await match(season, old, show(1, "A Show", { startDate }))).toMatchObject({
        status: "needs-review",
        confidence: 80,
        target: { tvdbId: 9 },
      });
    }
  });

  it("offers what a search finds, if it is doubtful", async () => {
    const { matcher } = stubMatcher({
      mapping: { 1: { tvdbId: 9, season: 1 } },
      search: () => [found(10, "A Show"), found(9, "A Show", "2022-01-01")],
      series: (id) =>
        id === 9 ? details(9, "A Show", ["2022-01-01"]) : details(10, "A Show", ["2026-10-04"]),
    });
    expect(await matcher.matchAll([show(1, "A Show")])).toMatchObject([
      {
        status: "needs-review",
        target: { tvdbId: 9 },
        candidates: [{ target: { tvdbId: 9 } }, { target: { tvdbId: 10 }, confidence: 80 }],
      },
    ]);
  });

  it("is corrected if another season starts on the same date", async () => {
    const series = details(9, "X", ["2025-01-01", "2026-09-28"], ["2026-10-04"]);
    expect(await match(1, series)).toMatchObject({ confidence: 90, target: { season: 2 } });
    expect(await match(3, series, sequel)).toMatchObject({ confidence: 90, target: { season: 2 } });
  });

  it("needs a review if the season does not exist or aired at another time", async () => {
    expect(await match(3, details(9, "X", ["2025-01-01"]), sequel)).toMatchObject({
      status: "needs-review",
      target: { tvdbId: 9, season: null },
    });
    expect(await match(1, details(9, "X", ["2025-01-01"]))).toMatchObject({
      status: "needs-review",
      target: { season: 1 },
    });
  });

  it("needs a review for specials", async () => {
    const series = details(9, "X", ["2025-01-01"]);
    expect(await match(0, series)).toMatchObject({
      status: "needs-review",
      target: { season: null },
    });
    series.episodes.push({ seasonNumber: 0, aired: "2026-10-04" });
    expect(await match(0, series)).toMatchObject({
      status: "needs-review",
      target: { season: 0 },
    });
  });

  it("is not used for a series that is gone, but says so", async () => {
    const { matcher } = stubMatcher({
      mapping: { 1: { tvdbId: 9, season: 1 } },
      search: () => [found(10, "A Show")],
      series: (id) => (id === 10 ? details(10, "A Show", ["2026-10-04"]) : undefined),
    });
    expect((await matcher.matchAll([show(1, "A Show")]))[0]).toMatchObject({
      method: "search",
      target: { tvdbId: 10 },
      reasons: expect.arrayContaining([
        "The community mapping has a series that no longer exists on TheTVDB.",
      ]) as unknown,
    });
  });
});

describe("a sequel", () => {
  const sequel = show(1, "A Show Season 2", related("PREQUEL", 2, "A Show"));
  const mapping = { 2: { tvdbId: 9, season: 1 } };

  it("is part of the series of its prequel, once the season is confirmed", async () => {
    const { matcher, requests } = stubMatcher({
      mapping,
      series: () => details(9, "X", ["2025-01-01"], ["2026-10-04"]),
    });
    expect((await matcher.matchAll([sequel]))[0]).toMatchObject({
      status: "matched",
      method: "relation",
      target: { tvdbId: 9, season: 2 },
    });
    expect(requests).toEqual(["#9"]);
  });

  it("needs a review while the season is not known", async () => {
    const { matcher } = stubMatcher({ mapping, series: () => details(9, "X", ["2025-01-01"]) });
    expect((await matcher.matchAll([sequel]))[0]).toMatchObject({
      status: "needs-review",
      confidence: 80,
      target: { tvdbId: 9, season: null },
    });
  });

  it("may have a series of its own", async () => {
    const { matcher } = stubMatcher({
      mapping,
      search: () => [found(10, "A Show Season 2")],
      series: (id) => (id === 9 ? details(9, "X", ["2025-01-01"]) : details(10, "Y", ["2026-10-04"])),
    });
    expect((await matcher.matchAll([sequel]))[0]).toMatchObject({
      status: "matched",
      method: "search",
      target: { tvdbId: 10, season: 1 },
      candidates: [{ target: { tvdbId: 10 } }, { target: { tvdbId: 9 } }],
    });
  });
});

describe("a search", () => {
  const search = async (media: AnichartMedia, results: ReturnType<typeof found>[], ...series: ReturnType<typeof details>[]) =>
    (
      await stubMatcher({
        search: () => results,
        series: (id) => series.find((one) => one.id === id),
      }).matcher.matchAll([media])
    )[0];

  it("does not take the first result, but the one that fits", async () => {
    const results = [found(8, "A Show", "1999-04-01"), found(9, "A Show")];
    expect(
      await search(show(1, "A Show"), results, details(8, "A Show", ["1999-04-01"]), details(9, "A Show", ["2026-10-04"]))
    ).toMatchObject({ status: "matched", target: { tvdbId: 9 } });
  });

  it("is not sure about an old series with the same name", async () => {
    const media = { native: "あのショー", romaji: "Ano Show", english: "A Show" };
    const old = [found(8, "A Show", "1999-04-01")];
    const series = details(8, "A Show", ["1999-04-01"]);
    expect(await search(show(1, "A Show", { title: media }), old, series)).toMatchObject({ status: "needs-review" });
    for (const startDate of [{ year: 2027, month: null, day: null }, null]) {
      expect(await search(show(1, "A Show", { title: media, startDate }), old, series)).toMatchObject({
        status: "needs-review",
      });
    }
  });

  it("is not sure between two that fit as well", async () => {
    const results = [found(8, "A Show"), found(9, "A Show")];
    expect(
      await search(show(1, "A Show"), results, details(8, "A Show", ["2026-10-04"]), details(9, "A Show", ["2026-10-04"]))
    ).toMatchObject({ status: "needs-review", confidence: 80 });
  });

  it("is not sure about a series that isn't animated", async () => {
    const liveAction = { ...details(9, "A Show", ["2026-10-04"]), genres: [{ slug: "drama" }] };
    expect(await search(show(1, "A Show"), [found(9, "A Show")], liveAction)).toMatchObject({
      status: "needs-review",
    });
  });

  it("does not match a spin-off to its parent", async () => {
    expect(
      await search(show(1, "A Show: Chibi Theatre"), [found(9, "A Show")], details(9, "A Show", ["2026-10-04"]))
    ).toMatchObject({ status: "needs-review", target: { season: null } });
  });

  it("is not sure about a series without any genres", async () => {
    const bare = { ...details(9, "A Show", ["2026-10-04"]), genres: [] };
    expect(await search(show(1, "A Show"), [found(9, "A Show")], bare)).toMatchObject({
      status: "needs-review",
      confidence: 80,
      reasons: expect.arrayContaining(["TheTVDB does not say whether it is animated."]) as unknown,
    });
  });

  it("says how far apart the dates are", async () => {
    const later = details(9, "A Show", ["2026-12-23"]);
    expect(await search(show(1, "A Show"), [found(9, "A Show", "2026-12-23")], later)).toMatchObject({
      reasons: expect.arrayContaining([
        "It first aired on 2026-12-23, 80 days from the start of this show.",
      ]) as unknown,
    });
  });

  it("looks at the next result if the best ones turn out to be wrong", async () => {
    const results = [7, 8, 9].map((id) => found(id, "A Show"));
    // Only the search says that they started with the show.
    const old = [7, 8, 9].map((id) => details(id, "A Show", ["1999-04-01"]));
    expect(await search(show(1, "A Show"), results, ...old)).toMatchObject({ status: "needs-review" });
    expect(
      await search(show(1, "A Show"), results, old[0], old[1], details(9, "A Show", ["2026-10-04"]))
    ).toMatchObject({ status: "matched", target: { tvdbId: 9 } });
  });

  it("is not sure about a series that it has not looked at", async () => {
    const results = Array.from({ length: 10 }, (_, index) => found(index + 1, "A Show"));
    const series = results.map(({ tvdb_id }) => details(tvdb_id, "A Show", ["1999-04-01"]));
    expect(await search(show(1, "A Show"), results, ...series)).toMatchObject({
      status: "needs-review",
      confidence: 80,
    });
  });

  it("tries a plainer title", async () => {
    const { matcher, requests } = stubMatcher({
      search: (query) => (query === "a diva a live" ? [found(9, "A DIVA(A)LIVE")] : []),
      series: () => details(9, "A DIVA(A)LIVE", ["2026-10-04"]),
    });
    expect(await matcher.matchAll([show(1, "A DIVA(A)LIVE")])).toMatchObject([
      { status: "matched", target: { tvdbId: 9 } },
    ]);
    expect(requests).toEqual(["A DIVA(A)LIVE", "a diva a live", "#9"]);
  });

  it("finds nothing in unrelated results", async () => {
    expect(await search(show(1, "Fool Night"), [found(9, "Flavortown Food Fight")])).toMatchObject({
      status: "unmatched",
      target: null,
      confidence: 0,
      reasons: ["Nothing similar was found on TheTVDB."],
    });
  });
});

describe("an OVA, a special or a short", () => {
  const START = "2026-10-04";
  /** Its season 1 is from 2025, and season 2 starts together with the show. */
  const main = (specials: string | null = null) => {
    const series = details(9, "A Show", ["2025-01-05"], [START]);
    if (specials) series.episodes.push({ seasonNumber: 0, aired: specials });
    return series;
  };
  const match = async (media: AnichartMedia, replies: Parameters<typeof stubMatcher>[0]) =>
    (await stubMatcher(replies).matcher.matchAll([media]))[0];

  describe.each(["OVA", "SPECIAL", "TV_SHORT", null])("(%s)", (format) => {
    it.each(["PREQUEL", "PARENT"])("is not the season that starts with it, as %s says", async (type) => {
      const media = show(1, "A Show: Extra", { format, ...related(type, 2, "A Show") });
      const mapping = { 2: { tvdbId: 9, season: 1 } };
      // Without such a special, the series of a parent from last year is not even likely.
      expect(await match(media, { mapping, series: () => main() })).toMatchObject(
        type === "PARENT"
          ? { status: "unmatched", target: null }
          : { status: "needs-review", target: { tvdbId: 9, season: null } }
      );
      expect(await match(media, { mapping, series: () => main(START) })).toMatchObject({
        status: "needs-review",
        target: { tvdbId: 9, season: 0 },
      });
    });

    it("stays a special if the mapping says so", async () => {
      const media = show(1, "A Show: Extra", { format, ...related("PARENT", 2, "A Show") });
      const mapping = { 1: { tvdbId: 9, season: 0 }, 2: { tvdbId: 9, season: 1 } };
      expect(await match(media, { mapping, series: () => main(START) })).toMatchObject({
        status: "needs-review",
        target: { tvdbId: 9, season: 0 },
      });
    });

    it("is not certain as a season that is the main show's", async () => {
      const media = show(1, "A Show", { format, ...related("PARENT", 2, "A Show") });
      const series = () => details(9, "A Show", [START]);
      const mapping = { 1: { tvdbId: 9, season: 1 }, 2: { tvdbId: 9, season: 1 } };
      expect(await match(media, { mapping, series })).toMatchObject({ status: "needs-review" });
      // Nor if the mapping has neither of them.
      expect(await match(media, { search: () => [found(9, "A Show")], series })).toMatchObject({
        status: "needs-review",
        target: { season: null },
      });
    });

    it("can have a series of its own", async () => {
      const media = show(1, "A Show: Extra", { format, ...related("PARENT", 2, "A Show") });
      const replies = {
        mapping: { 2: { tvdbId: 9, season: 1 } },
        search: () => [found(9, "A Show", "2025-01-05"), found(10, "A Show: Extra")],
        series: (id: number) => (id === 9 ? main() : details(10, "A Show: Extra", [START])),
      };
      expect(await match(media, replies)).toMatchObject({
        status: "matched",
        target: { tvdbId: 10, season: 1 },
      });
    });
  });

  it.each(["ONA", "TV_SHORT"])("does not take the main show's season after a special (%s)", async (format) => {
    const media = show(1, "A Show Mini 2", { format, ...related("PREQUEL", 2, "A Show Mini") });
    const mapping = { 2: { tvdbId: 9, season: 0 } };
    expect(await match(media, { mapping, series: () => main() })).toMatchObject({
      status: "needs-review",
      target: { tvdbId: 9, season: null },
    });
  });

  it("is not the show that it is named after", async () => {
    const media = show(1, "A Show (OVA)", { format: "OVA" });
    const series = () => details(9, "A Show", [START]);
    expect(await match(media, { search: () => [found(9, "A Show")], series })).toMatchObject({
      status: "needs-review",
    });
  });

  it("needs a date to be certain, if it isn't a short", async () => {
    const media = show(1, "An OVA", { format: "OVA", startDate: { year: 2026, month: 10, day: null } });
    const series = () => details(9, "An OVA", [START]);
    for (const mapping of [{ 1: { tvdbId: 9, season: 1 } }, undefined]) {
      expect(await match(media, { mapping, search: () => [found(9, "An OVA")], series })).toMatchObject({
        status: "needs-review",
        target: { tvdbId: 9, season: 1 },
      });
    }
  });
});

describe("a movie", () => {
  const movie = (name: string, year?: string, english?: string) => ({
    name,
    year,
    aliases: english ? [{ language: "eng", name: english }] : [],
  });
  const match = async (tmdbMovieIds: number[], movies: Parameters<typeof stubMatcher>[0]["movies"]) => {
    const { matcher, requests } = stubMatcher({ mapping: { 1: { tvdbId: 9, season: 0, tmdbMovieIds } }, movies });
    const [result] = await matcher.matchAll([show(1, "A Movie", { format: "MOVIE" })]);
    return { result, requests };
  };

  it("has the id of the mapping, if TheTVDB confirms its title and year", async () => {
    const { result, requests } = await match([7], () => [movie("映画", "2025"), movie("映画", "2027", "A Movie")]);
    expect(result).toMatchObject({
      status: "matched",
      method: "mapping",
      target: { kind: "movie", tmdbId: 7 },
      title: "A Movie",
      reasons: [expect.anything(), 'TheTVDB confirms it: it has "A Movie" (2027) for this id.'],
    });
    expect(requests).toEqual(["movie 7"]);
  });

  it.each([
    ["does not know it", [], "TheTVDB does not know this TMDB id."],
    ["has another title", [movie("Another", "2026")], 'TheTVDB has another title for this id, "Another" (2026).'],
    ["has another year", [movie("A Movie", "2010")], 'TheTVDB has this id for one from another year, "A Movie" (2010).'],
    ["has no year", [movie("A Movie")], 'TheTVDB does not say when "A Movie" is from.'],
  ])("is not confirmed if TheTVDB %s", async (_case, movies, reason) => {
    expect((await match([7], () => movies)).result).toMatchObject({
      status: "needs-review",
      confidence: 80,
      target: { tmdbId: 7 },
      reasons: [expect.anything(), `It is not confirmed: ${reason}`],
    });
  });

  it("is not confirmed if TheTVDB does not answer or if there are several", async () => {
    expect((await match([7], down)).result).toMatchObject({ status: "needs-review", target: { tmdbId: 7 } });
    const several = (id: number) => (id === 8 ? [movie("A Movie", "2026")] : []);
    expect((await match([7, 8], several)).result).toMatchObject({
      status: "needs-review",
      candidates: [{ confidence: 80 }, { confidence: 80 }],
    });
  });

  it("costs no request without an id, and neither does music", async () => {
    const { result, requests } = await match([], () => []);
    expect(result).toMatchObject({ status: "unmatched", method: "none" });
    expect(requests).toEqual([]);
    const other = stubMatcher({});
    expect(await other.matcher.matchAll([show(1, "A Song", { format: "MUSIC" })])).toMatchObject([
      { status: "unmatched", method: "none", reasons: ["Music videos are not on TheTVDB."] },
    ]);
    expect(other.requests).toEqual([]);
  });
});

describe("a movie with Radarr", () => {
  const onTmdb = (id: number, title: string, date = "2026-10-04") =>
    radarrMovieSchema.parse(
      radarrMovie(id, title, { year: Number(date.slice(0, 4)), inCinemas: `${date}T00:00:00Z`, runtime: 0 })
    );
  const media = show(1, "A Movie", { format: "MOVIE" });
  const match = async (replies: Parameters<typeof stubMatcher>[0], shows = [media]) => {
    const { matcher, requests } = stubMatcher(replies);
    return { results: await matcher.matchAll(shows), requests };
  };
  const fails = () => {
    throw new UpstreamError("Radarr", "timeout", "Radarr did not answer.");
  };

  it("is searched for if the mapping lacks it, with one request if that finds it", async () => {
    const { results, requests } = await match({ radarr: () => [onTmdb(7, "A Movie"), onTmdb(8, "Another")] });
    expect(results).toMatchObject([
      { status: "matched", method: "search", target: { kind: "movie", tmdbId: 7 } },
    ]);
    expect(requests).toEqual(["radarr A Movie"]);
  });

  it("is not certain if two fit", async () => {
    const { results } = await match({ radarr: () => [onTmdb(7, "A Movie"), onTmdb(8, "A Movie")] });
    expect(results).toMatchObject([{ status: "needs-review", confidence: 80 }]);
  });

  it("is an error, not unmatched, while Radarr is down", async () => {
    const { results } = await match({ radarr: fails });
    expect(results).toMatchObject([{ status: "error", message: "Radarr did not answer." }]);
  });

  it("does not make series fail too", async () => {
    const shows = [2, 3, 4, 5, 6].map((id) => show(id, `Movie ${id}`, { format: "MOVIE" }));
    const { results } = await match(
      {
        radarr: fails,
        search: () => [found(9, "A Show")],
        series: () => details(9, "A Show", ["2026-10-04"]),
      },
      [...shows, show(1, "A Show")]
    );
    expect(results.at(-1)).toMatchObject({ status: "matched", target: { tvdbId: 9 } });
  });

  it("keeps the id of the mapping if TheTVDB confirms it, without asking Radarr", async () => {
    const { requests } = await match({
      mapping: { 1: { tmdbMovieIds: [7] } },
      movies: () => [{ name: "A Movie", year: "2026", aliases: [] }],
      radarr: () => [],
    });
    expect(requests).toEqual(["movie 7"]);
  });

  it("confirms the id of the mapping if TheTVDB can't", async () => {
    const { results, requests } = await match({
      mapping: { 1: { tmdbMovieIds: [7] } },
      movies: down,
      radarr: () => [onTmdb(7, "A Movie")],
    });
    expect(results).toMatchObject([{ status: "matched", method: "mapping", target: { tmdbId: 7 } }]);
    expect(requests).toEqual(["movie 7", "radarr #7"]);
  });

  it("is not certain of either if the search disagrees with the mapping", async () => {
    const { results } = await match({
      mapping: { 1: { tmdbMovieIds: [7] } },
      radarr: (term) => (term === "tmdb:7" ? [onTmdb(7, "Another", "2010-01-01")] : [onTmdb(8, "A Movie")]),
    });
    expect(results).toMatchObject([
      { status: "needs-review", target: { tmdbId: 7 }, candidates: [{}, { target: { tmdbId: 8 }, confidence: 80 }] },
    ]);
  });

  it("is searched for if the id of the mapping no longer exists", async () => {
    const { results } = await match({
      mapping: { 1: { tmdbMovieIds: [7] } },
      radarr: (term) => (term === "tmdb:7" ? [] : [onTmdb(8, "A Movie")]),
    });
    expect(results).toMatchObject([{ status: "matched", target: { tmdbId: 8 } }]);
  });

  it("still has the id of the mapping while Radarr is down, but does not keep that", async () => {
    const { matcher, requests } = stubMatcher({ mapping: { 1: { tmdbMovieIds: [7] } }, radarr: fails });
    const uncertain = [{ status: "needs-review", target: { tmdbId: 7 } }];
    expect(await matcher.matchAll([media])).toMatchObject(uncertain);
    expect(await matcher.matchAll([media])).toMatchObject(uncertain);
    expect(requests.filter((one) => one === "movie 7")).toHaveLength(2);
  });
});

describe("the cache", () => {
  const seriesOf = () => details(9, "A Show", ["2026-10-04"]);
  const replies = { search: () => [found(9, "A Show")], series: seriesOf };

  it("answers the next time, until it expires", async () => {
    const { matcher, requests } = stubMatcher(replies);
    const first = await matcher.matchAll([show(1, "A Show"), show(2, "Other")]);
    requests.length = 0;
    expect(await matcher.matchAll([show(1, "A Show"), show(2, "Other")])).toEqual(first);
    expect(requests).toEqual([]);

    vi.setSystemTime(NOW + 2 * 24 * 60 * 60 * 1000);
    await matcher.matchAll([show(1, "A Show"), show(2, "Other")]);
    // The series is only asked for its description, which it did not have.
    expect(requests).toEqual(["#9", "Other"]);
  });

  it("is not used once AniList or the mapping say something else", async () => {
    const { matcher, mapping, requests } = stubMatcher(replies);
    await matcher.matchAll([show(1, "A Show")]);
    requests.length = 0;
    await matcher.matchAll([show(1, "Another Show")]);
    expect(requests).not.toEqual([]);
    mapping[1] = { tvdbId: 9, season: 1 };
    expect(await matcher.matchAll([show(1, "A Show")])).toMatchObject([{ method: "mapping" }]);
  });
});

describe("when TheTVDB does not answer", () => {
  it("reports the show as failed, never as unmatched, and tries again later", async () => {
    let isDown = true;
    const { matcher } = stubMatcher({
      search: (query) => (isDown && query === "A Show" ? down() : [found(9, "A Show")]),
      series: () => details(9, "A Show", ["2026-10-04"]),
    });
    expect(await matcher.matchAll([show(1, "A Show"), show(2, "Other")])).toMatchObject([
      { status: "error", target: null, message: "TheTVDB did not answer." },
      { status: "unmatched" },
    ]);
    isDown = false;
    expect(await matcher.matchAll([show(1, "A Show")])).toMatchObject([{ status: "matched" }]);
  });

  it("asks to confirm the mapping, until it can be checked", async () => {
    let isDown = true;
    const { matcher } = stubMatcher({
      mapping: { 1: { tvdbId: 9, season: 1 } },
      series: () => (isDown ? down() : details(9, "A Show", ["2026-10-04"])),
    });
    expect(await matcher.matchAll([show(1, "A Show")])).toMatchObject([
      {
        status: "needs-review",
        confidence: 80,
        target: { tvdbId: 9, season: 1 },
        reasons: [expect.anything(), "It could not be checked: TheTVDB did not answer."],
      },
    ]);
    isDown = false;
    expect(await matcher.matchAll([show(1, "A Show")])).toMatchObject([
      { status: "matched", confidence: 95 },
    ]);
  });

  it("reports every show, also when the login is refused", async () => {
    const { matcher } = stubMatcher({
      search: () => {
        throw new TVDBLoginError("TheTVDB", "status", "No login.");
      },
    });
    const shows = Array.from({ length: 30 }, (_, index) => show(index + 1, `Show ${index}`));
    expect(await matcher.matchAll(shows)).toEqual(
      shows.map(() => ({ status: "error", target: null, message: "No login." }))
    );
  });
});

describe("loads at the same time", () => {
  const replies = {
    search: () => [found(9, "A Show")],
    series: () => details(9, "A Show", ["2026-10-04"]),
  };

  it("share their requests, but not the user's decisions", async () => {
    const { matcher, overrides, requests } = stubMatcher(replies);
    const load = () => matcher.matchAll([show(1, "A Show"), show(2, "Other")]);
    const [first, second] = await Promise.all([load(), load()]);
    expect(second).toEqual(first);
    expect(requests).toHaveLength(3);

    const before = load();
    overrides.set(1, { state: "hidden", kind: "series" });
    expect((await load()).map(({ status }) => status)).toEqual(["hidden", "unmatched"]);
    await before;
  });

  it("share the shows that both of them list", async () => {
    const { matcher, requests } = stubMatcher(replies);
    const [first, second] = await Promise.all([
      matcher.matchAll([show(1, "A Show")]),
      matcher.matchAll([show(2, "Other"), show(1, "A Show")]),
    ]);
    expect(second[1]).toEqual(first[0]);
    expect(requests.filter((request) => request === "A Show")).toHaveLength(1);
  });

  it("go on if one of them is cancelled", async () => {
    const abort = new AbortController();
    const { matcher, requests } = stubMatcher({
      ...replies,
      search: () => {
        abort.abort();
        return replies.search();
      },
    });
    const cancelled = matcher.matchAll([show(1, "A Show")], abort.signal);
    const other = matcher.matchAll([show(1, "A Show")]);
    await expect(cancelled).rejects.toThrow("aborted");
    expect(await other).toMatchObject([{ status: "matched" }]);
    expect(requests).toEqual(["A Show", "#9"]);
  });
});

describe("the title of a match", () => {
  const translated = (id: number, name: string, english: string, ...more: { language: string; name: string; isAlias?: boolean }[]) => ({
    ...details(id, name, ["2026-10-04"]),
    translations: { nameTranslations: [...more, { language: "jpn", name }, { language: "eng", name: english }], overviewTranslations: [] },
  });
  const mapping = { 1: { tvdbId: 9, season: 1 } };

  it("is in English if TheTVDB has an English name", async () => {
    const alias = { language: "eng", name: "Ao no Hako", isAlias: true };
    const { matcher } = stubMatcher({ mapping, series: () => translated(9, "アオのハコ", "Blue Box", alias) });
    expect(await matcher.matchAll([show(1, "Blue Box")])).toMatchObject([
      { title: "Blue Box", candidates: [{ title: "Blue Box" }] },
    ]);
  });

  it("is an English alias, or else the original", async () => {
    const original = details(9, "アオのハコ", ["2026-10-04"]);
    const aliased = { ...original, aliases: [{ language: "eng", name: "Blue Box" }] };
    for (const [series, title] of [[aliased, "Blue Box"], [original, "アオのハコ"]] as const) {
      const { matcher } = stubMatcher({ mapping, series: () => series });
      expect(await matcher.matchAll([show(1, "Blue Box")])).toMatchObject([{ title }]);
    }
  });

  it("is in English for a search result that lacks the translation", async () => {
    const { matcher } = stubMatcher({
      search: () => [found(9, "アオのハコ")],
      series: () => translated(9, "アオのハコ", "Blue Box"),
    });
    const title = { native: "アオのハコ", english: null, romaji: null };
    expect(await matcher.matchAll([show(1, "x", { title })])).toMatchObject([{ title: "Blue Box" }]);
  });

  it("does not change the scores", async () => {
    const confidenceWith = async (series: ReturnType<typeof details>) => {
      const { matcher } = stubMatcher({ search: () => [found(9, "Blue Bax")], series: () => series });
      const [match] = await matcher.matchAll([show(1, "Blue Box")]);
      return match.status === "error" ? undefined : match.confidence;
    };
    expect(await confidenceWith(translated(9, "Blue Bax", "Blue Box"))).toBe(
      await confidenceWith(details(9, "Blue Bax", ["2026-10-04"]))
    );
  });

  describe("of a movie", () => {
    const movie = { id: 70, name: "映画", year: "2026", nameTranslations: ["jpn", "eng"], aliases: [] };
    const media = show(1, "Eiga", { format: "MOVIE", title: { native: "映画", english: null, romaji: null } });
    const match = async (one: object, native = media) => {
      const { matcher, requests } = stubMatcher({
        mapping: { 1: { tmdbMovieIds: [7] } },
        movies: () => [{ ...movie, ...one }],
        movieNames: { 70: "The Movie" },
      });
      return { match: (await matcher.matchAll([native]))[0], requests };
    };

    it("is asked for if there is one in English", async () => {
      const { match: found, requests } = await match({});
      expect(found).toMatchObject({ status: "matched", confidence: 95, title: "The Movie" });
      expect(requests).toEqual(["movie 7", "name of movie 70"]);
    });

    it("costs no request if there is none, or if it is known already", async () => {
      const none = await match({ nameTranslations: ["jpn"] });
      expect(none.match).toMatchObject({ title: "映画" });
      expect(none.requests).toEqual(["movie 7"]);
      const known = await match({ name: "A Movie" }, show(1, "A Movie", { format: "MOVIE" }));
      expect(known.match).toMatchObject({ title: "A Movie" });
      expect(known.requests).toEqual(["movie 7"]);
    });
  });
});

describe("the stored title of a choice", () => {
  const MINUTE = 60_000;
  const target = { kind: "series" as const, tvdbId: 9, season: 1 };
  const english = {
    ...details(9, "アオのハコ"),
    translations: { nameTranslations: [{ language: "eng", name: "Blue Box" }], overviewTranslations: [] },
  };
  const setUp = (replies: Parameters<typeof stubMatcher>[0]) => {
    const stub = stubMatcher(replies);
    stub.overrides.set(1, { state: "matched", target });
    stub.kv.set("match-title:series:9", "アオのハコ");
    return stub;
  };
  const titlesIn = async ({ matcher }: ReturnType<typeof stubMatcher>, ...ids: number[]) =>
    (await matcher.matchAll((ids.length > 0 ? ids : [1]).map((id) => show(id, "Blue Box")))).map((match) =>
      "title" in match ? match.title : undefined
    );
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  /** A reply that comes when the test says so. */
  const held = () => {
    let release = () => {};
    const wait = new Promise<void>((resolve) => (release = resolve));
    return { wait, release };
  };

  it("is looked up again in the background if it was stored without a time, once", async () => {
    const stub = setUp({ series: () => english });
    expect(await titlesIn(stub)).toEqual(["アオのハコ"]);
    await settled();
    expect(await titlesIn(stub)).toEqual(["Blue Box"]);
    await settled();
    expect(stub.requests).toEqual(["#9"]);
    vi.setSystemTime(NOW + 31 * 24 * 60 * MINUTE);
    await titlesIn(stub);
    await settled();
    expect(stub.requests).toEqual(["#9", "#9"]);
  });

  it("does not hold up the others while TheTVDB hangs", async () => {
    const { wait, release } = held();
    const stub = setUp({ series: () => wait.then(() => english) });
    expect(await titlesIn(stub)).toEqual(["アオのハコ"]);
    expect(await titlesIn(stub)).toEqual(["アオのハコ"]);
    expect(stub.requests).toEqual(["#9"]);
    release();
    await settled();
    expect(await titlesIn(stub)).toEqual(["Blue Box"]);
  });

  it("is looked up once for several shows of the same series", async () => {
    const stub = setUp({ series: () => english });
    stub.overrides.set(2, { state: "matched", target: { ...target, season: 2 } });
    await titlesIn(stub, 1, 2);
    await settled();
    expect(await titlesIn(stub, 1, 2)).toEqual(["Blue Box", "Blue Box"]);
    expect(stub.requests).toEqual(["#9"]);
  });

  it("is looked up for two series at a time, and for none after three failures", async () => {
    let now = 0;
    let most = 0;
    const stub = stubMatcher({
      series: async () => {
        most = Math.max(most, ++now);
        await settled();
        now--;
        return down();
      },
    });
    const ids = [1, 2, 3, 4, 5, 6, 7, 8];
    for (const id of ids) {
      stub.overrides.set(id, { state: "matched", target: { ...target, tvdbId: id } });
      stub.kv.set(`match-title:series:${id}`, "アオのハコ");
    }
    await titlesIn(stub, ...ids);
    await vi.waitFor(() => expect(stub.requests.length).toBeGreaterThanOrEqual(3));
    await settled();
    await settled();
    expect(most).toBe(2);
    // The fourth was on its way when the third failed.
    expect(stub.requests.length).toBeLessThanOrEqual(4);
  });

  it("is kept for some minutes if TheTVDB does not answer", async () => {
    const stub = setUp({ series: down });
    for (const minutes of [0, 1, 4]) {
      vi.setSystemTime(NOW + minutes * MINUTE);
      expect(await titlesIn(stub)).toEqual(["アオのハコ"]);
      await settled();
    }
    expect(stub.requests).toEqual(["#9"]);
    vi.setSystemTime(NOW + 6 * MINUTE);
    await titlesIn(stub);
    await settled();
    expect(stub.requests).toEqual(["#9", "#9"]);
  });

  it("is kept if TheTVDB no longer has the series, or sends no translations", async () => {
    for (const reply of [undefined, details(9, "青の箱")]) {
      const stub = setUp({ series: () => reply });
      await titlesIn(stub);
      await settled();
      expect(await titlesIn(stub)).toEqual(["アオのハコ"]);
      await settled();
      expect(stub.requests).toEqual(["#9"]);
    }
  });

  it("is also renewed for a movie", async () => {
    const stub = stubMatcher({
      movies: () => [{ id: 70, name: "映画", year: "2026", nameTranslations: ["eng"], aliases: [] }],
      movieNames: { 70: "The Movie" },
    });
    stub.overrides.set(1, { state: "matched", target: { kind: "movie", tmdbId: 7 } });
    stub.kv.set("match-title:movie:7", "映画");
    await titlesIn(stub);
    await settled();
    expect(await titlesIn(stub)).toEqual(["The Movie"]);
  });

  it("does not replace what the user saves meanwhile", async () => {
    const { wait, release } = held();
    const stub = setUp({ series: () => wait.then(() => english) });
    await titlesIn(stub);
    const other = { ...target, tvdbId: 10 };
    stub.overrides.texts.save(target, { title: "Saved" });
    stub.overrides.texts.save(other, { title: "Other" });
    stub.overrides.set(1, { state: "matched", target: other });
    release();
    await settled();
    expect(stub.overrides.get(1)).toMatchObject({ target: other });
    expect(stub.overrides.texts.get(target)).toMatchObject({ title: "Saved" });
    expect(await titlesIn(stub)).toEqual(["Other"]);
  });

  it("is used without being stored while another process holds the database", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const directory = mkdtempSync(join(tmpdir(), "animetarr-titles-"));
    onTestFinished(() => rmSync(directory, { recursive: true }));
    const path = join(directory, "test.db");
    const stub = setUp({ series: () => english, path });
    const other = new DatabaseSync(path);
    onTestFinished(() => other.close());
    other.exec("BEGIN IMMEDIATE");
    const started = performance.now();
    expect(await titlesIn(stub)).toEqual(["アオのハコ"]);
    await settled();
    expect(await titlesIn(stub)).toEqual(["Blue Box"]);
    stub.overrides.texts.stop();
    // Waiting for the lock would stop the whole server for 5 seconds.
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("in use by another process"));
    const stored = () => other.prepare("SELECT value FROM kv WHERE key = 'match-title:series:9'").get()?.value;
    expect(stored()).toBe('"アオのハコ"');
    expect(await titlesIn(stub)).toEqual(["Blue Box"]);

    other.exec("ROLLBACK");
    const later = performance.now() + 2 * MINUTE;
    const clock = vi.spyOn(performance, "now").mockReturnValue(later);
    onTestFinished(() => clock.mockRestore());
    stub.overrides.texts.stop();
    expect(stored()).toContain("Blue Box");
    expect(stub.requests).toEqual(["#9"]);
  });

  it("is not stored any more once the matcher is stopped", async () => {
    const error = vi.spyOn(console, "error").mockReturnValue();
    const { wait, release } = held();
    const stub = setUp({ series: () => wait.then(() => english) });
    await titlesIn(stub);
    stub.matcher.stop();
    const renew = vi.spyOn(stub.overrides.texts, "renew");
    release();
    await settled();
    await titlesIn(stub);
    await settled();
    expect(renew).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(stub.requests).toEqual(["#9"]);
  });

  it("survives an unexpected error, and says so", async () => {
    const error = vi.spyOn(console, "error").mockReturnValue();
    const stub = setUp({
      series: () => {
        throw new TypeError("a bug");
      },
    });
    await titlesIn(stub);
    await settled();
    expect(error).toHaveBeenCalledOnce();
    expect(await titlesIn(stub)).toEqual(["アオのハコ"]);
  });
});

describe("the description of a match", () => {
  const about = (tvdbId: number, overview?: string) => ({
    ...details(tvdbId, "A Show", ["2026-10-04"], ["2026-10-04"]),
    translations: {
      nameTranslations: [],
      overviewTranslations: [
        { language: "jpn", overview: "説明" },
        ...(overview === undefined ? [] : [{ language: "eng", overview }]),
      ],
    },
  });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  const load = async ({ matcher }: ReturnType<typeof stubMatcher>, ...ids: number[]) =>
    (await matcher.matchAll(ids.map((id) => show(id, "A Show")))).map((match) =>
      "description" in match ? match.description : undefined
    );
  const mapping = { 1: { tvdbId: 9, season: 1 }, 2: { tvdbId: 9, season: 2 } };

  it("comes with the request for the match, and is shared by the seasons", async () => {
    const stub = stubMatcher({ mapping, series: () => about(9, "<b>Someone</b> does\r\nthings.") });
    expect(await load(stub, 1)).toEqual(["Someone does\nthings."]);
    expect(stub.requests).toEqual(["#9"]);
    expect(await load(stub, 1, 2)).toEqual(["Someone does\nthings.", "Someone does\nthings."]);
    await settled();
    expect(stub.requests).toEqual(["#9", "#9"]);
  });

  it("is null without an English text, and that is remembered", async () => {
    for (const overview of [undefined, "", "これは英語ではありません。"]) {
      const stub = stubMatcher({ mapping, series: () => about(9, overview) });
      expect(await load(stub, 1)).toEqual([null]);
      await settled();
      expect(await load(stub, 1)).toEqual([null]);
      await settled();
      expect(stub.requests).toEqual(["#9"]);
      vi.setSystemTime(NOW + 8 * 24 * 60 * 60_000);
      await load(stub, 1);
      await settled();
      expect(stub.requests.length).toBeGreaterThan(1);
      vi.setSystemTime(NOW);
    }
  });

  it("is added in the background to what is cached or chosen already", async () => {
    const stub = stubMatcher({ mapping, series: () => settled().then(() => about(9, "About it.")) });
    await load(stub, 1);
    stub.overrides.set(2, { state: "matched", target: { kind: "series", tvdbId: 9, season: 2 } });
    stub.kv.set("match-title:series:9", { title: "A Show", checkedAt: NOW });
    stub.overrides.texts.stop();
    stub.kv.set("match-title:series:9", { title: "A Show", checkedAt: NOW });
    stub.requests.length = 0;
    expect(await load(stub, 1, 2)).toEqual([null, null]);
    await settled();
    await settled();
    expect(await load(stub, 1, 2)).toEqual(["About it.", "About it."]);
    expect(stub.requests).toEqual(["#9"]);
  });

  it("outlives an outage of TheTVDB, and a series that is gone", async () => {
    let reply: () => ReturnType<typeof about> | undefined = () => about(9, "About it.");
    const stub = stubMatcher({ mapping, series: () => reply() });
    stub.overrides.set(1, { state: "matched", target: { kind: "series", tvdbId: 9, season: 1 } });
    await load(stub, 1);
    await settled();
    for (const [days, next] of [[31, down], [62, () => undefined], [124, () => about(9, "Another.")]] as const) {
      vi.setSystemTime(NOW + days * 24 * 60 * 60_000);
      reply = next;
      expect(await load(stub, 1)).toEqual(["About it."]);
      await settled();
    }
    expect(stub.requests).toHaveLength(4);
    expect(await load(stub, 1)).toEqual(["Another."]);
  });

  it("is not asked for again at once if TheTVDB sends no translations", async () => {
    const stub = stubMatcher({ mapping, series: () => details(9, "A Show", ["2026-10-04"]) });
    for (const minutes of [0, 30]) {
      vi.setSystemTime(NOW + minutes * 60_000);
      expect(await load(stub, 1)).toEqual([null]);
      await settled();
    }
    expect(stub.requests).toEqual(["#9"]);
    vi.setSystemTime(NOW + 61 * 60_000);
    await load(stub, 1);
    await settled();
    expect(stub.requests).toEqual(["#9", "#9"]);
  });

  it("of a movie is used if it comes with what is asked anyway", async () => {
    const eiga = show(1, "Eiga", { format: "MOVIE", title: { native: "映画", english: null, romaji: null } });
    const movies = () => [{ id: 70, name: "映画", year: "2026", nameTranslations: ["eng"], aliases: [] }];
    const tvdbOnly = stubMatcher({
      mapping: { 1: { tmdbMovieIds: [7] } },
      movies,
      movieNames: { 70: "The Movie" },
      movieOverview: "About the movie.",
    });
    expect(await tvdbOnly.matcher.matchAll([eiga])).toMatchObject([
      { title: "The Movie", description: "About the movie." },
    ]);
    expect(tvdbOnly.requests).toEqual(["movie 7", "name of movie 70"]);
    const withRadarr = stubMatcher({
      radarr: () => [radarrMovieSchema.parse(radarrMovie(7, "A Movie", { year: 2026, overview: "From TMDB." }))],
    });
    expect(await withRadarr.matcher.matchAll([show(1, "A Movie", { format: "MOVIE" })])).toMatchObject([
      { target: { tmdbId: 7 }, description: "From TMDB." },
    ]);
  });
});

describe("a table of texts that can't be read", () => {
  const mapping = { 1: { tvdbId: 9, season: 1 }, 2: { tvdbId: 8, season: 1 } };
  const setUp = () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const stub = stubMatcher({ mapping, series: (id) => details(id, "A Show", ["2026-10-04"]) });
    stub.overrides.set(2, { state: "matched", target: { kind: "series", tvdbId: 7, season: 3 } });
    return { ...stub, warn };
  };

  it("costs the titles and descriptions, but neither the season nor a decision", async () => {
    const { matcher, db, warn } = setUp();
    db.exec("DROP TABLE kv");
    warn.mockClear();
    for (let i = 0; i < 2; i++) {
      expect(await matcher.matchAll([show(1, "A Show"), show(2, "A Show")])).toMatchObject([
        { status: "matched", target: { tvdbId: 9 }, title: "A Show", description: null },
        { method: "override", target: { tvdbId: 7, season: 3 }, title: null, description: null },
      ]);
    }
    expect(warn).toHaveBeenCalledOnce();
  });

  it("is not the same as decisions that can't be read, which nothing may hide", async () => {
    const { matcher, db } = setUp();
    db.exec("DROP TABLE match_override");
    await expect(matcher.matchAll([show(1, "A Show")])).rejects.toThrow(StorageError);
  });
});

it("asks for a series that is gone once a day", async () => {
  const { matcher, overrides, requests } = stubMatcher({ series: () => undefined });
  overrides.set(1, { state: "matched", target: { kind: "series", tvdbId: 5, season: 1 } });
  for (const hours of [0, 1, 23, 25]) {
    vi.setSystemTime(NOW + hours * 60 * 60_000);
    await matcher.matchAll([show(1, "A Show")]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(requests).toHaveLength(hours > 24 ? 2 : 1);
  }
});
