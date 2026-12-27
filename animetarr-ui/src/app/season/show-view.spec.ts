import { describe, expect, it } from "vitest";

import { doubtful, matched, matchedMovie, media, movie, music, show, unmatched } from "../../testing/shows";
import { countMatches, descriptionOf, factsOf, matchTitleOf, noteOn, startOf, titleOf, trailerLinkOf, unsupportedReason } from "./show-view";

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
  it("is only there when it is doubtful", () => {
    expect(noteOn(matched(1))).toBeUndefined();
    expect(noteOn(doubtful(1))).toMatchObject({ tone: "warn", confidence: 62 });
    expect(noteOn(unmatched)).toMatchObject({ label: "Not found on TheTVDB" });
    expect(noteOn({ status: "error", target: null, message: "Down." })).toMatchObject({
      tone: "error",
      reasons: ["Down."],
    });
  });

  it("names the series by its id if nothing else is known", () => {
    expect(matchTitleOf(doubtful(9, null))).toBe("TheTVDB 9");
  });

  it("is counted for the whole season", () => {
    const shows = [show(1, "A"), show(2, "B"), show(3, "C", doubtful(3)), show(4, "D", unmatched)];
    expect(countMatches(shows)).toBe("2 matched, 1 uncertain, 1 not found");
    const others = [movie(5, "E"), movie(6, "F"), music(7, "G")];
    expect(countMatches([...shows, ...others])).toBe("2 matched, 1 uncertain, 1 not found, 2 movies, 1 music video");
  });

  it("says what can't be added, unless it is a series after all", () => {
    expect(unsupportedReason(movie(1, "A"))).toBe("Movies can't be added yet");
    expect(unsupportedReason(show(1, "A", matchedMovie("matched")))).toBe("Movies can't be added yet");
    expect(unsupportedReason(music(1, "A"))).toBe("Music videos can't be added");
    expect(unsupportedReason(movie(1, "A", matched(1)))).toBeUndefined();
    expect(unsupportedReason(show(1, "A", unmatched))).toBeUndefined();
  });
});
