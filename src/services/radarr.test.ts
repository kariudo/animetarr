import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeRadarr, radarrMovie } from "../testing/fakeRadarr";
import { type StubReply, stubService, unusedAddress } from "../testing/stubServer";
import { Radarr } from "./radarr";

beforeEach(() => {
  vi.spyOn(console, "warn").mockReturnValue();
});

const settings = {
  apiKey: "secret-key",
  qualityProfileId: "4",
  rootFolderPath: "/movies/anime",
  minimumAvailability: "released" as const,
};
const quick = { timeoutMs: 300, retryDelayMs: 1 };
const client = (baseUrl: string, rest: { qualityProfileId?: string } = {}) =>
  new Radarr({ baseUrl, ...settings, ...rest }, quick);

async function setUp(options: Parameters<typeof fakeRadarr>[0] = {}) {
  const fake = await fakeRadarr({ onTmdb: [radarrMovie(5, "Suzume")], ...options });
  return { ...fake, radarr: client(fake.baseUrl) };
}

describe("adding a movie", () => {
  it("adds it monitored with the settings, and searches", async () => {
    const { radarr, added } = await setUp();
    expect(await radarr.addMovie(5)).toEqual({
      outcome: "added",
      tmdbId: 5,
      title: "Suzume",
      searching: true,
      message: "Added Suzume to Radarr.",
    });
    expect(added()).toEqual([
      expect.objectContaining({
        tmdbId: 5,
        qualityProfileId: 4,
        rootFolderPath: "/movies/anime",
        minimumAvailability: "released",
        monitored: true,
        addOptions: { searchForMovie: true },
      }),
    ]);
  });

  it("says that a movie that isn't out yet has to wait", async () => {
    const { radarr } = await setUp({ onTmdb: [radarrMovie(5, "Soon", { status: "announced" })] });
    expect(await radarr.addMovie(5)).toMatchObject({ outcome: "waiting", searching: false });
  });

  it.each([
    [{ monitored: true, hasFile: false }, "Suzume is already in Radarr."],
    [{ monitored: false, hasFile: true }, "Suzume is already in Radarr, which has downloaded it."],
  ])("changes nothing about one that is there: %j", async (state, message) => {
    const { radarr, requests } = await setUp({ library: [{ tmdbId: 5, title: "Suzume", ...state }] });
    expect(await radarr.addMovie(5)).toMatchObject({ outcome: "unchanged", searching: false, message });
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
  });

  it("does not call one that is not monitored added", async () => {
    const library = [{ tmdbId: 5, title: "Suzume", monitored: false, hasFile: false }];
    const { radarr, added } = await setUp({ library });
    await expect(radarr.addMovie(5)).rejects.toMatchObject({ status: 409, code: "movie-unmonitored" });
    expect(added()).toEqual([]);
  });

  it("adds it once for two clicks", async () => {
    const { radarr, added } = await setUp();
    const outcomes = await Promise.all([radarr.addMovie(5), radarr.addMovie(5)]);
    expect(outcomes.map(({ outcome }) => outcome)).toEqual(["added", "unchanged"]);
    expect(added()).toHaveLength(1);
  });

  it("is content if something else added it at the same moment", async () => {
    let asked = 0;
    const { radarr } = await setUp({
      library: [{ tmdbId: 5, title: "Suzume", monitored: true, hasFile: false }],
      override: ({ url }) => (url === "/movie?tmdbId=5" && asked++ === 0 ? { json: [] } : undefined),
    });
    expect(await radarr.addMovie(5)).toMatchObject({ outcome: "unchanged" });
  });

  it("looks whether it was added if the reply is lost", async () => {
    const fake = await setUp({
      override: ({ method }) => {
        if (method !== "POST") return undefined;
        fake.library.push({ tmdbId: 5, title: "Suzume", monitored: true, hasFile: false });
        return { status: 201, text: "<html>" };
      },
    });
    expect(await fake.radarr.addMovie(5)).toMatchObject({ outcome: "added" });
    expect(fake.added()).toHaveLength(1);

    const lost = await setUp({
      override: ({ method }) => (method === "POST" ? { status: 201, text: "<html>" } : undefined),
    });
    await expect(lost.radarr.addMovie(5)).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("may still have been added") as unknown,
    });
  });

  it("does not take the library for the movie that was added", async () => {
    const { radarr } = await setUp({
      override: ({ method }) => (method === "POST" ? { json: [{ tmdbId: 1, title: "A" }] } : undefined),
    });
    await expect(radarr.addMovie(5)).rejects.toMatchObject({
      message: expect.stringContaining("did not confirm") as unknown,
    });
  });

  it("explains why Radarr refuses, without the key", async () => {
    const errorMessage = "Root folder is missing (secret-key)";
    const { radarr } = await setUp({
      override: ({ method }) =>
        method === "POST" ? { status: 400, json: [{ errorMessage, errorCode: "X" }] } : undefined,
    });
    const error: unknown = await radarr.addMovie(5).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ status: 422, code: "movie-refused" });
    expect(String(error)).not.toContain("secret-key");
  });

  it.each([
    ["has no such path, like a real one", { status: 404, text: "" }],
    ["answers with nothing", { json: [] }],
  ])("notices the address of Sonarr if that %s", async (_case, reply) => {
    const { radarr } = await setUp({
      override: ({ url }) => (url === "/system/status" ? { json: { appName: "Sonarr" } } : reply),
    });
    await expect(radarr.addMovie(5)).rejects.toMatchObject({
      status: 502,
      message: "RADARR_API_BASE_URL is the address of Sonarr, not of Radarr.",
    });
  });

  it("needs a movie and a valid profile", async () => {
    const { radarr, baseUrl, added } = await setUp();
    await expect(radarr.addMovie(6)).rejects.toMatchObject({ status: 404, code: "movie-not-found" });
    await expect(client(baseUrl, { qualityProfileId: undefined }).addMovie(5)).rejects.toMatchObject({
      status: 500,
      message: expect.stringContaining("RADARR_QUALITY_PROFILE_ID") as unknown,
    });
    expect(added()).toEqual([]);
  });
});

describe("looking up", () => {
  it("does not take a title for an id", async () => {
    const { radarr, requests } = await setUp();
    await radarr.searchMovies("tmdb:5");
    expect(requests[0].url).toBe("/movie/lookup?term=tmdb%205");
    expect(await radarr.searchMovies("  ")).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it.each<[string, StubReply, string]>([
    ["its source is down", { status: 503, json: {} }, "its own source did not answer"],
    ["the key is wrong", { status: 401, text: "" }, "Check RADARR_API_KEY"],
    ["the reply is something else", { json: { movies: [] } }, "Check RADARR_API_BASE_URL"],
  ])("fails instead of finding nothing if %s", async (_case, reply, message) => {
    const { radarr } = await setUp({ override: () => reply });
    for (const work of [radarr.searchMovies("a"), radarr.getMovie(5)]) {
      await expect(work).rejects.toMatchObject({ message: expect.stringContaining(message) as unknown });
    }
  });

  it("asks for three at a time", async () => {
    let now = 0;
    let most = 0;
    let threeArrived: (() => void) | undefined;
    const three = new Promise<void>((resolve) => (threeArrived = resolve));
    const { baseUrl } = await fakeRadarr({
      override: async () => {
        most = Math.max(most, ++now);
        if (now === 3) threeArrived?.();
        await three;
        // Time for a fourth one to arrive, if it was sent.
        await new Promise((resolve) => setTimeout(resolve, 20));
        now--;
        return { json: [] };
      },
    });
    const radarr = new Radarr({ baseUrl, ...settings }, { ...quick, timeoutMs: 10_000 });
    await Promise.all(Array.from({ length: 10 }, (_, index) => radarr.searchMovies(`a${index}`)));
    expect(most).toBe(3);
  });
});

describe("the status", () => {
  const healthy: Record<string, StubReply> = {
    "/system/status": { json: { appName: "Radarr", version: "7.1.2" } },
    "/qualityprofile": { json: [{ id: 4 }] },
    "/rootfolder": { json: [{ path: "/movies/anime/", accessible: true }] },
  };
  const check = async (replies: Record<string, StubReply> = {}) => {
    const { baseUrl } = await stubService(({ url }) => ({ ...healthy, ...replies })[url]);
    const status = await client(baseUrl).check();
    expect(JSON.stringify(status)).not.toMatch(/secret-key|127\.0\.0\.1|\/movies/);
    return status;
  };

  it("is connected when everything is right", async () => {
    expect(await check()).toMatchObject({ state: "connected", reason: null, version: "7.1.2" });
  });

  it.each<[string, Record<string, StubReply>, string, string]>([
    ["a wrong key", { "/system/status": { status: 401, text: "" } }, "wrong-api-key", "RADARR_API_KEY"],
    ["Sonarr", { "/system/status": { json: { appName: "Sonarr" } } }, "misconfigured", "RADARR_API_BASE_URL"],
    ["another profile", { "/qualityprofile": { json: [{ id: 1 }] } }, "misconfigured", "RADARR_QUALITY_PROFILE_ID"],
    ["another folder", { "/rootfolder": { json: [{ path: "/tv" }] } }, "misconfigured", "RADARR_BASE_PATH"],
  ])("finds %s", async (_case, replies, state, setting) => {
    expect(await check(replies)).toMatchObject({ state, reason: expect.stringContaining(setting) as unknown });
  });

  it("is unreachable when nothing answers", async () => {
    expect(await client(await unusedAddress()).check()).toMatchObject({ state: "unreachable" });
  });
});
