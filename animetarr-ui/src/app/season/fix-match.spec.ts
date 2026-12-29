import type { HttpRequest } from "@angular/common/http";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import type { CandidatesResult, CorrectedShow, ShowResult } from "@api";
import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
import {
  candidate,
  candidates,
  chosen,
  connections,
  doubtful,
  hidden,
  matched,
  matchedMovie,
  movie,
  notListed,
  pickerMovie,
  pickerSeries,
  season,
  seasonsAdded,
  show,
  unmatched,
} from "../../testing/shows";

async function openSeason(shows: ShowResult[], path = "/dashboard/2026/fall") {
  const app = await openApp(path);
  (await app.requestOf("/seasons/2026/fall")).flush(season(shows));
  await settle();
  return app;
}

const isStatus = ({ url }: HttpRequest<unknown>) => url === "/status";

type App = Awaited<ReturnType<typeof openSeason>>;

/** Open the dialog of the first show. */
async function openDialog(app: App, answer: CandidatesResult, button = "Fix match of Frieren") {
  app.find(button)?.focus();
  await app.click(button);
  // For a certain match, it is in a menu.
  if (button.startsWith("Options")) await app.click("Change match");
  (await app.requestOf("/matches/1/candidates")).flush(answer);
  await settle();
}

async function search(app: App, query: string) {
  const field = app.query("#match-query");
  if (!(field instanceof HTMLInputElement)) throw new Error("There is no search.");
  field.value = query;
  await app.click("Search");
  return app.requestOf(`/matches/1/candidates?q=${encodeURIComponent(query)}`);
}

const options = () => [...document.querySelectorAll<HTMLInputElement>("app-match-option input")];
const chosenIndex = () => options().findIndex(({ checked }) => checked);
async function choose(index: number) {
  options()[index].click();
  await settle();
}
async function select(selector: string, value: string) {
  const field = document.querySelector<HTMLSelectElement>(selector);
  if (!field) throw new Error(`There is no ${selector}.`);
  field.value = value;
  field.dispatchEvent(new Event("change"));
  await settle();
}
const seasonChoice = () => {
  const select = document.querySelector<HTMLSelectElement>("app-match-option select");
  if (!select) throw new Error("There is no season to choose.");
  return select;
};
/** The server's answer, which doesn't know whether the show is continuing. */
function corrected(from: ShowResult): CorrectedShow {
  const { media, match, inLibrary, librarySeason, libraryMovie } = from;
  return { media, match, inLibrary, librarySeason, libraryMovie };
}

describe("fixing a match", () => {
  it("offers what else it may be, with the season that is suggested", async () => {
    const app = await openSeason([show(1, "Frieren", matched(9, "Wrong"))]);
    const others = [candidate(9, "Wrong", 1), candidate(10, "Right", 2)];
    await openDialog(app, candidates(matched(9, "Wrong"), { currentSeries: pickerSeries(9, "Wrong"), candidates: others }), "Options for Wrong");
    expect(app.query("mat-dialog-container")?.textContent).toContain("Frieren on AniList");
    expect(options()).toHaveLength(2);
    expect(chosenIndex()).toBe(0);
    expect(app.text()).toContain("Current match");
    expect(app.find("Use this")?.getAttribute("aria-disabled")).toBe("true");

    await choose(1);
    expect(app.text()).toContain("The titles differ.");
    expect(app.text()).toContain("2023 · Continuing · fits 62%");
    const select = seasonChoice();
    expect([...select.options].map(({ text }) => text)).toEqual(["Season 1", "Season 2", "Specials", "Season not known"]);
    expect(select.value).toBe("2");

    await app.click("Use this");
    const request = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(request.request.body).toEqual({ state: "matched", kind: "series", tvdbId: 10, season: 2 });
    request.flush(corrected(show(1, "Frieren", matched(10, "Right", 2))));
    await app.shows("“Wrong”: matched to “Right”, season 2.");
    expect(app.query("mat-dialog-container")).toBeNull();
    expect(app.query("article h2")?.textContent).toContain("Right Season 2");
    expect(document.activeElement).toBe(app.find("Options for Right, season 2"));
  });

  it("can save that the season is not known, or another one", async () => {
    const app = await openSeason([show(1, "Frieren")]);
    await openDialog(app, candidates(matched(1), { currentSeries: pickerSeries(1, "Frieren") }), "Options for Frieren");
    const select = seasonChoice();
    select.value = "";
    select.dispatchEvent(new Event("change"));
    await settle();
    expect(app.text()).toContain("Animetarr won't suggest season 1 again");
    await app.click("Use this");
    const request = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(request.request.body).toMatchObject({ season: null });
  });

  it("finds others by title, and chooses the one of an id", async () => {
    const app = await openSeason([show(1, "Frieren", unmatched)]);
    await openDialog(app, candidates(unmatched));
    const byTitle = { query: "x y", type: "text", results: [candidate(5, "Five", null), candidate(6, "Six", 1)], message: null } as const;
    (await search(app, "x y")).flush(candidates(unmatched, { search: { ...byTitle, results: [...byTitle.results] } }));
    await app.shows("2 results");
    expect(chosenIndex()).toBe(-1);

    (await search(app, "7")).flush(
      candidates(unmatched, { search: { query: "7", type: "id", results: [candidate(7, "Seven", 1)], message: null } })
    );
    await app.shows("1 result");
    expect(chosenIndex()).toBe(0);
    await app.click("Use this");
    expect((await app.requestOf({ url: "/matches/1", method: "PUT" })).request.body).toMatchObject({ tvdbId: 7 });
  });

  describe("when the suggestions come after the search", () => {
    const late = candidates(doubtful(9), { currentSeries: pickerSeries(9, "Perhaps This") });
    const answer = (type: "text" | "url" | "number", query: string) =>
      candidates(doubtful(9), {
        search: { query, type, results: [candidate(5, "Five", 1), candidate(6, "Six", 2)], message: null },
      });
    async function searchFirst(type: "text" | "url" | "number", button: string) {
      const app = await openSeason([show(1, "Frieren", doubtful(9))]);
      await app.click(button);
      const suggestions = await app.requestOf("/matches/1/candidates");
      (await search(app, "x")).flush(answer(type, "x"));
      await app.shows("2 results");
      const arrive = async () => {
        suggestions.flush(late);
        await app.shows("Perhaps This");
      };
      return { app, arrive };
    }

    it.each([
      ["Fix match of Frieren", "Use this"],
      ["Add Frieren", "Use this and add"],
    ])("keeps the result and season chosen with %s", async (button, save) => {
      const { app, arrive } = await searchFirst("text", button);
      await choose(1);
      const select = seasonChoice();
      select.value = "1";
      select.dispatchEvent(new Event("change"));
      await settle();
      await arrive();
      expect(chosenIndex()).toBe(2);
      expect(seasonChoice().value).toBe("1");
      await app.click(save);
      const { request } = await app.requestOf({ url: "/matches/1", method: "PUT" });
      expect(request.body).toEqual({ state: "matched", kind: "series", tvdbId: 6, season: 1 });
    });

    it.each([
      ["Fix match of Frieren", "Use this"],
      ["Add Frieren", "Use this and add"],
    ])("keeps the series of an address with %s", async (button, save) => {
      const { app, arrive } = await searchFirst("url", button);
      await arrive();
      expect(chosenIndex()).toBe(1);
      await app.click(save);
      const { request } = await app.requestOf({ url: "/matches/1", method: "PUT" });
      expect(request.body).toMatchObject({ tvdbId: 5, season: 1 });
    });

    it("chooses the current match if nothing was chosen, as with a number", async () => {
      const { app, arrive } = await searchFirst("number", "Fix match of Frieren");
      expect(chosenIndex()).toBe(-1);
      await arrive();
      expect(chosenIndex()).toBe(0);
      expect(app.find("Yes, that's right")).toBeDefined();
    });
  });

  it("keeps what was chosen while an address is looked up", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    await openDialog(app, candidates(doubtful(9), { candidates: [candidate(10, "Other", 1)] }));
    const searching = await search(app, "x");
    await choose(1);
    const results = [candidate(5, "Five", 1)];
    searching.flush(candidates(doubtful(9), { search: { query: "x", type: "url", results, message: null } }));
    await app.shows("1 result");
    expect(chosenIndex()).toBe(1);
  });

  it("says when a search does not work, and keeps the rest", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    await openDialog(app, candidates(doubtful(9)));
    const down = { status: 502, statusText: "" };
    (await search(app, "x")).flush({ message: "TheTVDB could not be reached." }, down);
    await app.shows("The search did not work. TheTVDB could not be reached.");
    expect(options()).toHaveLength(1);
    // The same search can be done again.
    (await search(app, "x")).flush(candidates(unmatched, { search: { query: "x", type: "text", results: [], message: "Nothing." } }));
    await app.shows("Nothing.");
    expect(app.text()).not.toContain("did not work");
  });

  it("says when the show can't be looked up or loaded", async () => {
    const down = { status: "error", target: null, message: "TheTVDB is down." } as const;
    const app = await openSeason([show(1, "Frieren", down)]);
    await app.click("Fix match of Frieren");
    (await app.requestOf("/matches/1/candidates")).flush({ message: "AniList is down." }, { status: 502, statusText: "" });
    await app.shows("What it may be could not be loaded. AniList is down.");
    await app.click("Try again");
    (await app.requestOf("/matches/1/candidates")).flush(candidates(down));
    await app.shows("It could not be looked up. TheTVDB is down.");
  });

  it("stays open and says why if it can't be saved", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    await openDialog(app, candidates(doubtful(9)));
    await app.click("Yes, that's right");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush({ message: "TheTVDB is down." }, { status: 502, statusText: "" });
    await app.shows("This was not saved. TheTVDB is down.");
    expect(app.query("mat-dialog-container")).not.toBeNull();
  });

  it("marks a show as not listed, hides it and shows it again", async () => {
    const app = await openSeason([show(1, "Frieren", unmatched), show(2, "Other")]);
    await openDialog(app, candidates(unmatched));
    await app.click("Hide this show");
    const hiding = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(hiding.request.body).toEqual({ state: "hidden" });
    hiding.flush(corrected(show(1, "Frieren", hidden)));
    await app.shows("“Frieren” is hidden now.");
    expect(document.querySelectorAll("article")).toHaveLength(1);
    // Its card is gone, and the focus would be too.
    expect(document.activeElement).toBe(app.query("h1"));

    await app.click("Show 1 hidden by you");
    await openDialog(app, candidates(hidden, { restores: { state: "not-listed" } }));
    expect(app.text()).toContain("Showing it again brings back that it is not listed yet.");
    await app.click("Show it again");
    const showing = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(showing.request.body).toEqual({ state: "unhide" });
    showing.flush(corrected(show(1, "Frieren", notListed)));
    await settle();
    expect(app.query("app-match-note")?.textContent).toContain("Not on TheTVDB yet");
    expect(app.find("Show 1 hidden by you")).toBeUndefined();
    expect(document.querySelectorAll("article")).toHaveLength(2);
  });

  it("goes back to the automatic match", async () => {
    const app = await openSeason([show(1, "Frieren", chosen(9, "Frieren"))]);
    await openDialog(app, candidates(chosen(9)), "Options for Frieren");
    await app.click("Back to automatic");
    (await app.requestOf({ url: "/matches/1", method: "DELETE" })).flush(corrected(show(1, "Frieren", doubtful(10))));
    await app.shows("“Frieren”: maybe “Perhaps This”, season not known.");
  });

  it("says that searching for a movie needs Radarr", async () => {
    const match = matchedMovie("needs-review");
    const app = await openSeason([movie(1, "Frieren", match)], "/dashboard/2026/fall?tab=movies");
    app.http.match(isStatus).at(-1)?.flush(connections());
    await openDialog(app, candidates(match, { kind: "movie" }));
    expect(app.text()).toContain("Without it, this movie can only be matched to a series on TheTVDB.");
    expect(document.querySelector("app-match-option select")).toBeNull();
    await app.click("Yes, that's right");
    const { request } = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(request.body).toEqual({ state: "matched", kind: "movie", tmdbId: 5 });
  });
});

it("shows and finds movies with Radarr", async () => {
  const match = matchedMovie("needs-review");
  const app = await openSeason([movie(1, "Frieren", match)], "/dashboard/2026/fall?tab=movies");
  await openDialog(app, candidates(match, { kind: "movie", currentMovie: pickerMovie(5, "On TMDB") }));
  expect(app.text()).toContain("2023 · Released · fits 95%");
  const right = { ...pickerMovie(6, "Right"), target: { kind: "movie", tmdbId: 6 } as const, confidence: 0, reasons: [] };
  const found = { query: "right", type: "text", results: [right], message: null } as const;
  (await search(app, "right")).flush(candidates(match, { kind: "movie", search: { ...found, results: [right] } }));
  await app.shows("1 result");
  // It is what the user searched for, so that it doesn't fit is no news.
  expect(app.text()).not.toContain("fits 0%");
  await choose(1);
  await app.click("Use this");
  const { request } = await app.requestOf({ url: "/matches/1", method: "PUT" });
  expect(request.body).toEqual({ state: "matched", kind: "movie", tmdbId: 6 });
});

describe("adding a show with a doubtful match", () => {
  it("asks first, and then saves the match and adds it", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    const answer = candidates(doubtful(9), { currentSeries: pickerSeries(9, "Perhaps This") });
    await openDialog(app, answer, "Add Frieren");
    expect(app.text()).toContain("Is this the same show?");
    expect(app.text()).toContain("The titles differ.");
    await app.click("Cancel");

    await openDialog(app, answer, "Add Frieren");
    // The season is unknown, so it isn't known what to add either.
    expect(app.text()).toContain("It is not known which season this is.");
    expect(app.find("Yes, add it")?.getAttribute("aria-disabled")).toBe("true");
    await select("app-match-option select", "1");
    await app.click("Use this and add");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(corrected(show(1, "Frieren", matched(9, "Frieren"))));
    const adding = await app.requestOf("/series");
    expect(adding.request.body).toEqual({ tvdbId: 9, season: 1, laterSeasons: true });
    adding.flush(seasonsAdded(9));
    await app.shows("Added On TheTVDB to Sonarr with season 1.");
    expect(app.query("article")?.textContent).toContain("In Sonarr");
  });

  it("says so if Sonarr became unavailable meanwhile", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    const answer = candidates(doubtful(9), { currentSeries: pickerSeries(9, "Perhaps This") });
    await openDialog(app, answer, "Add Frieren");
    await select("app-match-option select", "1");
    const sonarr = { state: "unreachable", reason: "Sonarr can't be reached.", lastChecked: null } as const;
    app.http.match(isStatus).at(-1)?.flush(connections({ sonarr }));
    await settle();
    await app.click("Use this and add");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(corrected(show(1, "Frieren", matched(9, "Frieren"))));
    await app.shows("The match was saved, but “Frieren” was not added. Sonarr can't be reached.");
    app.http.expectNone("/series");
  });

  it("adds another one that was chosen", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    const others = [candidate(10, "Other", 1), candidate(11, "Owned", 1, { inLibrary: true })];
    await openDialog(app, candidates(doubtful(9), { candidates: others }), "Add Frieren");
    await choose(1);
    await app.click("Use this and add");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(corrected(show(1, "Frieren", matched(10, "Frieren"))));
    expect((await app.requestOf("/series")).request.body).toEqual({ tvdbId: 10, season: 1, laterSeasons: true });
  });

  it("adds the season to a series that turns out to be in Sonarr without it", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    const owned = candidate(10, "Other", 2, { inLibrary: true });
    await openDialog(app, candidates(doubtful(9), { candidates: [owned] }), "Add Frieren");
    await choose(1);
    await app.click("Use this and add");
    const answer = corrected(show(1, "Frieren", matched(10, "Other", 2), true, "not-listed"));
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(answer);
    expect((await app.requestOf("/series")).request.body).toEqual({ tvdbId: 10, season: 2, laterSeasons: true });
    expect(app.text()).not.toContain("already");
  });

  it("says so if the season turns out to be in Sonarr", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))]);
    const owned = candidate(10, "Other", 2, { inLibrary: true });
    await openDialog(app, candidates(doubtful(9), { candidates: [owned] }), "Add Frieren");
    await choose(1);
    await app.click("Use this and add");
    const answer = corrected(show(1, "Frieren", matched(10, "Other", 2), true, "monitored"));
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(answer);
    await app.shows("“Other, season 2” is in Sonarr already.");
    app.http.expectNone("/series");
  });
});

describe("the parts of a season", () => {
  const shows = [show(1, "Certain"), show(2, "Doubtful", doubtful(2)), show(3, "Gone", hidden)];

  it("can be shown on their own, by a name in the address", async () => {
    const app = await openSeason(shows);
    await app.click("Filters 1 in use");
    await app.click("Needs review, 1 show");
    expect(app.find("Needs review, 1 show")?.getAttribute("aria-pressed")).toBe("true");
    expect([...document.querySelectorAll("article h2 .title")].map((title) => title.textContent)).toEqual(["Doubtful"]);
    await app.click("Needs review, 1 show");
    expect(document.querySelectorAll("article")).toHaveLength(2);
  });

  it("are opened by the address, also for another season", async () => {
    const app = await openSeason(shows, "/dashboard/2026/fall?view=hidden");
    const titles = () => [...document.querySelectorAll("article h2 .title")].map((title) => title.textContent);
    expect(titles().sort()).toEqual(["Certain", "Doubtful", "Gone"]);
    expect(app.find("Remove the filter With shows you hid")).toBeDefined();
    await app.click("Previous season: Summer 2026");
    (await app.requestOf("/seasons/2026/summer")).flush(season([show(4, "Certain")]));
    await app.shows("Summer 2026: 1 show.");
    await app.click("Remove the filter With shows you hid");
    expect(TestBed.inject(Router).url).not.toContain("hid");
  });
});

describe("the mismatches of the UI from before 3.0", () => {
  const stored = () => localStorage.getItem("mismatches");

  it("need to be reviewed, until the user has decided", async () => {
    localStorage.setItem("mismatches", '["Frieren","From another season"]');
    const app = await openSeason([show(1, "Frieren", matched(9)), show(2, "Other")]);
    expect(app.text()).toContain("1 to review");
    expect(app.text()).toContain("Maybe not");
    await openDialog(app, candidates(matched(9)), "Add Frieren");
    app.http.expectNone("/series");
    expect(app.text()).toContain("You marked it as a mismatch in an earlier version of Animetarr.");
    await app.click("Yes, add it");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(corrected(show(1, "Frieren", chosen(9, "Frieren"))));
    await app.requestOf("/series");
    await settle();
    expect(app.text()).not.toContain("to review");
    expect(stored()).toBe('["From another season"]');
  });

  it("are forgotten if they were decided elsewhere", async () => {
    localStorage.setItem("mismatches", '["Frieren"]');
    const app = await openSeason([show(1, "Frieren", chosen(9, "Frieren"))]);
    expect(app.text()).not.toContain("to review");
    expect(stored()).toBeNull();
  });

  it.each(["not json", '{"a":1}', "null", "[1]"])("may be unreadable: %s", async (text) => {
    localStorage.setItem("mismatches", text);
    const app = await openSeason([show(1, "Frieren")]);
    expect(app.text()).not.toContain("to review");
  });
});
