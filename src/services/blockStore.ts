// The block list as the user made it. Unlike the caches, writing it waits for a
// locked database, and fails with an error for the user.
import { z } from "zod";

import type { Database } from "./db";
import { access } from "./repositories";

const id = z.int().positive();

const entryRow = z
  .object({
    anilist_id: id,
    name: z.string(),
    created_at: z.int(),
    has_own_name: z.int(),
    declined_wider: z.int(),
  })
  .transform((row) => ({
    id: row.anilist_id,
    name: row.name,
    createdAt: row.created_at,
    hasOwnName: row.has_own_name !== 0,
    hasDeclinedWider: row.declined_wider !== 0,
  }));

const exceptionRow = z
  .object({ entry_id: id, anilist_id: id, title: z.string() })
  .transform((row) => ({ entryId: row.entry_id, anilistId: row.anilist_id, title: row.title }));

export interface StoredBlock {
  /** The AniList id of the show that it starts from. */
  id: number;
  name: string;
  /** In milliseconds since 1970. */
  createdAt: number;
  /** Whether the user chose the name. Otherwise it is the title of the show. */
  hasOwnName: boolean;
  /** Whether they said no to blocking the larger franchise instead. */
  hasDeclinedWider: boolean;
  exceptions: { anilistId: number; title: string }[];
}

export class BlockStore {
  constructor(private readonly db: Database) {}

  /** The oldest first. */
  getAll(): StoredBlock[] {
    const entries = this.read(entryRow, "SELECT * FROM block_entry ORDER BY created_at, anilist_id");
    if (entries.length === 0) return [];
    const exceptions = this.read(exceptionRow, "SELECT * FROM block_exception ORDER BY created_at, rowid");
    return entries.map((entry) => ({
      ...entry,
      exceptions: exceptions.flatMap(({ entryId, anilistId, title }) =>
        entryId === entry.id ? [{ anilistId, title }] : []
      ),
    }));
  }

  /** Does nothing if there is one that starts from this show already. */
  add(anilistId: number, name: string, hasOwnName: boolean): void {
    access(() =>
      this.db
        .prepare(
          `INSERT OR IGNORE INTO block_entry (anilist_id, name, created_at, has_own_name)
           VALUES (?, ?, ?, ?)`
        )
        .run(anilistId, name, Date.now(), hasOwnName ? 1 : 0)
    );
  }

  /** Do all of it or nothing. */
  atOnce(work: () => void): void {
    access(() => this.db.exec("BEGIN IMMEDIATE"));
    try {
      work();
      access(() => this.db.exec("COMMIT"));
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Let another entry have the exceptions as well. */
  copyExceptions(from: number, to: number): void {
    access(() =>
      this.db
        .prepare(
          `INSERT OR IGNORE INTO block_exception (entry_id, anilist_id, title, created_at)
           SELECT ?, anilist_id, title, created_at FROM block_exception WHERE entry_id = ?
           ORDER BY created_at, rowid`
        )
        .run(to, from)
    );
  }

  declineWider(id: number): void {
    access(() => this.db.prepare("UPDATE block_entry SET declined_wider = 1 WHERE anilist_id = ?").run(id));
  }

  /** Also removes its exceptions, through their foreign key. @returns Whether there was one. */
  delete(anilistId: number): boolean {
    return (
      access(() => this.db.prepare("DELETE FROM block_entry WHERE anilist_id = ?").run(anilistId))
        .changes > 0
    );
  }

  /** Does nothing if the entry is not there any more. */
  addException(entryId: number, anilistId: number, title: string): void {
    access(() =>
      this.db
        .prepare(
          `INSERT OR IGNORE INTO block_exception (entry_id, anilist_id, title, created_at)
           SELECT anilist_id, ?, ?, ? FROM block_entry WHERE anilist_id = ?`
        )
        .run(anilistId, title, Date.now(), entryId)
    );
  }

  deleteException(entryId: number, anilistId: number): void {
    access(() =>
      this.db
        .prepare("DELETE FROM block_exception WHERE entry_id = ? AND anilist_id = ?")
        .run(entryId, anilistId)
    );
  }

  private read<T>(schema: z.ZodType<T>, sql: string): T[] {
    return access(() => this.db.prepare(sql).all()).flatMap((row) => {
      const result = schema.safeParse(row);
      if (result.success) return [result.data];
      console.warn("Ignoring a row of the block list that is not valid.");
      return [];
    });
  }
}
