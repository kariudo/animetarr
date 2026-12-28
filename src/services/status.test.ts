import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UpstreamError } from "../errors";
import type { ServiceStatus } from "../models";
import { type StubReply, stubService, unusedAddress } from "../testing/stubServer";
import { Sonarr } from "./sonarr";
import { RecentCalls, StatusService } from "./status";
import { UpstreamClient } from "./upstream";

beforeEach(() => {
  vi.spyOn(console, "warn").mockReturnValue();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Sonarr's status", () => {
  const healthy: Record<string, StubReply> = {
    "/system/status": { json: { appName: "Sonarr", version: "4.0.20" } },
    "/qualityprofile": { json: [{ id: 1 }, { id: 4 }] },
    "/rootfolder": { json: [{ path: "/tv", accessible: true }, { path: "/anime", accessible: true }] },
  };
  const check = async (
    replies: Record<string, StubReply> = {},
    settings: { qualityProfileId?: string; rootFolderPath?: string } = {}
  ) => {
    const stub = await stubService(({ url }) => ({ ...healthy, ...replies })[url]);
    const sonarr = new Sonarr({
      baseUrl: stub.baseUrl,
      apiKey: "secret-key",
      qualityProfileId: "4",
      rootFolderPath: "/anime/",
      ...settings,
    });
    const status = await sonarr.check();
    expect(JSON.stringify(status)).not.toMatch(/secret-key|127\.0\.0\.1|\/anime/);
    return { status, requests: stub.requests };
  };

  it("is connected when everything is right", async () => {
    expect((await check()).status).toEqual({
      state: "connected",
      reason: null,
      version: "4.0.20",
      checks: [
        { setting: "quality-profile", ok: true, reason: null },
        { setting: "root-folder", ok: true, reason: null },
      ],
    });
  });

  it.each<[string, StubReply, string, string]>([
    ["a wrong key", { status: 401, text: "" }, "wrong-api-key", "Sonarr rejected the API key. Check SONARR_API_KEY."],
    ["a wrong path", { status: 404, json: {} }, "misconfigured", "Sonarr sent an unexpected reply. Check SONARR_API_BASE_URL."],
    ["a web page", { text: "<html>" }, "misconfigured", "Sonarr sent an unexpected reply. Check SONARR_API_BASE_URL."],
    ["Radarr", { json: { appName: "Radarr" } }, "misconfigured", "Sonarr sent an unexpected reply. Check SONARR_API_BASE_URL."],
    [
      "a redirect elsewhere",
      { status: 302, headers: { location: "http://login.test/" }, text: "" },
      "misconfigured",
      "Sonarr's address redirects to a different one, which is not followed. Set SONARR_API_BASE_URL to the final address.",
    ],
    ["a server error", { status: 503, json: {} }, "unreachable", "Sonarr answered with an error (HTTP 503)."],
  ])("recognises %s, asking only once", async (_case, reply, state, reason) => {
    const { status, requests } = await check({ "/system/status": reply });
    expect(status).toEqual({ state, reason });
    expect(requests).toHaveLength(1);
  });

  it("is unreachable when nothing listens", async () => {
    const sonarr = new Sonarr({ baseUrl: await unusedAddress(), apiKey: "k", rootFolderPath: "/" });
    expect(await sonarr.check()).toEqual({
      state: "unreachable",
      reason: "Sonarr could not be reached (ECONNREFUSED).",
    });
  });

  it.each([
    [{ qualityProfileId: "9" }, {}, "Sonarr has no quality profile with the ID in SONARR_QUALITY_PROFILE_ID."],
    [{ qualityProfileId: undefined }, {}, "SONARR_QUALITY_PROFILE_ID is not a whole number."],
    [{ rootFolderPath: "/Anime" }, {}, "SONARR_BASE_PATH is not one of the root folders in Sonarr."],
    [
      {},
      { "/rootfolder": { json: [{ path: "/anime", accessible: false }] } },
      "Sonarr can't access the root folder in SONARR_BASE_PATH.",
    ],
  ])("is misconfigured with %j %j", async (settings, replies, reason) => {
    expect((await check(replies, settings)).status).toMatchObject({ state: "misconfigured", reason });
  });

  it("compares Windows paths as Windows does", async () => {
    const replies = { "/rootfolder": { json: [{ path: "D:\\Anime", accessible: true }] } };
    const { status } = await check(replies, { rootFolderPath: "d:\\anime\\" });
    expect(status.state).toBe("connected");
  });

  it("stays connected if a setting could not be checked", async () => {
    const { status } = await check({ "/rootfolder": { status: 500, json: {} } });
    expect(status).toMatchObject({
      state: "connected",
      reason: "The root folder could not be checked: Sonarr answered with an error (HTTP 500).",
      checks: [{ ok: true }, { ok: null }],
    });
  });
});

describe("how often Sonarr is checked", () => {
  const start = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const check = vi.fn((): Promise<Omit<ServiceStatus, "lastChecked">> =>
      Promise.resolve({ state: "connected", reason: null })
    );
    const service = new StatusService({
      sonarr: { check },
      tvdb: new RecentCalls("TheTVDB"),
      anilist: new RecentCalls("AniList"),
    });
    return { check, service };
  };

  it("keeps a result for a minute", async () => {
    const { check, service } = start();
    const first = await service.get();
    vi.advanceTimersByTime(59_000);
    expect(await service.get()).toEqual(first);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    expect(await service.get()).not.toEqual(first);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("checks again when asked to, but not in quick succession", async () => {
    const { check, service } = start();
    await Promise.all([service.get(true), service.get(true), service.get()]);
    await service.get(true);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    await service.get(true);
    expect(check).toHaveBeenCalledTimes(2);
  });
});

describe("the status of recent calls", () => {
  const failed = (upstreamStatus: number) =>
    new UpstreamError("TheTVDB", "status", `Failed (HTTP ${upstreamStatus}).`, { upstreamStatus });

  it("follows the last call, until that is long ago", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const calls = new RecentCalls("TheTVDB", "TVDB_API_KEY");
    expect(calls.status()).toMatchObject({ state: "not-checked", lastChecked: null });
    calls.record(failed(401));
    expect(calls.status()).toMatchObject({
      state: "wrong-api-key",
      reason: "TheTVDB rejected the API key. Check TVDB_API_KEY.",
    });
    calls.record(failed(500));
    expect(calls.status()).toMatchObject({ state: "unreachable", reason: "Failed (HTTP 500)." });
    calls.record(failed(404));
    expect(calls.status()).toMatchObject({ state: "connected", reason: null });
    const lastChecked = new Date().toISOString();
    vi.advanceTimersByTime(61 * 60_000);
    expect(calls.status()).toMatchObject({ state: "not-checked", lastChecked });
  });

  it("has a warning only while the service works", () => {
    const calls = new RecentCalls("TheTVDB", "TVDB_API_KEY", () => "Your key was rejected.");
    calls.record();
    expect(calls.status()).toMatchObject({ state: "connected", reason: "Your key was rejected." });
    calls.record(failed(500));
    expect(calls.status()).toMatchObject({ state: "unreachable", reason: "Failed (HTTP 500)." });
  });

  it("has no wrong key for a service without one", () => {
    const calls = new RecentCalls("AniList");
    calls.record(failed(401));
    expect(calls.status().state).toBe("unreachable");
  });

  it("is told of every outcome except cancelled requests", async () => {
    const onResult = vi.fn();
    const { baseUrl } = await stubService(({ url }) => (url === "/ok" ? { json: 1 } : "stall"));
    const client = new UpstreamClient({ service: "S", baseUrl, timeoutMs: 100, onResult });
    await client.request("/ok");
    expect(onResult).toHaveBeenLastCalledWith();
    await expect(client.request("/stall")).rejects.toThrow();
    expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "timeout" }));
    await expect(client.request("/stall", { signal: AbortSignal.timeout(10) })).rejects.toThrow();
    expect(onResult).toHaveBeenCalledTimes(2);
  });
});

it("tells how long saved data lasts, which the UI warns about", async () => {
  const services = {
    sonarr: { check: () => Promise.resolve({ state: "connected" as const, reason: null }) },
    tvdb: new RecentCalls("TheTVDB"),
    anilist: new RecentCalls("AniList"),
  };
  expect(await new StatusService({ ...services, dataLifetime: "container" }).get()).toMatchObject({
    dataLifetime: "container",
  });
});

describe("Radarr's status", () => {
  const status = (radarr?: { check: () => Promise<Pick<ServiceStatus, "state" | "reason">> }) =>
    new StatusService({
      sonarr: { check: () => Promise.resolve({ state: "connected", reason: null }) },
      radarr,
      tvdb: new RecentCalls("TheTVDB"),
      anilist: new RecentCalls("AniList"),
    });

  it("is not configured without its settings", async () => {
    expect((await status().get()).radarr).toMatchObject({ state: "not-configured", lastChecked: null });
  });

  it("is checked once for everybody, and again after a while", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const check = vi.fn(() => Promise.resolve({ state: "connected" as const, reason: null }));
    const service = status({ check });
    const [one, two] = await Promise.all([service.get(), service.get(true)]);
    expect(one.radarr).toEqual(two.radarr);
    expect(one.radarr).toMatchObject({ state: "connected", lastChecked: expect.any(String) as unknown });
    expect(check).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 11_000);
    await service.get();
    expect(check).toHaveBeenCalledTimes(1);
    await service.get(true);
    expect(check).toHaveBeenCalledTimes(2);
  });
});
