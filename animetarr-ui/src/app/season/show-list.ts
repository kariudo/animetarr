// Decides which shows are listed, in which order, and what is said about those
// that aren't. Only plain functions, so nothing here knows where a choice is kept.
import type { Category, Country, Media, Preferences, ShowMatch, Sort, Tab } from "@api";

import { headingOf } from "./heading";
import { type ListedShow, missingFrom, needsReview, scoreOf } from "./show-view";

/** The tabs, in order. */
export const TABS: readonly { key: Tab; name: string; one: string; many: string }[] = [
  { key: "shows", name: "Shows", one: "show", many: "shows" },
  { key: "web", name: "Web", one: "web series", many: "web series" },
  { key: "movies", name: "Movies", one: "movie", many: "movies" },
  { key: "shorts", name: "Shorts", one: "short", many: "shorts" },
  { key: "extras", name: "OVAs & specials", one: "OVA or special", many: "OVAs and specials" },
  { key: "music", name: "Music", one: "music video", many: "music videos" },
];

const TAB_OF: Record<Category, Tab> = {
  series: "shows",
  "web-series": "web",
  // Most of them turn out to be series, and it should not be missed.
  unknown: "shows",
  movie: "movies",
  short: "shorts",
  ova: "extras",
  special: "extras",
  music: "music",
};

export const tabOf = ({ category }: Pick<Media, "category">): Tab => TAB_OF[category];

/** Such as "1 movie" or "12 movies". */
export function countOf(count: number, tab: Tab): string {
  const { one, many } = TABS.find(({ key }) => key === tab) ?? TABS[0];
  return `${count} ${count === 1 ? one : many}`;
}

export const SORTS: readonly { key: Sort; name: string }[] = [
  { key: "popularity", name: "Popularity" },
  { key: "trending", name: "Trending" },
  { key: "score", name: "Score" },
  { key: "start", name: "Start date" },
  { key: "title", name: "Title" },
  // Only offered while suggestions are turned on.
  { key: "suggested", name: "Suggested" },
];

export const COUNTRIES: readonly { key: Country; name: string }[] = [
  { key: "jp", name: "Japan" },
  { key: "cn", name: "China" },
  { key: "kr", name: "Korea" },
  { key: "other", name: "Taiwan & other" },
];

/** The parts of a season by how their match is, in this order. */
export const VIEWS = [
  { key: "review", name: "Needs review" },
  { key: "missing", name: "Not found" },
  { key: "failed", name: "Not looked up" },
] as const;

export type View = (typeof VIEWS)[number]["key"];

/** Why the user doesn't want to see a show: it was hidden itself, or its franchise was blocked. */
export type Away = "hidden" | "blocked";

export const KINDS = [
  { key: "new", name: "New titles" },
  { key: "sequel", name: "Sequels and spin-offs" },
] as const;

export type Kind = (typeof KINDS)[number]["key"];

/** The least that can be asked for. Percentages, and users of AniList. */
export const SCORES: readonly number[] = [60, 70, 75, 80, 85];
export const POPULARITIES: readonly number[] = [1_000, 5_000, 10_000, 25_000, 50_000];

/** Everything that decides what is listed. */
export interface ListOptions extends Omit<Preferences, "hiddenTabs" | "suggestions"> {
  query: string;
  /** Any of them will do. Every genre if it is empty. */
  genres: readonly string[];
  score?: number;
  popularity?: number;
  kind?: Kind;
  /** Undefined for all of them. */
  view?: View;
  /** Also list what the user has hidden or blocked. */
  withHidden?: boolean;
  withBlocked?: boolean;
}

/** What a show has to meet. Each can be the one that hides it. */
export type Condition =
  | "tab"
  | "away"
  | "countries"
  | "query"
  | "genres"
  | "score"
  | "popularity"
  | "kind"
  | "view"
  | "hideAdded";

/** Those that the user can set. */
export type FilterCondition = Exclude<Condition, "tab" | "away">;

/**
 * Nearly everything on AniList is Japanese, so that is what a show counts as
 * while its country is missing. Hiding it would mean that nobody notices it.
 */
export function countryOf({ countryOfOrigin }: Pick<Media, "countryOfOrigin">): Country {
  switch (countryOfOrigin) {
    case null:
    case "JP":
      return "jp";
    case "CN":
      return "cn";
    case "KR":
      return "kr";
    default:
      return "other";
  }
}

function awayOf({ blockedBy, match }: ListedShow): Away | undefined {
  if (blockedBy) return "blocked";
  return match.status === "hidden" ? "hidden" : undefined;
}

/** Which view a show belongs to. Nothing if there is nothing to do about its match. */
function viewOf(show: ListedShow): View | undefined {
  if (awayOf(show)) return undefined;
  if (needsReview(show)) return "review";
  switch (show.match.status) {
    case "unmatched":
    case "not-listed":
      // Music videos are never looked for.
      return show.media.category === "music" ? undefined : "missing";
    case "error":
      return "failed";
    default:
      return undefined;
  }
}

/** Whether the library already gets it, as far as that was known when the season was loaded. */
const isAdded = (show: ListedShow) => show.inLibrary === true && !missingFrom(show);

/** Without what people leave out when they type: accents, capitals and punctuation. */
const simplify = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Every title of a show, simplified, since a search looks at all of them on each key. */
const titles = new WeakMap<Media | ShowMatch, readonly string[]>();

function titlesOf(media: Media): readonly string[] {
  let known = titles.get(media);
  if (!known) {
    const { english, romaji, native } = media.title;
    known = [english, romaji, native, ...media.synonyms].filter((title) => title !== null).map(simplify);
    titles.set(media, known);
  }
  return known;
}

/** What it is matched to can have yet another title. */
function matchedTitlesOf(match: ShowMatch): readonly string[] {
  let known = titles.get(match);
  if (!known) {
    const title = "title" in match ? match.title : null;
    known = title ? [simplify(title)] : [];
    titles.set(match, known);
  }
  return known;
}

/** @returns Whether one title has every word, in any order, or the same letters: "rezero" finds "Re:ZERO". */
function searchFor(query: string): (show: ListedShow) => boolean {
  const words = simplify(query).split(" ").filter(Boolean);
  const letters = words.join("");
  return ({ media, match }) =>
    [...titlesOf(media), ...matchedTitlesOf(match)].some(
      (title) => words.every((word) => title.includes(word)) || title.replaceAll(" ", "").includes(letters)
    );
}

export interface Listing {
  /** What to show, in order. */
  shows: readonly ListedShow[];
  /** How many each tab would show. */
  tabs: Record<Tab, number>;
  /** How many more each tab would show, if it weren't for their country. */
  foreign: Record<Tab, Record<Country, number>>;
  /** How many each view of this tab would show. */
  views: Record<View, number>;
  /** How many of this tab each country has, whether they are shown or not. */
  countries: Record<Country, number>;
  /** How many of this tab the user has hidden or blocked, as far as nothing else hides them. */
  away: Record<Away, number>;
  /** How many of this tab don't meet a condition, and how many only don't meet that one. */
  hiddenBy: Record<FilterCondition, { all: number; alone: number }>;
  /** How many of this tab the filters hide, out of those that the search finds. */
  hidden: number;
  /** How many this tab has at all, without what the user has hidden or blocked, unless that is listed too. */
  total: number;
  /** Every genre in the season, by name. */
  genres: readonly string[];
}

const noCountries = (): Record<Country, number> => ({ jp: 0, cn: 0, kr: 0, other: 0 });

/**
 * Search, filter and sort the shows of a season.
 *
 * @param kept Shows that stay in their place although they were just dealt with,
 * as they were then. Otherwise, the next one would move to where
 * the pointer is.
 */
export function arrange(
  shows: readonly ListedShow[],
  options: ListOptions,
  kept: ReadonlyMap<number, ListedShow> = new Map()
): Listing {
  const { tab, query, genres, score, popularity, kind, view, hideAdded } = options;
  const isFound = searchFor(query);
  const listing = {
    shows: [] as ListedShow[],
    tabs: { shows: 0, web: 0, movies: 0, shorts: 0, extras: 0, music: 0 },
    foreign: {
      shows: noCountries(),
      web: noCountries(),
      movies: noCountries(),
      shorts: noCountries(),
      extras: noCountries(),
      music: noCountries(),
    },
    views: { review: 0, missing: 0, failed: 0 },
    away: { hidden: 0, blocked: 0 },
    countries: noCountries(),
    hiddenBy: {
      countries: { all: 0, alone: 0 },
      query: { all: 0, alone: 0 },
      genres: { all: 0, alone: 0 },
      score: { all: 0, alone: 0 },
      popularity: { all: 0, alone: 0 },
      kind: { all: 0, alone: 0 },
      view: { all: 0, alone: 0 },
      hideAdded: { all: 0, alone: 0 },
    },
    hidden: 0,
    total: 0,
  };
  const allGenres = new Set<string>();

  for (const show of shows) {
    const { media } = show;
    const own = { tab: tabOf(media), country: countryOf(media), view: viewOf(show), away: awayOf(show) };
    // Nothing is to be done about their match, so they are in none of the views.
    const isWanted = view === undefined && (own.away === "hidden" ? options.withHidden : options.withBlocked);
    const isGone = own.away !== undefined && !isWanted;
    if (!isGone) media.genres.forEach((genre) => allGenres.add(genre));

    const failed: Condition[] = [];
    const check = (condition: Condition, isMet: boolean) => {
      if (!isMet) failed.push(condition);
    };
    check("tab", own.tab === tab);
    check("away", !isGone);
    check("countries", options.countries.includes(own.country));
    check("query", isFound(show));
    check("genres", genres.length === 0 || genres.some((genre) => media.genres.includes(genre)));
    // Without a score it can't be said to have a good one.
    check("score", score === undefined || (scoreOf(media) ?? 0) >= score);
    check("popularity", popularity === undefined || (media.popularity ?? 0) >= popularity);
    check("kind", kind === undefined || (kind === "new") === (media.continuity === "new"));
    check("hideAdded", !hideAdded || !isAdded(show) || kept.has(media.id));
    const isKept = view !== undefined && own.view === undefined && kept.has(media.id);
    check("view", isKept || view === undefined || view === own.view);

    if (own.tab === tab && !isGone) {
      listing.total++;
      if (failed.length > 0 && !failed.includes("query")) listing.hidden++;
      for (const condition of failed) {
        if (condition === "tab" || condition === "away") continue;
        listing.hiddenBy[condition].all++;
        if (failed.length === 1) listing.hiddenBy[condition].alone++;
      }
    }
    const isForeign = failed.includes("countries");
    if (isForeign && failed.every((condition) => condition === "tab" || condition === "countries")) {
      listing.foreign[own.tab][own.country]++;
    }
    const [first, ...others] = failed;
    if (others.length > 0) continue;
    if (first === undefined) listing.shows.push(show);
    if (first === undefined || first === "tab") listing.tabs[own.tab]++;
    if (first === undefined || first === "countries") listing.countries[own.country]++;
    if ((first === undefined || first === "view") && own.view) listing.views[own.view]++;
    if ((first === undefined || first === "away") && own.away) listing.away[own.away]++;
  }
  const order = orderBy(options.sort);
  const before = (show: ListedShow) => kept.get(show.media.id) ?? show;
  listing.shows.sort((a, b) => order(before(a), before(b)));
  return { ...listing, genres: [...allGenres].sort() };
}

type Order = (a: ListedShow, b: ListedShow) => number;

/** Punctuation around a title, such as in 【OSHI NO KO】, doesn't count. */
const { compare } = new Intl.Collator(undefined, { numeric: true, ignorePunctuation: true });

/** The highest first, and those without a value last. */
const byMost =
  (value: (media: Media) => number | null): Order =>
  (a, b) =>
    (value(b.media) ?? -1) - (value(a.media) ?? -1);

/** A number that is higher for a later day. Without the day, a month comes after its days. */
function startOf({ startDate }: Media): number {
  if (!startDate?.year) return Infinity;
  const { year, month, day } = startDate;
  return year * 10_000 + (month ?? 13) * 100 + (day ?? 32);
}

const byStart: Order = (a, b) => {
  const [first, second] = [startOf(a.media), startOf(b.media)];
  return first === second ? 0 : first - second;
};

const byPopularity = byMost(({ popularity }) => popularity);

/** The best first. What was dismissed is at the very end, where it can be found again. */
const rankOf = ({ suggestion }: ListedShow) => (!suggestion ? -1 : suggestion.isDismissed ? -2 : suggestion.score);

/** With the same score, the more popular one comes first. */
export const bySuggestion: Order = (a, b) => rankOf(b) - rankOf(a) || byPopularity(a, b) || a.media.id - b.media.id;

const ORDER: Record<Exclude<Sort, "title">, Order> = {
  popularity: byPopularity,
  trending: byMost(({ trending }) => trending),
  score: byMost(scoreOf),
  start: byStart,
  suggested: bySuggestion,
};

function orderBy(sort: Sort): Order {
  const names = new Map<ListedShow, string>();
  const name = (show: ListedShow) => {
    const known = names.get(show) ?? headingOf(show).title;
    names.set(show, known);
    return known;
  };
  const byTitle: Order = (a, b) =>
    compare(name(a), name(b)) || seasonOf(a) - seasonOf(b) || a.media.id - b.media.id;
  // With the same value, the more popular one comes first.
  return sort === "title" ? byTitle : (a, b) => ORDER[sort](a, b) || byPopularity(a, b) || byTitle(a, b);
}

/** The specials and those that are not known come last. */
const seasonOf = ({ match }: ListedShow) =>
  (match.target?.kind === "series" && match.target.season) || Number.MAX_SAFE_INTEGER;
