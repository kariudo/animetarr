import {
  type AnichartMedia,
  anichartMediaSchema,
  anichartPageSchema,
  type Format,
  type Season,
} from "../models";
import { anichartQuery } from "./graphQLQuery";
import { mediaByIdQuery } from "./mediaQuery";
import { SharedWork } from "./sharedWork";
import { UpstreamClient, type UpstreamOptions } from "./upstream";

/** Far more than any season has; stops a reply that always claims another page. */
const MAX_PAGES = 20;

export class AniList {
  private readonly client: UpstreamClient;
  private readonly loading = new SharedWork<AnichartMedia[]>();

  constructor(options: Partial<UpstreamOptions> = {}) {
    this.client = new UpstreamClient({
      service: "AniList",
      baseUrl: "https://graphql.anilist.co",
      timeoutMs: 15_000,
      // AniList allows 30 requests a minute. Stay a little below it, since
      // other apps on the same network count towards the same limit.
      maxPerWindow: 25,
      windowMs: 60_000,
      maxConcurrent: 1,
      // Longer than the window, so that waiting for the next one can succeed.
      maxWaitMs: 90_000,
      ...options,
    });
  }

  /** Get every show of one format in a season. */
  getSeasonMedia(
    year: number,
    season: Season,
    format: Format,
    signal?: AbortSignal
  ): Promise<AnichartMedia[]> {
    return this.loading.run(
      `${year} ${season} ${format}`,
      (shared) => this.load(year, season, format, shared),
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

  private async load(
    year: number,
    season: Season,
    format: Format,
    signal: AbortSignal
  ): Promise<AnichartMedia[]> {
    const items: unknown[] = [];
    let hasNextPage = true;
    for (let page = 1; hasNextPage && page <= MAX_PAGES; page++) {
      const reply = await this.client.request("/", {
        method: "POST",
        body: { query: anichartQuery, variables: { season, year, format, page } },
        repeatable: true, // It only reads.
        signal,
      });
      const { Page } = this.client.parse(anichartPageSchema, reply).data;
      items.push(...Page.media);
      hasNextPage = Page.pageInfo.hasNextPage ?? false;
      console.debug(
        `Fetch: format: ${format}, season: ${season}, year: ${year}, page ${page}, hasNextPage: ${hasNextPage}, rolling total: ${items.length}`
      );
    }
    return this.client.parseItems(anichartMediaSchema, items, "show");
  }
}
