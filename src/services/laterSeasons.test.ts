import { expect, it } from "vitest";

import { sortLaterSeasons } from "./laterSeasons";

const now = Date.parse("2026-12-27T12:00:00Z");
const past = "2026-12-20T12:00:00Z";
const future = "2027-01-03T12:00:00Z";
const episode = (seasonNumber: number, airDateUtc: string | null, hasFile = false) => ({
  seasonNumber,
  airDateUtc,
  hasFile,
});
const sort = (season: number, listed: number[], episodes: ReturnType<typeof episode>[]) =>
  sortLaterSeasons(season, listed.map((seasonNumber) => ({ seasonNumber, monitored: false })), episodes, now);

it("never includes the season itself, earlier ones or the specials", () => {
  const episodes = [0, 1, 2, 3].map((season) => episode(season, future));
  expect(sort(2, [0, 1, 2, 3], episodes)).toEqual({ upcoming: [3], released: [] });
});

it.each([
  ["has aired in part", [episode(1, past), episode(2, past), episode(2, future)], false],
  ["has a file", [episode(1, past), episode(2, null, true)], false],
  ["will air", [episode(1, past), episode(2, future), episode(2, null)], true],
  ["was announced without dates", [episode(1, past), episode(2, null)], true],
  ["was announced without episodes", [episode(1, past)], true],
  ["has no dates, but a later one has aired", [episode(1, past), episode(2, null), episode(3, past)], false],
  ["is of a series without any episodes", [], false],
])("sorts a season that %s", (_case, episodes, isUpcoming) => {
  expect(sort(1, [1, 2], episodes)).toEqual(
    isUpcoming ? { upcoming: [2], released: [] } : { upcoming: [], released: [2] }
  );
});
