import type { ShowMatch, ShowResult } from "@api";
import { describe, expect, it } from "vitest";

import { doubtful, hidden, matched, matchedMovie, media, movie, music, show, unmatched } from "../../testing/shows";
import { arrange, type ListOptions, parseView } from "./show-list";
import {
  descriptionOf,
  factsOf,
  type ListedShow,
  missingSeason,
  noteOn,
  REPORTED,
  startOf,
  titleOf,
  trailerLinkOf,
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

  it("link to the trailer, or else to a search for it", () => {
    const trailer = { id: "abc", site: "youtube", thumbnail: null };
    expect(trailerLinkOf(media(1, "A", { trailer }))).toBe("https://www.youtube.com/watch?v=abc");
    expect(trailerLinkOf(media(1, "A & B"))).toContain("search_query=A%20%26%20B%20pv");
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
    expect(note(doubtful(1))).toMatchObject({ tone: "warn", label: "Maybe", confidence: 62, link: { season: "" } });
    expect(note(matched(1, "A", 0)).link?.season).toBe("specials");
    expect(note(unmatched)).toMatchObject({ label: "Not found on TheTVDB" });
    expect(note({ status: "error", target: null, message: "Down." })).toMatchObject({
      tone: "error",
      reasons: ["Down."],
    });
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
    expect(missingSeason(target, "not-listed")).toBe("In Sonarr without season 2");
    expect(missingSeason(target, "not-monitored")).toBe("In Sonarr, but season 2 not monitored");
    expect(missingSeason(matched(1, "A", 0), "not-monitored")).toBe("In Sonarr, but specials not monitored");
    expect([missingSeason(target, "monitored"), missingSeason(target, null)]).toEqual(["", ""]);
  });
});

describe("the views of a season", () => {
  const list = (one: ShowResult, isReported = false): ListedShow => ({ ...one, isReported });
  const shows = [
    list(show(1, "Certain")),
    list(show(2, "Doubtful", doubtful(2))),
    list(show(3, "Reported"), true),
    list(show(4, "Missing", unmatched)),
    list(show(5, "Hidden", hidden)),
    list(show(6, "Failed", { status: "error", target: null, message: "" })),
    list(music(7, "Song")),
    list({ ...music(8, "Hidden song"), match: hidden }),
  ];
  const ids = (options: ListOptions) => arrange(shows, options).map(({ media: { id } }) => id);

  it("have every show that isn't hidden, or only some", () => {
    expect(ids({ showMusic: false })).toEqual([1, 2, 3, 4, 6]);
    expect(ids({ showMusic: true })).toEqual([1, 2, 3, 4, 6, 7]);
    expect(ids({ showMusic: false, view: "review" })).toEqual([2, 3]);
    expect(ids({ showMusic: false, view: "missing" })).toEqual([4]);
    expect(ids({ showMusic: true, view: "missing" })).toEqual([4, 7]);
    expect(ids({ showMusic: false, view: "failed" })).toEqual([6]);
    // Also music, or it could not be found again.
    expect(ids({ showMusic: false, view: "hidden" })).toEqual([5, 8]);
  });

  it("are named in the address", () => {
    expect([parseView("review"), parseView("nonsense"), parseView(undefined)]).toEqual(["review", undefined, undefined]);
  });
});
