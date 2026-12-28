import { onTestFinished } from "vitest";

import type { RadarrMovie, TVDBMovie, TVDBSeries, TVDBSeriesDetails } from "../models";
import { openDatabase } from "../services/db";
import { IdMap, type MappedIds } from "../services/idMap";
import { Matcher } from "../services/matcher";
import { Radarr } from "../services/radarr";
import { KeyValueStore, MatchCache, MatchOverrides } from "../services/repositories";
import { TVDB } from "../services/tvdb";

export interface StubbedReplies {
  /** By AniList id. */
  mapping?: Record<string, MappedIds>;
  search?: (query: string, year?: number) => TVDBSeries[];
  /** Undefined stands for a series that does not exist. */
  series?: (tvdbId: number) => TVDBSeriesDetails | undefined | Promise<TVDBSeriesDetails | undefined>;
  movies?: (tmdbId: number) => TVDBMovie[];
  /** By their ids on TheTVDB. */
  movieNames?: Record<number, string>;
  movieOverview?: string;
  /** What Radarr finds for a title or "tmdb:1". Without it, Radarr is not set up. */
  radarr?: (term: string) => RadarrMovie[];
  /** Of the database. By default it is in memory. */
  path?: string;
}

/** A matcher that gets its answers from functions, and counts its questions. */
export function stubMatcher({
  mapping = {},
  search = () => [],
  series = () => undefined,
  movies = () => [],
  movieNames = {},
  movieOverview,
  radarr,
  path = ":memory:",
}: StubbedReplies) {
  const db = openDatabase(path);
  const requests: string[] = [];

  class StubTVDB extends TVDB {
    override searchSeries(query: string, year?: number) {
      requests.push(year ? `${query} (${year})` : query);
      return Promise.resolve().then(() => search(query, year));
    }
    override getSeries(tvdbId: number) {
      requests.push(`#${tvdbId}`);
      return Promise.resolve().then(() => series(tvdbId));
    }
    override getMoviesByTmdbId(tmdbId: number) {
      requests.push(`movie ${tmdbId}`);
      return Promise.resolve().then(() => movies(tmdbId));
    }
    override getEnglishMovie(movieId: number) {
      requests.push(`name of movie ${movieId}`);
      return Promise.resolve({ name: movieNames[movieId], overview: movieOverview });
    }
  }
  class StubRadarr extends Radarr {
    constructor(private readonly find: (term: string) => RadarrMovie[]) {
      super({
        baseUrl: "http://radarr.test",
        apiKey: "k",
        qualityProfileId: "1",
        rootFolderPath: "/movies",
        minimumAvailability: "released",
      });
    }
    override searchMovies(title: string) {
      requests.push(`radarr ${title}`);
      return Promise.resolve().then(() => this.find(title));
    }
    override getMovie(tmdbId: number) {
      requests.push(`radarr #${tmdbId}`);
      return Promise.resolve().then(() => this.find(`tmdb:${tmdbId}`).at(0));
    }
  }
  class StubIdMap extends IdMap {
    override get(anilistId: number) {
      return mapping[anilistId];
    }
  }

  const kv = new KeyValueStore(db);
  const overrides = new MatchOverrides(db);
  const matcher = new Matcher(
    {
      tvdb: new StubTVDB(),
      radarr: radarr && new StubRadarr(radarr),
      idMap: new StubIdMap(kv),
      overrides,
      cache: new MatchCache(db, "test"),
    },
    85
  );
  onTestFinished(() => {
    matcher.stop();
    db.close();
  });
  return { matcher, db, overrides, mapping, requests, kv };
}
