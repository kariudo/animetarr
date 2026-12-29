import type { ShowResult } from "@api";
import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
import {
  candidates,
  chosen,
  doubtful,
  hidden,
  matched,
  matchedMovie,
  movie,
  season,
  show,
  unmatched,
} from "../../testing/shows";

async function openSeason(shows: ShowResult[], query = "") {
  const app = await openApp(`/dashboard/2026/fall${query}`);
  (await app.requestOf("/seasons/2026/fall")).flush(season(shows));
  await settle();
  return app;
}

type App = Awaited<ReturnType<typeof openSeason>>;

const guess = (id: number, title: string, number: number | null = 1) =>
  show(id, title, doubtful(id + 100, `${title}?`, number));
const label = (title: string, what = "season 1") => `Accept ${title}?, ${what}, for ${title}`;
const saving = (app: App, id: number) =>
  app.requestOf({ url: `/matches/${id}?unless-decided=true`, method: "PUT" });
const titles = () => [...document.querySelectorAll("article h2 .title")].map(({ textContent }) => textContent);
const isAccepted = (id: number, title: string, number: number | null = 1) =>
  show(id, title, matched(id + 100, `${title}?`, number));
/** As from a mouse, which counts its clicks. */
async function clickWithMouse(element: HTMLElement | undefined) {
  if (!element) throw new Error("There is nothing to click.");
  element.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
  await settle();
}
const pastDoubleClick = () => new Promise((resolve) => setTimeout(resolve, 520));

describe("accepting a guess", () => {
  it("saves what the card shows, adds nothing, and can be undone", async () => {
    const app = await openSeason([guess(1, "Frieren", 2)]);
    await app.click(label("Frieren", "season 2"));
    const request = await saving(app, 1);
    expect(request.request.body).toEqual({ state: "matched", kind: "series", tvdbId: 101, season: 2 });
    request.flush(isAccepted(1, "Frieren", 2));
    await app.shows("“Frieren” is matched to “Frieren?”, season 2.");
    app.http.expectNone("/series");
    expect(app.find("Add Frieren?, season 2")?.textContent).not.toContain("…");
    expect(app.query("article h2")?.textContent).toContain("Frieren? Season 2");
    expect(document.activeElement).toBe(app.find("Options for Frieren?, season 2"));

    await app.click("Undo");
    const undoing = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(undoing.request.body).toEqual({ state: "undo", kind: "series", tvdbId: 101, season: 2 });
    undoing.flush(guess(1, "Frieren", 2));
    await app.shows("“Frieren” is back to its automatic match.");
    // Which has not gone away.
    expect(document.activeElement).toBe(app.find("Options for Frieren"));
  });

  it("says that the season is not known, and asks for it when adding", async () => {
    const app = await openSeason([guess(1, "Frieren", null)]);
    expect(app.query("app-match-note")?.textContent).toContain("season not known");
    await app.click(label("Frieren", "season not known"));
    const request = await saving(app, 1);
    expect(request.request.body).toMatchObject({ season: null });
    const open = show(1, "Frieren", chosen(101, "Frieren?", null));
    request.flush(open);
    await app.shows("“Frieren” is matched to “Frieren?”. Animetarr keeps looking for its season.");
    expect(app.query("article h2")?.textContent).toContain("Frieren? Season not listed yet");
    expect(app.query("app-match-note")).toBeNull();
    await app.click("Add Frieren? (Frieren)");
    (await app.requestOf("/matches/1/candidates")).flush(candidates(open.match));
    await app.shows("What do you want to add?");
    expect(app.text()).toContain("Then Animetarr keeps looking for it in this series");
  });

  it("is fine with a season that was found at once", async () => {
    const app = await openSeason([guess(1, "Frieren", null)]);
    await app.click(label("Frieren", "season not known"));
    (await saving(app, 1)).flush(show(1, "Frieren", chosen(101, "Frieren?", 3)));
    await app.shows("“Frieren” is matched to “Frieren?”, season 3.");
  });

  it("goes back to the series that was chosen, if only its season was accepted", async () => {
    const likely = show(1, "Frieren", {
      status: "needs-review",
      target: { kind: "series", tvdbId: 101, season: 3 },
      title: "Frieren?",
      description: null,
      confidence: 80,
      method: "override",
      reasons: ["You chose this series."],
      candidates: [],
    });
    const app = await openSeason([likely]);
    await app.click(label("Frieren", "season 3"));
    (await saving(app, 1)).flush(show(1, "Frieren", chosen(101, "Frieren?", 3)));
    await app.click("Undo");
    const undoing = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(undoing.request.body).toEqual({ state: "undo", kind: "series", tvdbId: 101, season: 3, keepSeries: true });
    undoing.flush(likely);
    await app.shows("The season of “Frieren” is open again.");
    expect(app.find(label("Frieren", "season 3"))).toBeDefined();
  });

  it("works for the specials and for movies", async () => {
    const app = await openSeason([guess(1, "Special", 0), movie(2, "A Movie", matchedMovie("needs-review"))]);
    await app.click(label("Special", "specials"));
    expect((await saving(app, 1)).request.body).toMatchObject({ season: 0 });
    await app.click("Movies 1");
    await app.click("Accept On TMDB, a movie, for A Movie");
    expect((await saving(app, 2)).request.body).toEqual({ state: "matched", kind: "movie", tmdbId: 5 });
  });

  it("is only offered for a guess that nobody called wrong", async () => {
    localStorage.setItem("mismatches", '["Reported"]');
    const down = { status: "error", target: null, message: "TheTVDB is down." } as const;
    await openSeason([
      show(1, "Certain"),
      show(2, "Missing", unmatched),
      show(3, "Failed", down),
      show(4, "Reported", matched(4, "Reported")),
      guess(5, "Guessed"),
    ]);
    expect(document.querySelectorAll("button.accept")).toHaveLength(1);
  });

  it("is saved once, and nothing else can be done meanwhile", async () => {
    const app = await openSeason([guess(1, "Frieren")]);
    const button = app.find(label("Frieren"));
    await clickWithMouse(button);
    await clickWithMouse(button);
    expect(button?.getAttribute("aria-disabled")).toBe("true");
    await app.click("Fix match of Frieren");
    await app.click("Add Frieren");
    app.http.expectNone("/matches/1/candidates");
    const request = await saving(app, 1);
    request.flush(isAccepted(1, "Frieren"));
    await settle();
    // The rest of a double click must not hit what is there now.
    expect(app.query("article")?.className).toBe("settling");
    await pastDoubleClick();
    expect(app.query("article")?.className).toBe("");
  });

  it("says if it could not be saved, or undone", async () => {
    const app = await openSeason([guess(1, "Frieren")]);
    const down = { status: 502, statusText: "" };
    await app.click(label("Frieren"));
    (await saving(app, 1)).flush({ message: "TheTVDB is down." }, down);
    await app.shows("“Frieren” was not accepted. TheTVDB is down.");
    await app.click(label("Frieren"));
    (await saving(app, 1)).flush(isAccepted(1, "Frieren"));
    await app.click("Undo");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush({ message: "AniList is down." }, down);
    await app.shows("The match of “Frieren” was not undone. AniList is down.");
    expect(app.find(label("Frieren"))).toBeUndefined();
  });

  it("leaves what was decided in another window", async () => {
    const app = await openSeason([guess(1, "Frieren"), guess(2, "Other")]);
    await app.click(label("Frieren"));
    (await saving(app, 1)).flush(show(1, "Frieren", matched(7, "Right", 3)));
    await app.shows("“Frieren” was decided in another window meanwhile, which stays: matched to “Right”.");
    expect(app.find("Undo")).toBeUndefined();
    await pastDoubleClick();
    await app.click(label("Other"));
    (await saving(app, 2)).flush(show(2, "Other", hidden));
    await app.shows("“Other” was decided in another window meanwhile, which stays: hidden.");
    expect(titles()).toEqual(["Right"]);
  });

  it("leaves what was decided in another window before it was undone", async () => {
    const app = await openSeason([guess(1, "Frieren")]);
    await app.click(label("Frieren"));
    (await saving(app, 1)).flush(isAccepted(1, "Frieren"));
    await app.click("Undo");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(show(1, "Frieren", chosen(7, "Right")));
    await app.shows("“Frieren” was decided in another window meanwhile, which stays: matched to “Right”.");
    expect(app.text()).not.toContain("back to its automatic match");
    expect(titles()).toEqual(["Right"]);
  });
});

describe("working through those that need review", () => {
  const list = () => openSeason([guess(1, "A"), guess(2, "B"), guess(3, "C")], "?view=review&sort=title");

  it("shows the reasons for a guess when asked", async () => {
    const app = await list();
    const reasons = () => app.query("app-match-note ul")?.textContent;
    expect(reasons()).toBeUndefined();
    await app.click("62% sure that A is A?, season 1");
    expect(reasons()).toContain("The titles differ.");
    expect(app.find("62% sure that A is A?, season 1")?.ariaExpanded).toBe("true");
    await app.click(label("A"));
    (await saving(app, 1)).flush(isAccepted(1, "A"));
    await app.click("Undo");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(guess(1, "A"));
    await app.shows("“A” is back to its automatic match.");
    expect(reasons()).toBeUndefined();
  });

  it("keeps the cards in their place, and lists the rest when it is opened again", async () => {
    const app = await list();
    await clickWithMouse(app.find(label("A")));
    (await saving(app, 1)).flush(isAccepted(1, "A"));
    await app.shows("“A” is matched to");
    expect(titles()).toEqual(["A?", "B", "C"]);
    expect(app.text()).toContain("Needs review");
    // Not the next one, since the pointer is still here.
    expect(document.activeElement).toBe(app.find("Options for A?"));
    await app.click("Movies 0");
    await app.click("Shows 2");
    expect(titles()).toEqual(["B", "C"]);
  });

  it("goes on to the next one with the keyboard, but not by pressing twice", async () => {
    const app = await list();
    app.find(label("A"))?.focus();
    await app.click(label("A"));
    (await saving(app, 1)).flush(isAccepted(1, "A"));
    await app.shows("“A” is matched to");
    expect(document.activeElement).toBe(app.find(label("B")));
    await app.click(label("B"));
    app.http.expectNone({ method: "PUT" });
    const held = new KeyboardEvent("keydown", { key: "Enter", repeat: true, cancelable: true });
    document.activeElement?.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    await pastDoubleClick();
    await app.click(label("B"));
    (await saving(app, 2)).flush(isAccepted(2, "B"));
    await app.shows("“B” is matched to");
    expect(document.activeElement).toBe(app.find(label("C")));
  });

  it("can still be undone after the list was left", async () => {
    const app = await list();
    await app.click(label("A"));
    const request = await saving(app, 1);
    await app.click("Previous season: Summer 2026");
    (await app.requestOf("/seasons/2026/summer")).flush(season([show(9, "Else")]));
    request.flush(isAccepted(1, "A"));
    await app.click("Undo");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(guess(1, "A"));
    await app.shows("“A” is back to its automatic match.");
  });
});

describe("hiding a show from its menu", () => {
  it("can be undone", async () => {
    const app = await openSeason([show(1, "Frieren"), show(2, "Other")]);
    await app.click("Options for Frieren");
    await app.click("Hide this show");
    const hiding = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(hiding.request.body).toEqual({ state: "hidden" });
    hiding.flush(show(1, "Frieren", hidden));
    await app.shows("“Frieren” is hidden now.");
    expect(titles()).toEqual(["Other"]);
    expect(document.activeElement).toBe(app.query("h1"));
    await app.click("Undo");
    const showing = await app.requestOf({ url: "/matches/1", method: "PUT" });
    expect(showing.request.body).toEqual({ state: "unhide" });
    showing.flush(show(1, "Frieren"));
    await settle();
    expect(titles()).toHaveLength(2);
  });
});
