import { describe, expect, it, vi } from "vitest";

import { openApp, settle } from "../../testing/app";
import { connections, matched, matchedMovie, movie, music, season, seasonsAdded, show, unmatched } from "../../testing/shows";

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
    expect(app.text()).toContain("Fall 2026 2 shows Not found 1");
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
    expect(app.text()).toContain("2 shows Not found 1");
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

describe("a card", () => {
  it("tells a season that is in Sonarr from a show that is there without it", async () => {
    const app = await openSeason([
      show(1, "Whole", matched(1), true, "monitored"),
      show(2, "Listed", matched(2, "B", 2), true, "not-monitored"),
      show(3, "New", matched(3, "C", 3), true, "not-listed"),
      show(4, "Unknown", matched(4, "D", null), true),
    ]);
    const states = [...document.querySelectorAll("article")].map((card) => card.textContent.replace(/\s+/g, " "));
    expect(states[0]).toContain("In Sonarr");
    expect(states[0]).not.toContain("but");
    expect(states[1]).toContain("In Sonarr, but season 2 not monitored");
    expect(states[2]).toContain("In Sonarr without season 3");
    expect([app.find("Add Whole"), app.find("Add Unknown")]).toEqual([undefined, undefined]);
    expect([app.find("Add season 2 of Listed"), app.find("Add season 3 of New")]).not.toContain(undefined);
    expect(states[3]).not.toContain("but");
    expect(app.text()).not.toContain("Adding");
  });

  it("links to what it is matched to", async () => {
    const app = await openSeason([show(1, "Frieren", matched(9))]);
    const link = app.find("On TheTVDB on TheTVDB");
    expect(link?.getAttribute("href")).toBe("https://www.thetvdb.com/dereferrer/series/9");
  });

  it("tries a cover again that failed to load", async () => {
    const timers = vi.spyOn(window, "setTimeout");
    const app = await openSeason([show(1, "Frieren")]);
    app.query(".cover img")?.dispatchEvent(new Event("error"));
    await settle();
    expect(app.query(".cover img")).toBeNull();
    const retry = timers.mock.calls.find(([, delay]) => delay === 3000)?.[0];
    if (typeof retry !== "function") throw new Error("There is no timer.");
    Reflect.apply(retry, undefined, []);
    await settle();
    expect(app.query(".cover img")).not.toBeNull();
  });
});

describe("adding a show", () => {
  it("adds a certain match at once", async () => {
    const app = await openSeason([show(1, "Frieren", matched(9)), show(2, "Its other part", matched(9))]);
    await app.click("Add Frieren");
    expect(app.find("Adding Frieren")?.getAttribute("aria-disabled")).toBe("true");
    const request = await app.requestOf("/series");
    expect(request.request.body).toEqual({ tvdbId: 9, season: 1, laterSeasons: true });
    request.flush(seasonsAdded(9));
    await settle();
    expect(document.querySelectorAll(".in-library")).toHaveLength(2);
    expect(app.text()).toContain("Added On TheTVDB to Sonarr with season 1.");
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
  ])("needs Radarr for a movie that is %s, which it says without alarm", async (_case, match) => {
    const app = await openSeason([movie(1, "A Movie", match)]);
    app.http.match(({ url }) => url === "/status").at(-1)?.flush(connections());
    await app.shows("Adding movies needs Radarr");
    expect(app.query("[role=alert]")).toBeNull();
    expect(app.find("Add A Movie")).toBeUndefined();
    expect(app.find("Fix match of A Movie")).toBeDefined();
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
    (await app.requestOf("/series")).flush(seasonsAdded(9));
    await settle();
    expect(document.activeElement?.textContent).toContain("In Sonarr");
    expect(document.activeElement?.closest("article")?.textContent).toContain("Other");
  });

  it("does not take the focus from somewhere else", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    app.find("Add Frieren")?.focus();
    await app.click("Add Frieren");
    app.find("Main menu")?.focus();
    (await app.requestOf("/series")).flush(seasonsAdded(1));
    await settle();
    expect(document.activeElement).toBe(app.find("Main menu"));
  });

});
