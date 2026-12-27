import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
import { doubtful, season, show } from "../../testing/shows";

const TITLE = "Enjoying Animetarr?";
const FALL = "/seasons/2026/fall";

async function openSeason() {
  const app = await openApp("/dashboard/2026/fall");
  (await app.requestOf(FALL)).flush(season([show(1, "Frieren"), show(2, "Other", doubtful(2))]));
  await settle();
  return app;
}

/** The page once the server has said that it is time to ask. */
async function openWhenDue() {
  const app = await openSeason();
  const visit = await app.requestOf("/support/visits");
  expect(visit.request.body).toEqual({ day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as unknown });
  visit.flush({ show: true });
  await settle();
  return app;
}

async function openPrompt() {
  const app = await openWhenDue();
  (await app.requestOf("/support/prompt")).flush({ show: true });
  await settle();
  expect(app.text()).toContain(TITLE);
  return app;
}

describe("the support prompt", () => {
  it("does not appear before it is due", async () => {
    const app = await openSeason();
    (await app.requestOf("/support/visits")).flush({ show: false });
    await settle();
    app.http.expectNone("/support/prompt");
    expect(app.text()).not.toContain(TITLE);
  });

  it("does not appear if another browser was first", async () => {
    const app = await openWhenDue();
    (await app.requestOf("/support/prompt")).flush({ show: false });
    await settle();
    expect(app.text()).not.toContain(TITLE);
  });

  it.each(["No thanks", "Close and don't ask again", "Support"])("is over after “%s”", async (name) => {
    const app = await openPrompt();
    app.find(name)?.addEventListener("click", (event) => event.preventDefault());
    await app.click(name);
    expect(app.text()).not.toContain(TITLE);
    await app.click("Previous season: Summer 2026");
    (await app.requestOf("/seasons/2026/summer")).flush(season([show(1, "Frieren")]));
    await settle();
    app.http.expectNone("/support/visits");
    expect(app.text()).not.toContain(TITLE);
  });

  it("does not take the focus", async () => {
    const app = await openPrompt();
    expect(app.query("aside")?.contains(document.activeElement)).toBe(false);
  });

  it("waits until a dialog is closed", async () => {
    const app = await openSeason();
    await app.click("Add Other");
    (await app.requestOf("/support/visits")).flush({ show: true });
    await settle();
    app.http.expectNone("/support/prompt");
    await app.click("Cancel");
    (await app.requestOf("/support/prompt")).flush({ show: true });
    await settle();
    expect(app.text()).toContain(TITLE);
  });

  it("gives way to adding and to errors", async () => {
    const app = await openPrompt();
    await app.click("Add Frieren");
    expect(app.text()).not.toContain(TITLE);
    (await app.requestOf("/series")).flush({ message: "No." }, { status: 422, statusText: "" });
    await settle();
    expect(app.text()).not.toContain(TITLE);
    await app.click("Dismiss");
    expect(app.text()).toContain(TITLE);
  });

  it("ends with the session if it is ignored", async () => {
    const app = await openPrompt();
    expect(sessionStorage.getItem("support-prompt")).toBe("open");
    await app.click("Main menu");
    await app.click("Sign out");
    (await app.requestOf({ url: "/auth/session", method: "DELETE" })).flush(null);
    await settle();
    expect(sessionStorage.getItem("support-prompt")).toBeNull();
    expect(localStorage.getItem("support-prompt")).toBe("done");
  });

  it("stays for the session when the page is loaded again", async () => {
    sessionStorage.setItem("support-prompt", "open");
    const app = await openSeason();
    app.http.expectNone("/support/visits");
    expect(app.text()).toContain(TITLE);
  });
});
