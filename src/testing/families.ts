import { z } from "zod";

import type { FamilyShow } from "../services/family";
import recorded from "./fixtures/families.json";

const fixtures = z
  .object({
    /** The format, and the title in romaji and in English, if there is one. */
    titles: z.record(z.string(), z.array(z.string().nullable())),
    relations: z.record(z.string(), z.array(z.tuple([z.string(), z.number()]))),
  })
  .parse(recorded);

function describe(id: number) {
  const [format = null, romaji = null, english = null] = fixtures.titles[id];
  return { id, format, title: { romaji, english, native: null } };
}

/**
 * What AniList said about real franchises on 2026-12-27, by id: One Piece,
 * Dragon Ball, Toriko, Detective Conan, Lupin III, Precure, K, Monster, Overlord
 * and Re:Zero. Shows that are only related to them have a title and no more.
 */
export const RECORDED: ReadonlyMap<number, FamilyShow> = new Map(
  Object.entries(fixtures.relations).map(([key, relations]) => {
    const id = Number(key);
    const edges = relations.map(([relationType, other]) => ({
      relationType,
      node: { ...describe(other), siteUrl: null, type: "ANIME" },
    }));
    return [id, { ...describe(id), relations: { edges } }];
  })
);
