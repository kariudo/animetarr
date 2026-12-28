import { TestBed } from "@angular/core/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { openApp, settle } from "../../testing/app";
import { browserError, stubPasskeys } from "../../testing/passkeys";
import { IS_FRAMED } from "../core/framed";

const SESSION = "/auth/session";

async function openLogin(url = "/dashboard/2026/fall") {
  const app = await openApp(url, false);
  const submit = async (password: string) => {
    const field = app.query("input[name=password]");
    if (!(field instanceof HTMLInputElement)) throw new Error("There is no field.");
    field.value = password;
    field.dispatchEvent(new Event("input"));
    await settle();
    await app.click("Sign in");
  };
  return { ...app, submit };
}

describe("signing in", () => {
  it("starts in the password field", async () => {
    const app = await openLogin();
    expect(document.activeElement).toBe(app.query("input[name=password]"));
  });

  it("returns to the page that was asked for", async () => {
    const app = await openLogin();
    await app.submit("secret");
    const request = await app.requestOf({ url: SESSION, method: "POST" });
    expect(request.request.body).toEqual({ password: "secret", remember: false });
    request.flush(null, { status: 204, statusText: "" });
    await settle();
    (await app.requestOf({ url: SESSION, method: "GET" })).flush({ signedIn: true });
    await settle();
    await app.requestOf("/seasons/2026/fall");
  });

  it.each([
    [401, "That password is not right."],
    [429, "Too many failed attempts. Try again in 15 minutes."],
  ])("shows the reason for %i", async (status, message) => {
    const app = await openLogin();
    await app.submit("guess");
    (await app.requestOf({ url: SESSION, method: "POST" })).flush({ message }, { status, statusText: "" });
    await settle();
    expect(app.query("[role=alert]")?.textContent).toBe(message);
    expect(app.find("Sign in")?.getAttribute("aria-disabled")).not.toBe("true");
    expect(app.text()).not.toContain("Your session has ended.");
  });

  it("says when the server can't be reached", async () => {
    const app = await openLogin();
    await app.submit("secret");
    (await app.requestOf({ url: SESSION, method: "POST" })).error(new ProgressEvent("error"));
    await settle();
    expect(app.query("[role=alert]")?.textContent).toContain("can't be reached");
  });

  it("says when the browser refuses the cookie", async () => {
    const app = await openLogin();
    await app.submit("secret");
    (await app.requestOf({ url: SESSION, method: "POST" })).flush(null);
    await settle();
    (await app.requestOf({ url: SESSION, method: "GET" })).flush({ signedIn: false });
    await settle();
    expect(app.query("[role=alert]")?.textContent).toContain("cookie");
  });

  it("offers a tab when the browser refuses the cookie in a frame", async () => {
    TestBed.overrideProvider(IS_FRAMED, { useValue: true });
    const app = await openLogin();
    expect(app.find("Open Animetarr in its own tab")).toBeUndefined();
    await app.submit("secret");
    (await app.requestOf({ url: SESSION, method: "POST" })).flush(null);
    await settle();
    (await app.requestOf({ url: SESSION, method: "GET" })).flush({ signedIn: false });
    await settle();
    expect(app.query("[role=alert]")?.textContent).toContain("inside a page of another site");
    const link = app.find("Open Animetarr in its own tab");
    expect(link?.getAttribute("href")).toBe("/dashboard/2026/fall");
    expect(link?.getAttribute("target")).toBe("_blank");
  });

  it("needs a password", async () => {
    const app = await openLogin();
    await app.submit("");
    app.http.expectNone(SESSION);
    expect(app.query("[role=alert]")?.textContent).toBe("Enter the password.");
  });
});

describe("signing in with a passkey", () => {
  const PASSKEY = "/auth/passkey";
  const LABEL = "Sign in with a passkey";

  async function openWithPasskeys(origin: string | null = location.origin) {
    const app = await openLogin();
    app.http.expectOne(PASSKEY).flush({ origin });
    await settle();
    return app;
  }

  it("starts the same session as the password", async () => {
    stubPasskeys();
    const app = await openWithPasskeys();
    app.query("mat-checkbox input")?.click();
    await app.click(LABEL);
    app.http.expectOne(`${PASSKEY}/options`).flush({ challenge: "AQID", rpId: "localhost" });
    await settle();
    const request = app.http.expectOne({ url: PASSKEY, method: "POST" });
    expect(request.request.body).toMatchObject({ remember: true, response: { id: "AQID" } });
    request.flush(null);
    await settle();
    app.http.expectOne({ url: SESSION, method: "GET" }).flush({ signedIn: true });
    await settle();
    app.http.expectOne("/seasons/2026/fall");
  });

  it("is offered later if the server could not say so at first", async () => {
    stubPasskeys();
    const app = await openApp("/login", false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      app.http.expectOne(PASSKEY).error(new ProgressEvent("error"));
      await vi.advanceTimersByTimeAsync(2_000);
      app.http.expectOne(PASSKEY).flush({ origin: location.origin });
    } finally {
      vi.useRealTimers();
    }
    await app.shows(LABEL);
  });

  it("is not offered by a browser without passkeys", async () => {
    const app = await openWithPasskeys();
    expect(app.find(LABEL)).toBeUndefined();
  });

  it.each([null, "https://anime.example.com"])("is not offered for the address %s", async (origin) => {
    stubPasskeys();
    const app = await openWithPasskeys(origin);
    expect(app.find(LABEL)).toBeUndefined();
    expect(app.find("Sign in")).toBeDefined();
  });

  it("says why it failed, and leaves the password", async () => {
    const { get } = stubPasskeys();
    get.mockRejectedValueOnce(browserError("NotAllowedError"));
    const app = await openWithPasskeys();
    await app.click(LABEL);
    app.http.expectOne(`${PASSKEY}/options`).flush({ challenge: "AQID" });
    await settle();
    expect(app.query("[role=alert]")?.textContent).toContain("you cancelled");
    await app.click(LABEL);
    app.http.expectOne(`${PASSKEY}/options`).flush({ challenge: "AQID" });
    await settle();
    const message = "Animetarr doesn't know this passkey.";
    app.http.expectOne(PASSKEY).flush({ message }, { status: 401, statusText: "" });
    await settle();
    expect(app.query("[role=alert]")?.textContent).toBe(message);
    await app.submit("secret");
    app.http.expectOne({ url: SESSION, method: "POST" });
  });

  it("opens a tab in a frame that may not use them, and goes on once signed in there", async () => {
    stubPasskeys();
    TestBed.overrideProvider(IS_FRAMED, { useValue: true });
    const app = await openWithPasskeys();
    expect(app.find(LABEL)).toBeUndefined();
    const link = app.find("Sign in with a passkey in a new tab");
    expect(link?.getAttribute("href")).toBe("/dashboard/2026/fall");
    document.dispatchEvent(new Event("visibilitychange"));
    app.http.expectOne(SESSION).flush({ signedIn: false });
    await settle();
    expect(app.query("input[name=password]")).not.toBeNull();
    window.dispatchEvent(new Event("focus"));
    app.http.expectOne(SESSION).flush({ signedIn: true });
    await settle();
    app.http.expectOne("/seasons/2026/fall");
  });

  it("works in a frame that may use them", async () => {
    stubPasskeys();
    TestBed.overrideProvider(IS_FRAMED, { useValue: true });
    const featurePolicy = { allowsFeature: (name: string) => name === "publickey-credentials-get" };
    Object.defineProperty(document, "featurePolicy", { configurable: true, value: featurePolicy });
    onTestFinished(() => void Reflect.deleteProperty(document, "featurePolicy"));
    const app = await openWithPasskeys();
    expect(app.find(LABEL)).toBeDefined();
  });
});
