// Works out which shows belong to one franchise, from how AniList relates them.
// Blocking too much is worse than missing something, because nobody notices it,
// so the rules are strict. They were chosen by comparing them on real franchises:
// see the tests.
import { z } from "zod";

import { anichartMediaSchema } from "../models";
import { normalizeTitle } from "./titles";

/** What the rules need of a show. */
export const familyShowSchema = anichartMediaSchema.pick({
  id: true,
  title: true,
  format: true,
  relations: true,
});

export type FamilyShow = z.infer<typeof familyShowSchema>;

type Titles = FamilyShow["title"];

export const familyMemberSchema = z.object({
  id: z.int().positive(),
  title: z.string(),
  format: z.string().nullable(),
  /** How it got in: it is the `relation` of the show `id`. Null for the show it starts from. */
  via: z.object({ id: z.int().positive(), relation: z.string() }).nullable(),
  /**
   * Whether the show that this one is a part of belongs to the family too. Not
   * for one that got in as a part itself: "Lupin vs Conan" is a part of both, and
   * would make them one family.
   */
  climbs: z.boolean(),
});

export type FamilyMember = z.infer<typeof familyMemberSchema>;

/** The words that the titles of a family have in common, by language. */
export const familyWordsSchema = z.object({
  romaji: z.array(z.string()),
  english: z.array(z.string()),
});

export type FamilyWords = z.infer<typeof familyWordsSchema>;

type Move = "level" | "part" | "whole" | "loose";

/**
 * What a relation says about the other show. "Other" and "character" are used
 * for nearly everything: for films of the franchise, and for a cameo in another.
 */
const MOVES: Partial<Record<string, Move>> = {
  PREQUEL: "level",
  SEQUEL: "level",
  ALTERNATIVE: "level",
  SIDE_STORY: "part",
  SPIN_OFF: "part",
  SUMMARY: "part",
  PARENT: "whole",
  OTHER: "loose",
  CHARACTER: "loose",
};

const BACK: Record<Move, Move> = { level: "level", part: "whole", whole: "part", loose: "loose" };

interface Link {
  to: number;
  title: Titles | null;
  format: string | null;
  move: Move;
  /** What the other show is to this one. */
  relation: string;
}

/**
 * Add the shows that belong to the same family.
 *
 * @param known Where to start: one show, or a family from before.
 * @param shows What AniList says about shows, which may or may not belong to it.
 * @param words Lets in what is only loosely related, if its title has them.
 * @returns The members, those from before included.
 */
export function growFamily(
  known: Iterable<FamilyMember>,
  shows: Iterable<FamilyShow>,
  words?: FamilyWords
): Map<number, FamilyMember> {
  const { links, described } = linksOf(shows);
  const members = new Map([...known].map((member) => [member.id, member]));
  const queue = [...members.values()];
  for (const from of queue) {
    // It got in again since it was queued, and this time it climbs.
    if (members.get(from.id) !== from) continue;
    // Only the show itself says everything that it is a part of.
    const canClimb =
      from.climbs && described.has(from.id) && compareWholes(from.id, links).isPartOfOne;
    for (const link of links.get(from.id) ?? []) {
      if (link.move === "whole" && !canClimb) continue;
      if (link.move === "loose" && !(words && isNamedAfter(link.title, words))) continue;
      const climbs = link.move === "whole" || (link.move === "level" && from.climbs);
      const before = members.get(link.to);
      if (before && (before.climbs || !climbs)) continue;
      const member = {
        id: link.to,
        title: nameOf(link.title) ?? before?.title ?? `AniList ${link.to}`,
        format: link.format,
        via: { id: from.id, relation: link.relation },
        climbs,
      };
      members.set(link.to, member);
      queue.push(member);
    }
  }
  return members;
}

const wholesOf = (id: number, links: Links) =>
  new Set((links.get(id) ?? []).flatMap(({ move, to }) => (move === "whole" ? [to] : [])));

/**
 * Whether the shows that this one is a part of are related to each other: as
 * seasons of one story, or directly. Otherwise it is a crossover, and says
 * nothing about which of them is meant.
 *
 * @returns Also the shows that this depends on.
 */
function compareWholes(id: number, links: Links): { isPartOfOne: boolean; seen: Set<number> } {
  const wholes = wholesOf(id, links);
  if (wholes.size < 2) return { isPartOfOne: true, seen: wholes };
  const [first] = wholes;
  const reached = new Set([first]);
  for (const show of reached) {
    for (const { to, move } of links.get(show) ?? []) {
      if (to !== id && (move === "level" || (move !== "loose" && wholes.has(to)))) reached.add(to);
    }
  }
  const isPartOfOne = [...wholes].every((whole) => reached.has(whole));
  return { isPartOfOne, seen: new Set([...wholes, ...reached]) };
}

type Links = Map<number, Link[]>;

/** Relations in both directions, because either show may be the one that is known. */
function linksOf(shows: Iterable<FamilyShow>): { links: Links; described: Set<number> } {
  const links: Links = new Map();
  const described = new Set<number>();
  const add = (from: number, link: Link) => {
    const known = links.get(from);
    if (known) known.push(link);
    else links.set(from, [link]);
  };
  for (const { id, title, format, relations } of shows) {
    described.add(id);
    for (const { relationType, node } of relations?.edges ?? []) {
      const move = node.type === "ANIME" && relationType ? MOVES[relationType] : undefined;
      if (!move || !relationType) continue;
      add(id, { to: node.id, title: node.title, format: node.format, move, relation: relationType });
      const back = BACK[move];
      const relation = { level: relationBack(relationType), part: "PART", whole: "PARENT", loose: relationType }[back];
      add(node.id, { to: id, title, format, move: back, relation });
    }
  }
  return { links, described };
}

function relationBack(relation: string): string {
  if (relation === "PREQUEL") return "SEQUEL";
  return relation === "SEQUEL" ? "PREQUEL" : relation;
}

/** How many of the titles must have a word for it to stand for the family. */
const MIN_SHARE = 0.75;
/** "K" says nothing, and neither does "no". */
const MIN_LETTERS = 4;
/** Words that titles have in common without being related. */
const COMMON = new Set(
  "a an and in of on the to no ni wo season series movie film part special specials episode ova tv anime gekijouban hen".split(" ")
);

export function familyWords(members: Iterable<Titles>): FamilyWords {
  const titles = [...members];
  const wordsIn = (language: keyof FamilyWords) => {
    const lists = titles.flatMap((title) => (title[language] ? [new Set(wordsOf(title[language]))] : []));
    const counts = new Map<string, number>();
    for (const list of lists) for (const word of list) counts.set(word, (counts.get(word) ?? 0) + 1);
    const words = [...counts].flatMap(([word, count]) =>
      count >= lists.length * MIN_SHARE && !COMMON.has(word) ? [word] : []
    );
    return words.join("").length >= MIN_LETTERS ? words : [];
  };
  return { romaji: wordsIn("romaji"), english: wordsIn("english") };
}

function isNamedAfter(title: Titles | null, words: FamilyWords): boolean {
  return (["romaji", "english"] as const).some((language) => {
    const own = new Set(wordsOf(title?.[language] ?? ""));
    return words[language].length > 0 && words[language].every((word) => own.has(word));
  });
}

const wordsOf = (title: string) => normalizeTitle(title).split(" ");

export function nameOf(title: Titles | null): string | undefined {
  return title?.english ?? title?.romaji ?? title?.native ?? undefined;
}

/** Whether two titles have words in common that say something. */
function shareWords(one: Titles | null, other: Titles | null): boolean {
  return (["romaji", "english"] as const).some((language) => {
    const words = new Set(wordsOf(one?.[language] ?? ""));
    const shared = [...new Set(wordsOf(other?.[language] ?? ""))].filter((word) => words.has(word));
    return shared.filter((word) => !COMMON.has(word)).join("").length >= MIN_LETTERS;
  });
}

/** Whether a title names two shows, one of which has these words: "Conan vs. Yaiba". */
export function isCrossover(title: Titles, words: FamilyWords): boolean {
  const own = new Set([...words.romaji, ...words.english]);
  return [title.romaji, title.english].some((text) =>
    wordsOf(text ?? "")
      .slice(1, -1)
      .some((word) => ["x", "vs", "versus"].includes(word) && !own.has(word))
  );
}

/**
 * What to call a family: how its titles write the words that they share, such as
 * "Yu-Gi-Oh!". Of several ways, the most common one.
 */
export function familyName(titles: string[], { romaji, english }: FamilyWords): string | undefined {
  for (const words of [english, romaji]) {
    const counts = new Map<string, number>();
    for (const title of words.length > 0 ? titles : []) {
      const name = shortestWith(words, title);
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const [best] = [...counts].sort((a, b) => b[1] - a[1]);
    if (best) return best[0];
  }
  return undefined;
}

/** The shortest part of a title that has all of these words. */
function shortestWith(words: string[], title: string): string | undefined {
  const parts = [...title.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  for (let length = 1; length <= parts.length; length++) {
    for (let first = 0; first + length <= parts.length; first++) {
      const last = parts[first + length - 1];
      const end = last.index + last[0].length;
      const text = title.slice(parts[first].index, end);
      const has = new Set(wordsOf(text));
      if (words.every((word) => has.has(word))) return text + (/^[!?]+/.exec(title.slice(end))?.[0] ?? "");
    }
  }
  return undefined;
}

export interface Family {
  members: Map<number, FamilyMember>;
  words: FamilyWords;
  /**
   * Loosely related shows that are left out, although their titles have words of
   * the family. It can be a part of theirs. The oldest first.
   */
  near: number[];
  /** Shows that have to be known as well before the family is complete. */
  missing: number[];
}

/** The show that a family starts from. */
export function startFrom(id: number, title?: string, format: string | null = null): FamilyMember {
  return { id, title: title ?? `AniList ${id}`, format, via: null, climbs: true };
}

/** The family of a show, as far as the shows are known. */
export function familyOf(id: number, shows: ReadonlyMap<number, FamilyShow>): Family {
  const show = shows.get(id);
  const seed = startFrom(id, show && nameOf(show.title), show?.format);
  const strict = growFamily([seed], shows.values());
  const { links } = linksOf(shows.values());
  const words = familyWords([...strict.keys()].flatMap((id) => shows.get(id)?.title ?? []));
  const unknown = (ids: Iterable<number>) => [...new Set(ids)].filter((id) => !shows.has(id));
  const wholes = [...strict.values()].flatMap(({ id, climbs }) => {
    const { isPartOfOne, seen } = compareWholes(id, links);
    return climbs && !isPartOfOne ? [...seen] : [];
  });
  let missing = unknown([...strict.keys(), ...wholes]);
  // The words are only right once the closer relatives are known.
  if (missing.length > 0) return { members: strict, words, near: [], missing };
  const members = growFamily([seed], shows.values(), words);
  // Whether an "other" show calls this one its parent is only said by that show.
  const others = [...members.keys()].flatMap((id) =>
    (shows.get(id)?.relations?.edges ?? []).flatMap(({ relationType, node }) =>
      relationType === "OTHER" && node.type === "ANIME" ? [node.id] : []
    )
  );
  missing = unknown([...members.keys(), ...others]);
  // A family without such words is only held together by a few of its shows.
  const name =
    words.romaji.length + words.english.length > 0
      ? { romaji: words.romaji.join(" "), english: words.english.join(" "), native: null }
      : undefined;
  const near = [...members.keys()].flatMap((id) =>
    (links.get(id) ?? []).flatMap(({ to, move, title }) =>
      move === "loose" && !members.has(to) && shareWords(name ?? shows.get(id)?.title ?? null, title) ? [to] : []
    )
  );
  return { members, words, near: [...new Set(near)].sort((a, b) => a - b), missing };
}
