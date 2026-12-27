import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { type StubReply, stubService, unusedAddress } from "../testing/stubServer";
import { openDatabase } from "./db";
import { IdMap } from "./idMap";
import { KeyValueStore } from "./repositories";

let warnings: string[];
beforeEach(() => {
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((message: string) => void warnings.push(message));
  vi.spyOn(console, "log").mockReturnValue();
});

const entries = (count: number, first = 1000) =>
  Array.from({ length: count }, (_, index) => ({
    anilist_id: first + index,
    tvdb_id: 7,
    season: { tvdb: 1 },
  }));

function newStore(): KeyValueStore {
  const db = openDatabase(":memory:");
  onTestFinished(() => db.close());
  return new KeyValueStore(db);
}

async function setUp(respond: (count: number) => StubReply, kv = newStore()) {
  const stub = await stubService((_request, count) => respond(count));
  const create = () => {
    const idMap = new IdMap(kv, { baseUrl: stub.baseUrl, retryDelayMs: 1, timeoutMs: 300 });
    onTestFinished(() => idMap.stop());
    return idMap;
  };
  return { create, requests: stub.requests };
}

describe("IdMap", () => {
  it("reads what it needs, skipping entries that are not valid", async () => {
    const { create } = await setUp(() => ({
      json: [
        ...entries(1000),
        { anilist_id: 1, tvdb_id: 9, season: { tvdb: 0, tmdb: 1 }, imdb_id: ["tt1"], type: "TV" },
        { anilist_id: 2, tvdb_id: 81797 },
        { anilist_id: 3, themoviedb_id: { movie: [5, 6] } },
        { anilist_id: 4, tvdb_id: "9" },
        { anilist_id: 5, themoviedb_id: { tv: 5 } },
        { tvdb_id: 9 },
        null,
      ],
    }));
    const idMap = create();
    idMap.start();
    await idMap.ready();
    expect(idMap.get(1)).toEqual({ tvdbId: 9, season: 0 });
    expect(idMap.get(2)).toEqual({ tvdbId: 81797 });
    expect(idMap.get(3)).toEqual({ tmdbMovieIds: [5, 6] });
    expect([4, 5].map((id) => idMap.get(id))).toEqual([undefined, undefined]);
    expect(warnings).toEqual(["Skipped 2 entries of the id mapping that are not valid."]);
  });

  it("keeps its copy across restarts, and only downloads it again if it has changed", async () => {
    const { create, requests } = await setUp((count) =>
      count === 1 ? { headers: { etag: 'W/"a"' }, json: entries(1000) } : { status: 304, text: "" }
    );
    const first = create();
    first.start();
    await first.ready();

    const second = create();
    second.start();
    expect(second.get(1000)).toEqual({ tvdbId: 7, season: 1 });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map((request) => request.headers["if-none-match"])).toEqual([undefined, 'W/"a"']);
    await second.refresh();
    expect(second.size).toBe(1000);
    expect(warnings).toEqual([]);
  });

  it.each<[string, StubReply]>([
    ["an error", { status: 500, json: {} }],
    ["no answer", "stall"],
    ["half a file", { text: '[{"anilist_id": 1' }],
    ["a web page", { text: "<html>" }],
    ["another form", { json: { entries: [] } }],
    ["hardly any entries", { json: entries(10) }],
    ["far fewer entries than before", { json: entries(1500) }],
  ])("keeps the last good copy after %s", async (_case, reply) => {
    const { create } = await setUp((count) => (count === 1 ? { json: entries(2000) } : reply));
    const idMap = create();
    await idMap.refresh();
    idMap.start();
    await vi.waitFor(() => expect(warnings.at(-1)).toContain("Using the copy from before."));
    expect(idMap.size).toBe(2000);
  });

  it("works without the mapping, and does not wait long for it", async () => {
    const idMap = new IdMap(newStore(), { baseUrl: await unusedAddress(), retryDelayMs: 1 });
    onTestFinished(() => idMap.stop());
    idMap.start();
    await idMap.ready();
    expect(idMap.get(1)).toBeUndefined();
    expect(warnings).toEqual([expect.stringMatching(/ECONNREFUSED.*Matching by title/)]);

    const slow = (await setUp(() => "stall")).create();
    slow.start();
    const before = performance.now();
    await slow.ready(20);
    expect(performance.now() - before).toBeLessThan(200);
  });

  it("stops quietly while it downloads", async () => {
    const { create, requests } = await setUp(() => "stall");
    const idMap = create();
    idMap.start();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    idMap.stop();
    await idMap.ready();
    expect(warnings).toEqual([]);
  });
});
