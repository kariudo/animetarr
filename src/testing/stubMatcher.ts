import { onTestFinished } from "vitest";

import type { TVDBMovie, TVDBSeries, TVDBSeriesDetails } from "../models";
import { openDatabase } from "../services/db";
import { IdMap, type MappedIds } from "../services/idMap";
import { Matcher } from "../services/matcher";
import { KeyValueStore, MatchCache, MatchOverrides } from "../services/repositories";
import { TVDB } from "../services/tvdb";

export interface StubbedReplies {
  /** By AniList id. */
  mapping?: Record<string, MappedIds>;
  search?: (query: string, year?: number) => TVDBSeries[];
  /** Undefined stands for a series that does not exist. */
  series?: (tvdbId: number) => TVDBSeriesDetails | undefined;
  movies?: (tmdbId: number) => TVDBMovie[];
}

/** A matcher that gets its answers from functions, and counts its questions. */
export function stubMatcher({
  mapping = {},
  search = () => [],
  series = () => undefined,
  movies = () => [],
}: StubbedReplies) {
  const db = openDatabase(":memory:");
  onTestFinished(() => db.close());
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
  }
  class StubIdMap extends IdMap {
    override get(anilistId: number) {
      return mapping[anilistId];
    }
  }

  const overrides = new MatchOverrides(db);
  const matcher = new Matcher(
    {
      tvdb: new StubTVDB(),
      idMap: new StubIdMap(new KeyValueStore(db)),
      overrides,
      cache: new MatchCache(db, "test"),
    },
    85
  );
  return { matcher, overrides, mapping, requests };
}
