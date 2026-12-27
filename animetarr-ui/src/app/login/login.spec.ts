import { TestBed } from "@angular/core/testing";
import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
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
