// The movies that a person can choose from when correcting a match.
import { HttpError, UpstreamError } from "../errors";
import type {
  AnichartMedia,
  MatchCandidate,
  MovieCandidate,
  PickerMovie,
  RadarrMovie,
} from "../models";
import { scoreMovie } from "./movieScoring";
import { type Radarr, radarrNotConfigured } from "./radarr";
import { Recent } from "./recent";
import type { LibraryIds } from "./schedule";

/** How long what TMDB said about a movie is used again. */
const LIFETIME_MS = 10 * 60 * 1000;
const MAX_CACHED = 100;

const STATUS: Record<string, string> = {
  tba: "To be announced",
  announced: "Announced",
  inCinemas: "In cinemas",
  released: "Released",
};

/** The time that one request to Animetarr has for its lookups in Radarr. */
export class Patience {
  private readonly end: number;

  constructor(
    /** Aborted when nobody waits any more. */
    readonly signal: AbortSignal,
    totalMs: number,
    /** For a lookup that starts after most of it has passed. */
    private readonly minMs: number
  ) {
    this.end = Date.now() + totalMs;
  }

  /** @throws UpstreamError if it takes too long, also if it only waits for its turn. */
  async run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const late = AbortSignal.timeout(Math.max(this.minMs, this.end - Date.now()));
    try {
      return await work(AbortSignal.any([this.signal, late]));
    } catch (error) {
      this.signal.throwIfAborted();
      if (!late.aborted || error instanceof UpstreamError) throw error;
      throw new UpstreamError("Radarr", "timeout", "Radarr did not answer in time.");
    }
  }
}

/** Something that is known about a movie without looking it up. */
type KnownMovie = Pick<MatchCandidate, "title" | "year">;

export class MoviePicker {
  private readonly known = new Recent<RadarrMovie | undefined>(LIFETIME_MS, MAX_CACHED);

  /** @param radarr Undefined if it is not set up. Then nothing can be looked up. */
  constructor(private readonly radarr: Radarr | undefined) {}

  /** @param known Used if the movie can't be looked up now. */
  async describe(
    tmdbId: number,
    known: KnownMovie | undefined,
    library: LibraryIds,
    patience: Patience
  ): Promise<PickerMovie | null> {
    try {
      const movie = this.radarr && (await this.lookUp(tmdbId, patience));
      if (movie) return toPicker(movie, library);
      if (this.radarr) return null;
    } catch (error) {
      // The rest is still useful without the details.
      if (!(error instanceof UpstreamError)) throw error;
    }
    return known ? { ...unknownMovie(tmdbId, library), title: known.title, year: known.year } : null;
  }

  /** Add what a person needs to a candidate that is already rated. */
  async enrich(
    { confidence, reasons, ...known }: MatchCandidate,
    target: MovieCandidate["target"],
    library: LibraryIds,
    patience: Patience
  ): Promise<MovieCandidate | undefined> {
    const movie = await this.describe(target.tmdbId, known, library, patience);
    return movie ? { ...movie, target, confidence, reasons } : undefined;
  }

  /** @returns The movies that Radarr finds, the best fit first. */
  async search(
    title: string,
    show: AnichartMedia,
    library: LibraryIds,
    patience: Patience
  ): Promise<MovieCandidate[]> {
    const radarr = this.require();
    const movies = await patience.run((signal) => radarr.searchMovies(title, signal));
    for (const movie of movies) this.known.set(movie.tmdbId, movie);
    return movies
      .map((movie) => toCandidate(movie, show, library))
      .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
  }

  async byId(
    tmdbId: number,
    show: AnichartMedia,
    library: LibraryIds,
    patience: Patience
  ): Promise<MovieCandidate[]> {
    this.require();
    const movie = await this.lookUp(tmdbId, patience);
    return movie ? [toCandidate(movie, show, library)] : [];
  }

  /**
   * Make sure that TMDB has the movie, if there is a way to know.
   *
   * @returns Its title, or undefined if there is no way to know.
   * @throws HttpError 404 if it doesn't, UpstreamError if Radarr can't say so.
   */
  async check(tmdbId: number, patience: Patience): Promise<string | undefined> {
    if (!this.radarr) return undefined;
    const movie = await this.lookUp(tmdbId, patience);
    if (movie) return movie.title;
    throw new HttpError(404, `TMDB has no movie with the id ${tmdbId}.`, { code: "movie-not-found" });
  }

  /** @throws HttpError if Radarr is not set up. */
  private require(): Radarr {
    if (!this.radarr) throw radarrNotConfigured("Movies can't be searched for");
    return this.radarr;
  }

  private async lookUp(tmdbId: number, patience: Patience): Promise<RadarrMovie | undefined> {
    const known = this.known.get(tmdbId);
    if (known) return known.value;
    const radarr = this.require();
    const movie = await patience.run((signal) => radarr.getMovie(tmdbId, signal));
    this.known.set(tmdbId, movie);
    return movie;
  }
}

function toCandidate(movie: RadarrMovie, show: AnichartMedia, library: LibraryIds): MovieCandidate {
  const { confidence, reasons } = scoreMovie(show, movie);
  return {
    ...toPicker(movie, library),
    target: { kind: "movie", tmdbId: movie.tmdbId },
    confidence,
    reasons,
  };
}

function toPicker(movie: RadarrMovie, library: LibraryIds): PickerMovie {
  return {
    ...unknownMovie(movie.tmdbId, library),
    title: movie.title,
    year: movie.year || null,
    image: posterOf(movie),
    status: STATUS[movie.status ?? ""] ?? null,
  };
}

/** A smaller one than Radarr names, which has the size that was uploaded. */
function posterOf({ remotePoster }: RadarrMovie): string | null {
  if (!remotePoster?.startsWith("https://")) return null;
  return remotePoster.replace(/^(https:\/\/image\.tmdb\.org\/t\/p)\/original\//, "$1/w342/");
}

function unknownMovie(tmdbId: number, { movies }: LibraryIds): PickerMovie {
  return {
    kind: "movie",
    tmdbId,
    title: `TMDB ${tmdbId}`,
    year: null,
    image: null,
    status: null,
    link: `https://www.themoviedb.org/movie/${tmdbId}`,
    inLibrary: movies?.has(tmdbId) ?? null,
  };
}
