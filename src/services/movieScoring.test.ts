import { describe, expect, it } from "vitest";

import { anichartMediaSchema, radarrMovieSchema } from "../models";
import { anilistShow } from "../testing/anilistShow";
import { radarrMovie } from "../testing/fakeRadarr";
import { movieQueries, scoreMovie } from "./movieScoring";

const show = (title: string, rest: object = {}) =>
  anichartMediaSchema.parse(
    anilistShow(1, title, {
      format: "MOVIE",
      startDate: { year: 2023, month: 9, day: 29 },
      duration: 100,
      ...rest,
    })
  );
const score = (title: string, movie: object = {}, media = show("A Long Journey")) =>
  scoreMovie(media, radarrMovieSchema.parse(radarrMovie(7, title, movie))).confidence;

describe("scoreMovie", () => {
  it("is certain of the same title and date", () => {
    expect(score("A Long Journey")).toBeGreaterThanOrEqual(85);
    expect(score("A Long Journey", { runtime: 0, status: "announced" })).toBeGreaterThanOrEqual(85);
  });

  it.each([
    ["a remake", "A Long Journey", { year: 2003, inCinemas: "2003-09-29T00:00:00Z" }],
    ["one from the year after", "A Long Journey", { year: 2024, inCinemas: "2024-08-29T00:00:00Z" }],
    ["a namesake that isn't animated", "A Long Journey", { genres: ["Drama"], originalLanguage: { name: "French" } }],
    [
      "a namesake of the same year with another length",
      "A Long Journey",
      { inCinemas: "2023-02-01T00:00:00Z", runtime: 20 },
    ],
    ["one without any date", "A Long Journey", { year: 0, inCinemas: null }],
    ["another title on the same day", "Something Else", {}],
    ["its sequel", "A Long Journey 2", { year: 2025, inCinemas: "2025-09-29T00:00:00Z" }],
  ])("is not certain of %s", (_case, title, movie) => {
    expect(score(title, movie)).toBeLessThanOrEqual(80);
  });

  it("counts the same title twice as one language", () => {
    const [english, romaji] = ["Echo", "Echo"];
    const media = show("x", { title: { english, romaji, native: "エコー" }, duration: null });
    const sameYear = { inCinemas: "2023-02-01T00:00:00Z" };
    expect(score("Echo", sameYear, media)).toBeLessThanOrEqual(80);
    expect(score("Echo", { ...sameYear, originalTitle: "エコー" }, media)).toBeGreaterThanOrEqual(85);
  });

  it("prefers the title to a sequel when the date has changed since", () => {
    const later = { year: 2024, inCinemas: "2024-08-29T00:00:00Z" };
    expect(score("A Long Journey", later)).toBeGreaterThan(
      score("A Long Journey 2", { year: 0, inCinemas: null })
    );
  });
});

it("asks for full titles first, and then for less", () => {
  const media = show("x", {
    title: { native: "映画 旅人: 最後の戦い", english: "Traveler: The Last Fight", romaji: "Traveler: The Last Fight" },
  });
  const queries = movieQueries(media);
  expect(queries.slice(0, 2)).toEqual(["映画 旅人: 最後の戦い", "Traveler: The Last Fight"]);
  expect(queries.length).toBeLessThanOrEqual(4);
  expect(new Set(queries).size).toBe(queries.length);
});
