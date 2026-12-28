// Writes src/services/usualTraits.ts: how common genres, tags, studios and
// sources are among the 1,200 most popular anime on AniList. Run it by hand, as
// rarely as every year or two: node scripts/usual-traits.js
/* global fetch */
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const PAGES = 24;
const PER_PAGE = 50;
/** Rarer ones say little, and would make the file long. */
const MIN_SHARE = 0.005;
/** As in src/services/traits.ts. */
const MIN_RANK = 50;

const query = `query ($page: Int) {
  Page(page: $page, perPage: ${PER_PAGE}) {
    media(type: ANIME, isAdult: false, format_in: [TV, TV_SHORT, ONA, MOVIE], sort: [POPULARITY_DESC, ID]) {
      id
      source(version: 2)
      genres
      tags { name rank category isMediaSpoiler }
      studios(isMain: true) { nodes { id } }
    }
  }
}`;

const shows = new Map();
for (let page = 1; page <= PAGES; page++) {
  const reply = await fetch("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables: { page } }),
  });
  if (!reply.ok) throw new Error(`AniList answered with ${reply.status} for page ${page}.`);
  for (const show of (await reply.json()).data.Page.media) shows.set(show.id, show);
  await sleep(3_000); // It allows 30 requests a minute.
}

const counts = { genres: {}, tags: {}, studios: {}, sources: {} };
const count = (kind, name) => (counts[kind][name] = (counts[kind][name] ?? 0) + 1);
for (const { genres, tags, studios, source } of shows.values()) {
  for (const genre of genres) count("genres", genre);
  for (const { name, rank, category, isMediaSpoiler } of tags) {
    if (rank >= MIN_RANK && !isMediaSpoiler && category !== "Sexual Content") count("tags", name);
  }
  for (const { id } of studios.nodes) count("studios", id);
  if (source) count("sources", source);
}

const parts = Object.entries(counts).map(([kind, names]) => {
  const lines = Object.entries(names)
    .map(([name, number]) => [name, number / shows.size])
    .filter(([, share]) => share >= MIN_SHARE)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([name, share]) => `    [${JSON.stringify(kind === "studios" ? Number(name) : name)}, ${share.toFixed(3)}],`);
  return `  ${kind}: new Map<${kind === "studios" ? "number" : "string"}, number>([\n${lines.join("\n")}\n  ]),`;
});
writeFileSync(
  "src/services/usualTraits.ts",
  `// Written by scripts/usual-traits.js on ${new Date().toISOString().slice(0, 10)}. Don't change it by hand.

/**
 * How common each trait is among the ${shows.size} most popular anime on AniList: 0.25
 * means that a quarter of them have it.
 */
export const USUAL = {
${parts.join("\n")}
};
`
);
