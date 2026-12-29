// Decides how likely it is that a TheTVDB series is an AniList show, and says
// why. Nothing here sends requests, so it can be tested with recorded data.
import {
  type AnichartMedia,
  Format,
  type MatchCandidate,
  type TVDBSeries,
  type TVDBSeriesDetails,
} from "../models";
import {
  daysApart,
  findSeason,
  isStart,
  parseDay,
  type SeasonDates,
  seasonsOf,
  type StartDate,
  startOf,
} from "./airDates";
import type { MappedIds } from "./idMap";
import { commonBeginning, compareTitles, isTooShort, mainTitle, parseTitle } from "./titles";

/** A search is never as sure as the mapping. */
const MAX_SEARCH = 90;
/** The right series, but which season it is has to be confirmed. */
export const MAX_UNKNOWN_SEASON = 80;
/** One title of several, or one episode of several, in a list of specials. */
const MAX_SPECIAL = 80;
/** It may be another series with the same title, such as a remake. */
const MAX_UNKNOWN_DATE = 80;
/** Another series fits about as well. */
const MAX_AMBIGUOUS = 80;
/** Only a part of the title was found, and no date supports it. */
const MAX_SHORTENED = 60;
const MAX_LIVE_ACTION = 40;
/** The title and the date are right, so TheTVDB may just lack the genre. */
const MAX_WITHOUT_GENRE = 80;
/** An OVA, a special or a short that may be one of the specials instead. */
export const MAX_EXTRA = 80;
/** TheTVDB was not asked about the series itself. */
export const MAX_UNCHECKED = 80;

/** Points for each kind of evidence. The sum is the confidence. */
const POINTS = {
  title: 70,
  synonym: 66,
  /** The title of the show that this one continues. */
  prequelTitle: 64,
  /** What the titles of the two have in common. */
  commonTitle: 60,
  /** Their title is ours with a subtitle. */
  longerTitle: 60,
  /** Our title is theirs with a subtitle, as with spin-offs. */
  shorterTitle: 40,
  secondLanguage: 7,
  startsTogether: 20,
  startsNearby: 8,
  isEarlier: 5,
  otherYear: -35,
  startsLater: -45,
  notDated: -15,
  sameCountry: 3,
  otherCountry: -15,
  /** Shows made for two countries have either, so title and date count more. */
  otherCountryButSame: -5,
  anime: 5,
  animation: 3,
  liveAction: -35,
};

/** Said of a series that has the main show as its seasons. */
export const PART_OF_MAIN = "The show that this one belongs to is part of this series.";
export const UNCONFIRMED_EXTRA =
  "Such shows are often among the specials of a series, and nothing confirms that this one isn't.";

/** Said of every match without a season, also of certain ones. */
export const UNKNOWN_SEASON = "Which season it is could not be determined.";

/** Titles that have fewer pairs of letters in common are different titles. */
const MIN_SIMILARITY = 0.6;
/** A candidate below this isn't worth showing. */
export const MIN_CONFIDENCE = 30;

const COUNTRIES: Record<string, string> = { JP: "jpn", CN: "chn", KR: "kor", TW: "twn" };

type TitleKind = "english" | "romaji" | "native" | "synonym" | "prequel" | "common" | "main";
/** Titles that this show does not have itself. */
const DERIVED: readonly TitleKind[] = ["prequel", "common", "main"];

interface KnownTitle {
  kind: TitleKind;
  text: string;
  /** Without the season, if the title names one. */
  isShortened: boolean;
}

/** A show on TV or the web that an OVA, a special or a short may belong to. */
interface MainShow {
  titles: string[];
  /** What the mapping has for it, if anything. */
  tvdbId?: number;
  season?: number;
}

/** What is known about a show, prepared for comparing it with many series. */
export interface ShowFacts {
  titles: KnownTitle[];
  /** It continues another show, as AniList or its own title says. */
  isSequel: boolean;
  /** The season that its title names. */
  season?: number;
  part?: number;
  start?: StartDate;
  /** Often known before the month is. */
  year?: number;
  country?: string;
  /**
   * It is not a show of its own as a rule: an OVA, a special, or something of
   * which the format is not known. TheTVDB has most of them as specials.
   */
  isExtra: boolean;
  /** Only for those and for shorts, because the others are main shows. */
  mainShows: MainShow[];
}

const MAIN_FORMATS: readonly string[] = [Format.TV, Format.ONA];

/** Whether it is a show of its own as a rule, so that its series has it as a season. */
export const isMainShow = ({ format }: Pick<AnichartMedia, "format">) =>
  MAIN_FORMATS.includes(format ?? "");

function findMainShows(show: AnichartMedia, mappedIds: (id: number) => MappedIds | undefined): MainShow[] {
  if (isMainShow(show)) return [];
  const isShort = show.format === Format.TV_SHORT;
  return (show.relations?.edges ?? []).flatMap(({ node }) => {
    // An OVA may belong to a short, but the seasons of a short are its equals.
    const isMain = isMainShow(node) || (node.format === Format.TV_SHORT && !isShort);
    if (node.type !== "ANIME" || !isMain) return [];
    const titles = [node.title?.english, node.title?.romaji, node.title?.native];
    const { tvdbId, season } = mappedIds(node.id) ?? {};
    return [{ titles: titles.flatMap((title) => title ?? []), tvdbId, season }];
  });
}

/** Whether a series has a main show that this show belongs to. */
export function hasMainShow(show: ShowFacts, series: SeriesFacts): boolean {
  return show.mainShows.some(({ tvdbId, titles }) =>
    tvdbId === undefined
      ? titles.some((title) => series.names.some((name) => compareTitles(title, name).score === 1))
      : tvdbId === series.tvdbId
  );
}

/** The anime that a show is related to in this way, such as "PREQUEL". */
export function relatedAnime(show: AnichartMedia, relation: string) {
  return (show.relations?.edges ?? [])
    .filter(({ relationType, node }) => relationType === relation && node.type === "ANIME")
    .map(({ node }) => node);
}

/** @param mappedIds What the mapping has for an AniList id. */
export function describeShow(
  show: AnichartMedia,
  mappedIds: (id: number) => MappedIds | undefined = () => undefined
): ShowFacts {
  const prequels = relatedAnime(show, "PREQUEL");
  const own = [
    { kind: "english" as const, text: show.title.english },
    { kind: "romaji" as const, text: show.title.romaji },
    { kind: "native" as const, text: show.title.native },
    ...show.synonyms.map((text) => ({ kind: "synonym" as const, text })),
  ].flatMap(({ kind, text }) => (text ? [{ kind, text }] : []));
  const parsed = own.map((title) => ({ ...title, ...parseTitle(title.text, prequels.length > 0) }));
  const main = parsed.filter(({ kind }) => kind !== "synonym");
  const isSequel = prequels.length > 0 || main.some(({ isNumbered }) => isNumbered);

  const titles: KnownTitle[] = [];
  const add = (kind: TitleKind, text: string, isShortened: boolean) => {
    if (isTooShort(text) || titles.some((title) => title.text === text)) return;
    titles.push({ kind, text, isShortened });
  };
  for (const { kind, text } of own) add(kind, text, false);
  for (const { kind, base, isNumbered } of parsed) if (isNumbered) add(kind, base, true);
  for (const { title } of prequels) {
    for (const language of ["english", "native", "romaji"] as const) {
      const text = title?.[language];
      if (!text) continue;
      const { base } = parseTitle(text, true);
      add("prequel", base, true);
      const common = commonBeginning(base, show.title[language] ?? "");
      if (common) add("common", common, true);
    }
  }
  for (const { kind, text } of own) {
    const short = kind === "synonym" ? undefined : mainTitle(text);
    if (short) add("main", parseTitle(short, isSequel).base, true);
  }

  return {
    titles,
    isSequel,
    season: main.find(({ season }) => season !== undefined)?.season,
    part: main.find(({ part }) => part !== undefined)?.part,
    start: startOf(show),
    year: show.startDate?.year ?? undefined,
    country: COUNTRIES[show.countryOfOrigin ?? ""],
    isExtra: !isMainShow(show) && show.format !== Format.TV_SHORT,
    mainShows: findMainShows(show, mappedIds),
  };
}

/** What is known about a series, from a search or from the series itself. */
export interface SeriesFacts {
  tvdbId: number;
  /** What to call it: in English if possible. The scores only use `names`. */
  title: string;
  names: string[];
  firstAired?: number;
  year?: number;
  country?: string;
  /** Undefined until the series itself has been looked up. */
  genres?: string[];
  seasons?: SeasonDates[];
}

export function fromSearch(series: TVDBSeries): SeriesFacts {
  const { translations } = series;
  const firstAired = parseDay(series.first_air_time);
  const names = [
    translations?.eng,
    series.name,
    ...Object.values(translations ?? {}),
    ...series.aliases,
  ].flatMap((name) => (name ? [name] : []));
  return {
    tvdbId: series.tvdb_id,
    title: names[0] ?? `TheTVDB ${series.tvdb_id}`,
    names: [...new Set(names)],
    firstAired,
    year: yearOf(firstAired) ?? (Number(series.year) || undefined),
    country: series.country ?? undefined,
  };
}

function englishNameOf({ translations }: TVDBSeriesDetails): string | undefined {
  const english = translations?.nameTranslations.find(
    ({ language, isAlias, name }) => language === "eng" && !isAlias && name.trim() !== ""
  );
  return english?.name;
}

/** Add what only the series itself says to what a search has found, if any. */
export function fromDetails(series: TVDBSeriesDetails, found?: SeriesFacts): SeriesFacts {
  const firstAired = parseDay(series.firstAired) ?? found?.firstAired;
  const englishAliases = series.aliases
    .filter(({ language }) => language === "eng")
    .map(({ name }) => name);
  const names = [
    ...(found?.names ?? []),
    ...englishAliases,
    ...(series.name ? [series.name] : []),
    ...series.aliases.map(({ name }) => name),
  ];
  return {
    tvdbId: series.id,
    title: englishNameOf(series) ?? englishAliases.at(0) ?? found?.title ?? names[0] ?? `TheTVDB ${series.id}`,
    names: [...new Set(names)],
    firstAired,
    year: yearOf(firstAired) ?? found?.year,
    country: series.originalCountry ?? found?.country,
    genres: series.genres.map(({ slug }) => slug),
    seasons: seasonsOf(series),
  };
}

const yearOf = (time: number | undefined) =>
  time === undefined ? undefined : new Date(time).getUTCFullYear();
const formatDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Why a show and a series may be the same, before looking at anything else. */
export interface TitleEvidence {
  points: number;
  reason: string;
  /** Only a part of a title was found. */
  isPartial: boolean;
  /** A title of the show itself is exactly the same, not only similar. */
  isExact?: boolean;
  /**
   * It seems to belong to the series without being one of its seasons, even if
   * a season starts at the same time. It may still be one of the specials.
   */
  isSpinOff?: boolean;
}

function scoreTitles(show: ShowFacts, series: SeriesFacts): TitleEvidence {
  let best: TitleEvidence = { points: 0, reason: "The titles are different.", isPartial: true };
  const sameIn = new Set<TitleKind>();
  for (const { kind, text, isShortened } of show.titles) {
    for (const name of series.names) {
      const { score, prefix } = compareTitles(text, name);
      let evidence: TitleEvidence | undefined;
      if (score === 1) {
        evidence = sameTitle(kind, isShortened, name);
        if (["english", "romaji", "native"].includes(kind)) sameIn.add(kind);
      } else if (prefix && !DERIVED.includes(kind)) {
        // Without its season, a title is also the beginning of every spin-off's.
        evidence =
          prefix === "ours" && !isShortened
            ? { points: POINTS.longerTitle, reason: `TheTVDB has a longer title: "${name}".`, isPartial: true }
            : {
                points: POINTS.shorterTitle,
                reason: `Only the beginning of the title is the same: "${name}".`,
                isPartial: true,
                isSpinOff: !show.isSequel,
              };
      }
      if (score >= MIN_SIMILARITY && score < 1 && !DERIVED.includes(kind)) {
        const full = kind === "synonym" ? POINTS.synonym : POINTS.title;
        const points = Math.round(full * (score * 2 - 1));
        if (points > (evidence?.points ?? 0)) {
          evidence = { points, reason: `Similar title: "${name}".`, isPartial: score < 0.8 };
        }
      }
      if (evidence && evidence.points > best.points) best = evidence;
    }
  }
  if (sameIn.size > 1) {
    best = { ...best, points: best.points + POINTS.secondLanguage };
    best.reason = best.reason.replace(/\.$/, ", in more than one language.");
  }
  return best;
}

/** What the titles alone say about a series that is known in another way. */
export function compareWithSeries(show: ShowFacts, series: SeriesFacts): { fits: boolean; isSpinOff: boolean } {
  const { isPartial, isSpinOff = false } = scoreTitles(show, series);
  return { fits: !isPartial, isSpinOff };
}

function sameTitle(kind: TitleKind, isShortened: boolean, name: string): TitleEvidence {
  switch (kind) {
    case "main":
      return {
        points: POINTS.shorterTitle,
        reason: `Only the main title is the same, without the subtitle: "${name}".`,
        isPartial: true,
      };
    case "prequel":
      return {
        points: POINTS.prequelTitle,
        reason: `It has the title of the show that this one continues: "${name}".`,
        isPartial: false,
      };
    case "common":
      return {
        points: POINTS.commonTitle,
        reason: `It has the beginning of the title, which the show that this one continues shares: "${name}".`,
        isPartial: true,
      };
    default:
      return {
        points: kind === "synonym" ? POINTS.synonym : POINTS.title,
        reason: `Same title${isShortened ? ", apart from the season" : ""}: "${name}".`,
        isPartial: false,
        isExact: true,
      };
  }
}

/**
 * Score a series as the match of a show.
 *
 * @param evidence Replaces the comparison of the titles if the series is known
 * in another way: as that of a related show.
 */
export function scoreSeries(
  show: ShowFacts,
  series: SeriesFacts,
  { now = Date.now(), evidence }: { now?: number; evidence?: TitleEvidence } = {}
): MatchCandidate {
  const compared = evidence ?? scoreTitles(show, series);
  // A show that starts with a season of the main show is still not that season.
  const isPartOfMain = hasMainShow(show, series);
  const title = isPartOfMain ? { ...compared, isSpinOff: true } : compared;
  const reasons = [title.reason, ...(isPartOfMain && !evidence ? [PART_OF_MAIN] : [])];
  let points = title.points;
  let max = MAX_SEARCH;
  const limit = (value: number) => {
    max = Math.min(max, value);
  };

  const { start } = show;
  const seasons = series.seasons?.filter(({ number }) => !title.isSpinOff || number === 0);
  const found = start && seasons ? findSeason(seasons, start) : undefined;
  let season: number | null = null;
  let hasDate = false;

  if (found) {
    season = found.season;
    hasDate = start?.isExact === true;
    points += hasDate ? POINTS.startsTogether : POINTS.startsNearby;
    const what = found.season === 0 ? "A special" : `Season ${found.season}`;
    reasons.push(
      `${what} ${found.aired > now ? "starts" : "started"} on ${formatDay(found.aired)}, like this show.`
    );
  } else if (show.isSequel) {
    if (start && series.firstAired !== undefined) {
      if (series.firstAired > start.to && !isStart(start, series.firstAired)) {
        points += POINTS.startsLater;
        reasons.push(`It first aired on ${formatDay(series.firstAired)}, after this show.`);
      } else {
        points += POINTS.isEarlier;
      }
    }
  } else if (start && series.firstAired !== undefined) {
    const days = daysApart(start, series.firstAired);
    if (isStart(start, series.firstAired)) {
      hasDate = start.isExact;
      points += hasDate ? POINTS.startsTogether : POINTS.startsNearby;
      reasons.push(`It first aired on ${formatDay(series.firstAired)}, like this show.`);
    } else if (days <= 45) {
      points += POINTS.startsNearby;
      reasons.push(`It first aired on ${formatDay(series.firstAired)}, about when this show started.`);
    } else if (days > 180) {
      points += POINTS.otherYear;
      reasons.push(`It first aired on ${formatDay(series.firstAired)}, unlike this show.`);
    } else {
      reasons.push(
        `It first aired on ${formatDay(series.firstAired)}, ${Math.round(days)} days from the start of this show.`
      );
    }
  } else if (series.year !== undefined) {
    if (show.year === undefined) {
      limit(MAX_UNKNOWN_DATE);
      reasons.push("AniList has no date for this show, so it could be an older series with its title.");
    } else if (Math.abs(show.year - series.year) > 1) {
      points += POINTS.otherYear;
      reasons.push(`It is from ${series.year}, unlike this show.`);
    }
  } else if (start && start.to < now) {
    points += POINTS.notDated;
    reasons.push("TheTVDB has no dates for it, although this show has started.");
  }

  // A first season that isn't dated yet, or that started in another month.
  if (season === null && !show.isSequel && !title.isSpinOff && series.seasons) {
    const regular = series.seasons.filter(({ number }) => number > 0);
    if (regular.length === 1 && regular[0].number === 1) season = 1;
  }
  // Announced on TheTVDB, but without dates.
  if (season === null && show.season !== undefined && show.part === undefined) {
    const listed = series.seasons?.find(({ number }) => number === show.season);
    if (listed && listed.number > 0 && listed.aired.length === 0) {
      season = listed.number;
      reasons.push(`TheTVDB lists a season ${season}, without dates.`);
    }
  }

  const isCertain = hasDate && !title.isPartial;
  if (show.country && series.country) {
    const isSame = show.country === series.country;
    if (isSame) points += POINTS.sameCountry;
    else points += isCertain ? POINTS.otherCountryButSame : POINTS.otherCountry;
    if (!isSame) reasons.push("It is from another country.");
  }
  if (series.genres?.length) {
    if (series.genres.includes("anime")) points += POINTS.anime;
    else if (series.genres.includes("animation")) points += POINTS.animation;
    else {
      if (isCertain) limit(MAX_WITHOUT_GENRE);
      else {
        points += POINTS.liveAction;
        limit(MAX_LIVE_ACTION);
      }
      reasons.push("TheTVDB does not list it as animation.");
    }
  } else if (series.genres && !evidence) {
    limit(MAX_WITHOUT_GENRE);
    reasons.push("TheTVDB does not say whether it is animated.");
  }

  if (title.isPartial && !hasDate) limit(MAX_SHORTENED);
  // Only a series of its own, with its title and its date, is certain.
  const first = seasons?.find(({ number }) => number === season)?.aired.at(0);
  const isOwnSeries =
    hasDate &&
    season !== null &&
    (evidence ? !title.isSpinOff : title.isExact && first === found?.aired);
  const isShort = !show.isExtra && show.mainShows.length > 0;
  if ((show.isExtra && !isOwnSeries) || (isShort && title.isPartial)) {
    limit(MAX_EXTRA);
    if (season !== 0) reasons.push(UNCONFIRMED_EXTRA);
  }
  if (season === 0) {
    limit(MAX_SPECIAL);
    reasons.push("It would be one of the specials of this series.");
  }
  if ((show.isSequel || title.isSpinOff) && season === null) {
    limit(MAX_UNKNOWN_SEASON);
    reasons.push(UNKNOWN_SEASON);
  } else if (season === null && series.seasons) {
    reasons.push(UNKNOWN_SEASON);
  }
  return {
    target: { kind: "series", tvdbId: series.tvdbId, season },
    title: series.title,
    year: series.year ?? null,
    confidence: Math.round(Math.max(0, Math.min(points, max))),
    reasons,
  };
}

/** Sort candidates, and lower the best one if another is about as good. */
export function rankCandidates(candidates: MatchCandidate[]): MatchCandidate[] {
  const ranked = candidates
    .filter(({ confidence }) => confidence >= MIN_CONFIDENCE)
    .sort((a, b) => b.confidence - a.confidence);
  const [best, second] = ranked;
  if (second && best.confidence > MAX_AMBIGUOUS && best.confidence - second.confidence < 8) {
    ranked[0] = {
      ...best,
      confidence: MAX_AMBIGUOUS,
      reasons: [...best.reasons, `"${second.title}" (${second.year ?? "no year"}) fits about as well.`],
    };
  }
  return ranked;
}
