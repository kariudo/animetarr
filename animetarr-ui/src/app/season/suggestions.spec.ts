import { Location } from "@angular/common";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import type { ShowResult, SuggestionState } from "@api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openApp, PREFERENCES, settle } from "../../testing/app";
import { PageParts } from "../core/page-parts";
import { connections, doubtful, matched, media, movie, season, seasonsAdded, show } from "../../testing/shows";

const FALL = "/seasons/2026/fall";
const PAGE = "/dashboard/2026/fall";
const ON = { ...PREFERENCES, suggestions: true };
const READY: SuggestionState = { status: "ready", libraryCount: 120 };

const rated = (one: ShowResult, score: number, reasons = [`Like others (${one.media.id})`], isDismissed = false): ShowResult => ({
  ...one,
  suggestion: { score, reasons, isDismissed },
});
const sequel = (id: number, title: string): ShowResult => ({ ...show(id, title), media: media(id, title, { continuity: "sequel" }) });

const SHOWS = [
  { ...show(1, "Added", matched(1, "Added"), true, "monitored"), media: media(1, "Added", { popularity: 900 }) },
  rated(show(2, "Good"), 65, ["Sequel to “A”", "Like 9 others"]),
  rated(sequel(3, "Best"), 90),
  rated(show(4, "Not Mine"), 95, ["Like 3 others"], true),
  rated(show(5, "Neutral"), 50, []),
];

async function openSeason({ path = PAGE, shows = SHOWS, preferences = ON, state = READY } = {}) {
  const app = await openApp(path, true, preferences);
  (await app.requestOf(FALL)).flush(season(shows, { suggestions: state }));
  await settle();
  return app;
}

const titles = () => [...document.querySelectorAll("article h2 .title")].map((title) => title.textContent);
const address = () => new URLSearchParams(TestBed.inject(Router).url.split("?")[1]);
const sorts = () => [...document.querySelectorAll("#sort option")].map((option) => option.textContent.trim());
const press = async (key: string, repeat = false) => {
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
  await settle();
};
/** Run what waits for this long, such as the next look at how far the suggestions are. */
async function runTimer(delay: number): Promise<void> {
  const timers = vi.mocked(globalThis.setInterval).mock.calls.filter(([, ms]) => ms === delay);
  const run = timers.at(-1)?.[0];
  if (typeof run !== "function") throw new Error("There is no such timer.");
  Reflect.apply(run, undefined, []);
  await settle();
}

afterEach(() => vi.restoreAllMocks());

describe("while suggestions are off", () => {
  it("nothing says that they exist, whatever the address or the server remembers", async () => {
    const app = await openSeason({
      path: `${PAGE}?sort=suggested&suggestions=all`,
      preferences: { ...PREFERENCES, sort: "suggested" },
    });
    expect(titles()).toEqual(["Added", "Best", "Good", "Neutral", "Not Mine"]);
    expect(sorts()).not.toContain("Suggested");
    expect(app.text()).not.toMatch(/suggest/i);
    expect(address().get("sort")).toBe("popularity");
    expect(address().has("suggestions")).toBe(false);
    await app.click("Options for Good");
    expect(app.text()).not.toMatch(/suggest/i);
  });
});

describe("the list", () => {
  it("has the best first, and what is not suggested last", async () => {
    const app = await openSeason({ path: `${PAGE}?sort=suggested` });
    expect(sorts()).toContain("Suggested");
    expect(titles()).toEqual(["Best", "Good", "Neutral", "Added", "Not Mine"]);
    expect(document.querySelectorAll("app-suggestion-note button")).toHaveLength(2);
    // The score looks like how sure a match is, but is something else.
    expect(app.text()).not.toMatch(/\b(90|65)\b/);
    expect(app.text()).not.toContain("Like 9 others");
    await app.click("Fits your library well: Sequel to “A” +1 more");
    expect(app.text()).toContain("Like 9 others");
  });

  it("only has the reasons when it is sorted by them", async () => {
    await openSeason();
    expect(document.querySelector("app-suggestion-note")).toBeNull();
  });

  it("keeps a show in its place that is dismissed, and can take that back", async () => {
    const app = await openSeason({ path: `${PAGE}?sort=suggested` });
    await app.click("Options for Best");
    await app.click("Not for me, don't suggest it");
    app.http.expectOne({ method: "PUT", url: "/suggestions/dismissed/3" }).flush(null);
    await settle();
    expect(titles()[0]).toBe("Best");
    expect(app.text()).toContain("“Best” won't be suggested any more.");
    await app.click("Options for Best");
    await app.click("Suggest it again");
    app.http.expectOne({ method: "DELETE", url: "/suggestions/dismissed/3" }).flush(null);
    await settle();
    expect(app.find("Fits your library very well: Like others (3)")).toBeDefined();
  });

  it("takes a dismissal back that could not be saved", async () => {
    const app = await openSeason({ path: `${PAGE}?sort=suggested` });
    await app.click("Options for Best");
    await app.click("Not for me, don't suggest it");
    app.http.expectOne("/suggestions/dismissed/3").flush({ message: "No." }, { status: 500, statusText: "" });
    await settle();
    expect(app.text()).toContain("“Best” is still suggested. No.");
    expect(app.find("Fits your library very well: Like others (3)")).toBeDefined();
  });
});

describe("the state", () => {
  it("is asked for again while they are prepared, and the order waits for the user", async () => {
    vi.spyOn(globalThis, "setInterval");
    const preparing: SuggestionState = { status: "preparing", libraryCount: 80, known: 100, total: 200 };
    const app = await openSeason({ path: `${PAGE}?sort=suggested`, state: preparing });
    expect(app.text()).toContain("100 of 200 shows");
    await runTimer(30_000);
    const better = SHOWS.map((one) => (one.media.id === 2 ? rated(one, 99) : one));
    (await app.requestOf(FALL)).flush(season(better, { suggestions: READY }));
    await settle();
    expect(app.text()).not.toContain("of 200 shows");
    expect(titles().slice(0, 2)).toEqual(["Best", "Good"]);
    await app.click("Sort again");
    expect(titles().slice(0, 2)).toEqual(["Good", "Best"]);
    expect(app.find("Sort again")).toBeUndefined();
  });

  it("uses the first ones at once", async () => {
    vi.spyOn(globalThis, "setInterval");
    const state: SuggestionState = { status: "preparing", libraryCount: 0, known: 0, total: 200 };
    const bare = SHOWS.map((one) => ({ ...one, suggestion: undefined }));
    const app = await openSeason({ path: `${PAGE}?sort=suggested`, state, shows: bare });
    expect(titles()[0]).toBe("Added");
    await runTimer(30_000);
    (await app.requestOf(FALL)).flush(season(SHOWS, { suggestions: READY }));
    await settle();
    expect(titles()[0]).toBe("Best");
    expect(app.find("Sort again")).toBeUndefined();
    // They have moved, maybe to where the pointer is.
    expect(document.querySelector(".grid")?.classList).toContain("settling");
  });

  it("says why there are none", async () => {
    const app = await openSeason({ shows: [show(1, "A")], state: { status: "not-enough", libraryCount: 7, needed: 20 } });
    await app.click("Why there are no suggestions");
    expect(app.text()).toContain("They need at least 20 anime in Sonarr and Radarr, and 7 were found there.");
    await app.click("Back to the list");
    expect(titles()).toEqual(["A"]);
    expect(document.activeElement).toBe(app.find("Why there are no suggestions"));
  });
});

describe("going through them", () => {
  it("has one at a time, and says when that was all", async () => {
    const app = await openSeason();
    TestBed.inject(Router).setUpLocationChangeListener();
    await app.click("Go through 2 suggestions");
    expect(titles()).toEqual(["Best"]);
    expect(app.text()).toContain("1 of 2");
    await app.click("Not for me");
    app.http.expectOne({ method: "PUT", url: "/suggestions/dismissed/3" }).flush(null);
    expect(titles()).toEqual(["Good"]);
    await app.click("Skip for now");
    expect(app.text()).toContain("You have gone through the suggestions for Fall 2026.");
    await app.click("Look at the one you skipped");
    expect(titles()).toEqual(["Good"]);
    TestBed.inject(Location).back();
    await settle();
    expect(titles()).toHaveLength(5);
  });

  it("works with the keyboard, but not with a key that is held down", async () => {
    const app = await openSeason({ path: `${PAGE}?suggestions=all` });
    expect(document.activeElement?.id).toBe("suggestions-heading");
    await press("ArrowRight", true);
    expect(titles()).toEqual(["Best"]);
    await press("n");
    app.http.expectOne({ method: "PUT", url: "/suggestions/dismissed/3" }).flush(null);
    expect(titles()).toEqual(["Good"]);
    await press("ArrowLeft");
    app.http.expectOne({ method: "DELETE", url: "/suggestions/dismissed/3" }).flush(null);
    expect(titles()).toEqual(["Best"]);
    await press("ArrowRight");
    const held = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    app.find("Add Good")?.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    app.http.expectNone("/series");
  });

  it("stays at a show that is added, and gives the next one buttons of its own", async () => {
    const app = await openSeason({ path: `${PAGE}?suggestions=all` });
    const add = app.find("Add Best");
    add?.focus();
    add?.click();
    add?.click();
    await settle();
    (await app.requestOf("/series")).flush(seasonsAdded(3));
    await settle();
    expect(titles()).toEqual(["Best"]);
    expect(app.text()).toContain("In Sonarr");
    await app.click("Next");
    expect(titles()).toEqual(["Good"]);
    expect(app.find("Add Good")).not.toBe(add);
    // A double click on "Next" could hit it.
    expect(document.querySelector("app-suggestion-review")?.classList).toContain("settling");
    app.http.expectNone("/series");
  });

  it("asks about a doubtful match before it is added", async () => {
    const app = await openSeason({ path: `${PAGE}?suggestions=all`, shows: [rated(show(2, "Good", doubtful(7)), 80)] });
    await app.click("Add Good");
    await app.shows("Is this the same show?");
    app.http.expectNone("/series");
  });

  it("ignores the rest of a double click on Accept, since its buttons move up then", async () => {
    const app = await openSeason({ path: `${PAGE}?suggestions=all`, shows: [rated(show(2, "Good", doubtful(7, "Good", 1)), 80)] });
    const isBlocked = () => ["app-suggestion-review", ".sources"].map((one) => app.query(one)?.classList.contains("settling"));
    const pastDoubleClick = () => new Promise((resolve) => setTimeout(resolve, 520));
    await pastDoubleClick();
    await settle();
    expect(isBlocked()).toEqual([false, false]);
    await app.click("Accept Good, season 1, for Good");
    (await app.requestOf({ url: "/matches/2?unless-decided=true", method: "PUT" })).flush(show(2, "Good", matched(7, "Good")));
    await settle();
    expect(isBlocked()).toEqual([true, true]);
    await pastDoubleClick();
    await settle();
    expect(isBlocked()).toEqual([false, false]);
  });

  it("doesn't ask about a show that was left before the dialog was loaded", async () => {
    let loaded = (): void => undefined;
    const app = await openSeason({
      path: `${PAGE}?suggestions=all`,
      shows: [rated(show(2, "Good", doubtful(7)), 80), rated(show(3, "Next"), 70)],
    });
    vi.spyOn(TestBed.inject(PageParts), "load").mockImplementation(async (part) => {
      await new Promise<void>((resolve) => (loaded = resolve));
      return part();
    });
    await app.click("Add Good");
    await app.click("Skip for now");
    loaded();
    await settle();
    expect(titles()).toEqual(["Next"]);
    expect(document.querySelector("mat-dialog-container")).toBeNull();
  });

  it("leaves out what the user doesn't want to see, and what can't be added", async () => {
    const from = (country: string, one: ShowResult) => ({ ...one, media: { ...one.media, countryOfOrigin: country } });
    const shows = [
      rated(from("CN", show(1, "Chinese")), 90),
      { ...rated(show(2, "Blocked"), 90), blockedBy: { id: 2, name: "Blocked", reason: "It is." } },
      rated({ ...show(3, "Short"), media: media(3, "Short", { category: "short" }) }, 90),
      rated({ ...show(4, "Web"), media: media(4, "Web", { category: "web-series" }) }, 80),
      rated(sequel(5, "Sequel"), 85),
      rated(show(6, "Unlike"), 40),
      rated(movie(7, "Film"), 90),
    ];
    const app = await openSeason({
      path: `${PAGE}?suggestions=all`,
      shows,
      preferences: { ...ON, hiddenTabs: ["shorts"] },
    });
    for (const request of app.http.match(({ url }) => url === "/status")) if (!request.cancelled) request.flush(connections());
    await settle();
    expect(titles()).toEqual(["Sequel"]);
    expect(app.text()).toContain("1 of 2");
    document.querySelector<HTMLElement>("app-suggestion-review [role=switch]")?.click();
    await settle();
    expect(titles()).toEqual(["Web"]);
    expect(address().get("suggestions")).toBe("new");
  });
});
