import { describe, expect, it, vi } from "vitest";

import { openApp, settle } from "../../testing/app";
import { doubtful, matched, matchedMovie, movie, music, season, show, unmatched } from "../../testing/shows";

const FALL = "/seasons/2026/fall";

/** The page of a season with these shows. */
async function openSeason(shows: ReturnType<typeof show>[]) {
  const app = await openApp("/dashboard/2026/fall");
  (await app.requestOf(FALL)).flush(season(shows));
  await settle();
  return app;
}

describe("loading a season", () => {
  it("shows the season of the address, and asks as the UI", async () => {
    const app = await openApp("/dashboard/2026/fall");
    expect(app.query("mat-progress-bar")).not.toBeNull();
    const request = await app.requestOf(FALL);
    expect(request.request.headers.get("X-Requested-With")).toBe("animetarr");
    request.flush(season([show(1, "Frieren"), show(2, "Other", unmatched)]));
    await settle();
    expect(app.query("mat-progress-bar")).toBeNull();
    expect(app.text()).toContain("Fall 2026 2 shows 1 matched, 1 not found");
    expect(document.title).toBe("Fall 2026 · Animetarr");
  });

  it("cancels the last season when another one is chosen", async () => {
    const app = await openApp("/dashboard/2026/fall");
    const fall = await app.requestOf(FALL);
    await app.click("Previous season: Summer 2026");
    const summer = await app.requestOf("/seasons/2026/summer");
    await app.click("Previous season: Spring 2026");
    expect([fall.cancelled, summer.cancelled]).toEqual([true, true]);

    (await app.requestOf("/seasons/2026/spring")).flush(season([show(1, "Spring Show")]));
    await settle();
    expect(app.text()).toContain("Spring Show");
    expect(app.query("h1")?.textContent).toBe("Spring 2026");
  });

  it("removes the old shows while the next season is loading", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    await app.click("Next season: Winter 2027");
    expect(app.text()).not.toContain("Frieren");
    expect(app.query("mat-progress-bar")).not.toBeNull();
  });

  it("says why it failed, and tries again", async () => {
    const app = await openApp("/dashboard/2026/fall");
    (await app.requestOf(FALL)).flush({ message: "AniList did not answer." }, { status: 504, statusText: "" });
    await settle();
    expect(app.query("mat-progress-bar")).toBeNull();
    expect(app.query("[role=alert]")?.textContent).toContain("AniList did not answer.");

    await app.click("Try again");
    expect(app.query("mat-progress-bar")).not.toBeNull();
    (await app.requestOf(FALL)).flush(season([show(1, "Frieren")]));
    await settle();
    expect(app.text()).toContain("Frieren");
  });

  it("does not take a season without shows for an error", async () => {
    const app = await openSeason([]);
    expect(app.text()).toContain("No shows yet");
  });

  it("says when it is not known what is in the library", async () => {
    const app = await openApp("/dashboard/2026/fall");
    const library = { status: "error", message: "Sonarr could not be reached." } as const;
    (await app.requestOf(FALL)).flush(season([show(1, "A", matched(1), null)], { library }));
    await settle();
    expect(app.query("[role=alert]")?.textContent).toContain("Sonarr could not be reached.");
  });

  it("hides music videos until they are asked for", async () => {
    const app = await openSeason([show(1, "Frieren"), music(2, "A Song"), movie(3, "A Movie")]);
    expect(app.text()).toContain("2 shows 1 matched, 1 movie");
    expect(app.text()).not.toContain("A Song");
    await app.click("Show 1 music video");
    expect(app.text()).toContain("A Song");
    expect(app.text()).toContain("Music videos can't be added");
    await app.click("Hide 1 music video");
    expect(app.text()).not.toContain("A Song");
  });

  it("shows the season without the music videos if those fail", async () => {
    const app = await openApp("/dashboard/2026/fall");
    const error = { status: "error", message: "AniList is limiting requests." } as const;
    (await app.requestOf(FALL)).flush(season([show(1, "Frieren")], { music: error }));
    await settle();
    expect(app.text()).toContain("The music videos of this season are missing. AniList is limiting requests.");
    expect(app.text()).toContain("Frieren");
    expect(app.query("[role=alert]")).toBeNull();
  });

  it("explains a long wait", async () => {
    const timers = vi.spyOn(window, "setTimeout");
    const app = await openApp("/dashboard/2026/fall");
    expect(app.text()).not.toContain("Still waiting.");
    const slow = timers.mock.calls.find(([, delay]) => delay === 8000)?.[0];
    if (typeof slow !== "function") throw new Error("There is no timer.");
    Reflect.apply(slow, undefined, []);
    await settle();
    expect(app.text()).toContain("Still waiting.");
    (await app.requestOf(FALL)).flush(season([show(1, "Frieren")]));
    await settle();
    expect(app.text()).not.toContain("Still waiting.");
  });

  it("goes to the current season if the address is wrong", async () => {
    const app = await openApp("/dashboard/2026/autumn");
    expect(app.http.match((request) => request.url.startsWith("/seasons/"))).toHaveLength(1);
  });

  it("goes to the sign-in page when the session has ended", async () => {
    const app = await openApp("/dashboard/2026/fall");
    (await app.requestOf(FALL)).flush({ message: "Sign in first." }, { status: 401, statusText: "" });
    await settle();
    expect(app.text()).toContain("Your session has ended.");
    expect(document.activeElement).toBe(app.query("input[name=password]"));
  });
});

describe("adding a show", () => {
  it("adds a certain match at once", async () => {
    const app = await openSeason([show(1, "Frieren", matched(9)), show(2, "Its other part", matched(9))]);
    await app.click("Add Frieren");
    expect(app.find("Adding Frieren")?.getAttribute("aria-disabled")).toBe("true");
    const request = await app.requestOf("/series");
    expect(request.request.body).toEqual({ tvdbId: 9 });
    request.flush({ tvdbId: 9 });
    await settle();
    expect(document.querySelectorAll(".in-library")).toHaveLength(2);
    expect(app.text()).toContain("Added “Frieren” to Sonarr.");
  });

  it("asks about a doubtful match first", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    await app.click("Add Frieren");
    expect(app.text()).toContain("Animetarr is 62% sure");
    expect(app.text()).toContain("The titles differ.");
    await app.click("Cancel");
    app.http.expectNone("/series");

    await app.click("Add Frieren");
    await app.click("Yes, add it");
    (await app.requestOf("/series")).flush({ tvdbId: 9 });
  });

  it("is not possible without a match", async () => {
    const app = await openSeason([show(1, "Frieren", unmatched)]);
    expect(app.text()).toContain("Not found on TheTVDB");
    expect(app.find("Add Frieren")).toBeUndefined();
  });

  it.each([
    ["found", matchedMovie("matched")],
    ["uncertain", matchedMovie("needs-review")],
    ["not found", undefined],
  ])("is not possible yet for a movie that is %s, which it says without alarm", async (_case, match) => {
    const app = await openSeason([movie(1, "A Movie", match)]);
    expect(app.text()).toContain("Movies can't be added yet");
    expect(app.find("Add A Movie")).toBeUndefined();
    expect(app.query(".note")).toBeNull();
  });

  it("says why it failed, and can be tried again", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    await app.click("Add Frieren");
    (await app.requestOf("/series")).flush({ message: "Sonarr refused it." }, { status: 422, statusText: "" });
    await settle();
    expect(app.text()).toContain("“Frieren” was not added. Sonarr refused it.");
    expect(app.find("Add Frieren")?.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("does not claim to know what happened without an answer", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    await app.click("Add Frieren");
    const request = await app.requestOf("/series");
    expect(request.request.timeout).toBeGreaterThan(121_000);
    request.error(new ProgressEvent("error"));
    await settle();
    expect(app.text()).toContain("It is not known whether “Frieren” was added.");
    expect(app.text()).toContain("Check Sonarr before trying again.");
  });

  it("does not claim to know what happened when the server doesn't", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    await app.click("Add Frieren");
    const message = "Sonarr did not answer. It may still have been added, so check Sonarr before trying again.";
    (await app.requestOf("/series")).flush({ message, code: "outcome-unknown" }, { status: 504, statusText: "" });
    await settle();
    expect(app.text()).toContain(`It is not known whether “Frieren” was added. ${message}`);
    expect(app.text()).not.toContain("was not added");
  });

  it("does not claim to know what happened when a proxy gives up", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    await app.click("Add Frieren");
    (await app.requestOf("/series")).flush("<html>", { status: 504, statusText: "" });
    await settle();
    expect(app.text()).toContain("It is not known whether “Frieren” was added.");
    expect(app.text()).toContain("Check Sonarr before trying again.");
  });

  it("keeps the focus on the card", async () => {
    const app = await openSeason([show(1, "Frieren", matched(8)), show(2, "Other", matched(9))]);
    app.find("Add Other")?.focus();
    await app.click("Add Other");
    (await app.requestOf("/series")).flush({ tvdbId: 9 });
    await settle();
    expect(document.activeElement?.textContent).toContain("In Sonarr");
    expect(document.activeElement?.closest("article")?.textContent).toContain("Other");
  });

  it("does not take the focus from somewhere else", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    app.find("Add Frieren")?.focus();
    await app.click("Add Frieren");
    app.find("Main menu")?.focus();
    (await app.requestOf("/series")).flush({ tvdbId: 1 });
    await settle();
    expect(document.activeElement).toBe(app.find("Main menu"));
  });

  it("recognises what was already in the library", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    await app.click("Add Frieren");
    (await app.requestOf("/series")).flush({ message: "Already in Sonarr." }, { status: 409, statusText: "" });
    await settle();
    expect(app.text()).toContain("In Sonarr");
  });
});
