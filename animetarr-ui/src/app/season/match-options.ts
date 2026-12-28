// What the user can choose from when correcting a match.
import type { CandidatesResult, MatchChange, PickerCandidate, RestoredChoice } from "@api";

import { matchLinkOf, seasonName, tmdbLink, tvdbLink } from "./show-view";

export interface MatchOption {
  /** Unique in the dialog: the same series can also be a search result. */
  id: string;
  candidate: PickerCandidate;
  isCurrent: boolean;
}

/** The current match first, then what else the show may be. */
export function suggestionsOf(result: CandidatesResult): MatchOption[] {
  const current = currentCandidate(result);
  const others = result.candidates.filter((one) => !current || !isSame(one, current));
  return [
    ...(current ? [{ id: "current", candidate: current, isCurrent: true }] : []),
    ...others.map((candidate) => ({ id: `suggested-${keyOf(candidate)}`, candidate, isCurrent: false })),
  ];
}

export function resultsOf({ search }: CandidatesResult): MatchOption[] {
  return (search?.results ?? []).map((candidate) => ({
    id: `found-${keyOf(candidate)}`,
    candidate,
    isCurrent: false,
  }));
}

function keyOf(candidate: PickerCandidate): string {
  return candidate.kind === "series" ? `series-${candidate.tvdbId}` : `movie-${candidate.tmdbId}`;
}

const isSame = (a: PickerCandidate, b: PickerCandidate) => keyOf(a) === keyOf(b);

function currentCandidate({ current, currentSeries, currentMovie, candidates }: CandidatesResult): PickerCandidate | undefined {
  if (!current.target) return undefined;
  const { target } = current;
  // That the user chose it says nothing about how well it fits.
  const isChosen = current.method === "override";
  const rated = { confidence: isChosen ? null : current.confidence, reasons: current.reasons };
  const unknown = {
    title: matchLinkOf(current)?.title ?? "",
    year: null,
    image: null,
    status: null,
    inLibrary: null,
  };
  if (target.kind === "movie") {
    const known =
      currentMovie ?? candidates.find((one) => one.kind === "movie" && one.tmdbId === target.tmdbId);
    if (known?.kind === "movie") return { ...known, title: current.title ?? known.title, ...rated, target };
    const { tmdbId } = target;
    return { ...unknown, ...rated, kind: "movie", tmdbId, link: tmdbLink(tmdbId), target };
  }
  // Called what it is called on the card.
  if (currentSeries) return { ...currentSeries, title: current.title ?? currentSeries.title, ...rated, target };
  const { tvdbId } = target;
  return { ...unknown, ...rated, kind: "series", tvdbId, link: tvdbLink(tvdbId), seasons: null, target };
}

/** The seasons to choose from, with the specials last. */
export function seasonsOf(candidate: PickerCandidate): number[] {
  if (candidate.kind === "movie") return [];
  const { seasons, target } = candidate;
  if (!seasons) return target.season === null ? [] : [target.season];
  return [...seasons.filter((season) => season > 0), ...seasons.filter((season) => season === 0)];
}

/** Null if it is not known. */
export function suggestedSeason(candidate: PickerCandidate): number | null {
  if (candidate.kind === "movie") return null;
  const { season } = candidate.target;
  return season !== null && seasonsOf(candidate).includes(season) ? season : null;
}

/** What to save when an option was chosen. */
export function changeTo(candidate: PickerCandidate, season: number | null): MatchChange {
  return candidate.kind === "movie"
    ? { state: "matched", kind: "movie", tmdbId: candidate.tmdbId }
    : { state: "matched", kind: "series", tvdbId: candidate.tvdbId, season };
}

/** What showing a hidden entry again brings back, for a sentence. */
export function describeRestored(restored: RestoredChoice | null): string {
  if (!restored) return "what Animetarr finds by itself";
  if (restored.state === "not-listed") return "that it is not listed yet";
  const { target, series, movie } = restored;
  if (target.kind === "movie") return `your match, “${movie?.title ?? `TMDB ${target.tmdbId}`}”`;
  const season = target.season === null ? "" : `, ${seasonName(target.season).toLowerCase()}`;
  return `your match, “${series?.title ?? `TheTVDB ${target.tvdbId}`}”${season}`;
}
