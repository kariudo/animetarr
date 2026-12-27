import express from "express";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import { auth as authRoutes, errorHandler, passkeys as passkeyRoutes } from "../controllers";
import { openBrowser } from "../testing/browser";
import { creationOptions, FakeAuthenticator, type Flaws, requestOptions } from "../testing/fakeAuthenticator";
import { listen } from "../testing/stubServer";
import { Auth, refuseOtherSites, UI_HEADER } from "./auth";
import { ClientAddresses } from "./clientAddress";
import { type Database, openDatabase } from "./db";
import { type PasskeyOptions, Passkeys } from "./passkeys";
import { Sessions } from "./sessions";

const PASSWORD = "correct horse";
const ORIGIN = "https://anime.example.com";
const DASHBOARD = "https://ha.example.com";
const MINUTE = 60_000;

let log: string[];
beforeEach(() => {
  log = [];
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void log.push(args.join(" ")));
  }
});

const settingsSchema = z.looseObject({ passkeys: z.array(z.looseObject({ name: z.string() })) });

interface Options extends PasskeyOptions {
  db?: Database;
  password?: string;
}

async function start({ db = openDatabase(":memory:"), password = PASSWORD, ...options }: Options = {}) {
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  const auth = new Auth(
    password,
    new Sessions(db, password),
    new ClientAddresses(),
    new Passkeys(db, password, { publicUrl: ORIGIN, ...options })
  );
  const app = express();
  app.use(refuseOtherSites, express.json());
  app.use("/auth", authRoutes(auth));
  app.use("/passkeys", auth.sessionRequired, passkeyRoutes(auth));
  app.use("/private", auth.required, (_req, res) => void res.sendStatus(204));
  app.use(errorHandler);
  const baseUrl = await listen(app);

  /** Another browser at the same server. */
  const open = () => {
    const { jar, send } = openBrowser(baseUrl);
    const post = (path: string, body: unknown = {}) => send("POST", path, { origin: ORIGIN }, body);
    const signIn = (given = password) => post("/auth/session", { password: given });
    const isSignedIn = async () => (await send("GET", "/private")).status === 204;
    const settings = async () => settingsSchema.parse(JSON.parse((await send("GET", "/passkeys")).text));
    const addOptions = async () => {
      const { status, text } = await post("/passkeys/options", { password });
      expect(status).toBe(200);
      return creationOptions.parse(JSON.parse(text));
    };
    const add = async (device: FakeAuthenticator, name = "Phone", flaws?: Flaws) =>
      post("/passkeys", { name, response: device.create(await addOptions(), flaws) });
    const signInOptions = async () =>
      requestOptions.parse(JSON.parse((await post("/auth/passkey/options")).text));
    const usePasskey = async (device: FakeAuthenticator, flaws?: Flaws, remember = false) =>
      post("/auth/passkey", { response: device.get(await signInOptions(), flaws), remember });
    return { jar, send, post, signIn, isSignedIn, settings, addOptions, add, signInOptions, usePasskey };
  };
  return { db, open };
}

/** A server with one passkey, and a browser that added it and is signed out. */
async function startWithPasskey(options: Options = {}, isSynced = false) {
  const server = await start(options);
  const device = new FakeAuthenticator(ORIGIN, isSynced);
  const browser = server.open();
  await browser.signIn();
  expect((await browser.add(device)).status).toBe(201);
  await browser.send("DELETE", "/auth/session");
  return { ...server, ...browser, device };
}

function useClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  return (ms: number) => vi.setSystemTime(Date.now() + ms);
}

describe("signing in with a passkey", () => {
  it("starts the same session as the password", async () => {
    const { usePasskey, isSignedIn, device, settings } = await startWithPasskey();
    expect(await isSignedIn()).toBe(false);
    const { status, cookies } = await usePasskey(device, {}, true);
    expect(status).toBe(204);
    expect(cookies).toContainEqual(
      expect.stringMatching(/^__Host-animetarr=[\w-]{43}; Max-Age=2592000; .*HttpOnly; Secure; SameSite=Strict$/)
    );
    expect(await isSignedIn()).toBe(true);
    expect((await settings()).passkeys).toMatchObject([
      { name: "Phone", host: "anime.example.com", problem: null, isCurrent: true, lastUsedAt: expect.any(String) as unknown },
    ]);
  });

  it("asks for a verified user and any passkey, without listing them", async () => {
    const { signInOptions } = await startWithPasskey();
    expect(await signInOptions()).toMatchObject({
      rpId: "anime.example.com",
      userVerification: "required",
      allowCredentials: [],
    });
  });

  it("is offered once there is a passkey that works", async () => {
    const { db, open } = await start();
    const { send, signIn, add } = open();
    const offered = async () => (await send("GET", "/auth/passkey")).text;
    expect(await offered()).toBe('{"origin":null}');
    await signIn();
    await add(new FakeAuthenticator(ORIGIN));
    expect(await offered()).toBe(`{"origin":"${ORIGIN}"}`);
    const moved = (await start({ db, publicUrl: "https://new.example.com" })).open();
    expect((await moved.send("GET", "/auth/passkey")).text).toBe('{"origin":null}');
  });

  it.each<[string, Flaws]>([
    ["another origin", { origin: "https://evil.example.com" }],
    ["the right host over HTTP", { origin: "http://anime.example.com" }],
    ["another RP ID", { rpId: "example.com" }],
    ["a user who was not verified", { isVerified: false }],
    ["a frame in a page that isn't allowed", { topOrigin: "https://evil.example.com" }],
  ])("refuses %s", async (_case, flaws) => {
    const { usePasskey, isSignedIn, device } = await startWithPasskey({ frameAncestors: [DASHBOARD] });
    const { status, text } = await usePasskey(device, flaws);
    expect(status).toBe(401);
    expect(text).toContain("not accepted");
    expect(await isSignedIn()).toBe(false);
    expect(log.join()).not.toContain("evil");
    expect(log.join()).toContain("Sign-in with a passkey failed, from 127.0.0.1: its answer is not valid");
    expect((await usePasskey(device)).status).toBe(204);
  });

  it("works in a frame of a dashboard in FRAME_ANCESTORS", async () => {
    const { usePasskey, device } = await startWithPasskey({ frameAncestors: [DASHBOARD] });
    expect((await usePasskey(device, { topOrigin: DASHBOARD })).status).toBe(204);
  });

  it("refuses the signature of another key", async () => {
    const { signInOptions, post, device } = await startWithPasskey();
    const other = new FakeAuthenticator(ORIGIN);
    const options = await signInOptions();
    const forged = { ...other.get(options), id: device.id, rawId: device.id };
    expect((await post("/auth/passkey", { response: forged })).status).toBe(401);
  });

  it.each([true, false])("refuses one whose kind has changed since it was added (synced: %s)", async (isSynced) => {
    const { usePasskey, device } = await startWithPasskey({}, isSynced);
    const { status, text } = await usePasskey(device, { isSynced: !isSynced });
    expect(status).toBe(401);
    expect(text).toContain("has changed since it was added");
    expect((await usePasskey(device)).status).toBe(204);
  });

  it("refuses an answer that isn't one", async () => {
    const { post } = await startWithPasskey();
    expect((await post("/auth/passkey", { response: { id: "a" } })).status).toBe(400);
  });
});

describe("challenges", () => {
  it("work once, even if the whole request is sent again", async () => {
    const { jar, send, signInOptions, device } = await startWithPasskey({}, true);
    const response = device.get(await signInOptions());
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const replay = () => send("POST", "/auth/passkey", { origin: ORIGIN, cookie }, { response });
    // At the same time, and later.
    const statuses = (await Promise.all([replay(), replay(), replay()])).map(({ status }) => status);
    expect(statuses.sort()).toEqual([204, 400, 400]);
    expect(await replay()).toMatchObject({ status: 400, text: expect.stringContaining("challenge-expired") as unknown });
  });

  it("expire after five minutes", async () => {
    const pass = useClock();
    const { signInOptions, post, device } = await startWithPasskey();
    const early = device.get(await signInOptions());
    pass(5 * MINUTE - 1000);
    expect((await post("/auth/passkey", { response: early })).status).toBe(204);
    const late = device.get(await signInOptions());
    pass(5 * MINUTE);
    expect((await post("/auth/passkey", { response: late })).status).toBe(400);
  });

  it("belong to the browser that asked", async () => {
    const { open, signInOptions, device } = await startWithPasskey();
    const response = device.get(await signInOptions());
    const other = open();
    expect((await other.post("/auth/passkey", { response })).status).toBe(400);
    await other.signInOptions();
    expect((await other.post("/auth/passkey", { response })).status).toBe(401);
  });

  it("can't be extended or made up", async () => {
    const { jar, signInOptions, post, device } = await startWithPasskey();
    const response = device.get(await signInOptions());
    const name = "__Host-animetarr-challenge";
    const [challenge, expiresAt, signature] = (jar.get(name) ?? "").split(".");
    jar.set(name, `${challenge}.${Number(expiresAt) + 1}.${signature}`);
    expect((await post("/auth/passkey", { response })).status).toBe(400);
  });

  it("are only for what they were asked for", async () => {
    const { signIn, signInOptions, addOptions, post, device } = await startWithPasskey();
    await signIn();
    const options = await addOptions();
    const { challenge } = await signInOptions();
    const response = new FakeAuthenticator(ORIGIN).create({ ...options, challenge });
    expect((await post("/passkeys", { name: "New", response })).status).toBe(400);
    const { challenge: forAdding } = await addOptions();
    const answer = device.get({ challenge: forAdding, rpId: "anime.example.com" });
    expect((await post("/auth/passkey", { response: answer })).status).toBe(400);
  });

  it("for adding end with the session in which the password was confirmed", async () => {
    const { signIn, addOptions, post } = await startWithPasskey();
    await signIn();
    const response = new FakeAuthenticator(ORIGIN).create(await addOptions());
    await signIn();
    expect((await post("/passkeys", { name: "New", response })).status).toBe(400);
  });
});

describe("signature counters", () => {
  it("must rise for a passkey that stays on one device", async () => {
    const { usePasskey, device } = await startWithPasskey();
    expect((await usePasskey(device, { counter: 9 })).status).toBe(204);
    const copy = await usePasskey(device, { counter: 9 });
    expect(copy).toMatchObject({ status: 401, text: expect.stringContaining("copied") as unknown });
    expect(log.join()).toContain("its counter went back");
    expect((await usePasskey(device, { counter: 0 })).status).toBe(401);
    expect((await usePasskey(device, { counter: 10 })).status).toBe(204);
  });

  it("don't matter for a synced one", async () => {
    const { usePasskey, device } = await startWithPasskey({}, true);
    for (const counter of [0, 0, 7, 3]) {
      expect((await usePasskey(device, { counter })).status).toBe(204);
    }
  });
});

describe("limits", () => {
  it("make strangers wait, but not whoever has a passkey at the same address", async () => {
    const { open, usePasskey, device } = await startWithPasskey();
    const stranger = open();
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await stranger.usePasskey(new FakeAuthenticator(ORIGIN))).status);
      await stranger.signIn("guess");
    }
    expect(statuses).toEqual([...Array.from({ length: 10 }, () => 401), 429, 429]);
    expect((await open().signIn()).status).toBe(429);
    expect((await usePasskey(device)).status).toBe(204);
  });

  it("apply to confirming the password, apart from signing in", async () => {
    const { open, signIn, post } = await startWithPasskey();
    await signIn();
    for (let i = 0; i < 10; i++) await open().signIn("guess");
    for (let i = 0; i < 10; i++) {
      expect((await post("/passkeys/options", { password: "guess" })).status).toBe(403);
    }
    expect((await post("/passkeys/options", { password: PASSWORD })).status).toBe(429);
    expect(log.join()).not.toContain("guess");
  });
});

describe("managing passkeys", () => {
  it("needs a session, for which the password of a script is not enough", async () => {
    const { send, device } = await startWithPasskey();
    const headers = {
      [UI_HEADER]: "",
      authorization: `Basic ${Buffer.from(PASSWORD).toString("base64")}`,
    };
    for (const [method, path] of [
      ["GET", "/passkeys"],
      ["POST", "/passkeys/options"],
      ["POST", "/passkeys"],
      ["PATCH", `/passkeys/${device.id}`],
      ["DELETE", `/passkeys/${device.id}`],
    ]) {
      expect((await send(method, path)).status).toBe(401);
      expect((await send(method, path, headers)).status).toBe(401);
    }
  });

  it("is refused for other sites", async () => {
    const { signIn, send, post, device } = await startWithPasskey();
    await signIn();
    const forged: Record<string, string>[] = [{ [UI_HEADER]: "" }, { "sec-fetch-site": "same-site" }];
    for (const headers of forged) {
      expect((await send("DELETE", `/passkeys/${device.id}`, headers)).status).toBe(403);
      expect((await send("PATCH", `/passkeys/${device.id}`, headers, { name: "x" })).status).toBe(403);
      expect((await send("POST", "/passkeys/options", headers, { password: PASSWORD })).status).toBe(403);
      expect((await send("POST", "/auth/passkey/options", headers)).status).toBe(403);
      expect((await send("POST", "/auth/passkey", headers, {})).status).toBe(403);
    }
    expect((await post("/passkeys/options", { password: PASSWORD })).status).toBe(200);
  });

  it("asks for a passkey that needs no user name, and not twice on one device", async () => {
    const { signIn, addOptions, add, device } = await startWithPasskey();
    await signIn();
    const options = await addOptions();
    expect(options).toMatchObject({
      rp: { id: "anime.example.com" },
      attestation: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      excludeCredentials: [{ id: device.id, transports: ["internal"] }],
    });
    expect((await add(device)).status).toBe(409);
  });

  it.each<[string, Flaws]>([
    ["another origin", { origin: "https://evil.example.com" }],
    ["another RP ID", { rpId: "evil.example.com" }],
    ["a user who was not verified", { isVerified: false }],
    ["a frame in a page that isn't allowed", { topOrigin: "https://evil.example.com" }],
  ])("does not add one from %s", async (_case, flaws) => {
    const { open } = await start();
    const { signIn, add, settings } = open();
    await signIn();
    expect((await add(new FakeAuthenticator(ORIGIN), "Phone", flaws)).status).toBe(400);
    expect((await settings()).passkeys).toEqual([]);
    expect(log.join()).not.toContain("evil");
  });

  it("adds and renames several", async () => {
    const { signIn, add, send, settings, usePasskey, device } = await startWithPasskey();
    await signIn();
    const second = new FakeAuthenticator(ORIGIN);
    await add(second, "  Laptop 💻 ");
    expect((await send("PATCH", `/passkeys/${device.id}`, {}, { name: "Old phone" })).status).toBe(204);
    expect((await settings()).passkeys.map(({ name }) => name)).toEqual(["Old phone", "Laptop 💻"]);
    for (const used of [device, second]) expect((await usePasskey(used)).status).toBe(204);
    expect((await send("PATCH", "/passkeys/none", {}, { name: "x" })).status).toBe(404);
  });

  it.each(["", "  ", "x".repeat(61), "a\nb", 5])("refuses the name %j", async (name) => {
    const { signIn, send, device } = await startWithPasskey();
    await signIn();
    expect((await send("PATCH", `/passkeys/${device.id}`, {}, { name })).status).toBe(400);
  });

  it("ends the sessions of a passkey that is removed, but no others", async () => {
    const { open, usePasskey, isSignedIn, send, device } = await startWithPasskey();
    await usePasskey(device);
    const other = open();
    await other.signIn();
    expect((await other.send("DELETE", `/passkeys/${device.id}`)).status).toBe(204);
    expect(await isSignedIn()).toBe(false);
    expect(await other.isSignedIn()).toBe(true);
    expect(await usePasskey(device)).toMatchObject({
      status: 401,
      text: expect.stringContaining("may have been removed") as unknown,
    });
    expect((await other.send("DELETE", `/passkeys/${device.id}`)).status).toBe(404);
    expect((await send("GET", "/auth/passkey")).text).toBe('{"origin":null}');
  });
});

describe("changing the settings", () => {
  it("of the password shuts out passkeys and sessions, until it is changed back", async () => {
    const { db, usePasskey, device, jar } = await startWithPasskey();
    await usePasskey(device);
    const restarted = (await start({ db })).open();
    for (const [name, value] of jar) restarted.jar.set(name, value);
    expect(await restarted.isSignedIn()).toBe(true);

    const changed = (await start({ db, password: "new" })).open();
    for (const [name, value] of jar) changed.jar.set(name, value);
    expect(await changed.isSignedIn()).toBe(false);
    expect(await changed.usePasskey(device)).toMatchObject({
      status: 401,
      text: expect.stringContaining("password-changed") as unknown,
    });
    expect(await changed.isSignedIn()).toBe(false);
    await changed.signIn();
    expect((await changed.settings()).passkeys).toMatchObject([{ problem: "password-changed" }]);
    expect((await changed.addOptions()).excludeCredentials).toEqual([]);

    const back = (await start({ db })).open();
    expect((await back.send("GET", "/auth/passkey")).text).toBe(`{"origin":"${ORIGIN}"}`);
    expect((await back.usePasskey(device)).status).toBe(204);
    expect((await back.settings()).passkeys).toMatchObject([{ problem: null }]);
  });

  it("can't be got around with a made up user handle", async () => {
    const { db, device } = await startWithPasskey();
    const changed = (await start({ db, password: "new" })).open();
    expect((await changed.usePasskey(device, { userHandle: "AAAA" })).status).toBe(401);
  });

  it("stores neither the password nor the user handle", async () => {
    const { db, open } = await start();
    const { signIn, addOptions, post } = open();
    await signIn();
    const options = await addOptions();
    await post("/passkeys", { name: "a", response: new FakeAuthenticator(ORIGIN).create(options) });
    const stored = JSON.stringify(db.prepare("SELECT * FROM passkey").all());
    expect(stored).toContain("user_hash");
    expect(stored).not.toContain(options.user.id);
    expect(stored).not.toContain(options.challenge);
    expect(stored).not.toContain(PASSWORD);
  });

  it.each([
    [undefined, "not-set"],
    ["http://anime.example.com", "not-https"],
    ["http://192.168.1.5:3000", "ip-address"],
    ["https://192.168.1.5", "ip-address"],
    ["http://localhost:3000", null],
    ["https://anime.example.com:8443", null],
  ])("of PUBLIC_URL to %s is explained, and the password still works", async (publicUrl, problem) => {
    const { open } = await start({ publicUrl, dataLifetime: "container" });
    const { signIn, settings, post } = open();
    expect((await signIn()).status).toBe(204);
    expect(await settings()).toEqual({
      origin: publicUrl ?? null,
      problem,
      dataLifetime: "container",
      passkeys: [],
    });
    const status = problem === null ? 200 : 409;
    expect((await post("/passkeys/options", { password: PASSWORD })).status).toBe(status);
    expect((await post("/auth/passkey/options")).status).toBe(status);
  });

  it("of the host name says which passkeys no longer work", async () => {
    const { db } = await startWithPasskey();
    const { signIn, settings } = (await start({ db, publicUrl: "https://new.example.com" })).open();
    await signIn();
    expect((await settings()).passkeys).toMatchObject([
      { host: "anime.example.com", problem: "other-host" },
    ]);
  });
});
