import { z } from "zod";

import type { Database } from "./db";
import { access, read } from "./repositories";

const flag = z.literal([0, 1]).transform(Boolean);
const transports = z
  .string()
  .transform((text): unknown => JSON.parse(text))
  .pipe(z.array(z.string()));

const row = z
  .object({
    id: z.string(),
    // A copy, because its memory must not be shared.
    public_key: z.instanceof(Uint8Array).transform((key) => new Uint8Array(key)),
    counter: z.int().min(0),
    is_synced: flag,
    transports,
    rp_id: z.string(),
    user_hash: z.string(),
    password_changed: flag,
    name: z.string(),
    created_at: z.int(),
    last_used_at: z.int().nullable(),
  })
  .transform((stored) => ({
    id: stored.id,
    publicKey: stored.public_key,
    counter: stored.counter,
    isSynced: stored.is_synced,
    transports: stored.transports,
    rpId: stored.rp_id,
    userHash: stored.user_hash,
    passwordChanged: stored.password_changed,
    name: stored.name,
    createdAt: stored.created_at,
    lastUsedAt: stored.last_used_at,
  }));

export type StoredPasskey = z.infer<typeof row>;

export class PasskeyStore {
  constructor(private readonly db: Database) {}

  get(id: string): StoredPasskey | undefined {
    return read(row, "passkey", () => this.db.prepare("SELECT * FROM passkey WHERE id = ?").get(id));
  }

  /** The oldest first. */
  getAll(): StoredPasskey[] {
    return access(() => this.db.prepare("SELECT id FROM passkey ORDER BY created_at, rowid").all())
      .map((found) => z.object({ id: z.string() }).parse(found))
      .flatMap(({ id }) => this.get(id) ?? []);
  }

  add(passkey: StoredPasskey): void {
    access(() =>
      this.db
        .prepare(
          `INSERT INTO passkey
             (id, public_key, counter, is_synced, transports, rp_id, user_hash, password_changed,
              name, created_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          passkey.id,
          passkey.publicKey,
          passkey.counter,
          Number(passkey.isSynced),
          JSON.stringify(passkey.transports),
          passkey.rpId,
          passkey.userHash,
          Number(passkey.passwordChanged),
          passkey.name,
          passkey.createdAt,
          passkey.lastUsedAt
        )
    );
  }

  recordUse(id: string, counter: number): void {
    access(() =>
      this.db
        .prepare("UPDATE passkey SET counter = ?, last_used_at = ?, password_changed = 0 WHERE id = ?")
        .run(counter, Date.now(), id)
    );
  }

  /** Remember, for the settings page, that it was refused for this. */
  markPasswordChanged(id: string): void {
    access(() => this.db.prepare("UPDATE passkey SET password_changed = 1 WHERE id = ?").run(id));
  }

  /** @returns Whether there was one. */
  rename(id: string, name: string): boolean {
    const result = access(() =>
      this.db.prepare("UPDATE passkey SET name = ? WHERE id = ?").run(name, id)
    );
    return result.changes > 0;
  }

  /** Also ends the sessions that were started with it, through its foreign key. */
  delete(id: string): boolean {
    return access(() => this.db.prepare("DELETE FROM passkey WHERE id = ?").run(id)).changes > 0;
  }
}
