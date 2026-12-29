import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { UpstreamError } from "../errors";
import { type ReceivedRequest, type StubReply, stubService } from "../testing/stubServer";
import { openDatabase } from "./db";
import { KeyValueStore } from "./repositories";
import { TVDB } from "./tvdb";

const token = (value: string): StubReply => ({ json: { status: "success", data: { token: value } } });
const results = (...data: unknown[]): StubReply => ({ json: { status: "success", data } });
const unauthorized: StubReply = { status: 401, json: { status: "failure" } };
const frieren = {
  tvdb_id: "424536",
  name: "葬送のフリーレン",
  translations: { eng: "Frieren" },
  first_air_time: "2023-09-29",
  extra: "ignored",
};

const isLogin = (request: ReceivedRequest) => request.url === "/login";

async function setUp(
  respond: { login?: (count: number) => StubReply; search?: (request: ReceivedRequest) => StubReply },
  credentials: { apiKey?: string; pin?: string } = {},
  kv?: KeyValueStore
) {
  let logins = 0;
  const stub = await stubService((request) =>
    isLogin(request)
      ? (respond.login?.(++logins) ?? token("token"))
      : (respond.search?.(request) ?? results(frieren))
  );
  const outcomes: (UpstreamError | undefined)[] = [];
  /** Again with the same database, as after a restart. */
  const restart = (own = credentials) => {
    const onResult = (error?: UpstreamError) => void outcomes.push(error);
    const tvdb = new TVDB(own, { baseUrl: stub.baseUrl, retryDelayMs: 1, timeoutMs: 100, onResult }, kv);
    onTestFinished(() => tvdb.stop());
    return tvdb;
  };
  return {
    tvdb: restart(),
    restart,
    outcomes,
    logins: () => stub.requests.filter(isLogin),
    searches: () => stub.requests.filter((request) => !isLogin(request)),
  };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockReturnValue();
  vi.spyOn(console, "debug").mockReturnValue();
});

describe("TVDB login", () => {
  it("is shared by concurrent searches and reused", async () => {
    const { tvdb, logins, searches } = await setUp({});
    await Promise.all([tvdb.searchSeries("a"), tvdb.searchSeries("b")]);
    await tvdb.searchSeries("c");
    expect(logins()).toHaveLength(1);
    expect(new Set(searches().map((r) => r.headers.authorization))).toEqual(
      new Set(["Bearer token"])
    );
  });

  it("sends the custom key and PIN", async () => {
    const { tvdb, logins } = await setUp({}, { apiKey: "custom", pin: "1234" });
    await tvdb.searchSeries("a");
    expect(logins()[0].body).toEqual({ apikey: "custom", pin: "1234" });
  });

  it("falls back to the built-in key when the custom one is rejected, warning once", async () => {
    let searches = 0;
    const { tvdb, logins } = await setUp(
      {
        login: (count) => (count === 1 ? unauthorized : token(`token${count}`)),
        search: () => (++searches === 2 ? unauthorized : results(frieren)),
      },
      { apiKey: "custom", pin: "1234" }
    );
    await tvdb.searchSeries("a");
    await tvdb.searchSeries("b"); // Expires, so it logs in again.
    expect(logins()).toHaveLength(3);
    expect(JSON.stringify(logins()[1].body)).not.toMatch(/custom|pin/);
    expect(logins()[2].body).toEqual(logins()[1].body);
    expect(console.warn).toHaveBeenCalledOnce();
    expect(vi.mocked(console.warn).mock.calls.join()).not.toMatch(/custom|1234/);
    expect(tvdb.keyWarning).toMatch(/^TheTVDB rejected TVDB_API_KEY or TVDB_PIN/);
    expect(tvdb.keyWarning).not.toMatch(/custom|1234/);
  });

  it("is renewed once for all searches when it expires", async () => {
    const { tvdb, logins } = await setUp({
      login: (count) => token(`token${count}`),
      search: (r) => (r.headers.authorization === "Bearer token1" ? unauthorized : results(frieren)),
    });
    await Promise.all(["a", "b", "c"].map((query) => tvdb.searchSeries(query)));
    expect(logins()).toHaveLength(2);
  });

  it("is not renewed again when the new one is rejected too", async () => {
    const { tvdb, logins, searches } = await setUp({ search: () => unauthorized });
    await expect(tvdb.searchSeries("a")).rejects.toThrow("keeps rejecting the login");
    expect(logins()).toHaveLength(2);
    expect(searches()).toHaveLength(2);
  });

  it.each<[string, StubReply, string, number?]>([
    ["a rejected key", unauthorized, "Set TVDB_API_KEY to a valid key"],
    ["an empty token", token(""), "Unable to log in to TheTVDB: TheTVDB sent an unexpected reply"],
    ["an odd status", { json: { status: "failure" } }, "Unable to log in to TheTVDB"],
    ["a page that is not JSON", { text: "<html>" }, "not valid JSON"],
    ["a server error", { status: 500, json: {} }, "HTTP 500", 2],
    ["no answer", "stall", "did not answer"],
  ])("fails without searching after %s", async (_case, reply, message, attempts = 1) => {
    const { tvdb, logins, searches } = await setUp({ login: () => reply });
    await expect(tvdb.searchSeries("a")).rejects.toThrow(message);
    expect(logins()).toHaveLength(attempts);
    expect(searches()).toHaveLength(0);
  });

  it("is not tried again for a minute after it failed, except for the user", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    onTestFinished(() => void vi.useRealTimers());
    const down = { status: 504, json: {} };
    const { tvdb, logins } = await setUp({
      // The second attempt is repeated once.
      login: (count) => (count === 1 ? "stall" : count <= 3 ? down : token("token")),
    });
    await expect(tvdb.searchSeries("a")).rejects.toThrow("did not answer");
    await expect(tvdb.searchSeries("b")).rejects.toThrow("Unable to log in to TheTVDB: TheTVDB did not answer");
    expect(logins()).toHaveLength(1);

    tvdb.allowLogin();
    await expect(tvdb.searchSeries("a")).rejects.toThrow("HTTP 504");
    await expect(tvdb.searchSeries("b")).rejects.toThrow("HTTP 504");
    expect(logins()).toHaveLength(3);

    vi.advanceTimersByTime(60_000);
    await expect(tvdb.searchSeries("a")).resolves.toMatchObject([{ tvdb_id: 424536 }]);
  });
});

describe("a stored login", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const newStore = () => {
    const db = openDatabase(":memory:");
    onTestFinished(() => db.close());
    return { db, kv: new KeyValueStore(db) };
  };
  const setTime = (now: number) => {
    vi.useFakeTimers({ toFake: ["Date"], now });
    onTestFinished(() => void vi.useRealTimers());
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

  it("is used after a restart while nobody can log in, and doesn't give away the key", async () => {
    const { db, kv } = newStore();
    const own = { apiKey: "my-key", pin: "1234" };
    const { tvdb, restart, logins } = await setUp({ login: (count) => (count === 1 ? token("t1") : "stall") }, own, kv);
    await tvdb.searchSeries("a");
    await expect(restart().searchSeries("b")).resolves.toHaveLength(1);
    expect(logins()).toHaveLength(1);
    expect(JSON.stringify(db.prepare("SELECT * FROM kv").all())).not.toMatch(/my-key|1234/);
  });

  it("is not used with another key, nor again once it was refused", async () => {
    const { kv } = newStore();
    const { tvdb, restart, logins, searches } = await setUp(
      {
        login: (count) => token(`t${count}`),
        search: ({ headers }) => (headers.authorization === "Bearer t2" ? unauthorized : results(frieren)),
      },
      { apiKey: "old" },
      kv
    );
    await tvdb.searchSeries("a");
    // It gets the second login, and a third one because that is refused.
    await restart({ apiKey: "new" }).searchSeries("b");
    expect(logins().map(({ body }) => body)).toEqual([{ apikey: "old" }, { apikey: "new" }, { apikey: "new" }]);
    await restart({ apiKey: "new" }).searchSeries("c");
    expect(searches().at(-1)?.headers.authorization).toBe("Bearer t3");
    // Without a key of one's own, the built-in one is used.
    await restart({}).searchSeries("d");
    expect(logins()).toHaveLength(4);
  });

  it("of the built-in key is used while the user's own is rejected, which is tried again", async () => {
    const { kv } = newStore();
    const { tvdb, restart, logins } = await setUp(
      { login: (count) => (count === 1 ? unauthorized : token(`t${count}`)) },
      { apiKey: "custom" },
      kv
    );
    await tvdb.searchSeries("a");
    const again = restart();
    await again.searchSeries("b");
    expect(logins()).toHaveLength(2);
    expect(again.keyWarning).toMatch(/rejected TVDB_API_KEY/);
    again.start();
    await settle();
    expect(logins().at(-1)?.body).toEqual({ apikey: "custom" });
    expect(again.keyWarning).toBeUndefined();
  });

  it("is renewed in the background before it is too old, and used until then", async () => {
    setTime(0);
    const { kv } = newStore();
    let isDown = false;
    const { tvdb, restart, logins, outcomes, searches } = await setUp(
      { login: (count) => (isDown ? { status: 504, json: {} } : token(`t${count}`)) },
      {},
      kv
    );
    await tvdb.searchSeries("a");
    vi.setSystemTime(19 * DAY);
    restart().start();
    await settle();
    expect(logins()).toHaveLength(1);

    vi.setSystemTime(21 * DAY);
    isDown = true;
    const later = restart();
    later.start();
    await settle();
    expect(logins()).toHaveLength(3); // One attempt, repeated once.
    await later.searchSeries("b");
    // Nothing is wrong for the user.
    expect(outcomes.every((error) => error === undefined)).toBe(true);

    isDown = false;
    const last = restart();
    last.start();
    await settle();
    await last.searchSeries("c");
    expect(searches().map(({ headers }) => headers.authorization)).toEqual(["Bearer t1", "Bearer t1", "Bearer t4"]);
    vi.setSystemTime(50 * DAY);
    await restart().searchSeries("d");
    expect(logins()).toHaveLength(5);
  });

  it("is done without if the database fails", async () => {
    const { db, kv } = newStore();
    db.exec("DROP TABLE kv");
    const { tvdb, logins } = await setUp({}, {}, kv);
    await tvdb.searchSeries("a");
    await tvdb.searchSeries("b");
    expect(logins()).toHaveLength(1);
    expect(vi.mocked(console.warn).mock.calls.join()).not.toContain("Bearer");
  });
});

describe("searchSeries", () => {
  it("sends the title and the year, and leaves out what is not needed", async () => {
    const { tvdb, searches } = await setUp({});
    const found = await tvdb.searchSeries("Fool & Night", 2026);
    await tvdb.searchSeries("フールナイト");
    expect(searches().map((r) => new URL(r.url, "http://x").searchParams.toString())).toEqual([
      "query=Fool+%26+Night&type=series&limit=50&year=2026",
      `query=${encodeURIComponent("フールナイト")}&type=series&limit=50`,
    ]);
    expect(found).toEqual([
      {
        tvdb_id: 424536,
        name: "葬送のフリーレン",
        translations: { eng: "Frieren" },
        aliases: [],
        first_air_time: "2023-09-29",
      },
    ]);
  });

  it("tells no results from an error", async () => {
    const { tvdb } = await setUp({
      search: (r) =>
        r.url.includes("none")
          ? { json: { status: "success", data: null } }
          : { status: 500, json: {} },
    });
    await expect(tvdb.searchSeries("none")).resolves.toEqual([]);
    await expect(tvdb.searchSeries("other")).rejects.toThrow("HTTP 500");
  });

  it("copes with a result that has almost no data", async () => {
    const { tvdb } = await setUp({
      search: () => results({ tvdb_id: 7, aliases: null, translations: [] }, { name: "no id" }),
    });
    await expect(tvdb.searchSeries("a")).resolves.toMatchObject([{ tvdb_id: 7, aliases: [] }]);
  });
});

describe("getSeries", () => {
  it("gets the seasons and episodes, and nothing for a series that is gone", async () => {
    const episodes = [{ seasonNumber: 1, aired: "2023-09-29", name: "x" }, { seasonNumber: null }];
    const { tvdb, searches } = await setUp({
      search: (r) =>
        r.url.startsWith("/series/1/")
          ? { json: { status: "success", data: { id: 1, name: "A", episodes, seasons: null } } }
          : { status: 404, json: { status: "failure" } },
    });
    await expect(tvdb.getSeries(1)).resolves.toMatchObject({
      id: 1,
      seasons: [],
      episodes: [{ seasonNumber: 1, aired: "2023-09-29" }],
    });
    expect(searches()[0].url).toBe("/series/1/extended?meta=episodes,translations&short=true");
    await expect(tvdb.getSeries(2)).resolves.toBeUndefined();
  });

  const WITH = "/extended?meta=episodes,translations&short=true";
  const WITHOUT = "/extended?meta=episodes&short=true";

  it("does without the translations for an hour if TheTVDB refuses them", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
    onTestFinished(() => void vi.useRealTimers());
    const { tvdb, searches, outcomes } = await setUp({
      search: ({ url }) =>
        url.includes("translations") ? { status: 400, json: {} } : { json: { status: "success", data: { id: 1 } } },
    });
    await expect(tvdb.getSeries(1)).resolves.toMatchObject({ id: 1 });
    await tvdb.getSeries(2);
    vi.setSystemTime(1_000_000 + 61 * 60_000);
    await tvdb.getSeries(3);
    expect(searches().map(({ url }) => url)).toEqual([
      `/series/1${WITH}`,
      `/series/1${WITHOUT}`,
      `/series/2${WITHOUT}`,
      `/series/3${WITH}`,
      `/series/3${WITHOUT}`,
    ]);
    // Nothing is wrong with TheTVDB, so the status must not say so.
    expect(outcomes.every((error) => error === undefined)).toBe(true);
  });

  it("does not blame the translations if the series is refused without them too", async () => {
    const { tvdb, searches, outcomes } = await setUp({
      search: ({ url }) =>
        url.startsWith("/series/1/") ? { status: 400, json: {} } : { json: { status: "success", data: { id: 2 } } },
    });
    await expect(tvdb.getSeries(1)).rejects.toThrow("HTTP 400");
    expect(outcomes.at(-1)).toMatchObject({ upstreamStatus: 400 });
    await tvdb.getSeries(2);
    expect(searches().at(-1)?.url).toBe(`/series/2${WITH}`);
  });

  it("fails for a reply of another form", async () => {
    const { tvdb } = await setUp({ search: () => results() });
    await expect(tvdb.getSeries(1)).rejects.toThrow("unexpected reply");
  });
});
