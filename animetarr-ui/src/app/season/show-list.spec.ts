import type { Media, ShowResult } from "@api";
import { describe, expect, it } from "vitest";

import { doubtful, hidden, matched, media, movie, music, show, unmatched } from "../../testing/shows";
import { arrange, type ListOptions } from "./show-list";
import type { ListedShow } from "./show-view";

const OPTIONS: ListOptions = {
  tab: "shows",
  sort: "popularity",
  countries: ["jp"],
  hideAdded: false,
  query: "",
  genres: [],
};

const list = (one: ShowResult, isReported = false): ListedShow => ({ ...one, isReported });
const listed = (id: number, overrides: Partial<Media>) => {
  const title = `Show ${id}`;
  return list({ ...show(id, title), media: media(id, title, overrides) });
};
const idsOf = (shows: readonly ListedShow[]) => shows.map((one) => one.media.id);
const inOrder = (shows: readonly ListedShow[], options: Partial<ListOptions>) =>
  idsOf(arrange(shows, { ...OPTIONS, ...options }).shows);
/** In the order of the ids, where that of the list doesn't matter. */
const ids = (shows: readonly ListedShow[], options: Partial<ListOptions> = {}) =>
  inOrder(shows, options).sort((a, b) => a - b);

describe("the tabs", () => {
  const shows = [
    listed(1, { category: "series" }),
    listed(2, { category: "web-series" }),
    listed(3, { category: "unknown" }),
    listed(4, { category: "movie" }),
    listed(5, { category: "short" }),
    listed(6, { category: "ova" }),
    listed(7, { category: "special" }),
    listed(8, { category: "music" }),
  ];

  it("divide the categories, and count what each would show", () => {
    expect(ids(shows)).toEqual([1, 3]);
    expect(ids(shows, { tab: "web" })).toEqual([2]);
    expect(ids(shows, { tab: "movies" })).toEqual([4]);
    expect(ids(shows, { tab: "shorts" })).toEqual([5]);
    expect(ids(shows, { tab: "extras" })).toEqual([6, 7]);
    expect(ids(shows, { tab: "music" })).toEqual([8]);
    expect(arrange(shows, OPTIONS).tabs).toEqual({ shows: 2, web: 1, movies: 1, shorts: 1, extras: 2, music: 1 });
    // Where a search has found something.
    expect(arrange(shows, { ...OPTIONS, query: "show 5" }).tabs).toMatchObject({ shows: 0, shorts: 1 });
  });
});

describe("the country", () => {
  const shows = [
    listed(1, { countryOfOrigin: "JP" }),
    listed(2, { countryOfOrigin: "CN" }),
    listed(3, { countryOfOrigin: "KR" }),
    listed(4, { countryOfOrigin: "TW" }),
    listed(5, { countryOfOrigin: "US" }),
    listed(6, { countryOfOrigin: null }),
  ];

  it("hides the others, and counts them", () => {
    // One without a country is far more likely to be Japanese than not.
    expect(ids(shows)).toEqual([1, 6]);
    expect(ids(shows, { countries: ["cn"] })).toEqual([2]);
    expect(ids(shows, { countries: ["kr", "other"] })).toEqual([3, 4, 5]);
    const { countries, hiddenBy } = arrange(shows, OPTIONS);
    expect(countries).toEqual({ jp: 2, cn: 1, kr: 1, other: 2 });
    expect(hiddenBy.countries).toEqual({ all: 4, alone: 4 });
  });
});

describe("the order", () => {
  const shows = [
    listed(1, { popularity: 5, averageScore: null, meanScore: 90, trending: null, startDate: { year: 2026, month: 10, day: null } }),
    listed(2, { popularity: null, averageScore: 70, trending: 0, startDate: null }),
    listed(3, { popularity: 50, averageScore: null, trending: 3, startDate: { year: 2026, month: 10, day: 30 } }),
    listed(4, { popularity: 9, averageScore: 80, trending: 8, startDate: { year: 2026, month: null, day: null } }),
  ];

  it.each([
    ["popularity", [3, 4, 1, 2]],
    ["trending", [4, 3, 2, 1]],
    ["score", [1, 4, 2, 3]],
    ["start", [3, 1, 4, 2]],
    ["title", [1, 2, 3, 4]],
  ] as const)("by %s has those without a value last", (sort, expected) => {
    expect(inOrder(shows, { sort })).toEqual(expected);
  });

  it("puts the more popular one first if they are the same otherwise", () => {
    const same = [1, 2, 3].map((id) => listed(id, { popularity: id, averageScore: 70 }));
    expect(inOrder(same, { sort: "score" })).toEqual([3, 2, 1]);
  });

  it("by title ignores what is around a title, and knows numbers", () => {
    const named = ["Season 10", "【Oshi no Ko】", "season 9", "Alpha"].map((title, id) => list(show(id, title)));
    expect(inOrder(named, { sort: "title" })).toEqual([3, 1, 2, 0]);
  });
});

describe("the search", () => {
  const title = { english: "Re:ZERO -Starting Life-", romaji: "Re:Zero kara Hajimeru", native: "Re:ゼロから始める" };
  const shows = [
    listed(1, { title, synonyms: ["ReZero: Pokémon"] }),
    listed(2, { title: { english: null, romaji: "Sousou no Frieren", native: null } }),
  ];

  it.each(["rezero", "re zero", "life starting", "HAJIMERU", "ゼロ", "pokemon", " re:zero! "])("finds “%s”", (query) => {
    expect(ids(shows, { query })).toEqual([1]);
  });

  it("needs all words in the same title", () => {
    expect(ids(shows, { query: "starting pokemon" })).toEqual([]);
    expect(ids(shows, { query: "!" })).toEqual([1, 2]);
  });
});

describe("the filters", () => {
  it("find genres, scores, popularity and what continues something", () => {
    const shows = [
      listed(1, { genres: ["Action"], averageScore: 80, popularity: 9000, continuity: "new" }),
      listed(2, { genres: ["Comedy", "Drama"], averageScore: null, popularity: 800, continuity: "sequel" }),
      listed(3, { genres: [], averageScore: 60, popularity: null, continuity: "spin-off" }),
    ];
    expect(ids(shows, { genres: ["Action", "Drama"] })).toEqual([1, 2]);
    expect(ids(shows, { score: 60 })).toEqual([1, 3]);
    expect(ids(shows, { popularity: 1000 })).toEqual([1]);
    expect(ids(shows, { kind: "new" })).toEqual([1]);
    expect(ids(shows, { kind: "sequel" })).toEqual([2, 3]);
    expect(arrange(shows, OPTIONS).genres).toEqual(["Action", "Comedy", "Drama"]);
    // Two of them don't hide the same show twice.
    const { hiddenBy, total } = arrange(shows, { ...OPTIONS, genres: ["Action"], score: 70 });
    expect([hiddenBy.genres, hiddenBy.score, total]).toEqual([{ all: 2, alone: 0 }, { all: 2, alone: 0 }, 3]);
  });

  it("hide what the library gets, but not a season that it lacks", () => {
    const shows = [
      list(show(1, "Whole", matched(1, "Whole"), true, "monitored")),
      list(show(2, "Without it", matched(2, "Without it"), true, "not-listed")),
      list(show(3, "Unknown", matched(3, "Unknown"), null)),
      list(show(4, "Not there", matched(4, "Not there"), false)),
      list(show(5, "Season unknown", matched(5, "Season unknown"), true)),
    ];
    expect(ids(shows, { hideAdded: true })).toEqual([2, 3, 4]);
  });
});

describe("the views of a season", () => {
  const shows = [
    list(show(1, "Certain")),
    list(show(2, "Doubtful", doubtful(2))),
    list(show(3, "Reported"), true),
    list(show(4, "Missing", unmatched)),
    list(show(5, "Hidden", hidden)),
    list(show(6, "Failed", { status: "error", target: null, message: "" })),
    list(movie(7, "Missing movie")),
    list(music(8, "Song")),
    list({ ...music(9, "Hidden song"), match: hidden }),
  ];

  it("have every show, or only some", () => {
    expect(ids(shows)).toEqual([1, 2, 3, 4, 6]);
    expect(ids(shows, { view: "review" })).toEqual([2, 3]);
    expect(ids(shows, { view: "missing" })).toEqual([4]);
    expect(ids(shows, { view: "failed" })).toEqual([6]);
    expect(ids(shows, { view: "missing", tab: "movies" })).toEqual([7]);
    // Music is never looked for, so none of it is missing.
    expect(ids(shows, { view: "missing", tab: "music" })).toEqual([]);
  });

  it("are counted within the tab, whichever is shown", () => {
    const views = { review: 2, missing: 1, failed: 1 };
    expect(arrange(shows, OPTIONS)).toMatchObject({ views, total: 5, hidden: 0 });
    expect(arrange(shows, { ...OPTIONS, view: "failed" })).toMatchObject({ views, total: 5, hidden: 4 });
  });
});

describe("what the user doesn't want to see", () => {
  const blockedBy = { id: 1, name: "One", reason: "" };
  const shows = [
    list(show(1, "One")),
    list({ ...show(2, "Blocked"), blockedBy }),
    list({ ...listed(3, { countryOfOrigin: "CN" }), blockedBy }),
    list(show(4, "Hidden", hidden)),
    list({ ...show(5, "Both", hidden), blockedBy }),
    listed(6, { countryOfOrigin: "CN" }),
    list({ ...movie(7, "Blocked movie"), blockedBy }),
  ];

  it("is listed among the others if they ask for it", () => {
    expect(ids(shows)).toEqual([1]);
    expect(ids(shows, { withBlocked: true })).toEqual([1, 2, 5]);
    expect(ids(shows, { withHidden: true })).toEqual([1, 4]);
    // There is nothing to do about the match of these.
    expect(ids(shows, { withBlocked: true, withHidden: true, view: "missing" })).toEqual([]);
    const { hidden: withThem } = arrange(shows, { ...OPTIONS, withBlocked: true, view: "missing" });
    expect(withThem).toBe(arrange(shows, { ...OPTIONS, view: "missing" }).hidden);
  });

  it("is counted apart from what the filters hide", () => {
    const away = { blocked: 2, hidden: 1 };
    expect(arrange(shows, OPTIONS)).toMatchObject({ away, hidden: 1, total: 2, tabs: { shows: 1, movies: 0 } });
    // The Chinese one is hidden by its country now, and only by that.
    expect(arrange(shows, { ...OPTIONS, withBlocked: true })).toMatchObject({ away, hidden: 2, tabs: { shows: 3, movies: 1 } });
    // What the search leaves out is not hidden by a filter.
    expect(arrange(shows, { ...OPTIONS, query: "one" })).toMatchObject({ hidden: 0 });
  });
});
