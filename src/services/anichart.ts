import {
  type AnichartMedia,
  anichartListPageSchema,
  anichartMediaSchema,
  anichartPageSchema,
  Format,
  Season,
} from "../models";
import { type FamilyShow, familyShowSchema } from "./family";
import { endedLaterQuery, musicQuery, runningQuery, seasonQuery } from "./graphQLQuery";
import { mediaByIdQuery, relationsQuery, traitsQuery } from "./mediaQuery";
import type { Priority } from "./rateLimiter";
import { SharedWork } from "./sharedWork";
import { type ShowTraits, showTraitsSchema } from "./traits";
import { UpstreamClient, type UpstreamOptions, type UpstreamRequest } from "./upstream";

/** Far more than any season has; stops a reply that always claims another page. */
const MAX_PAGES = 20;

/** In the order of the year. Each starts with a quarter of it. */
const SEASONS = [Season.winter, Season.spring, Season.summer, Season.fall];
/** How many seasons ago a show may have started to be listed as continuing. */
const SEASONS_BACK = 4;
/** A show that ends within these days of a season belongs to the one before. */
const DAYS_OF_LAST_SEASON = 14;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export class AniList {
  private readonly client: UpstreamClient;
  private readonly loading = new SharedWork<AnichartMedia[]>();

  constructor(options: Partial<UpstreamOptions> = {}) {
    this.client = new UpstreamClient({
      service: "AniList",
      baseUrl: "https://graphql.anilist.co",
      timeoutMs: 15_000,
      // AniList allows 30 requests a minute, and counts each list in a query as
      // one. Stay a little below it, since other apps on the same network count
      // towards the same limit.
      maxPerWindow: 25,
      windowMs: 60_000,
      maxConcurrent: 1,
      // Longer than the window, so that waiting for the next one can succeed.
      maxWaitMs: 90_000,
      ...options,
    });
  }

  /**
   * Get everything in a season, whatever its format, except what is for adults
   * and nearly all music.
   */
  getSeasonMedia(
    year: number,
    season: Season,
    signal?: AbortSignal,
    priority?: Priority
  ): Promise<AnichartMedia[]> {
    return this.loading.run(
      `${year} ${season}`,
      (shared) => this.load(seasonQuery, { season, year }, shared, priority),
      signal
    );
  }

  /** Get the music videos that came out in a season. */
  getMusic(
    year: number,
    season: Season,
    signal?: AbortSignal,
    priority?: Priority
  ): Promise<AnichartMedia[]> {
    const first = startOf(year, season);
    // A fuzzy date without a day has 00 for it, and is to be included.
    const variables = { after: first - 1, before: first + 300 };
    return this.loading.run(
      `music of ${year} ${season}`,
      (shared) => this.load(musicQuery, variables, shared, priority),
      signal
    );
  }

  /**
   * Get the shows that started in one of the four seasons before this one, and
   * still go on in it. Older ones, some of which have been on for decades, are
   * left out: nobody looks for them in a season.
   */
  getContinuingMedia(
    year: number,
    season: Season,
    signal?: AbortSignal,
    priority?: Priority
  ): Promise<AnichartMedia[]> {
    const first = startOf(year, season);
    // From a month earlier, because some start before their season does.
    const oldest = season === Season.winter ? first - 20_000 + 1100 : first - 10_000 - 100;
    const started = { after: oldest - 1, before: first };
    const until = first + DAYS_OF_LAST_SEASON;
    return this.loading.run(
      `continuing in ${year} ${season}`,
      async (shared) => {
        const running = await this.load(runningQuery, started, shared, priority);
        const ended = await this.load(endedLaterQuery, { ...started, until }, shared, priority);
        return unique([...running, ...ended]).filter((show) => isContinuing(show, year, season));
      },
      signal
    );
  }

  /** @returns The show, or undefined if AniList has no such show (or it is adult). */
  async getMedia(id: number, signal?: AbortSignal): Promise<AnichartMedia | undefined> {
    const reply = await this.client.request("/", {
      method: "POST",
      body: { query: mediaByIdQuery, variables: { id } },
      repeatable: true, // It only reads.
      signal,
    });
    const { Page } = this.client.parse(anichartPageSchema, reply).data;
    return this.client.parseItems(anichartMediaSchema, Page.media, "show").at(0);
  }

  /**
   * Get what AniList says about the relations of up to 50 shows, with one
   * request. Shows that it doesn't have, or that are for adults, are left out.
   */
  async getRelations(
    ids: number[],
    options: Pick<UpstreamRequest, "signal" | "priority"> = {}
  ): Promise<FamilyShow[]> {
    const reply = await this.client.request("/", {
      method: "POST",
      body: { query: relationsQuery, variables: { ids } },
      repeatable: true, // It only reads.
      ...options,
    });
    const { Page } = this.client.parse(anichartPageSchema, reply).data;
    return this.client.parseItems(familyShowSchema, Page.media, "show");
  }

  /**
   * Get what up to 50 shows are like, with one request. Shows that AniList
   * doesn't have, or that are for adults, are left out.
   */
  async getTraits(
    ids: number[],
    options: Pick<UpstreamRequest, "signal" | "priority"> = {}
  ): Promise<ShowTraits[]> {
    const reply = await this.client.request("/", {
      method: "POST",
      body: { query: traitsQuery, variables: { ids } },
      repeatable: true, // It only reads.
      ...options,
    });
    // One that is missing is taken for gone, so the reply has to be complete.
    const { Page } = this.client.parse(anichartListPageSchema, reply).data;
    return this.client.parseItems(showTraitsSchema, Page.media, "show");
  }

  /**
   * @param query One of a single list, all pages of which are loaded.
   * @throws UpstreamError if any of them is missing or not complete.
   */
  private async load(
    query: string,
    variables: Record<string, unknown>,
    signal: AbortSignal,
    priority?: Priority
  ): Promise<AnichartMedia[]> {
    const items: unknown[] = [];
    let hasNextPage = true;
    for (let page = 1; hasNextPage && page <= MAX_PAGES; page++) {
      const reply = await this.client.request("/", {
        method: "POST",
        body: { query, variables: { ...variables, page } },
        repeatable: true, // It only reads.
        signal,
        priority,
      });
      const { Page } = this.client.parse(anichartListPageSchema, reply).data;
      items.push(...Page.media);
      hasNextPage = Page.pageInfo.hasNextPage;
      console.debug(
        `Fetch: ${JSON.stringify(variables)}, page ${page}, hasNextPage: ${hasNextPage}, rolling total: ${items.length}`
      );
    }
    const shows = this.client.parseItems(anichartMediaSchema, items, "show");
    // AniList was asked for none that are for adults, so this is only to be sure.
    return unique(shows).filter(({ isAdult }) => !isAdult);
  }
}

/** A show can move to the next page while the pages are loaded. */
function unique(shows: AnichartMedia[]): AnichartMedia[] {
  return [...new Map(shows.map((show) => [show.id, show])).values()];
}

/** The first month of a season, as AniList writes dates: 20261000. */
function startOf(year: number, season: Season): number {
  return year * 10_000 + (SEASONS.indexOf(season) * 3 + 1) * 100;
}

function isContinuing(show: AnichartMedia, year: number, season: Season): boolean {
  const own = SEASONS.findIndex((name) => name === show.season);
  // Without a season it is an advertisement or the like, as a rule.
  if (own < 0 || show.seasonYear === null) return false;
  if (show.format === Format.MOVIE || show.format === Format.MUSIC) return false;
  const index = SEASONS.indexOf(season);
  const seasonsAgo = (year - show.seasonYear) * 4 + index - own;
  if (seasonsAgo < 1 || seasonsAgo > SEASONS_BACK) return false;

  const { year: endYear, month, day } = show.endDate ?? {};
  if (endYear) {
    const end = endYear * 10_000 + (month ?? 0) * 100 + (day ?? 0);
    return end > startOf(year, season) + DAYS_OF_LAST_SEASON;
  }
  // It goes on now, but does it still in a season that has yet to start?
  const start = Date.UTC(year, index * 3, 1);
  if (start <= Date.now()) return true;
  const { nextAiringEpisode: next, startDate, episodes } = show;
  if (next && next.airingAt * 1000 >= start) return true;
  if (!startDate?.year || !startDate.month || !episodes) return false;
  const first = Date.UTC(startDate.year, startDate.month - 1, startDate.day ?? 1);
  return first + (episodes - 1) * WEEK_MS >= start + DAYS_OF_LAST_SEASON * (WEEK_MS / 7);
}
