import express from "express";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { auth as authRoutes, errorHandler } from "../controllers";
import { listen } from "../testing/stubServer";
import { Auth, refuseOtherSites, UI_HEADER, UI_NAME } from "./auth";
import { ClientAddresses, type ProxySetting } from "./clientAddress";
import { type Database, openDatabase } from "./db";
import { Sessions } from "./sessions";

const PASSWORD = "correct horse";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const localhost: ProxySetting = { kind: "network", address: "127.0.0.1", prefix: 32 };

let log: string[];
beforeEach(() => {
  log = [];
  for (const method of ["log", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void log.push(args.join(" ")));
  }
});

interface Options {
  db?: Database;
  password?: string;
  proxies?: ProxySetting[];
}

/** An app with a protected route, and a browser that keeps its cookies. */
async function start({ db = openDatabase(":memory:"), password = PASSWORD, proxies }: Options = {}) {
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  const auth = new Auth(password, new Sessions(db, password), new ClientAddresses(proxies));
  const app = express();
  app.use(refuseOtherSites, express.json());
  app.use("/auth", authRoutes(auth));
  app.use("/private", auth.required, (_req, res) => void res.sendStatus(204));
  app.use(errorHandler);
  const baseUrl = await listen(app);

  const jar = new Map<string, string>();
  const send = async (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown
  ) => {
    const response = await fetch(baseUrl + path, {
      method,
      headers: {
        [UI_HEADER]: UI_NAME,
        "content-type": "application/json",
        cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const cookies = response.headers.getSetCookie();
    for (const cookie of cookies) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return { status: response.status, headers: response.headers, cookies, text: await response.text() };
  };
  const signIn = (
    { password: given = PASSWORD, remember = false } = {},
    headers: Record<string, string> = {}
  ) => send("POST", "/auth/session", headers, { password: given, remember });
  const open = async (headers?: Record<string, string>) =>
    (await send("GET", "/private", headers)).status;
  return { db, jar, send, signIn, open };
}

function useClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  return (ms: number) => vi.setSystemTime(Date.now() + ms);
}

describe("signing in", () => {
  it("lets a browser in with a cookie that scripts can't read", async () => {
    const { signIn, open, send } = await start();
    expect(await open()).toBe(401);
    const { status, cookies } = await signIn();
    expect(status).toBe(204);
    expect(cookies).toEqual([
      expect.stringMatching(/^animetarr=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict$/),
    ]);
    expect(await open()).toBe(204);
    expect((await send("GET", "/auth/session")).text).toBe('{"signedIn":true}');
  });

  it.each([
    ["the browser says so", { origin: "https://anime.example" }],
    ["the proxy says so", { "x-forwarded-proto": "https" }],
  ])("uses a Secure cookie if %s", async (_case, headers) => {
    const { signIn, open } = await start();
    const { cookies } = await signIn({ remember: true }, headers);
    expect(cookies).toEqual([
      expect.stringMatching(/^__Host-animetarr=[\w-]{43}; Max-Age=2592000; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Strict$/),
    ]);
    expect(await open()).toBe(204);
  });

  it("stores neither the token nor the password", async () => {
    const { db, jar, signIn } = await start();
    await signIn();
    const stored = JSON.stringify(db.prepare("SELECT * FROM session").all());
    expect(stored).toContain("token_hash");
    expect(stored).not.toContain(jar.get("animetarr"));
    expect(stored).not.toContain(PASSWORD);
  });

  it("replaces an earlier session of the browser", async () => {
    const { db, jar, signIn, open } = await start();
    await signIn();
    const old = `animetarr=${jar.get("animetarr")}`;
    await signIn();
    expect(await open()).toBe(204);
    expect(await open({ cookie: old })).toBe(401);
    expect(db.prepare("SELECT 1 FROM session").all()).toHaveLength(1);
  });

  it("refuses a wrong password, and a request without one", async () => {
    const { signIn, send, open } = await start();
    const wrong = await signIn({ password: "guess" });
    expect(wrong).toMatchObject({ status: 401, cookies: [] });
    expect(wrong.text).toContain("not right");
    expect((await send("POST", "/auth/session", {}, {})).status).toBe(400);
    expect(await open()).toBe(401);
    expect(log.join()).not.toContain("guess");
  });

  it("ends when signing out, also for whoever copied the cookie", async () => {
    const { jar, send, signIn, open } = await start();
    await signIn();
    const copy = `animetarr=${jar.get("animetarr")}`;
    expect((await send("DELETE", "/auth/session")).status).toBe(204);
    expect(jar.size).toBe(0);
    expect(await open({ cookie: copy })).toBe(401);
  });

  it("survives a restart, but not another password", async () => {
    const { db, jar, signIn } = await start();
    await signIn();
    const cookie = `animetarr=${jar.get("animetarr")}`;
    expect(await (await start({ db })).open({ cookie })).toBe(204);
    expect(await (await start({ db, password: "new" })).open({ cookie })).toBe(401);
  });
});

describe("expiry", () => {
  it("ends a session after 12 hours without use", async () => {
    const pass = useClock();
    const { signIn, open } = await start();
    await signIn();
    for (let i = 0; i < 3; i++) {
      pass(11 * 60 * MINUTE);
      expect(await open()).toBe(204);
    }
    pass(12 * 60 * MINUTE);
    expect(await open()).toBe(401);
  });

  it("ends a session that is always used after a week", async () => {
    const pass = useClock();
    const { signIn, open } = await start();
    await signIn();
    for (let i = 0; i < 14; i++) {
      expect(await open()).toBe(204);
      pass(DAY / 2 - MINUTE);
    }
    pass(14 * MINUTE);
    expect(await open()).toBe(401);
  });

  it("keeps a remembered one for 30 days, and renews its cookie", async () => {
    const pass = useClock();
    const { send, signIn, open } = await start();
    await signIn({ remember: true });
    pass(29 * DAY);
    expect((await send("GET", "/private")).cookies).toEqual([
      expect.stringContaining("Max-Age=2592000"),
    ]);
    expect((await send("GET", "/private")).cookies).toEqual([]);
    pass(29 * DAY);
    expect(await open()).toBe(204);
    pass(30 * DAY);
    expect(await open()).toBe(401);
  });
});

describe("requests from other sites", () => {
  it.each(["cross-site", "same-site"])("are refused when they are %s", async (site) => {
    const { signIn, send } = await start();
    await signIn();
    const headers = { "sec-fetch-site": site };
    expect((await send("POST", "/private", headers)).status).toBe(403);
    expect((await signIn({}, headers)).status).toBe(403);
  });

  it("are refused by browsers that don't say so, for lack of the UI's header", async () => {
    const { signIn, send } = await start();
    await signIn();
    const headers = { [UI_HEADER]: "" };
    expect((await send("POST", "/private", headers)).status).toBe(403);
    expect((await send("DELETE", "/auth/session", headers)).status).toBe(403);
    expect((await signIn({}, headers)).status).toBe(403);
    expect((await send("POST", "/private")).status).toBe(204);
  });
});

describe("limits", () => {
  it("make a visitor wait after 10 wrong passwords, even with the right one", async () => {
    const pass = useClock();
    const { signIn } = await start();
    const attempts = Array.from({ length: 15 }, () => signIn({ password: "guess" }));
    const statuses = (await Promise.all(attempts)).map(({ status }) => status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(10);
    const blocked = await signIn();
    expect(blocked.status).toBe(429);
    expect(blocked.text).toContain("Try again in 15 minutes.");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(800);
    pass(15 * MINUTE);
    expect((await signIn()).status).toBe(204);
  });

  it("start again after signing in", async () => {
    const { signIn } = await start();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 9; i++) expect((await signIn({ password: "guess" })).status).toBe(401);
      expect((await signIn()).status).toBe(204);
    }
  });

  it("can't be avoided by making up addresses", async () => {
    const { signIn } = await start();
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      const headers = { "x-forwarded-for": `203.0.113.${i}`, "x-real-ip": `203.0.113.${i}` };
      statuses.push((await signIn({ password: "guess" }, headers)).status);
    }
    expect(statuses.slice(9)).toEqual([401, 429, 429]);
    expect(log.filter((line) => line.includes("TRUSTED_PROXIES"))).toHaveLength(1);
  });

  it("are for each visitor behind a trusted proxy, by the address it adds", async () => {
    const { signIn } = await start({ proxies: [localhost] });
    const via = (made: string, real: string) => ({ "x-forwarded-for": `${made}, ${real}` });
    for (let i = 0; i < 10; i++) {
      await signIn({ password: "guess" }, via(`203.0.113.${i}`, "198.51.100.1"));
    }
    expect((await signIn({}, via("192.0.2.1", "198.51.100.1"))).status).toBe(429);
    expect((await signIn({}, via("192.0.2.1", "198.51.100.2"))).status).toBe(204);
  });

  it("count an IPv6 network as one visitor, and all visitors together", async () => {
    const { signIn } = await start({ proxies: [localhost] });
    const guess = async (address: string) =>
      (await signIn({ password: "guess" }, { "x-forwarded-for": address })).status;
    for (let i = 0; i < 10; i++) expect(await guess(`2001:db8:0:1::${i}`)).toBe(401);
    expect(await guess("2001:db8::ff:a:b:c:d")).toBe(429);
    expect(await guess("2001:db8:0:100::1")).toBe(401);
    for (let i = 0; i < 89; i++) expect(await guess(`2001:db8:${i + 1}::1`)).toBe(401);
    expect(await guess("198.51.100.1")).toBe(429);
  });
});

describe("the password in a header", () => {
  const encode = (value: string, encoding: BufferEncoding = "utf8") =>
    Buffer.from(value, encoding).toString("base64");
  /** A script has neither cookies nor the UI's header. */
  const script = (authorization: string) => ({ [UI_HEADER]: "", cookie: "", authorization });

  it("lets a script in, also to make changes", async () => {
    const { send, open } = await start();
    const headers = script(`Basic ${encode(PASSWORD)}`);
    expect(await open(headers)).toBe(204);
    const changed = await send("POST", "/private", headers);
    expect(changed).toMatchObject({ status: 204, cookies: [] });
  });

  it("may be encoded in both usual ways, unless that loses letters", async () => {
    const accented = await start({ password: "é1" });
    for (const encoding of ["utf8", "latin1"] as const) {
      expect(await accented.open(script(`Basic ${encode("é1", encoding)}`))).toBe(204);
    }
    const { open } = await start({ password: "猫1" });
    expect(await open(script(`Basic ${encode("猫1")}`))).toBe(204);
    expect(await open(script(`Basic ${encode("猫1", "latin1")}`))).toBe(401);
  });

  it.each([
    ["a wrong password", `Basic ${encode("wrong")}`],
    ["an unencoded password", "Basic correct horse"],
    ["a header without credentials", "Basic"],
  ])("is refused for %s", async (_case, header) => {
    const { open } = await start();
    expect(await open(script(header))).toBe(401);
  });

  it("is limited too, without locking out the UI", async () => {
    const { open, signIn } = await start();
    for (let i = 0; i < 10; i++) await open(script("Basic d3Jvbmc="));
    expect(await open(script(`Basic ${encode(PASSWORD)}`))).toBe(429);
    expect((await signIn()).status).toBe(204);
  });

  it("is ignored in the UI's requests, where it belongs to a proxy", async () => {
    const { signIn, open } = await start();
    const authorization = "Basic dXNlcjpwcm94eQ==";
    for (let i = 0; i < 12; i++) expect(await open({ authorization })).toBe(401);
    await signIn({}, { authorization });
    expect(await open({ authorization })).toBe(204);
  });
});
