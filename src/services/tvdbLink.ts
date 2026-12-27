// Understands what a person pastes to say which series on TheTVDB, or which
// movie on TMDB, a show is.

export type SeriesReference =
  | { type: "id"; tvdbId: number; season?: number; note?: string }
  /** `orId`: a slug can be a number, so if there is no such slug, it is an id. */
  | { type: "slug"; slug: string; orId?: number; season?: number; note?: string };

export interface MovieReference {
  type: "movie";
  tmdbId: number;
}

export type Query =
  | { type: "text"; text: string }
  /** Either an id or part of a title, such as "86". */
  | { type: "number"; id: number; text: string }
  | { type: "reference"; kind: "id" | "url"; reference: SeriesReference | MovieReference };

/** More than this is not a title or an address. */
export const MAX_QUERY_LENGTH = 200;
const MAX_ID = 2 ** 31 - 1;
const TVDB_HOSTS = ["thetvdb.com", "www.thetvdb.com"];
const TMDB_HOSTS = ["themoviedb.org", "www.themoviedb.org"];
const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/i;
/** Season numbers in the address of a page, in the order that Sonarr uses. */
const AIRED_ORDERS = new Set(["official", "aired", "default"]);

/**
 * @returns What to look up. Undefined if it is an address, but not one of a
 * series on TheTVDB or a movie on TMDB.
 */
export function parseQuery(input: string): Query | undefined {
  const text = input.trim();
  if (/^\d{1,10}$/.test(text)) {
    const id = Number(text);
    return id >= 1 && id <= MAX_ID ? { type: "number", id, text } : { type: "text", text };
  }
  const url = toUrl(text);
  if (url === "not-an-address") return { type: "text", text };
  const reference = url && (TMDB_HOSTS.includes(url.hostname) ? movieOf(url) : referenceOf(url));
  return reference ? { type: "reference", kind: "url", reference } : undefined;
}

function toUrl(text: string): URL | "not-an-address" | undefined {
  const isAddress = /^https?:\/\//i.test(text);
  const hasOtherScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !isAddress;
  if (!hasOtherScheme && !isAddress && !/^(www\.)?(thetvdb\.com|themoviedb\.org)(\/|$)/i.test(text)) {
    return "not-an-address";
  }
  if (hasOtherScheme) return undefined;
  try {
    const url = new URL(isAddress ? text : `https://${text}`);
    return [...TVDB_HOSTS, ...TMDB_HOSTS].includes(url.hostname) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** themoviedb.org/movie/916224-suzume */
function movieOf(url: URL): MovieReference | undefined {
  const tmdbId = Number(/^\/movie\/(\d{1,10})(?![^-/])/.exec(url.pathname)?.[1]);
  return tmdbId >= 1 && tmdbId <= MAX_ID ? { type: "movie", tmdbId } : undefined;
}

function referenceOf(url: URL): SeriesReference | undefined {
  const parts = url.pathname.split("/").filter(Boolean).map(decode);
  const idParam = url.searchParams.get("id");
  const tab = url.searchParams.get("tab");

  // The old form: /?tab=series&id=123
  if (tab === "series" && idParam && /^\d{1,10}$/.test(idParam)) return idReference(Number(idParam));
  // thetvdb.com/dereferrer/series/123
  if (parts[0] === "dereferrer" && parts[1] === "series" && /^\d{1,10}$/.test(parts[2] ?? "")) {
    return idReference(Number(parts[2]));
  }
  if (parts[0] !== "series" || !parts[1]) return undefined;

  const season = seasonOf(parts.slice(2));
  const rest = { ...(season.number === undefined ? {} : { season: season.number }), note: season.note };
  // thetvdb.com/series/24 is the page of a series whose slug is "24".
  if (/^\d{1,10}$/.test(parts[1]) && Number(parts[1]) >= 1 && Number(parts[1]) <= MAX_ID) {
    return { type: "slug", slug: parts[1], orId: Number(parts[1]), ...rest };
  }
  return SLUG.test(parts[1]) ? { type: "slug", slug: parts[1].toLowerCase(), ...rest } : undefined;
}

function idReference(tvdbId: number): SeriesReference | undefined {
  return tvdbId >= 1 && tvdbId <= MAX_ID ? { type: "id", tvdbId } : undefined;
}

/** /seasons/official/2, as in the address of a season's page. */
function seasonOf(parts: string[]): { number?: number; note?: string } {
  if (parts[0] !== "seasons" || !/^\d{1,3}$/.test(parts[2] ?? "")) return {};
  const order = parts[1].toLowerCase();
  if (AIRED_ORDERS.has(order)) return { number: Number(parts[2]) };
  return {
    note: `The address names season ${parts[2]} in the "${order}" order, which Sonarr does not use. Choose the season yourself.`,
  };
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
