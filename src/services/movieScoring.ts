// Decides how likely it is that a movie that Radarr found is an AniList movie,
// and says why. Like scoring.ts, but a movie has one date and a length.
import type { AnichartMedia, MatchCandidate, RadarrMovie } from "../models";
import { daysApart, isStart, parseDay, startOf } from "./airDates";
import { compareTitles, isTooShort, mainTitle, normalizeTitle } from "./titles";

/** A search is never as sure as the mapping. */
const MAX_SEARCH = 90;
/** Likely, but the title, the date or the kind of movie leaves a doubt. */
const MAX_DOUBTFUL = 80;
const MAX_LIVE_ACTION = 40;

/** Points for each kind of evidence. The sum is the confidence. */
const POINTS = {
  title: 70,
  synonym: 66,
  /** Without words such as "the Movie", which are written or left out at will. */
  plainTitle: 64,
  /** One title is the beginning of the other. */
  partOfTitle: 45,
  secondLanguage: 7,
  sameDate: 20,
  nearDate: 10,
  sameYear: 8,
  /** Perhaps where it came out later, or a date that has changed since. */
  nextYear: -20,
  otherYear: -40,
  sameCountry: 2,
  otherCountry: -15,
  animation: 3,
  liveAction: -35,
  sameLength: 5,
  otherLength: -15,
};

/** Titles that have fewer pairs of letters in common are different titles. */
const MIN_SIMILARITY = 0.6;
/** Shorter than this is no feature film, but an OVA, a pilot or a short. */
const SHORT_MINUTES = 40;
/** Movies come to other countries later, and a festival can be earlier. */
const NEAR_DAYS = 120;

const LANGUAGES: Record<string, string[]> = {
  JP: ["Japanese"],
  CN: ["Chinese"],
  TW: ["Chinese"],
  KR: ["Korean"],
};

const MOVIE_WORDS = /劇場版|映画|アニメ|剧场版|劇場先行版|\b(?:gekij[oō]u?-?ban|eiga|anime|the movie|movie|film)\b/giu;

/** The title without the words that only say that it is a movie. */
function withoutMovieWords(title: string): string {
  const rest = title.normalize("NFKC").replace(MOVIE_WORDS, " ").trim();
  return isTooShort(rest) ? title : rest;
}

/**
 * The titles to search for, the most promising ones first. Radarr only finds
 * movies that have every word, so the last ones leave out what others may not
 * have written: that it is a movie, and the subtitle.
 */
export function movieQueries({ title }: Pick<AnichartMedia, "title">): string[] {
  const { native, english, romaji } = title;
  const full = [native, english, romaji].flatMap((text) => text || []);
  const plain = full.slice(0, 1).map(withoutMovieWords);
  const short = plain.flatMap((text) => mainTitle(text) ?? []).filter((text) => !isTooShort(text));
  const seen = new Set<string>();
  return [...full, ...plain, ...short].filter((query) => {
    const key = normalizeTitle(query);
    return key !== "" && !seen.has(key) && seen.add(key);
  });
}

interface TitleEvidence {
  points: number;
  reason: string;
  isSame: boolean;
  /** Only the same as a synonym, and only without words such as "the Movie". */
  isLoose?: boolean;
}

function scoreTitles(show: AnichartMedia, names: string[]): TitleEvidence & { languages: number } {
  let best: TitleEvidence = { points: 0, reason: "The titles are different.", isSame: false };
  const { english, romaji, native } = show.title;
  const main = [english, romaji, native];
  // Often the English title is just the romaji, which proves nothing more.
  const languages = new Set<string>();
  for (const [index, title] of [...main, ...show.synonyms].entries()) {
    if (!title) continue;
    const isMain = index < main.length;
    let isSame = false;
    for (const name of names) {
      const evidence = compareTitle(title, name, isMain);
      if (evidence.isSame) isSame = true;
      if (evidence.points > best.points) best = evidence;
    }
    if (isMain && isSame) languages.add(normalizeTitle(title));
  }
  if (languages.size > 1) {
    best = { ...best, reason: best.reason.replace(/\.$/, ", in more than one language.") };
  }
  return { ...best, languages: languages.size };
}

function compareTitle(ours: string, theirs: string, isMain: boolean): TitleEvidence {
  const { score, prefix } = compareTitles(ours, theirs);
  if (score === 1) {
    const points = isMain ? POINTS.title : POINTS.synonym;
    return { points, reason: `Same title: "${theirs}".`, isSame: true };
  }
  if (compareTitles(withoutMovieWords(ours), withoutMovieWords(theirs)).score === 1) {
    const reason = `Nearly the same title: "${theirs}".`;
    return { points: POINTS.plainTitle, reason, isSame: true, isLoose: !isMain };
  }
  const close = score >= MIN_SIMILARITY ? Math.round(POINTS.title * (score * 2 - 1)) : 0;
  // Only a digit apart, but that makes it a sequel.
  const similar = numbersIn(ours) === numbersIn(theirs) ? close : Math.min(close, POINTS.partOfTitle);
  if (prefix && similar < POINTS.partOfTitle) {
    const reason = `Only a part of the title is the same: "${theirs}".`;
    return { points: POINTS.partOfTitle, reason, isSame: false };
  }
  return { points: similar, reason: `Similar title: "${theirs}".`, isSame: false };
}

const numbersIn = (title: string) => normalizeTitle(title).match(/\d+/g)?.join() ?? "";

/**
 * Score a movie that Radarr found as the match of an AniList movie.
 *
 * @param options.isMapped Whether the community mapping has this movie too.
 */
export function scoreMovie(
  show: AnichartMedia,
  movie: RadarrMovie,
  { isMapped = false } = {}
): MatchCandidate {
  const names = [movie.title, movie.originalTitle, ...movie.alternateTitles.map(({ title }) => title)];
  const title = scoreTitles(show, names.flatMap((name) => name || []));
  const reasons = [title.reason];
  let points = title.points + (title.languages > 1 ? POINTS.secondLanguage : 0);
  let max = title.isSame ? MAX_SEARCH : MAX_DOUBTFUL;
  const limit = (value: number, reason: string) => {
    max = Math.min(max, value);
    reasons.push(reason);
  };

  if (title.isLoose) limit(MAX_DOUBTFUL, "That is only one of its other names, and without words such as \"the Movie\".");

  const start = startOf(show);
  const premiere = parseDay(movie.inCinemas);
  const releases = [movie.digitalRelease, movie.physicalRelease].map((date) => parseDay(date));
  const dates = [premiere, ...releases].filter((date) => date !== undefined);
  const year = movie.year || undefined;
  const ownYear = show.startDate?.year ?? undefined;
  const same = start && dates.find((date) => isStart(start, date));
  let isSameDay = false;
  let isSameYear = false;
  if (same !== undefined) {
    isSameDay = start?.isExact === true;
    isSameYear = true;
    points += isSameDay ? POINTS.sameDate : POINTS.nearDate;
    reasons.push(`It came out on ${new Date(same).toISOString().slice(0, 10)}, like this movie.`);
    // An old movie can come out on disc on the day of a new one, but then the
    // mapping would not have its id.
    if (!isMapped && same !== premiere && year !== ownYear) {
      limit(MAX_DOUBTFUL, `That was on disc or online, and TMDB has it as from ${year ?? "an unknown year"}.`);
    }
  } else if (start && dates.some((date) => daysApart(start, date) <= NEAR_DAYS)) {
    isSameYear = year === ownYear;
    points += POINTS.nearDate;
    reasons.push("It came out within a few months of this movie.");
  } else if (year === undefined || ownYear === undefined) {
    limit(
      MAX_DOUBTFUL,
      `${year === undefined ? "TMDB" : "AniList"} has no date for it, so it could be another movie with its title.`
    );
  } else if (year === ownYear) {
    isSameYear = true;
    points += POINTS.sameYear;
    reasons.push(`It is from ${year} too.`);
  } else {
    points += Math.abs(year - ownYear) === 1 ? POINTS.nextYear : POINTS.otherYear;
    limit(MAX_DOUBTFUL, `It is from ${year}, unlike this movie.`);
  }

  const ourMinutes = (show.episodes ?? 1) === 1 ? show.duration : null;
  let isSameLength = false;
  if (ourMinutes && movie.runtime) {
    const difference = Math.abs(ourMinutes - movie.runtime);
    isSameLength = difference <= Math.max(2, ourMinutes * 0.05);
    if (isSameLength) points += POINTS.sameLength;
    else if (difference > Math.max(5, ourMinutes * 0.25)) {
      points += POINTS.otherLength;
      limit(MAX_DOUBTFUL, `It takes ${movie.runtime} minutes, and this movie ${ourMinutes}.`);
    }
  }

  // Without a length to compare, it can be the pilot or the OVA of the movie.
  if (!show.duration && movie.runtime && movie.runtime < SHORT_MINUTES) {
    limit(MAX_DOUBTFUL, `It only takes ${movie.runtime} minutes, and AniList has no length for this movie.`);
  }

  const languages = LANGUAGES[show.countryOfOrigin ?? ""];
  const language = movie.originalLanguage?.name;
  if (languages && language) {
    if (languages.includes(language)) points += POINTS.sameCountry;
    else {
      points += POINTS.otherCountry;
      reasons.push(`Its language is ${language}.`);
    }
  }
  if (movie.genres.includes("Animation")) points += POINTS.animation;
  else if (movie.genres.length === 0) limit(MAX_DOUBTFUL, "TMDB does not say whether it is animated.");
  else {
    points += POINTS.liveAction;
    limit(MAX_LIVE_ACTION, "TMDB does not list it as animation.");
  }

  // A remake or another movie of the same name can have the same year, so the
  // year needs something else that agrees.
  const isConfirmed = isSameDay || (isSameYear && (isSameLength || title.languages > 1));
  if (!isConfirmed && max > MAX_DOUBTFUL) {
    limit(MAX_DOUBTFUL, "Nothing but the title and perhaps the year says that it is this one.");
  }
  return {
    target: { kind: "movie", tmdbId: movie.tmdbId },
    title: movie.title,
    year: year ?? null,
    confidence: Math.round(Math.max(0, Math.min(points, max))),
    reasons,
  };
}
