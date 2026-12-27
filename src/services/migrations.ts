/** Marks a file as Animetarr's: "Anmt" in ASCII. Never change it. */
export const APPLICATION_ID = 0x416e6d74;

/**
 * The steps that build the database, in order. The number of steps a database
 * has been through is its version, so never change or remove one that has been
 * released: add another at the end.
 */
export const MIGRATIONS: readonly string[] = [
  // Times are in milliseconds since 1970. `result`, `candidates` and `value`
  // hold JSON. A series' season is null when it is unknown.
  `
  PRAGMA application_id = ${APPLICATION_ID};

  CREATE TABLE match_override (
    anilist_id  INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL,
    state       TEXT NOT NULL,
    tvdb_id     INTEGER,
    tvdb_season INTEGER,
    tmdb_id     INTEGER,
    updated_at  INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE match_cache (
    anilist_id  INTEGER PRIMARY KEY,
    matcher     TEXT NOT NULL,
    result      TEXT NOT NULL,
    method      TEXT NOT NULL,
    confidence  REAL NOT NULL,
    candidates  TEXT NOT NULL,
    resolved_at INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE kv (
    key         TEXT PRIMARY KEY NOT NULL,
    value       TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    expires_at  INTEGER
  ) STRICT;
  `,
];
