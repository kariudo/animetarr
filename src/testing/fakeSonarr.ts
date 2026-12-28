import { z } from "zod";

import { type SonarrEditableSeries, sonarrEditableSeriesSchema } from "../models";
import { type ReceivedRequest, type StubReply, stubService } from "./stubServer";

export type FakeSeries = SonarrEditableSeries;

const command = /^\/command\/\d+$/;

/**
 * Behaves like Sonarr 4 as far as Animetarr uses it, which was compared with a
 * real one: a PUT replaces the series, and a lookup returns the library's copy.
 */
export async function fakeSonarr({
  library = [],
  onTvdb = [],
  episodes = [],
  refresh = "completed",
  override = () => undefined,
}: {
  library?: FakeSeries[];
  /** The seasons that TheTVDB lists for any series. */
  onTvdb?: number[];
  /** The episodes of any series. A date is all that is needed. */
  episodes?: { seasonNumber: number; airDateUtc?: string; hasFile?: boolean }[];
  /** How an update from TheTVDB ends. */
  refresh?: string;
  /** Replies to use instead. */
  override?: (request: ReceivedRequest) => StubReply | undefined;
} = {}) {
  const listed = () =>
    onTvdb.map((seasonNumber) => ({ seasonNumber, monitored: seasonNumber > 0 }));
  const reply = (request: ReceivedRequest): StubReply => {
    const { method, url, body } = request;
    const route = `${method} ${url.split("?")[0]}`;
    const query = new URLSearchParams(url.split("?")[1]);
    if (route === "GET /series") {
      const tvdbId = query.get("tvdbId");
      return { json: library.filter((s) => tvdbId === null || s.tvdbId === Number(tvdbId)) };
    }
    if (route === "GET /series/lookup") {
      const tvdbId = Number(query.get("term")?.replace("tvdb:", ""));
      const known = library.find((s) => s.tvdbId === tvdbId);
      return { json: [known ?? { tvdbId, title: "New Show", titleSlug: "new", seasons: listed(), images: [] }] };
    }
    if (route === "POST /series") {
      const added = toSeries(body, 100);
      // It is done with adding by the time that somebody asks.
      library.push({ ...added, addOptions: undefined });
      return { status: 201, json: added };
    }
    if (method === "DELETE") {
      const at = library.findIndex((s) => route === `DELETE /series/${s.id}`);
      if (at < 0) return { status: 404, json: { message: "NotFound" } };
      library.splice(at, 1);
      return { json: {} };
    }
    if (method === "PUT") {
      const changed = toSeries(body);
      library.splice(library.findIndex((s) => s.id === changed.id), 1, changed);
      return { status: 202, json: changed };
    }
    if (route === "GET /episode") return { json: episodes };
    if (route === "GET /command") return { json: [] };
    if (route === "POST /command") {
      if (JSON.stringify(body).includes("RefreshSeries") && refresh === "completed") {
        for (const series of library) {
          const missing = listed().filter(
            ({ seasonNumber }) => !series.seasons.some((s) => s.seasonNumber === seasonNumber)
          );
          const monitored = series.monitorNewItems !== "none";
          series.seasons.push(...missing.map((season) => ({ ...season, monitored })));
        }
      }
      return { status: 201, json: { id: 7, status: "queued" } };
    }
    if (method === "GET" && command.test(url)) return { json: { id: 7, status: refresh } };
    return { status: 404, json: { message: "NotFound" } };
  };
  const stub = await stubService((request) => override(request) ?? reply(request));
  const sent = (method: string, path: string) =>
    stub.requests
      .filter((request) => request.method === method && request.url.split("?")[0] === path)
      .map((request) => request.body);
  return { ...stub, library, sent };
}

function toSeries(body: unknown, id?: number): FakeSeries {
  return sonarrEditableSeriesSchema.parse({ id, ...z.looseObject({}).parse(body) });
}
