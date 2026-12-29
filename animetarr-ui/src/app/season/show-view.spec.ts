import type { LibraryMovie, LibrarySeason, ShowMatch } from "@api";
import { describe, expect, it } from "vitest";

import { doubtful, hidden, matched, matchedMovie, media, movie, music, notListed, show, unmatched } from "../../testing/shows";
import {
  descriptionOf,
  factsOf,
  shortFact,
  isMissing,
  type ListedShow,
  missingFrom,
  noteOn,
  REPORTED,
  shortNumber,
  startOf,
  titleOf,
  trailerIdOf,
  trailerSearch,
  unsupportedReason,
} from "./show-view";

describe("the words on a card", () => {
  it("name a show by its first known title", () => {
    const title = { english: null, romaji: "Sousou no Frieren", native: "葬送のフリーレン" };
    expect(titleOf({ id: 1, title })).toEqual({ main: "Sousou no Frieren" });
    expect(titleOf({ id: 1, title: { ...title, english: "Frieren" } })).toEqual({
      main: "Frieren",
      original: "Sousou no Frieren",
    });
    expect(titleOf({ id: 1, title: { english: null, romaji: null, native: null } }).main).toBe("AniList 1");
  });

  it("leave out what is not known", () => {
    expect(factsOf(media(1, "A"))).toEqual(["12 episodes", "24 min"]);
    expect(factsOf(media(1, "A", { episodes: 1, duration: null }))).toEqual(["1 episode"]);
    expect(factsOf(media(1, "A", { episodes: null, duration: null }))).toEqual([]);
    const facts = ["Web series", "12 episodes", "1 episode", "24 min"];
    expect(facts.map(shortFact)).toEqual(["Web", "12 eps", "1 ep", "24 min"]);
  });

  it("give the length of a movie in hours", () => {
    const facts = (duration: number) => factsOf(media(1, "A", { category: "movie", episodes: 1, duration }));
    expect([facts(100), facts(120), facts(45)]).toEqual([["1 h 40 min"], ["2 h"], ["45 min"]]);
  });

  it.each([
    [{ year: 2026, month: 10, day: 4 }, "Oct 4, 2026"],
    [{ year: 2026, month: 10, day: null }, "Oct 2026"],
    [{ year: 2026, month: null, day: null }, "2026"],
    [{ year: null, month: null, day: null }, "Date unknown"],
    [null, "Date unknown"],
  ])("show %j as %s", (startDate, expected) => {
    expect(startOf(media(1, "A", { startDate }), "en-US")).toBe(expected);
  });

  it("have a description without spoilers", () => {
    const description = "One & two, 3 < 5.\n\n~!He dies.\nReally.!~Three";
    expect(descriptionOf(media(1, "A", { description }))).toBe("One & two, 3 < 5.\n\nThree");
    expect(descriptionOf(media(1, "A", { description: null }))).toBe("");
  });

  it.each([
    ["youtube", "dQw4w9_gX-Q", "dQw4w9_gX-Q"],
    ["youtube", "abc", undefined],
    ["youtube", "dQw4w9WgXcQ?x", undefined],
    ["youtube", "../../evil/", undefined],
    ["dailymotion", "dQw4w9WgXcQ", undefined],
  ])("know a trailer on %s only by an id like %s", (site, id, expected) => {
    expect(trailerIdOf(media(1, "A", { trailer: { id, site, thumbnail: null } }))).toBe(expected);
  });

  it("have a search for those without a trailer", () => {
    expect(trailerIdOf(media(1, "A"))).toBeUndefined();
    expect(trailerSearch(media(1, "A & B"))).toContain("search_query=A%20%26%20B%20pv");
  });

  it("shorten large numbers", () => {
    expect([shortNumber(850), shortNumber(128_909), shortNumber(1_240_000)]).toEqual(["850", "129K", "1M"]);
  });
});

describe("the note on a match", () => {
  const note = (match: ShowMatch, overrides: Partial<ListedShow> = {}) =>
    noteOn({ media: media(1, "A"), match, isReported: false, ...overrides });

  it("says what the show is matched to, and what is doubtful", () => {
    expect(note(matched(1))).toEqual({
      tone: "quiet",
      label: "Matched to",
      link: {
        title: "On TheTVDB",
        url: "https://www.thetvdb.com/dereferrer/series/1",
        site: "TheTVDB",
        season: "season 1",
      },
      reasons: [],
    });
    expect(note(doubtful(1))).toMatchObject({ tone: "warn", label: "Maybe", confidence: 62, link: { season: "season not known" } });
    expect(note(matched(1, "A", 0)).link?.season).toBe("specials");
    expect(note(unmatched)).toMatchObject({ label: "Not found on TheTVDB" });
    expect(note({ status: "error", target: null, message: "Down." })).toMatchObject({
      tone: "error",
      reasons: ["Down."],
    });
  });

  it("only misses a match where there should be one", () => {
    const { media: about } = show(1, "A");
    const down = { status: "error", target: null, message: "Down." } as const;
    expect([unmatched, notListed, down].map((match) => isMissing({ media: about, match }))).toEqual([true, true, true]);
    expect([matched(1), doubtful(1), hidden].some((match) => isMissing({ media: about, match }))).toBe(false);
    expect(isMissing(music(1, "A"))).toBe(false);
  });

  it("links a movie to TMDB", () => {
    const shown = movie(1, "A", matchedMovie("matched"));
    expect(note(shown.match).link).toMatchObject({ site: "TMDB", url: "https://www.themoviedb.org/movie/5" });
    expect(note(unmatched, { media: shown.media }).label).toBe("Not found on TMDB");
    expect(note(unmatched, { media: music(1, "A").media }).label).toBe("Not looked up");
  });

  it("names the series by its id if nothing else is known", () => {
    expect(note(doubtful(9, null)).link?.title).toBe("TheTVDB 9");
  });

  it("doubts what the user had marked as wrong, without a confidence", () => {
    const shown = note(matched(1), { isReported: true });
    expect(shown).toMatchObject({ tone: "warn", label: "Maybe not", reasons: [REPORTED] });
    expect(shown.confidence).toBeUndefined();
  });

  it("says what can't be added, unless it is a series after all", () => {
    expect(unsupportedReason(movie(1, "A"), true)).toBe("Adding movies needs Radarr");
    expect(unsupportedReason(show(1, "A", matchedMovie("matched")), true)).toBe("Adding movies needs Radarr");
    expect(unsupportedReason(movie(1, "A"), false)).toBeUndefined();
    expect(unsupportedReason(music(1, "A"), true)).toBe("Music videos can't be added");
    expect(unsupportedReason(movie(1, "A", matched(1)), true)).toBeUndefined();
    expect(unsupportedReason(show(1, "A", unmatched), true)).toBeUndefined();
  });

  it("tells a series without this season from one with it", () => {
    const target = matched(1, "A", 2);
    const say = (match: ShowMatch, librarySeason: LibrarySeason | null, libraryMovie: LibraryMovie | null = null) =>
      missingFrom({ match, inLibrary: true, librarySeason, libraryMovie });
    expect(say(target, "not-listed")).toBe("In Sonarr without season 2");
    expect(say(target, "awaited")).toBe("Sonarr is waiting for season 2");
    expect(say(target, "not-monitored")).toBe("In Sonarr, but season 2 not monitored");
    expect(say(matched(1, "A", 0), "not-monitored")).toBe("In Sonarr, but specials not monitored");
    expect([say(target, "monitored"), say(target, null)]).toEqual(["", ""]);
    expect(say(matched(1, "A", null), null)).toBe("Sonarr has the series, but maybe not this season");
    expect(say(matchedMovie("matched"), null, "not-monitored")).toBe("In Radarr, but not monitored there");
    expect([say(matchedMovie("matched"), null, "downloaded"), say(matchedMovie("matched"), null)]).toEqual(["", ""]);
    expect(missingFrom({ match: target, inLibrary: false, librarySeason: null, libraryMovie: null })).toBe("");
  });
});
