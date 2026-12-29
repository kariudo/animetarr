// How well the shows of a season fit what is in the library. It only sorts what
// is listed anyway, and nothing about the library is sent anywhere, except that
// AniList is asked about shows by their ids. docs/suggestions.md explains it.
import { z } from "zod";

import {
  type Availability,
  GetTitle,
  type MatchTarget,
  type ShowResult,
  type Suggestion,
  type SuggestionState,
} from "../models";
import type { AniList } from "./anichart";
import { type Database, StorageError } from "./db";
import type { IdMap } from "./idMap";
import { PreferencesStore } from "./preferences";
import { access, type KeyValueStore, type MatchOverrides } from "./repositories";
import type { LibraryIds } from "./schedule";
import { type Fit, Taste } from "./taste";
import { type Traits, TraitStore } from "./traits";

/** With fewer anime, a single one would decide too much. */
const MIN_LIBRARY = 20;
/** Of a larger library, only so many are looked at: that takes 40 requests to AniList. */
const MAX_LIBRARY = 2_000;
/** From here on, what is still missing doesn't change much any more. */
const ENOUGH = 0.95;
/** From here on, it is worth showing something. */
const HALF = 0.5;

/** What a show is to a related one in the library, and how much that says, from 0 to 1. */
const RELATIONS: Partial<Record<string, { text: string; weight: number }>> = {
  PREQUEL: { text: "Sequel to", weight: 0.75 },
  SEQUEL: { text: "Prequel to", weight: 0.6 },
  SIDE_STORY: { text: "Main story of", weight: 0.6 },
  PARENT: { text: "Side story of", weight: 0.4 },
  SPIN_OFF: { text: "Has a spin-off,", weight: 0.5 },
  ALTERNATIVE: { text: "Another version of", weight: 0.5 },
  OTHER: { text: "Related to", weight: 0.35 },
};
/** The library has other seasons of the same series. */
const SAME_SERIES = 0.75;
/** Who hasn't got what came before is less likely to want this. */
const WITHOUT_PREQUEL = 0.7;

export interface SuggestionServices {
  anilist: Pick<AniList, "getTraits">;
  db: Database;
  kv: KeyValueStore;
  idMap: Pick<IdMap, "getAll">;
  overrides: Pick<MatchOverrides, "getAll">;
  /** How long to wait between two requests to AniList. */
  pauseMs?: number;
}

export interface SuggestedShows {
  state: SuggestionState;
  /** By AniList id. */
  shows: ReadonlyMap<number, Suggestion>;
}

type Target = `series:${number}` | `movie:${number}`;

/** The anime in the library. */
interface Anime {
  /** The series and movies in it that something belongs to, by AniList id. */
  belongsTo: ReadonlyMap<number, readonly Target[]>;
  /** What stands for a series or movie: one of `chosen`, unless the library is too large. */
  standsFor: ReadonlyMap<Target, number>;
  /** One for each series and movie, which stands for all of it. */
  chosen: number[];
}

export class Suggestions {
  private readonly preferences: PreferencesStore;
  private readonly traits: TraitStore;

  constructor(private readonly services: SuggestionServices) {
    this.preferences = new PreferencesStore(services.kv);
    this.traits = new TraitStore(services.anilist, services.db, () => this.isOn, services.pauseMs);
  }

  /** End what runs in the background. Call this before the database is closed. */
  stop(): void {
    this.traits.stop();
  }

  private get isOn(): boolean {
    return this.preferences.get().suggestions;
  }

  /**
   * Rate the shows of a season by what is known already, and look up the rest in
   * the background, for the next time.
   *
   * @param sonarr Whether the series of the library could be read.
   * @returns Undefined if suggestions are turned off.
   */
  rate(shows: readonly ShowResult[], library: LibraryIds, sonarr: Availability): SuggestedShows | undefined {
    if (!this.isOn) return undefined;
    if (sonarr.status !== "ok") return without({ status: "unavailable", message: sonarr.message });
    if (this.services.idMap.getAll().size === 0) {
      const message = "The list that tells which anime your library has could not be loaded yet.";
      return without({ status: "unavailable", message });
    }
    try {
      return this.rateBy(shows, this.findAnime(library));
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      // The season itself is more important.
      return without({ status: "unavailable", message: error.message });
    }
  }

  private rateBy(shows: readonly ShowResult[], anime: Anime): SuggestedShows {
    const { chosen } = anime;
    const needed = MIN_LIBRARY;
    if (chosen.length < needed) {
      return without({ status: "not-enough", libraryCount: chosen.length, needed });
    }
    const candidates = shows.filter(isOpen);
    const wanted = [...new Set([...chosen, ...candidates.map(({ media }) => media.id)])];
    this.traits.want(wanted);

    const known = new Map(
      chosen.flatMap((id) => {
        const traits = this.traits.get(id);
        return traits ? [[id, traits] as const] : [];
      })
    );
    const countOf = (ids: number[]) => ids.filter((id) => this.traits.get(id) !== undefined).length;
    const [libraryKnown, total] = [countOf(chosen), wanted.length];
    const allKnown = countOf(wanted);
    const libraryCount = known.size;
    const isReady = libraryKnown >= chosen.length * ENOUGH && allKnown >= total * ENOUGH;
    if (isReady && libraryCount < needed) return without({ status: "not-enough", libraryCount, needed });
    const { problem } = this.traits;
    const state: SuggestionState = isReady
      ? { status: "ready", libraryCount }
      : { status: "preparing", libraryCount, known: allKnown, total, ...(problem && { problem }) };
    if (libraryCount < needed || libraryKnown < chosen.length * HALF) return without(state);

    const taste = new Taste(known);
    const dismissed = this.dismissed();
    return {
      state,
      shows: new Map(
        candidates.map((show) => {
          const isDismissed = dismissed.has(show.media.id);
          return [show.media.id, { ...this.describe(show, taste, anime), isDismissed }];
        })
      ),
    };
  }

  private describe(show: ShowResult, taste: Taste, anime: Anime): Omit<Suggestion, "isDismissed"> {
    const { media } = show;
    // The season has these already, and they are newer.
    const traits: Traits = {
      genres: media.genres,
      tags: this.traits.get(media.id)?.tags ?? [],
      studios: (media.studios?.nodes ?? []).map(({ id }) => id),
      source: media.source,
      isSettled: false,
    };
    const fit = taste.rate(traits, sameStory(show, anime));
    const relation = relationTo(show, anime.belongsTo);
    const isLater = media.relations.edges.some(({ relationType }) => relationType === "PREQUEL");
    const score = relation
      ? 1 - (1 - relation.weight) * (1 - fit.fit)
      : fit.fit * (isLater ? WITHOUT_PREQUEL : 1);
    const reasons = [
      relation?.reason ?? (isLater ? "Continues a show that was not found in your library" : undefined),
      reasonFor(fit),
      studioOf(show, fit),
    ].filter((reason) => reason !== undefined);
    // Something that speaks for it comes first.
    if (!relation && isLater) reasons.push(...reasons.splice(0, 1));
    return { score: Math.round(score * 100), reasons };
  }

  private findAnime({ series, movies }: LibraryIds): Anime {
    const belongsTo = new Map<number, Target[]>();
    const add = (id: number, target: Target) => belongsTo.set(id, [...(belongsTo.get(id) ?? []), target]);
    const ofSeries = new Map<number, { id: number; season: number }>();
    const ofMovies = new Map<number, number>();
    const addSeries = (id: number, tvdbId: number | undefined, season: number | null | undefined) => {
      // One of the specials of a series isn't what the series is like, and is often not there.
      if (tvdbId === undefined || season === 0 || !series?.has(tvdbId)) return;
      add(id, `series:${tvdbId}`);
      // The first season stands for the series. An unknown one can be all of it.
      const one = { id, season: season ?? 1 };
      const known = ofSeries.get(tvdbId);
      if (!known || one.season < known.season || (one.season === known.season && id < known.id)) {
        ofSeries.set(tvdbId, one);
      }
    };
    const addMovie = (id: number, tmdbId: number) => {
      if (!movies?.has(tmdbId)) return;
      add(id, `movie:${tmdbId}`);
      ofMovies.set(tmdbId, Math.min(id, ofMovies.get(tmdbId) ?? id));
    };
    const decisions = this.services.overrides.getAll();
    for (const [id, { tvdbId, season, tmdbMovieIds }] of this.services.idMap.getAll()) {
      const state = decisions.get(id)?.state;
      if (state === "matched" || state === "not-listed") continue;
      addSeries(id, tvdbId, season);
      for (const tmdbId of tmdbMovieIds ?? []) addMovie(id, tmdbId);
    }
    for (const [id, decision] of decisions) {
      if (decision.state !== "matched") continue;
      const { target }: { target: MatchTarget } = decision;
      if (target.kind === "series") addSeries(id, target.tvdbId, target.season);
      else addMovie(id, target.tmdbId);
    }
    const standsFor = new Map<Target, number>([
      ...[...ofSeries].map(([tvdbId, { id }]) => [`series:${tvdbId}`, id] as const),
      ...[...ofMovies].map(([tmdbId, id]) => [`movie:${tmdbId}`, id] as const),
    ]);
    return { belongsTo, standsFor, chosen: sample([...new Set(standsFor.values())], MAX_LIBRARY) };
  }

  /** Remember that a show is not for the user. That doesn't hide it, and can be taken back. */
  dismiss(anilistId: number): void {
    access(() =>
      this.services.db
        .prepare("INSERT OR IGNORE INTO suggestion_dismissal (anilist_id, created_at) VALUES (?, ?)")
        .run(anilistId, Date.now())
    );
  }

  /** Suggest a show again. Does nothing if it was not dismissed. */
  restore(anilistId: number): void {
    access(() =>
      this.services.db.prepare("DELETE FROM suggestion_dismissal WHERE anilist_id = ?").run(anilistId)
    );
  }

  private dismissed(): Set<number> {
    const rows = access(() => this.services.db.prepare("SELECT anilist_id FROM suggestion_dismissal").all());
    return new Set(rows.map((row) => dismissalRow.parse(row).anilist_id));
  }
}

const dismissalRow = z.object({ anilist_id: z.int() });

const without = (state: SuggestionState): SuggestedShows => ({ state, shows: new Map() });

/** Whether the user could still want it: neither there already, nor turned down. */
function isOpen({ media, match, blockedBy, inLibrary, librarySeason, libraryMovie }: ShowResult): boolean {
  if (blockedBy || match.status === "hidden" || media.category === "music") return false;
  if (inLibrary !== true) return true;
  return librarySeason === "not-listed" || librarySeason === "not-monitored" || libraryMovie === "not-monitored";
}

/** What stands in the library for the show itself, and for what it is directly related to. */
function sameStory({ media, match }: ShowResult, { belongsTo, standsFor }: Anime): Set<number> {
  const related = media.relations.edges.flatMap(({ relationType, node }) =>
    RELATIONS[relationType ?? ""] ? [node.id] : []
  );
  const targets = [media.id, ...related].flatMap((id) => belongsTo.get(id) ?? []);
  // The mapping often lacks a new season, but the match knows its series.
  const target = match.target;
  if (target) targets.push(target.kind === "series" ? `series:${target.tvdbId}` : `movie:${target.tmdbId}`);
  return new Set(targets.flatMap((one) => standsFor.get(one) ?? []));
}

/** The closest relation of a show to something in the library. */
function relationTo(
  { media, match, inLibrary }: ShowResult,
  library: Anime["belongsTo"]
): { reason: string; weight: number } | undefined {
  const [closest] = media.relations.edges
    .flatMap(({ relationType, node }) => {
      const targets = library.get(node.id);
      const relation = RELATIONS[relationType ?? ""];
      if (!targets || !relation) return [];
      const title = node.title && GetTitle({ title: node.title });
      // Of a series, the library may have other seasons than this one.
      const isMovie = targets.some((target) => target.startsWith("movie:"));
      const where = isMovie ? "which is in your library" : "whose series is in your library";
      const what = `${title ? `“${title}”` : "a show"}, ${where}`;
      return [{ reason: `${relation.text} ${what}`, weight: relation.weight }];
    })
    .sort((a, b) => b.weight - a.weight);
  const isSeason = match.status === "matched" && match.target.kind === "series" && match.target.season !== 0;
  if (!isSeason || inLibrary !== true || (closest && closest.weight >= SAME_SERIES)) return closest;
  const title = match.title ? `“${match.title}”, which is in your library` : "a series in your library";
  return { reason: `Another season of ${title}`, weight: SAME_SERIES };
}

function reasonFor({ common }: Fit): string | undefined {
  return common ? `Like ${common.count} others in your library: ${common.names.join(", ")}` : undefined;
}

function studioOf({ media }: ShowResult, { studios }: Fit): string | undefined {
  const [first] = studios;
  const studio = media.studios?.nodes.find(({ id }) => id === first?.id);
  return first && studio ? `By ${studio.name}, like ${first.count} others in your library` : undefined;
}

/**
 * Some of the ids, spread evenly. Mostly the same ones when the library changes,
 * so that only few have to be looked up.
 */
function sample(ids: number[], max: number): number[] {
  if (ids.length <= max) return ids;
  const spread = (id: number) => Math.imul(id, 0x9e3779b1) >>> 0;
  return ids.sort((a, b) => spread(a) - spread(b)).slice(0, max);
}
