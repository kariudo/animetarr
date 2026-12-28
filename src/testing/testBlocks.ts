import { onTestFinished } from "vitest";

import { Blocks, type BlockServices } from "../services/blocks";
import { BlockStore } from "../services/blockStore";
import type { Database } from "../services/db";
import { Families } from "../services/families";

/** The block list in the database of a test, which it has to close itself. */
export function testBlocks({
  db,
  ...services
}: Omit<BlockServices, "store" | "families"> & { db: Database }): Blocks {
  const { anilist, kv } = services;
  const blocks = new Blocks({
    ...services,
    store: new BlockStore(db),
    families: new Families(anilist, kv),
  });
  onTestFinished(() => blocks.stop());
  return blocks;
}
