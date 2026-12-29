// Works out how well a show fits a library, and says why. It only counts:
// docs/suggestions.md explains how. Nothing here sends requests.
import type { Traits } from "./traits";
import { USUAL } from "./usualTraits";

/** Genres and tags that are not among the usual ones are at most this common. */
const RARE = 0.004;
/**
 * Added to what is counted and to what was to be expected, so that two or three
 * shows don't make a taste.
 */
const PRIOR = 4;
/** The most that one trait can say, either way: about 5 times as common as usual. */
const MAX_LIFT = 1.6;
/** How much each kind counts. A tag also counts by how strongly it applies. */
const WEIGHTS = { genre: 1, tag: 1, studio: 0.5, source: 0.3 };
/** Like a trait that says nothing, so that a show with a single one is not at the top. */
const NEUTRAL_WEIGHT = 1;
/** How far apart the scores are. */
const STEEPNESS = 3;

/** What makes a trait worth telling: it is more common than usual, and not by chance. */
const MIN_TOLD = { lift: Math.log(1.25), count: 3 };
/** What most shows have anyway is not worth telling either. */
const MAX_TOLD_USUAL = 0.5;
/** Tags that count, but are never named to the user. */
const NEVER_TOLD: ReadonlySet<string> = new Set([
  // Those that AniList marks as spoilers for any show, except "Reincarnation",
  // which is usually what a show starts with.
  "Afterlife",
  "Age Gap",
  "Alternate Universe",
  "Body Swapping",
  "Time Manipulation",
  "Time Skip",
  "Tragedy",
  // Nothing to be told that one's library is full of.
  "Cannibalism",
  "Drugs",
  "Ero Guro",
  "Incest",
  "Inseki",
  "Nudity",
  "Psychosexual",
  "Slavery",
  "Suicide",
  "Torture",
]);

type Kind = keyof typeof WEIGHTS;

interface Trait {
  kind: Kind;
  /** The kind and the name, since "Comedy" could be both a genre and a tag. */
  key: string;
  name: string;
  /** From 0 to 1. */
  strength: number;
  /** How common it is on AniList, from 0 to 1. */
  usual: number;
}

export interface Fit {
  /** From 0 to 1. At 0.5, nothing speaks for it or against it. */
  fit: number;
  /** What it has in common with others in the library, the most telling first. */
  common: { names: string[]; count: number } | null;
  /** Studios that are more common in the library than usual. */
  studios: { id: number; count: number }[];
}

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);

/** How many of each kind a popular show has. */
const USUAL_PER_SHOW: Record<Kind, number> = {
  genre: sum(USUAL.genres.values()),
  tag: sum(USUAL.tags.values()),
  studio: 1,
  source: 1,
};

function traitsOf({ genres, tags, studios, source }: Traits): Trait[] {
  const trait = (kind: Kind, name: string, usual = RARE, strength = 1): Trait => ({
    kind,
    key: `${kind}:${name}`,
    name,
    strength,
    usual,
  });
  return [
    ...genres.map((name) => trait("genre", name, USUAL.genres.get(name))),
    ...tags.map(([name, rank]) => trait("tag", name, USUAL.tags.get(name), rank / 100)),
    ...studios.map((id) => trait("studio", String(id), USUAL.studios.get(id))),
    ...(source ? [trait("source", source, USUAL.sources.get(source))] : []),
  ];
}

/** What is more common in a library than usual, and what is less. */
export class Taste {
  /** The ids of the shows of the library that have a trait. */
  private readonly having = new Map<string, Set<number>>();
  /** What a popular show would have to have of each kind to have as many as those in the library. */
  private readonly share: Record<Kind, number>;

  /** @param library One for each series and movie, by any id. */
  constructor(library: ReadonlyMap<number, Traits>) {
    const total: Record<Kind, number> = { genre: 0, tag: 0, studio: 0, source: 0 };
    for (const [id, traits] of library) {
      for (const { kind, key } of traitsOf(traits)) {
        total[kind]++;
        const having = this.having.get(key) ?? new Set();
        this.having.set(key, having.add(id));
      }
    }
    // Popular shows have more tags than others. That must not look like a taste.
    const share = (kind: Kind) => total[kind] / USUAL_PER_SHOW[kind];
    this.share = { genre: share("genre"), tag: share("tag"), studio: share("studio"), source: share("source") };
  }

  /**
   * @param own What the library has of the same story. It counts for the fit, but
   * is not among the others that the show is said to be like.
   */
  rate(show: Traits, own: ReadonlySet<number> = new Set()): Fit {
    const othersWith = (key: string) => [...(this.having.get(key) ?? [])].filter((id) => !own.has(id));
    const rated = traitsOf(show).map((trait) => {
      const lift = this.liftOf(trait);
      // What nearly every show has tells little, whether or not it is common here.
      const weight = WEIGHTS[trait.kind] * trait.strength * Math.min(1, -Math.log(trait.usual) / 3);
      return { ...trait, lift, weight, others: othersWith(trait.key) };
    });
    const weight = sum(rated.map((one) => one.weight));
    const average = sum(rated.map((one) => one.weight * one.lift)) / (weight + NEUTRAL_WEIGHT);

    const told = rated
      .filter(({ lift, others }) => lift >= MIN_TOLD.lift && others.length >= MIN_TOLD.count)
      .filter(({ kind, name, usual }) => usual <= MAX_TOLD_USUAL && !(kind === "tag" && NEVER_TOLD.has(name)))
      .sort((a, b) => b.weight * b.lift - a.weight * a.lift);
    return {
      fit: 1 / (1 + Math.exp(-STEEPNESS * average)),
      common: describe(told.filter(({ kind }) => kind === "genre" || kind === "tag")),
      studios: told.flatMap(({ kind, name, others }) =>
        kind === "studio" ? [{ id: Number(name), count: others.length }] : []
      ),
    };
  }

  /** Above 0 if the library has more of it than usual, and below if it has less. */
  private liftOf({ kind, key, usual }: Trait): number {
    const count = this.having.get(key)?.size ?? 0;
    const expected = usual * this.share[kind];
    const lift = Math.log((count + PRIOR) / (expected + PRIOR));
    return Math.max(-MAX_LIFT, Math.min(MAX_LIFT, lift));
  }
}

/** The first trait, and the next one that many of its shows have as well. */
function describe([first, ...next]: { name: string; others: number[] }[]): Fit["common"] {
  if (!first) return null;
  const having = new Set(first.others);
  const enough = Math.max(MIN_TOLD.count, having.size / 3);
  for (const { name, others } of next) {
    const both = others.filter((id) => having.has(id)).length;
    if (both >= enough) return { names: [first.name, name], count: both };
  }
  return { names: [first.name], count: having.size };
}
