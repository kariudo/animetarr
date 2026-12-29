import { Location } from "@angular/common";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import type { ShowResult } from "@api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openApp, PREFERENCES, settle } from "../../testing/app";
import { doubtful, matched, media, movie, music, season, seasonsAdded, show, unmatched } from "../../testing/shows";
import { Preferences } from "../core/preferences";

const FALL = "/seasons/2026/fall";
const PAGE = "/dashboard/2026/fall";

const from = (country: string, one: ShowResult): ShowResult => ({
  ...one,
  media: { ...one.media, countryOfOrigin: country },
});
const SHOWS = [
  show(1, "Frieren"),
  { ...show(2, "Akira"), media: media(2, "Akira", { popularity: 900, genres: ["Action"] }) },
  from("CN", show(3, "Link Click")),
  from("KR", show(4, "Solo")),
  movie(5, "A Movie"),
  music(6, "A Song"),
];

async function openSeason({ path = PAGE, shows = SHOWS, preferences = PREFERENCES } = {}) {
  const app = await openApp(path, true, preferences);
  (await app.requestOf(FALL)).flush(season(shows));
  await settle();
  return app;
}

const titles = () => [...document.querySelectorAll("article h2 .title")].map((title) => title.textContent);
const address = () => new URLSearchParams(TestBed.inject(Router).url.split("?")[1]);

function field(selector: string): HTMLInputElement | HTMLSelectElement {
  const element = document.querySelector(selector);
  if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement) return element;
  throw new Error(`There is no ${selector}.`);
}

async function type(text: string): Promise<void> {
  field(".search input").value = text;
  field(".search input").dispatchEvent(new Event("input"));
  await settle();
}

async function select(selector: string, name: string): Promise<void> {
  const element = field(selector);
  if (!(element instanceof HTMLSelectElement)) throw new Error("It is not a list.");
  element.selectedIndex = [...element.options].findIndex((option) => option.text === name);
  element.dispatchEvent(new Event("change"));
  await settle();
}

const back = async () => {
  TestBed.inject(Location).back();
  await settle();
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => vi.useRealTimers());

describe("what is remembered", () => {
  it("decides what is shown first, and goes into the address", async () => {
    const app = await openSeason({
      preferences: { tab: "shows", sort: "title", countries: ["jp", "kr"], hideAdded: true, hiddenTabs: [], suggestions: false },
    });
    expect(titles()).toEqual(["Akira", "Frieren", "Solo"]);
    expect(Object.fromEntries(address())).toEqual({ tab: "shows", sort: "title", country: "jp,kr", added: "hide" });
    app.http.expectNone({ method: "PATCH" });
  });

  it("is what the user chose last, and the back button still works", async () => {
    const app = await openSeason();
    // The router of a test doesn't follow the history by itself.
    TestBed.inject(Router).setUpLocationChangeListener();
    await app.click("Movies 1");
    expect(titles()).toEqual(["A Movie"]);
    const change = await app.requestOf({ method: "PATCH", url: "/preferences" });
    expect(change.request.body).toEqual({ tab: "movies" });
    change.flush({});
    await back();
    expect(titles()).toEqual(["Akira", "Frieren"]);
    // Going back is not a choice.
    app.http.expectNone({ method: "PATCH" });
    // An address without anything opens what was chosen last.
    await app.harness.navigateByUrl(PAGE);
    await settle();
    expect(address().get("tab")).toBe("movies");
  });

  it("gives way to an address, which doesn't change it", async () => {
    const app = await openSeason({ path: `${PAGE}?tab=movies&country=kr,jp&sort=nonsense&added=1&score=3` });
    expect(titles()).toEqual(["A Movie"]);
    expect(Object.fromEntries(address())).toMatchObject({ tab: "movies", country: "jp,kr", sort: "popularity" });
    app.http.expectNone({ method: "PATCH" });
  });

  it("is waited for, but not needed", async () => {
    const app = await openApp(PAGE, true, null);
    (await app.requestOf(FALL)).flush(season(SHOWS));
    await settle();
    expect(titles()).toEqual([]);
    (await app.requestOf("/preferences")).flush({ message: "No." }, { status: 500, statusText: "" });
    await settle();
    expect(titles()).toEqual(["Akira", "Frieren"]);
    expect([...address()]).toEqual([]);
  });

  it("doesn't get in the way of the sign-in page", async () => {
    const app = await openApp(PAGE, true, null);
    const preferences = await app.requestOf("/preferences");
    (await app.requestOf(FALL)).flush({ message: "Sign in first." }, { status: 401, statusText: "" });
    preferences.flush(PREFERENCES);
    await app.shows("Your session has ended.");
  });

  it("keeps a choice that was made before it was known", async () => {
    const app = await openApp(PAGE, true, null);
    (await app.requestOf(FALL)).flush(season(SHOWS));
    (await app.requestOf("/preferences")).flush({ message: "No." }, { status: 500, statusText: "" });
    await settle();
    await app.click("Movies 1");
    void TestBed.inject(Preferences).load();
    (await app.requestOf({ method: "GET", url: "/preferences" })).flush({ ...PREFERENCES, sort: "score" });
    await settle();
    expect(TestBed.inject(Preferences).saved()).toEqual({ ...PREFERENCES, sort: "score", tab: "movies" });
  });

  it("is saved one after the other, and says once if that fails", async () => {
    const app = await openSeason();
    await select("#sort", "Title");
    await select("#sort", "Score");
    const fail = async () =>
      (await app.requestOf({ method: "PATCH", url: "/preferences" })).flush({ message: "No." }, { status: 500, statusText: "" });
    await fail();
    await settle();
    expect(app.text()).toContain("it could not be saved for next time");
    await fail();
    expect(address().get("sort")).toBe("score");
  });
});

describe("productions of other countries", () => {
  it("are hidden by a filter like any other, and leaving it is remembered", async () => {
    const app = await openSeason();
    expect(app.text()).toContain("2 shows (2 hidden by filters)");
    expect(app.find("Filters 1 in use")).toBeDefined();
    await app.click("Remove the filter Japan");
    expect(titles()).toHaveLength(4);
    expect(app.text()).not.toContain("hidden by filters");
    expect(app.find("Filters")).toBeDefined();
    const change = await app.requestOf({ method: "PATCH", url: "/preferences" });
    expect(change.request.body).toEqual({ countries: ["jp", "cn", "kr", "other"] });
  });

  it("can be chosen one by one, which is remembered", async () => {
    const app = await openSeason();
    await app.click("Filters 1 in use");
    await app.click("Korea, 1 show");
    expect(titles()).toEqual(["Akira", "Frieren", "Solo"]);
    expect(app.find("Remove the filter Japan or Korea")).toBeDefined();
    const change = await app.requestOf({ method: "PATCH", url: "/preferences" });
    expect(change.request.body).toEqual({ countries: ["jp", "kr"] });
    change.flush({});
    await app.click("Japan, 2 shows");
    expect(titles()).toEqual(["Solo"]);
    // Without any of them, there is no such filter. The next one starts over.
    await app.click("Korea, 1 show");
    expect(titles()).toHaveLength(4);
    expect(app.find("Japan, 2 shows")?.getAttribute("aria-pressed")).toBe("false");
    await app.click("Japan, 2 shows");
    expect(titles()).toEqual(["Akira", "Frieren"]);
    expect(TestBed.inject(Preferences).saved().countries).toEqual(["jp"]);
  });

  it("that are only shown for now are not remembered with another choice", async () => {
    const app = await openSeason({ path: `${PAGE}?country=jp,cn` });
    await app.click("Filters 1 in use");
    await app.click("Korea, 1 show");
    const change = await app.requestOf({ method: "PATCH", url: "/preferences" });
    expect(change.request.body).toEqual({ countries: ["jp", "kr"] });
    change.flush({});
    // It stays in the list, though.
    expect(address().get("country")).toBe("jp,cn,kr");
    await app.click("China, 1 show");
    expect(address().get("country")).toBe("jp,kr");
    app.http.expectNone({ method: "PATCH" });
  });
});

describe("the search", () => {
  it("applies at once, and goes to the address a little later", async () => {
    const app = await openSeason();
    await type("frie");
    expect(titles()).toEqual(["Frieren"]);
    expect(address().has("q")).toBe(false);
    await wait(320);
    await settle();
    expect(address().get("q")).toBe("frie");
    await app.click("Clear the search");
    expect(titles()).toHaveLength(2);
    app.http.expectNone({ method: "PATCH" });
  });

  it("doesn't keep the user from another page that is still loading", async () => {
    await openSeason();
    await type("frie");
    let load: (() => void) | undefined;
    const isLoaded = new Promise<void>((resolve) => (load = resolve));
    const router = TestBed.inject(Router);
    const settings = router.config.find(({ path }) => path === "settings");
    if (!settings) throw new Error("There are no settings.");
    settings.canActivate = [() => isLoaded.then(() => true)];
    const opening = router.navigateByUrl("/settings");
    await wait(350);
    load?.();
    expect(await opening).toBe(true);
    await settle();
    expect(router.url).toBe("/settings");
  });

  it("comes from the address, and says where else something was found", async () => {
    const app = await openSeason({ path: `${PAGE}?q=movie` });
    expect(field(".search input").value).toBe("movie");
    expect(app.text()).toContain("Fall 2026 has 4 shows, hidden by the search for “movie” or their country.");
    await app.click("See 1 movie");
    expect(titles()).toEqual(["A Movie"]);
    expect(document.activeElement).toBe(app.query("h1"));
  });
});

describe("web series", () => {
  const web = (id: number, title: string, genres: string[] = []) => ({
    ...show(id, title),
    media: media(id, title, { category: "web-series", format: "ONA", genres }),
  });
  const shows = [show(1, "Frieren"), web(7, "Edgerunners 2", ["Sci-Fi"])];

  it("have their own tab, and are found from the shows", async () => {
    const app = await openSeason({ path: `${PAGE}?tab=shows&q=edgerunners`, shows });
    expect(titles()).toEqual([]);
    await app.click("See 1 web series");
    expect(address().get("tab")).toBe("web");
    expect(titles()).toEqual(["Edgerunners 2"]);
  });

  it("are also pointed to when only a filter leaves nothing", async () => {
    const app = await openSeason({ path: `${PAGE}?tab=shows&genre=Sci-Fi`, shows });
    await app.click("See 1 web series");
    expect(titles()).toEqual(["Edgerunners 2"]);
  });

  it("are pointed to when only their country hides them, without remembering it", async () => {
    const app = await openSeason({ path: `${PAGE}?tab=shows&q=renegade`, shows: [...shows, from("CN", web(8, "Renegade"))] });
    await app.click("See 1 web series from China");
    expect(titles()).toEqual(["Renegade"]);
    expect(address().get("tab")).toBe("web");
    expect(address().get("country")).toBe("jp,cn");
    const change = await app.requestOf({ method: "PATCH", url: "/preferences" });
    expect(change.request.body).toEqual({ tab: "web" });
  });

  it("are mentioned next to what a search has found here", async () => {
    const more = [show(1, "Edge"), web(7, "Edgerunners 2"), web(8, "Edgerunners"), movie(5, "Edgy")];
    const app = await openSeason({ shows: more });
    expect(app.find("2 more in Web")).toBeUndefined();
    await type("edg");
    expect(titles()).toEqual(["Edge"]);
    expect(app.find("1 in Movies")).toBeDefined();
    await app.click("2 more in Web");
    expect(titles()).toEqual(["Edgerunners", "Edgerunners 2"]);
  });

  it("are not pointed to without a search or a filter", async () => {
    const app = await openSeason({ path: `${PAGE}?tab=movies`, shows });
    expect(titles()).toEqual([]);
    expect(app.find("See 1 web series")).toBeUndefined();
  });
});

describe("the filters", () => {
  it("are counted, can be left one by one or all at once, and are not remembered", async () => {
    const app = await openSeason();
    await app.click("Filters 1 in use");
    await app.click("Action");
    await select("app-filter-panel select", "New titles");
    expect(titles()).toEqual(["Akira"]);
    expect(address().get("genre")).toBe("Action");
    expect(app.find("Filters 3 in use")).toBeDefined();
    await app.click("Remove the filter Action");
    expect(titles()).toHaveLength(2);
    expect(document.activeElement).toBe(app.find("Filters 2 in use"));
    app.http.expectNone({ method: "PATCH" });
    // Every one that is counted, so also the country.
    await app.click("Clear filters");
    expect(titles()).toHaveLength(4);
    expect(app.find("Filters")).toBeDefined();
    expect([...address().keys()].sort()).toEqual(["added", "country", "sort", "tab"]);
  });

  it("say which of them hides everything, and what would help", async () => {
    const app = await openSeason({ path: `${PAGE}?genre=Action&popularity=1000` });
    expect(app.text()).toContain(
      "Fall 2026 has 4 shows, hidden by “Action”, “1,000 users or more”, or their country."
    );
    expect(app.find("Clear “1,000 users or more” (1)")).toBeDefined();
    expect(app.find("Clear “Action”")).toBeUndefined();
    await app.click("Clear search and filters");
    expect(titles()).toHaveLength(4);
  });

  it("hide what was in the library, but not what is added now", async () => {
    const app = await openSeason({ shows: [show(1, "Frieren"), show(2, "Akira", matched(2, "Akira"), true)] });
    await app.click("Filters 1 in use");
    const added = app.query("app-filter-panel mat-slide-toggle button");
    expect(added?.getAttribute("aria-checked")).toBe("true");
    added?.click();
    await settle();
    expect(titles()).toEqual(["Frieren"]);
    const change = await app.requestOf({ method: "PATCH", url: "/preferences" });
    expect(change.request.body).toEqual({ hideAdded: true });
    await app.click("Add Frieren");
    (await app.requestOf("/series")).flush(seasonsAdded(1));
    await settle();
    expect(titles()).toEqual(["Frieren"]);
  });

  it("are offered for the shows that need something done", async () => {
    const failed = { status: "error", target: null, message: "TheTVDB did not answer." } as const;
    const app = await openSeason({ shows: [show(1, "Frieren"), show(2, "Akira", failed), show(3, "Doubt", doubtful(3))] });
    expect(app.find("1 to review")).toBeDefined();
    await app.click("1 not looked up");
    expect(titles()).toEqual(["Akira"]);
    expect(app.find("1 not looked up")).toBeUndefined();
    expect(address().get("view")).toBe("failed");
  });

  it("close with Escape, and give the focus back", async () => {
    const app = await openSeason();
    await app.click("Filters 1 in use");
    app.query("app-filter-panel")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(app.query("app-filter-panel")).toBeNull();
    expect(document.activeElement).toBe(app.find("Filters 1 in use"));
  });
});

describe("shows from earlier seasons", () => {
  const EARLIER = `${FALL}?continuing=true`;
  const older = { ...show(9, "One Piece"), isContinuing: true };

  it("are only asked for when wanted, without hiding the season meanwhile", async () => {
    const app = await openSeason();
    app.http.expectNone(EARLIER);
    await app.click("Filters 1 in use");
    app.query("app-filter-panel mat-slide-toggle:nth-child(2) button")?.click();
    const request = await app.requestOf(EARLIER);
    expect(titles()).toHaveLength(2);
    expect(app.text()).toContain("Looking for what still airs from earlier seasons.");
    request.flush(season([...SHOWS, older], { continuing: { status: "ok" } }));
    await settle();
    expect(titles()).toEqual(["Akira", "Frieren", "One Piece"]);
    await app.click("Remove the filter With continuing series");
    expect(titles()).toEqual(["Akira", "Frieren"]);
  });

  it("can be asked for again if they fail", async () => {
    const app = await openSeason({ path: `${PAGE}?earlier=show` });
    const continuing = { status: "error", message: "AniList is limiting requests." } as const;
    (await app.requestOf(EARLIER)).flush(season(SHOWS, { continuing }));
    await settle();
    expect(app.text()).toContain("What still airs from earlier seasons is missing. AniList is limiting requests.");
    expect(titles()).toHaveLength(2);
    await app.click("Try again");
    (await app.requestOf(EARLIER)).flush(season([...SHOWS, older], { continuing: { status: "ok" } }));
    await settle();
    expect(titles()).toHaveLength(3);
  });

  it("can have their match changed without loading anything", async () => {
    const app = await openSeason({ path: `${PAGE}?earlier=show` });
    (await app.requestOf(EARLIER)).flush(season([...SHOWS, { ...older, match: unmatched }], { continuing: { status: "ok" } }));
    await settle();
    await app.click("Fix match of One Piece");
    await app.requestOf("/matches/9/candidates");
    await app.click("Hide this show");
    (await app.requestOf({ method: "PUT", url: "/matches/9" })).flush({ media: older.media, match: matched(9, "One Piece"), inLibrary: false, librarySeason: null });
    await settle();
    expect(app.find("Add One Piece")).toBeDefined();
    expect(app.http.match((request) => request.url.startsWith("/seasons"))).toEqual([]);
  });
});

describe("hidden tabs", () => {
  const preferences: typeof PREFERENCES = { ...PREFERENCES, tab: "music", hiddenTabs: ["shorts", "music"] };
  const tabs = () => [...document.querySelectorAll(".tabs a .label")].map(({ textContent }) => textContent.trim());

  it.each([PAGE, `${PAGE}?tab=music&sort=title&country=jp&added=show`])("give way to the first one: %s", async (path) => {
    const app = await openSeason({ path, preferences });
    expect(tabs()).toEqual(["Shows", "Web", "Movies", "OVAs & specials"]);
    expect(app.find("Shows 2")?.getAttribute("aria-current")).toBe("page");
    expect(titles()).toEqual(["Akira", "Frieren"]);
    expect(address().get("tab")).toBe("shows");
    // It is there again once the tab is.
    app.http.expectNone({ method: "PATCH" });
  });

  it("are only mentioned if a search finds something there", async () => {
    const app = await openSeason({ path: `${PAGE}?tab=music&q=song`, preferences });
    expect(titles()).toEqual([]);
    expect(app.text()).toContain("The search has found 1 music video, in a tab that you turned off.");
    expect(app.find("Choose the tabs in the settings")?.getAttribute("href")).toBe("/settings");
    expect(app.text()).not.toContain("See 1");
    await app.click("Clear the search");
    expect(app.text()).not.toContain("turned off");
  });

  it("are mentioned next to what is found here, also if their country is hidden", async () => {
    const short = { ...show(7, "Frieren Mini"), media: media(7, "Frieren Mini", { category: "short", countryOfOrigin: "CN" }) };
    const app = await openSeason({ path: `${PAGE}?q=frieren`, preferences, shows: [...SHOWS, short, music(8, "Frieren Song")] });
    expect(titles()).toEqual(["Frieren"]);
    const link = app.find("1 short from China and 1 music video, in tabs that you turned off");
    expect(link?.getAttribute("href")).toBe("/settings");
  });
});

describe("many shows", () => {
  it("are all listed, a part at a time", async () => {
    const shows = Array.from({ length: 60 }, (_, id) => show(id + 1, `Show ${id}`));
    await openSeason({ shows });
    await vi.waitFor(async () => {
      await settle();
      expect(titles()).toHaveLength(60);
    });
  });
});
