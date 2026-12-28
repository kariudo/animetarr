import type { BlockEntry, BlockList, BlockPreview, CoveredShow, ShowResult } from "@api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openApp, settle } from "../../testing/app";
import { matched, media, movie, season, show, unmatched } from "../../testing/shows";

const FALL = "/seasons/2026/fall";
const checked = { status: "complete", checkedAt: "2026-12-27T20:00:00.000Z" } as const;
const covered = (anilistId: number, title: string, reason = "It is a sequel."): CoveredShow => ({
  anilistId,
  title,
  format: "TV",
  reason,
  isException: false,
});
/** The names of an enum can't be used without its code, which is the server's. */
type Preview = Omit<BlockPreview, "inSeason"> & { inSeason: { year: number; season: string; shows: CoveredShow[] } };
const preview = (overrides: Partial<Preview> = {}): Preview => {
  const shows = [covered(1, "One Piece"), covered(2, "One Piece Fan Letter")];
  return {
    anilistId: 1,
    name: "ONE PIECE",
    lookup: checked,
    blockedBy: null,
    shows: [...shows, covered(99, "One Piece Film: Red")],
    inSeason: { year: 2026, season: "FALL", shows },
    wider: { status: "complete", franchise: null },
    ...overrides,
  };
};
const entry = (overrides: Partial<BlockEntry> = {}): BlockEntry => ({
  id: 1,
  name: "ONE PIECE",
  createdAt: "2026-12-27T20:00:00.000Z",
  lookup: checked,
  showCount: 3,
  exceptions: [],
  hasOwnName: false,
  wider: { status: "complete", franchise: null },
  ...overrides,
});
const by = { id: 1, name: "ONE PIECE", reason: 'It is a sequel of "One Piece".' };
const blocked = (one: ShowResult): ShowResult => ({ ...one, blockedBy: by });
const SHOWS = [
  show(1, "One Piece", matched(1, "One Piece"), true, "monitored"),
  show(2, "One Piece Fan Letter", unmatched),
  show(3, "Frieren"),
  movie(4, "One Piece Movie"),
];

async function openSeason(shows = SHOWS, query = "") {
  const app = await openApp(`/dashboard/2026/fall${query}`);
  (await app.requestOf(FALL)).flush(season(shows));
  await settle();
  return app;
}
type App = Awaited<ReturnType<typeof openSeason>>;
/** Answer what is on the list. */
async function listOf(app: Pick<App, "requestOf">, entries: BlockEntry[]) {
  (await app.requestOf({ url: "/blocks", method: "GET" })).flush({ entries } satisfies BlockList);
  await settle();
}
const titles = () => [...document.querySelectorAll("article h2 .title")].map(({ textContent }) => textContent);
const previewOf = (app: Pick<App, "requestOf">, id: number) =>
  app.requestOf(({ url, params }) => url === "/blocks/preview" && params.get("anilistId") === String(id));

async function openDialog(app: App, name = "One Piece") {
  app.find(`Options for ${name}`)?.focus();
  await app.click(`Options for ${name}`);
  await app.click("Never show this franchise");
}

async function block(app: App) {
  await openDialog(app);
  (await previewOf(app, 1)).flush(preview());
  await settle();
  await app.click("Block 3 shows");
  await listOf(app, []);
  const request = await app.requestOf({ url: "/blocks", method: "POST" });
  request.flush(entry(), { status: 201, statusText: "Created" });
  await app.shows("“ONE PIECE” is blocked.");
  return request;
}

beforeEach(() => vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible"));
afterEach(() => vi.restoreAllMocks());

describe("blocking a franchise", () => {
  it("shows what it covers, and that it changes nothing in Sonarr", async () => {
    const app = await openSeason();
    await openDialog(app);
    const request = await previewOf(app, 1);
    expect(request.request.urlWithParams).toBe("/blocks/preview?anilistId=1&year=2026&season=fall");
    expect(app.find("Block")?.getAttribute("aria-disabled")).toBe("true");
    request.flush(preview());
    await settle();
    const text = app.query("app-block-dialog")?.textContent.replace(/\s+/g, " ");
    expect(text).toContain("“ONE PIECE”: 3 shows");
    expect(text).toContain("These 2 are in Fall 2026: One Piece TV One Piece Fan Letter TV");
    expect(text).toContain("Nothing changes in Sonarr or Radarr. Sonarr has “One Piece”, and keeps it.");
    app.http.expectNone(({ url }) => url === "/blocks/preview");
  });

  it("takes the shows out of every tab at once, keeps the focus near, and can be undone", async () => {
    const app = await openSeason();
    const request = await block(app);
    expect(request.request.body).toEqual({ anilistId: 1 });
    expect(titles()).toEqual(["Frieren"]);
    expect(app.find("Shows 1")).toBeDefined();
    expect(document.activeElement?.textContent).toContain("Frieren");
    expect(app.text()).not.toContain("Not found");
    // The server knows of some more, such as the movie.
    const [first, , third, fourth] = SHOWS;
    (await app.requestOf(FALL)).flush(season([blocked(first), blocked(SHOWS[1]), third, blocked(fourth)]));
    await settle();
    expect(titles()).toEqual(["Frieren"]);
    expect(app.find("Movies 0")).toBeDefined();

    await app.click("Undo");
    (await app.requestOf({ url: "/blocks", method: "GET" })).flush({ entries: [entry()] } satisfies BlockList);
    (await app.requestOf({ url: "/blocks/1", method: "DELETE" })).flush(null);
    (await app.requestOf(FALL)).flush(season(SHOWS));
    await settle();
    expect(titles().sort()).toEqual(["Frieren", "One Piece", "One Piece Fan Letter"]);
  });

  it("is not undone by a season that was loading meanwhile", async () => {
    const app = await openSeason();
    await block(app);
    const stale = await app.requestOf(FALL);
    await app.click("Undo");
    (await app.requestOf({ url: "/blocks", method: "GET" })).flush({ entries: [entry()] } satisfies BlockList);
    (await app.requestOf({ url: "/blocks/1", method: "DELETE" })).flush(null);
    await settle();
    expect(titles()).toHaveLength(3);
    stale.flush(season([blocked(SHOWS[0]), blocked(SHOWS[1]), SHOWS[2]]));
    // It is asked again, since that answer is from before.
    (await app.requestOf(FALL)).flush(season(SHOWS));
    await settle();
    expect(titles()).toHaveLength(3);
    await new Promise((resolve) => setTimeout(resolve, 20));
    app.http.expectNone(FALL);
  });

  it("offers a larger franchise, but blocks it only if that is chosen", async () => {
    const app = await openSeason();
    await openDialog(app);
    const looking = preview({ wider: { status: "looking-up" } });
    (await previewOf(app, 1)).flush(looking);
    await settle();
    expect(app.text()).toContain("This may be only a part of its franchise.");
    // Nobody has to wait for it.
    expect(app.find("Block 3 shows")?.getAttribute("aria-disabled")).not.toBe("true");
    const franchise = { anilistId: 50, name: "All Pieces", showCount: 134, moreCount: 131 };
    (await previewOf(app, 1)).flush(preview({ wider: { status: "complete", franchise } }));
    await app.shows("All of All Pieces 134 shows");
    const [narrow, wide] = document.querySelectorAll<HTMLInputElement>("app-block-dialog input");
    expect(narrow.checked).toBe(true);
    wide.click();
    await settle();
    // Its preview is called after the show that it starts from.
    const shows = Array.from({ length: 134 }, (_, index) => covered(index + 1, `Show ${index + 1}`));
    (await previewOf(app, 50)).flush(preview({ anilistId: 50, name: "Piece: The First", shows, wider: { status: "looking-up" } }));
    await settle();
    expect(app.query("app-block-dialog h3")?.textContent).toBe("“All Pieces”: 134 shows");
    expect(app.query("app-block-dialog [role=status]")?.textContent).toContain("All Pieces has 134 shows");
    expect(app.text()).not.toContain("Piece: The First");
    await app.click("Block 134 shows");
    await listOf(app, []);
    const request = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(request.request.body).toEqual({ anilistId: 50 });
    app.http.expectNone(({ url }) => url === "/blocks/preview");
  });

  it("stops asking when the dialog is closed", async () => {
    const app = await openSeason();
    await openDialog(app);
    const request = await previewOf(app, 1);
    await app.click("Cancel");
    expect(request.cancelled).toBe(true);
    expect(document.activeElement).toBe(app.find("Options for One Piece"));
  });

  it("says why it doesn't know what belongs to it, and why it was not blocked", async () => {
    const app = await openSeason();
    await openDialog(app);
    (await previewOf(app, 1)).flush({ message: "AniList does not answer." }, { status: 502, statusText: "Bad" });
    await app.shows("What belongs to it could not be loaded. AniList does not answer.");
    app.find("Try again")?.focus();
    await app.click("Try again");
    expect(document.activeElement?.textContent).toBe("Never show this franchise?");
    (await previewOf(app, 1)).flush(preview());
    await settle();
    await app.click("Block 3 shows");
    await listOf(app, []);
    const full = { message: "The block list is full." };
    (await app.requestOf({ url: "/blocks", method: "POST" })).flush(full, { status: 409, statusText: "Conflict" });
    await app.shows("It was not blocked. The block list is full.");
    expect(titles()).toHaveLength(3);
  });

  it("loads the season again once the franchise is known completely", async () => {
    const app = await openSeason();
    await openDialog(app);
    const lookup = { status: "looking-up" } as const;
    (await previewOf(app, 1)).flush(preview({ lookup, wider: lookup }));
    await app.shows("3 shows so far");
    await app.click("Block");
    await listOf(app, []);
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"], shouldAdvanceTime: true });
    try {
      const request = app.http.expectOne({ url: "/blocks", method: "POST" });
      request.flush(entry({ lookup }), { status: 201, statusText: "Created" });
      await settle();
      (await app.requestOf(FALL)).flush(season(SHOWS.map(blocked)));
      await vi.advanceTimersByTimeAsync(3_100);
      (await app.requestOf({ url: "/blocks", method: "GET" })).flush({ entries: [entry()] } satisfies BlockList);
      await app.requestOf(FALL);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("blocked shows", () => {
  const start = { ...SHOWS[0], blockedBy: { ...by, reason: "The franchise was blocked with this show." } };
  const shows = [start, blocked(SHOWS[1]), SHOWS[2], blocked(SHOWS[3])];

  it("are nowhere but in their own view, with the reason", async () => {
    const app = await openSeason(shows, "?q=piece");
    expect(titles()).toEqual([]);
    expect(app.find("Movies 0")).toBeDefined();
    expect(app.text()).not.toContain("See 1");
    await app.click("Clear the search");
    await app.click("2 blocked");
    expect(titles()).toEqual(["One Piece", "One Piece Fan Letter"]);
    expect(app.text()).toContain('Blocked with ONE PIECE. It is a sequel of "One Piece".');
    // This is where it starts, so that says it all.
    expect(app.text()).not.toContain("was blocked with this show");
    // Nothing else is to be done with them.
    expect(app.find("Options for One Piece")).toBeUndefined();
    expect(app.text()).not.toContain("Fix match");
  });

  it("can be shown one at a time, which can be undone", async () => {
    const app = await openSeason(shows, "?view=blocked");
    await app.click("Show this one anyway: One Piece Fan Letter");
    (await app.requestOf({ url: "/blocks/1/exceptions/2", method: "PUT" })).flush(entry());
    await app.shows("“One Piece Fan Letter” is listed again.");
    expect(titles()).toEqual(["One Piece"]);
    (await app.requestOf(FALL)).flush(season([shows[0], SHOWS[1], SHOWS[2]]));
    await settle();
    await app.click("Undo");
    (await app.requestOf({ url: "/blocks/1/exceptions/2", method: "DELETE" })).flush(entry());
    await app.shows("“One Piece Fan Letter” is blocked with “ONE PIECE” again.");
    expect(titles()).toHaveLength(2);
  });

  it("are loaded again if they were unblocked somewhere else", async () => {
    const app = await openSeason(shows, "?view=blocked");
    await app.click("Show this one anyway: One Piece Fan Letter");
    const gone = { message: "The block list has no such entry." };
    (await app.requestOf({ url: "/blocks/1/exceptions/2", method: "PUT" })).flush(gone, { status: 404, statusText: "Gone" });
    await app.shows("“ONE PIECE” is not on the block list any more.");
    expect(app.text()).not.toContain("still blocked");
    (await app.requestOf(FALL)).flush(season(SHOWS));
    await settle();
    expect(titles()).toEqual([]);
    expect(app.find("2 blocked")).toBeUndefined();
  });

  it("can all be unblocked, and undoing that brings back the exceptions", async () => {
    const app = await openSeason(shows, "?view=blocked");
    await app.click("Unblock ONE PIECE");
    const exceptions = [{ anilistId: 7, title: "Seven" }];
    (await app.requestOf({ url: "/blocks", method: "GET" })).flush({ entries: [entry({ exceptions })] } satisfies BlockList);
    (await app.requestOf({ url: "/blocks/1", method: "DELETE" })).flush(null);
    await app.shows("“ONE PIECE” is no longer blocked.");
    expect(titles()).toEqual([]);
    await app.click("Undo");
    const adding = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(adding.request.body).toEqual({ anilistId: 1 });
    adding.flush(entry(), { status: 201, statusText: "Created" });
    (await app.requestOf({ url: "/blocks/1/exceptions/7", method: "PUT" })).flush(entry({ exceptions }));
    await app.shows("“ONE PIECE” is blocked again.");
  });
});

describe("the settings", () => {
  async function openSettings(entries: BlockEntry[]) {
    const app = await openApp("/settings");
    (await app.requestOf("/blocks")).flush({ entries } satisfies BlockList);
    await settle();
    return app;
  }

  it("explain how to block one", async () => {
    const app = await openSettings([]);
    expect(app.text()).toContain("Nothing is blocked. If you never want to see a franchise, open the menu");
  });

  it("list them, how far they are known, and their exceptions", async () => {
    const app = await openSettings([
      entry({ exceptions: [{ anilistId: 7, title: "Seven" }] }),
      entry({ id: 2, name: "Two", showCount: 1, lookup: { status: "error", message: "AniList is down." } }),
      entry({ id: 3, name: "Three", lookup: { ...checked, refreshError: "AniList was down." } }),
      entry({ id: 4, name: "Four", lookup: { status: "looking-up" } }),
    ]);
    expect(app.text()).toContain("ONE PIECE3 shows · Last checked Dec 27, 2026");
    expect(app.text()).toContain("Two1 show so far Not everything that belongs to it is known. AniList is down.");
    expect(app.text()).toContain("New shows may be missing, because the last check failed. AniList was down.");
    expect(app.text()).toContain("Four3 shows so far · Still looking up");
    await app.click("Block it too: Seven");
    (await app.requestOf({ url: "/blocks/1/exceptions/7", method: "DELETE" })).flush(entry());
    await app.shows("“Seven” is blocked with “ONE PIECE” again.");
  });

  it("remove one, which can be undone", async () => {
    const app = await openSettings([entry()]);
    await app.click("Remove ONE PIECE");
    expect(document.activeElement?.textContent).toBe("Blocked franchises");
    (await app.requestOf({ url: "/blocks", method: "GET" })).flush({ entries: [entry()] } satisfies BlockList);
    (await app.requestOf({ url: "/blocks/1", method: "DELETE" })).flush(null);
    (await app.requestOf({ url: "/blocks", method: "GET" })).flush({ entries: [] } satisfies BlockList);
    await app.shows("Nothing is blocked.");
    expect(app.find("Undo")).toBeDefined();
  });
});

it("a show can be blocked although nothing was found for it", async () => {
  const app = await openSeason([{ ...show(2, "Fan Letter", unmatched), media: media(2, "Fan Letter") }]);
  await openDialog(app, "Fan Letter");
  await previewOf(app, 2);
});

describe("a larger franchise that is found after blocking", () => {
  const franchise = { anilistId: 50, name: "All Pieces", showCount: 134, moreCount: 131 };
  const part = entry({ wider: { status: "complete", franchise } });
  const whole = entry({ id: 50, name: "All Pieces", showCount: 134 });
  const all = Array.from({ length: 134 }, (_, index) => covered(index + 1, `Show ${index + 1}`));
  const created = { status: 201, statusText: "Created" };
  const previewAll = async (app: Pick<App, "requestOf">, overrides: Partial<Preview> = {}) => {
    (await previewOf(app, 50)).flush(preview({ anilistId: 50, name: "All Pieces", shows: all, ...overrides }));
    await settle();
  };

  it("is offered in the notice while that is there", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"], shouldAdvanceTime: true });
    try {
      const app = await openSeason();
      await openDialog(app);
      const looking = { status: "looking-up" } as const;
      (await previewOf(app, 1)).flush(preview({ wider: looking }));
      await settle();
      await app.click("Block 3 shows");
      await listOf(app, []);
      const request = await app.requestOf({ url: "/blocks", method: "POST" });
      request.flush(entry({ wider: looking }), { status: 201, statusText: "Created" });
      await app.shows("“ONE PIECE” is blocked.");
      await vi.advanceTimersByTimeAsync(3_100);
      await listOf(app, [part]);
      await app.shows("“ONE PIECE” is blocked. All Pieces has 131 more shows.");
      await app.click("Block all");
      await previewAll(app);
      await listOf(app, [part]);
      const widening = await app.requestOf({ url: "/blocks", method: "POST" });
      expect(widening.request.body).toEqual({ anilistId: 50, replaces: 1 });
      widening.flush(whole, { status: 201, statusText: "Created" });
      await app.shows("“All Pieces” is blocked.");
      expect(titles()).toEqual(["Frieren"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("can be blocked in the settings, and undone", async () => {
    const app = await openApp("/settings");
    await listOf(app, [{ ...part, name: "Mine", hasOwnName: true }]);
    expect(app.text()).toContain("All Pieces has 131 more shows.");
    await app.click("Block all of them: All Pieces");
    expect(document.activeElement?.textContent).toBe("Blocked franchises");
    await previewAll(app);
    await listOf(app, [{ ...part, name: "Mine", hasOwnName: true }]);
    const widening = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(widening.request.body).toEqual({ anilistId: 50, replaces: 1 });
    widening.flush(whole, { status: 201, statusText: "Created" });
    await listOf(app, [whole]);
    await app.shows("“All Pieces” is blocked.");
    await app.click("Undo");
    const undoing = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(undoing.request.body).toEqual({ anilistId: 1, replaces: 50, name: "Mine" });
    undoing.flush(part, { status: 201, statusText: "Created" });
    await app.shows("Only “Mine” is blocked again.");
  });

  it("can't be undone if something on the list covered it, which would be deleted", async () => {
    const app = await openApp("/settings");
    const other = entry({ id: 60, name: "Everything", showCount: 300 });
    await listOf(app, [part, other]);
    await app.click("Block all of them: All Pieces");
    await previewAll(app);
    await listOf(app, [part, other]);
    (await app.requestOf({ url: "/blocks", method: "POST" })).flush(other);
    await app.shows("“All Pieces” is blocked with “Everything”, which was on the list already.");
    expect(app.find("Undo")).toBeUndefined();
  });

  it("takes the place of a part that was blocked before, when it is chosen on another card", async () => {
    const app = await openSeason([blocked(SHOWS[0]), SHOWS[1], SHOWS[2]]);
    await openDialog(app, "One Piece Fan Letter");
    const wider = { status: "complete", franchise } as const;
    (await previewOf(app, 2)).flush(preview({ anilistId: 2, name: "Fan Letter", wider }));
    await app.shows("All of All Pieces 134 shows");
    document.querySelectorAll<HTMLInputElement>("app-block-dialog input")[1].click();
    await previewAll(app, { blockedBy: by });
    expect(app.text()).toContain("A part of it is blocked already, with “ONE PIECE”. This takes its place.");
    await app.click("Block 134 shows");
    // The offer was declined, and the show that it starts from is an exception.
    const exceptions = [{ anilistId: 1, title: "One Piece" }];
    await listOf(app, [entry({ exceptions })]);
    const request = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(request.request.body).toEqual({ anilistId: 50, replaces: 1 });
    request.flush(whole, created);
    await app.shows("“All Pieces” is blocked.");
    expect(titles()).toEqual([]);

    await app.click("Undo");
    const undoing = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(undoing.request.body).toEqual({ anilistId: 1, replaces: 50 });
    undoing.flush(part, created);
    (await app.requestOf({ url: "/blocks/1/exceptions/1", method: "PUT" })).flush(entry({ exceptions }));
    // It stays declined.
    (await app.requestOf({ url: "/blocks/1/wider", method: "DELETE" })).flush(entry());
    await app.shows("Only “ONE PIECE” is blocked again.");
  });

  it("takes the place of several parts", async () => {
    const app = await openApp("/settings");
    const second = entry({ id: 2, name: "Second" });
    await listOf(app, [part, second]);
    await app.click("Block all of them: All Pieces");
    // The second one covers the show from which all of it starts.
    await previewAll(app, { blockedBy: { ...by, id: 2 } });
    await listOf(app, [part, second]);
    const first = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(first.request.body).toEqual({ anilistId: 50, replaces: 1 });
    first.flush(second);
    const next = await app.requestOf({ url: "/blocks", method: "POST" });
    expect(next.request.body).toEqual({ anilistId: 50, replaces: 2 });
    next.flush(whole, created);
    await app.shows("“All Pieces” is blocked. It takes the place of 2 entries.");
    expect(app.find("Undo")).toBeUndefined();
  });

  it("is not offered again after a no", async () => {
    const app = await openApp("/settings");
    await listOf(app, [part]);
    await app.click("No, thanks: All Pieces");
    (await app.requestOf({ url: "/blocks/1/wider", method: "DELETE" })).flush(entry());
    await listOf(app, [entry()]);
    expect(app.text()).not.toContain("more shows");
  });
});
