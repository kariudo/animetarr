import { beforeEach, expect, it, vi } from "vitest";

import { Season } from "../models";
import { anilistPage, anilistShow } from "../testing/anilistShow";
import { stubService } from "../testing/stubServer";
import { AniList } from "./anichart";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 27) });
  vi.spyOn(console, "debug").mockReturnValue();
  return () => void vi.useRealTimers();
});

const start = async (...pages: { media: unknown[]; hasNextPage?: boolean }[]) => {
  const { baseUrl, requests } = await stubService((_request, count) => {
    const { media, hasNextPage } = pages[count - 1];
    return { json: anilistPage(media, hasNextPage) };
  });
  return { anilist: new AniList({ baseUrl }), requests };
};

it("gets all formats of a season with the same requests", async () => {
  const { anilist, requests } = await start(
    { media: [anilistShow(1, "A"), anilistShow(2, "B")], hasNextPage: true },
    { media: [anilistShow(2, "B"), anilistShow(4, "C", { isAdult: true }), anilistShow(5, "D")] }
  );
  const shows = await anilist.getSeasonMedia(2026, Season.fall);
  expect(shows.map(({ id }) => id)).toEqual([1, 2, 5]);
  const variables = { season: "FALL", year: 2026 };
  expect(requests.map(({ body }) => body)).toMatchObject([
    { variables: { ...variables, page: 1 } },
    { variables: { ...variables, page: 2 } },
  ]);
  expect(JSON.stringify(requests[0].body)).toContain("perPage: 50");
});

it.each([
  ["has an error", { ...anilistPage([]), errors: [{ message: "Internal Server Error" }] }],
  ["does not say whether there are more", {
    data: { Page: { pageInfo: { hasNextPage: null }, media: [anilistShow(2, "B")] } },
  }],
])("does not take a list for complete if a page %s", async (_name, second) => {
  vi.spyOn(console, "warn").mockReturnValue();
  const { baseUrl } = await stubService((_request, count) => ({
    json: count === 1 ? anilistPage([anilistShow(1, "A")], true) : second,
  }));
  await expect(new AniList({ baseUrl }).getSeasonMedia(2026, Season.fall)).rejects.toMatchObject({
    name: "UpstreamError",
    kind: "invalid-response",
  });
});

it("gets music by its date", async () => {
  const { anilist, requests } = await start({ media: [anilistShow(3, "Song", { format: "MUSIC" })] });
  expect(await anilist.getMusic(2026, Season.fall)).toMatchObject([{ id: 3 }]);
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toMatchObject({ variables: { after: 20260999, before: 20261300 } });
});

it("never asks for more than its limit counts", async () => {
  // AniList counts every list in a query as a request, and the limiter counts
  // what is sent, so they only agree if every query has one list.
  const { baseUrl, requests } = await stubService((_request, count) => ({
    json: anilistPage([], count % 2 === 1),
  }));
  const anilist = new AniList({ baseUrl, maxPerWindow: 9, maxWaitMs: 20 });
  await anilist.getSeasonMedia(2026, Season.fall);
  await anilist.getMusic(2026, Season.fall);
  await anilist.getContinuingMedia(2026, Season.fall);
  await anilist.getMedia(1);
  const charged = requests.map(({ body }) => JSON.stringify(body).match(/\bPage\s*\(/g)?.length);
  expect(charged).toEqual(Array.from({ length: 9 }, () => 1));
  await expect(anilist.getMusic(2025, Season.fall)).rejects.toMatchObject({ kind: "rate-limited" });
  expect(requests).toHaveLength(9);
});

it("asks for a show by its id, but never for one for adults", async () => {
  const { baseUrl, requests } = await stubService(() => ({ json: anilistPage([]) }));
  expect(await new AniList({ baseUrl }).getMedia(5)).toBeUndefined();
  expect(requests[0].body).toMatchObject({
    query: expect.stringMatching(/media\(id: \$id, type: ANIME, isAdult: false\)/) as unknown,
    variables: { id: 5 },
  });
});

it("gets the shows that still go on", async () => {
  const show = (id: number, season: string, seasonYear: number, overrides: object = {}) =>
    anilistShow(id, `Show ${id}`, { season, seasonYear, ...overrides });
  const until = (year: number, month: number | null, day: number | null) => ({
    endDate: { year, month, day },
  });
  const running = {
    media: [
      show(1, "SUMMER", 2026),
      show(2, "FALL", 2025),
      show(3, "SUMMER", 2025), // More than a year ago.
      show(4, "FALL", 2026), // Of the season itself, though it started before.
      show(5, "SUMMER", 2026, { season: null }),
      show(6, "SUMMER", 2026, { format: "MOVIE" }),
    ],
  };
  const ended = {
    media: [
      show(1, "SUMMER", 2026),
      show(7, "SUMMER", 2026, until(2026, 12, 20)),
      show(8, "SUMMER", 2026, until(2026, 10, 3)), // Only its last episode.
    ],
  };
  const { anilist, requests } = await start(running, ended);
  const shows = await anilist.getContinuingMedia(2026, Season.fall);
  expect(shows.map(({ id }) => id)).toEqual([1, 2, 7]);
  const started = { after: 20250899, before: 20261000 };
  expect(requests.map(({ body }) => body)).toMatchObject([
    { variables: started },
    { variables: { ...started, until: 20261014 } },
  ]);
});

it("only says that a show goes on in a later season if there is reason to", async () => {
  const show = (id: number, overrides: object) =>
    anilistShow(id, `Show ${id}`, { startDate: { year: 2026, month: 10, day: 4 }, ...overrides });
  const next = (date: number) => ({ nextAiringEpisode: { episode: 13, airingAt: date / 1000 } });
  const { anilist, requests } = await start({
    media: [
      show(1, {}),
      show(2, { episodes: 12 }),
      show(3, { episodes: 24 }),
      show(4, next(Date.UTC(2026, 11, 28))),
      show(5, next(Date.UTC(2027, 0, 3))),
      show(6, { endDate: { year: 2027, month: 3, day: null } }),
      show(7, { endDate: { year: 2026, month: 12, day: 28 } }),
    ],
  }, { media: [] });
  const shows = await anilist.getContinuingMedia(2027, Season.winter);
  expect(shows.map(({ id }) => id)).toEqual([3, 5, 6]);
  expect(requests[0].body).toMatchObject({ variables: { after: 20251199, before: 20270100 } });
});
