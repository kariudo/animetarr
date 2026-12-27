import { expect, it } from "vitest";

import { anichartMediaSchema, Season, type ShowMatch } from "../models";
import { anilistShow } from "../testing/anilistShow";
import { toSeriesData } from "./legacySchedule";

const convert = (match: ShowMatch, overrides: object = {}) =>
  toSeriesData(
    { media: anichartMediaSchema.parse(anilistShow(1, "A Show", overrides)), match },
    2026,
    Season.fall
  );

const target = { kind: "series" as const, tvdbId: 9, season: 2 };
const uncertain: ShowMatch = {
  status: "needs-review",
  target,
  title: "Another Show",
  confidence: 60,
  method: "search",
  reasons: ["Similar title."],
  candidates: [{ target, title: "Another Show", year: 2020, confidence: 60, reasons: [] }],
};

it("describes the show on AniList, and names the series next to it", () => {
  const shown = convert(uncertain, {
    description: "One &amp; two.<br><br>\n<i>Three</i>",
    startDate: { year: 2026, month: 10, day: 4 },
    synonyms: ["AS", "A Show"],
  });
  expect(shown).toMatchObject({
    tvdbId: 9,
    title: "A Show",
    aliases: ["AS"],
    airdate: "2026-10-04",
    description: "One & two.\n\nThree",
    matchStatus: "needs-review",
    matchTitle: "Another Show",
    matchReasons: ["Similar title."],
  });
});

it("has no id without a series", () => {
  const movie: ShowMatch = { ...uncertain, target: { kind: "movie", tmdbId: 9 } };
  const failed: ShowMatch = { status: "error", target: null, message: "No answer." };
  expect(convert(movie).tvdbId).toBe(0);
  expect(convert(failed)).toMatchObject({
    tvdbId: 0,
    matchStatus: "error",
    matchReasons: ["No answer."],
    airdate: undefined,
    description: "No overview available.",
  });
});
