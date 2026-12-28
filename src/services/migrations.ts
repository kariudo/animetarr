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
  // Only a cache, so it starts again. `reasons` holds JSON. `inputs` identifies
  // what the match was made from, so that it is made again when that changes.
  `
  DELETE FROM match_cache;
  ALTER TABLE match_cache ADD COLUMN reasons TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE match_cache ADD COLUMN inputs TEXT NOT NULL DEFAULT '';
  `,
  // A hidden entry keeps what it was before: a match, in the columns of the
  // match, or "not-listed" here.
  `
  ALTER TABLE match_override ADD COLUMN previous_state TEXT;
  `,
  // Who is signed in. The hash is of the token in the browser's cookie.
  `
  CREATE TABLE session (
    token_hash  TEXT PRIMARY KEY NOT NULL,
    created_at  INTEGER NOT NULL,
    used_at     INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    remembered  INTEGER NOT NULL
  ) STRICT;
  `,
  // `id` is the credential's own, in base64url. `user_hash` is of the user
  // handle, which only the passkey itself holds, and the password. `transports`
  // holds JSON. A session that was started with a passkey ends with it.
  `
  CREATE TABLE passkey (
    id               TEXT PRIMARY KEY NOT NULL,
    public_key       BLOB NOT NULL,
    counter          INTEGER NOT NULL,
    is_synced        INTEGER NOT NULL,
    transports       TEXT NOT NULL,
    rp_id            TEXT NOT NULL,
    user_hash        TEXT NOT NULL,
    password_changed INTEGER NOT NULL DEFAULT 0,
    name             TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    last_used_at     INTEGER
  ) STRICT;

  ALTER TABLE session ADD COLUMN passkey_id TEXT REFERENCES passkey (id) ON DELETE CASCADE;
  `,
  // Franchises that the user never wants to see, by the show that each starts
  // from. What belongs to them is only a cache, in kv. The exceptions are shows
  // that are wanted all the same.
  `
  CREATE TABLE block_entry (
    anilist_id INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE block_exception (
    entry_id   INTEGER NOT NULL REFERENCES block_entry (anilist_id) ON DELETE CASCADE,
    anilist_id INTEGER NOT NULL,
    title      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (entry_id, anilist_id)
  ) STRICT;
  `,
  // Whether the user chose the name, which is unknown for the entries from before,
  // and whether they said no to blocking the larger franchise instead.
  `
  ALTER TABLE block_entry ADD COLUMN has_own_name INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE block_entry ADD COLUMN declined_wider INTEGER NOT NULL DEFAULT 0;
  `,
  // For the suggestions. What AniList says that shows are like is only a cache:
  // `traits` holds JSON, which is null for a show that AniList doesn't have. The
  // shows that the user said "not for me" to are kept.
  `
  CREATE TABLE show_traits (
    anilist_id INTEGER PRIMARY KEY,
    traits     TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE suggestion_dismissal (
    anilist_id INTEGER PRIMARY KEY,
    created_at INTEGER NOT NULL
  ) STRICT;
  `,
];
