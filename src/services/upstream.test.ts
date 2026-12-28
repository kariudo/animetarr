import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { type StubReply, stubService, unusedAddress } from "../testing/stubServer";
import { Priority, RateLimiter } from "./rateLimiter";
import { parseRetryAfter, UpstreamClient, type UpstreamOptions } from "./upstream";

function client(baseUrl: string, options: Partial<UpstreamOptions> = {}) {
  return new UpstreamClient({
    service: "Stub",
    baseUrl,
    timeoutMs: 1000,
    retryDelayMs: 5,
    ...options,
  });
}

/** Answers with each reply in turn, then keeps repeating the last. */
const inTurn = (...replies: StubReply[]) =>
  stubService((_request, count) => replies[Math.min(count, replies.length) - 1]);

beforeEach(() => {
  vi.spyOn(console, "warn").mockReturnValue();
});

describe("UpstreamClient", () => {
  it("returns the JSON of a successful reply", async () => {
    const stub = await inTurn({ json: { ok: true } });
    await expect(client(stub.baseUrl).request("/x")).resolves.toEqual({ ok: true });
  });

  it("gets something only if it has changed", async () => {
    const stub = await inTurn({ headers: { etag: '"a"' }, json: [1] }, { status: 304, text: "" });
    const upstream = client(stub.baseUrl);
    await expect(upstream.requestIfChanged("/x", undefined)).resolves.toEqual({ body: [1], etag: '"a"' });
    await expect(upstream.requestIfChanged("/x", '"a"')).resolves.toBeUndefined();
    expect(stub.requests.map((r) => r.headers["if-none-match"])).toEqual([undefined, '"a"']);
    // Nobody asked for this one.
    await expect(upstream.request("/x")).rejects.toThrow("HTTP 304");
  });

  it("times out when there is no answer, without repeating the request", async () => {
    const stub = await inTurn("stall");
    await expect(client(stub.baseUrl, { timeoutMs: 40 }).request("/x")).rejects.toMatchObject({
      kind: "timeout",
      status: 504,
    });
    expect(stub.requests).toHaveLength(1);
  });

  it("times out when the body stalls", async () => {
    const stub = await inTurn({ headers: { "content-length": "100" }, text: "{" });
    await expect(client(stub.baseUrl, { timeoutMs: 40 }).request("/x")).rejects.toMatchObject({
      kind: "timeout",
    });
  });

  it("reports an unreachable service by its code, without its address", async () => {
    const error: unknown = await client(await unusedAddress())
      .request("/x")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      kind: "unreachable",
      status: 502,
      message: "Stub could not be reached (ECONNREFUSED).",
    });
  });

  it("retries a 429 after the time given in Retry-After", async () => {
    const stub = await inTurn(
      { status: 429, headers: { "retry-after": "1" }, json: {} },
      { json: "done" }
    );
    const started = performance.now();
    await expect(client(stub.baseUrl).request("/x")).resolves.toBe("done");
    expect(performance.now() - started).toBeGreaterThan(950);
  });

  it("logs once that requests wait for the service", async () => {
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    const stub = await inTurn(
      { status: 429, headers: { "retry-after": "1" }, json: {} },
      { status: 429, headers: { "retry-after": "1" }, json: {} },
      { json: "done" }
    );
    const upstream = client(stub.baseUrl);
    await Promise.all([upstream.request("/secret"), upstream.request("/secret")]);
    expect(warn.mock.calls).toEqual([["Stub is limiting requests. Waiting 1 s before the next one."]]);
  });

  it("fails at once when Retry-After is longer than the cap", async () => {
    const stub = await inTurn({ status: 429, headers: { "retry-after": "3600" }, json: {} });
    await expect(
      client(stub.baseUrl, { maxRetryAfterMs: 50 }).request("/x")
    ).rejects.toMatchObject({ kind: "rate-limited", status: 503 });
    expect(stub.requests).toHaveLength(1);
  });

  it("stops retrying a 429 after three attempts", async () => {
    const stub = await inTurn({ status: 429, json: {} });
    await expect(client(stub.baseUrl).request("/x")).rejects.toMatchObject({
      kind: "rate-limited",
    });
    expect(stub.requests).toHaveLength(3);
  });

  it.each([500, 502, 503, 504])("repeats a GET once after a %i, but not a POST", async (status) => {
    const recovering = await inTurn({ status, json: {} }, { json: 1 });
    await expect(client(recovering.baseUrl).request("/x")).resolves.toBe(1);

    const failing = await inTurn({ status, json: {} });
    const failure = { kind: "status", status: 502, upstreamStatus: status };
    await expect(client(failing.baseUrl).request("/x")).rejects.toMatchObject(failure);
    expect(failing.requests).toHaveLength(2);
    await expect(
      client(failing.baseUrl).request("/x", { method: "POST", body: {} })
    ).rejects.toMatchObject(failure);
    expect(failing.requests).toHaveLength(3);
  });

  it("rejects a reply that is not JSON", async () => {
    const stub = await inTurn({ text: "<html>" });
    await expect(client(stub.baseUrl).request("/x")).rejects.toMatchObject({
      kind: "invalid-response",
      message: "Stub sent a reply that is not valid JSON.",
    });
  });

  it("skips and logs bad items, unless all of them are bad", () => {
    const schema = z.object({ id: z.number() });
    const upstream = client("http://unused.test");
    expect(upstream.parseItems(schema, [{ id: 1 }, { id: "private" }, null], "item")).toEqual([
      { id: 1 },
    ]);
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(vi.mocked(console.warn).mock.calls.join()).not.toContain("private");
    expect(upstream.parseItems(schema, [], "item")).toEqual([]);
    expect(() => upstream.parseItems(schema, [null], "item")).toThrow("unexpected reply");
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds and dates", () => {
    expect(parseRetryAfter("30")).toBe(30_000);
    expect(parseRetryAfter(new Date(Date.now() + 10_000).toUTCString())).toBeGreaterThan(8000);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
  });
});

describe("RateLimiter", () => {
  it("limits how many tasks run at once", async () => {
    const limiter = new RateLimiter({ maxConcurrent: 2 });
    let running = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        limiter.run(async () => {
          most = Math.max(most, ++running);
          await sleep(5);
          running--;
        })
      )
    );
    expect(most).toBe(2);
  });

  it("limits how many tasks start within the window", async () => {
    const limiter = new RateLimiter({ maxConcurrent: 5, maxPerWindow: 2, windowMs: 60 });
    const started = performance.now();
    const starts = await Promise.all(
      Array.from({ length: 4 }, () =>
        limiter.run(() => Promise.resolve(performance.now() - started))
      )
    );
    expect(starts[1]).toBeLessThan(50);
    expect(starts[2]).toBeGreaterThanOrEqual(59);
  });

  it("starts the others first, and leaves them half of the window", async () => {
    const limiter = new RateLimiter({ maxConcurrent: 1, maxPerWindow: 4, windowMs: 200, maxWaitMs: 50 });
    const started = performance.now();
    const starts: [string, number][] = [];
    const run = (name: string, priority?: Priority) =>
      limiter.run(
        async () => {
          starts.push([name, performance.now() - started]);
          await sleep(1);
        },
        { priority }
      );
    const low = [1, 2, 3].map((number) => run(`low ${number}`, new Priority("low")));
    await Promise.all([run("a"), run("b")]);
    expect(starts.map(([name]) => name)).toEqual(["low 1", "a", "b"]);
    // Although it waits for longer than any other may.
    await Promise.all(low);
    expect(starts.map(([name]) => name).slice(3)).toEqual(["low 2", "low 3"]);
    expect(starts[3][1]).toBeGreaterThanOrEqual(199);
  });

  it("has a middle priority, which gets more of the window than the low one", async () => {
    const limiter = new RateLimiter({ maxConcurrent: 1, maxPerWindow: 10, windowMs: 300 });
    const started = performance.now();
    const starts: string[] = [];
    const run = (level: "low" | "middle") =>
      limiter.run(() => Promise.resolve(void starts.push(level)), { priority: new Priority(level) });
    const low = Array.from({ length: 6 }, () => run("low"));
    await Promise.all(Array.from({ length: 6 }, () => run("middle")));
    expect(performance.now() - started).toBeLessThan(250);
    expect(starts.filter((level) => level === "low")).toHaveLength(1);
    await limiter.run(() => Promise.resolve());
    expect(performance.now() - started).toBeLessThan(250);
    await Promise.all(low);
    expect(performance.now() - started).toBeGreaterThanOrEqual(299);
  });

  it("starts a task of low priority in every window, however many others there are", async () => {
    const limiter = new RateLimiter({ maxConcurrent: 1, maxPerWindow: 2, windowMs: 60 });
    let isDone = false;
    const others = [1, 2, 3].map(async () => {
      while (!isDone) await limiter.run(() => sleep(1));
    });
    const started = performance.now();
    await limiter.run(() => Promise.resolve(), { priority: new Priority("low") });
    isDone = true;
    expect(performance.now() - started).toBeLessThan(200);
    await Promise.all(others);
  });

  it("raises the priority of a task that waits already", async () => {
    const limiter = new RateLimiter({ maxConcurrent: 1, maxPerWindow: 4, windowMs: 5_000 });
    await limiter.run(() => Promise.resolve());
    await limiter.run(() => Promise.resolve());
    const priority = new Priority("low");
    const started = performance.now();
    const task = limiter.run(() => Promise.resolve(), { priority });
    priority.raise("normal");
    await task;
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("drops tasks that are aborted or wait too long, and carries on", async () => {
    const limiter = new RateLimiter({ maxConcurrent: 1, maxWaitMs: 30 });
    const busy = limiter.run(() => sleep(60));
    const abort = new AbortController();
    const task = vi.fn(() => Promise.resolve());
    const aborted = limiter.run(task, { signal: abort.signal });
    const late = limiter.run(task);
    abort.abort(new Error("stopped"));
    await expect(aborted).rejects.toThrow("stopped");
    await expect(late).rejects.toThrow("Waited too long");
    await busy;
    expect(task).not.toHaveBeenCalled();
    await expect(limiter.run(() => Promise.resolve("next"))).resolves.toBe("next");
  });
});
