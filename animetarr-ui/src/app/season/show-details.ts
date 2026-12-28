// What the details of a show say, from what AniList knows.
import type { Media } from "@api";

import { categoryLabel, factsOf, scoreOf, startOf } from "./show-view";

export interface Detail {
  name: string;
  value: string;
}

/** Such as "Light novel" for "LIGHT_NOVEL". */
function wordsOf(name: string): string {
  const words = name.replaceAll("_", " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const STATUS: Record<string, string> = {
  RELEASING: "Airing now",
  NOT_YET_RELEASED: "Not aired yet",
  FINISHED: "Finished",
  HIATUS: "On a break",
};

/** Nothing once it has aired: the season may have been loaded a while ago. */
function nextEpisodeOf({ nextAiringEpisode: next }: Media, now: number, locale?: string): string {
  if (!next || next.airingAt * 1000 <= now) return "";
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return `Episode ${next.episode} on ${time.format(next.airingAt * 1000)}`;
}

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames("en", { type: "region" }).of(code) ?? code;
  } catch {
    // Not a code at all.
    return code;
  }
}

/** Only what is known. */
export function detailsOf(media: Media, now = Date.now(), locale?: string): Detail[] {
  const { status, source, countryOfOrigin, popularity, genres, studios } = media;
  const score = scoreOf(media);
  return [
    { name: "Format", value: [categoryLabel(media), ...factsOf(media)].join(" · ") },
    { name: "Status", value: status ? (STATUS[status] ?? wordsOf(status)) : "" },
    { name: "Starts", value: media.startDate?.year ? startOf(media, locale) : "" },
    { name: "Next episode", value: nextEpisodeOf(media, now, locale) },
    { name: "Genres", value: genres.join(", ") },
    { name: "Score", value: score ? `${score}% on AniList` : "" },
    { name: "Popularity", value: popularity ? `${popularity.toLocaleString("en")} users of AniList` : "" },
    { name: "Source", value: source ? wordsOf(source) : "" },
    { name: "Studio", value: (studios?.nodes ?? []).map(({ name }) => name).join(", ") },
    { name: "Produced in", value: countryOfOrigin ? countryName(countryOfOrigin) : "" },
  ].filter(({ value }) => value !== "");
}

export interface OtherTitle {
  title: string;
  /** Undefined if AniList doesn't say it. */
  lang?: string;
}

const LANGUAGES: Record<string, string> = { JP: "ja", CN: "zh", TW: "zh", KR: "ko" };

/**
 * Every title but the one that is shown, each once.
 *
 * @param shown Can be from elsewhere.
 */
export function otherTitlesOf(media: Media, shown: string): OtherTitle[] {
  const { title, synonyms, countryOfOrigin } = media;
  const language = LANGUAGES[countryOfOrigin ?? "JP"];
  const all: OtherTitle[] = [
    ...(title.english ? [{ title: title.english }] : []),
    ...(title.romaji ? [{ title: title.romaji, lang: language && `${language}-Latn` }] : []),
    ...(title.native ? [{ title: title.native, lang: language }] : []),
    ...synonyms.map((synonym) => ({ title: synonym })),
  ];
  const seen = new Set([shown]);
  return all.filter(({ title: name }) => !seen.has(name) && seen.add(name));
}

export interface Link {
  name: string;
  url: string;
}

/** The parts of an address that tell links with the same name apart, the shortest first. */
const ADDRESSES: readonly ((url: URL) => string)[] = [
  ({ hostname }) => hostname.replace(/^www\./, ""),
  (url) => ADDRESSES[0](url) + url.pathname.replace(/\/$/, ""),
  (url) => ADDRESSES[1](url) + url.search,
];

/** Such as "Twitter (x.com/show_en)", if there is more than one of that name. */
function withAddress(link: Link, links: readonly Link[]): Link {
  const same = links.filter(({ name }) => name === link.name).map(({ url }) => new URL(url));
  if (same.length < 2) return link;
  const isClear = (address: (url: URL) => string) => new Set(same.map(address)).size === same.length;
  const address = ADDRESSES.find(isClear) ?? (({ href }: URL) => href);
  return { ...link, name: `${link.name} (${address(new URL(link.url))})` };
}

/** Its pages elsewhere, each once. */
export function linksOf({ siteUrl, idMal, externalLinks }: Media): Link[] {
  const all = [
    ...(siteUrl ? [{ name: "AniList", url: siteUrl }] : []),
    ...(idMal ? [{ name: "MyAnimeList", url: `https://myanimelist.net/anime/${idMal}` }] : []),
    // The server only lets addresses of the web through.
    ...externalLinks.flatMap(({ site, url }) => (url && URL.canParse(url) ? [{ name: site, url }] : [])),
  ];
  const links = all.filter(({ url }, index) => all.findIndex((other) => other.url === url) === index);
  return links.map((link) => withAddress(link, links));
}
