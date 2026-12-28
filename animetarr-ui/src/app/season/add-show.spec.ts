import type { ShowResult, Status } from "@api";
import { describe, expect, it, vi } from "vitest";

import { openApp, settle } from "../../testing/app";
import {
  connections,
  matched,
  matchedMovie,
  movie,
  pickerSeries,
  candidate,
  doubtful,
  candidates,
  season,
  seasonsAdded,
  show,
} from "../../testing/shows";
import { SLOW_MS } from "./add-show";

const RADARR = { state: "connected", reason: null, lastChecked: null } as const;

async function openSeason(shows: ShowResult[], status: Partial<Status> = { radarr: RADARR }, query = "") {
  const app = await openApp(`/dashboard/2026/fall${query}`);
  (await app.requestOf("/seasons/2026/fall")).flush(season(shows, { movieLibrary: { status: "ok" } }));
  await settle();
  app.http.match(({ url }) => url === "/status").at(-1)?.flush(connections(status));
  await settle();
  const answer = async (body: object, error?: number) => {
    const request = await app.requestOf("/series");
    request.flush(body, error ? { status: error, statusText: "" } : undefined);
    await settle();
    return request.request.body as unknown;
  };
  return { ...app, answer };
}

const sequel = () => show(1, "Frieren", matched(9, "Frieren", 2));

describe("the seasons that are added", () => {
  it("are this one and the later ones, unless something else is chosen", async () => {
    const app = await openSeason([sequel()]);
    await app.click("Choose the seasons of Frieren, season 2");
    const items = [...document.querySelectorAll("[role=menuitem]")].map((item) => item.textContent.trim());
    expect(items).toEqual(["Season 2 and later ones", "Only season 2", "All seasons"]);
    await app.click("Only season 2");
    expect(await app.answer(seasonsAdded(9, { seasons: [2] }))).toEqual({ tvdbId: 9, season: 2, laterSeasons: false });
    expect(app.text()).toContain("In Sonarr");
    // The menu has given the focus back to its button, which is gone now.
    expect(document.activeElement?.textContent).toContain("In Sonarr");
  });

  it("don't include later ones if that is turned off first", async () => {
    const app = await openSeason([sequel(), show(2, "First", matched(8, "First", 1))]);
    const boxes = document.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    // Only the sequel has one: later seasons of a first season are expected.
    expect(boxes).toHaveLength(1);
    expect(boxes[0].checked).toBe(true);
    boxes[0].click();
    await settle();
    await app.click("Add Frieren, season 2");
    expect(await app.answer(seasonsAdded(9))).toEqual({ tvdbId: 9, season: 2, laterSeasons: false });
  });

  it("can be added to a series that Sonarr has without this one", async () => {
    const app = await openSeason([show(1, "Frieren", matched(9, "Frieren", 2), true, "not-listed")]);
    expect(app.text()).toContain("In Sonarr without season 2");
    await app.click("Add season 2 of Frieren");
    const added = seasonsAdded(9, { outcome: "seasons-added", seasons: [2] });
    expect(await app.answer(added)).toEqual({ tvdbId: 9, season: 2, laterSeasons: true });
    expect(app.text()).not.toContain("without season 2");
  });

  it("are asked for if it isn't known which one it is", async () => {
    const unknown = matched(9, "Frieren", null);
    const app = await openSeason([show(1, "Frieren", unknown)]);
    expect(app.find("Choose the seasons of Frieren")).toBeUndefined();
    await app.click("Add Frieren");
    (await app.requestOf("/matches/1/candidates")).flush(
      candidates(unknown, { currentSeries: pickerSeries(9, "Frieren") })
    );
    await app.shows("What do you want to add?");
    await app.shows("It is not known which season this is.");
    expect(app.find("Add")?.getAttribute("aria-disabled")).toBe("true");
    const wanted = document.querySelector<HTMLSelectElement>(".adds select");
    if (!wanted) throw new Error("There is nothing to choose.");
    wanted.value = "all";
    wanted.dispatchEvent(new Event("change"));
    await settle();
    await app.click("Add");
    // The match was certain, so there is nothing to save.
    app.http.expectNone("/matches/1");
    expect(await app.answer(seasonsAdded(9))).toEqual({ tvdbId: 9, allSeasons: true, laterSeasons: true });
  });

  it("leave out the specials if all were chosen, and then say so", async () => {
    const specials = matched(9, "Frieren", 0);
    const app = await openSeason([show(1, "Frieren", specials)]);
    await app.click("Add Frieren, specials");
    (await app.requestOf("/matches/1/candidates")).flush(
      candidates(specials, { currentSeries: pickerSeries(9, "Frieren") })
    );
    await settle();
    const wanted = document.querySelector<HTMLSelectElement>(".adds select");
    if (!wanted) throw new Error("There is nothing to choose.");
    wanted.value = "all";
    wanted.dispatchEvent(new Event("change"));
    await settle();
    await app.click("Add");
    await app.answer(seasonsAdded(9, { seasons: [1, 2] }));
    expect(app.query("article")?.textContent).toContain("In Sonarr, but specials not monitored");
    expect(app.find("Add Frieren, specials")).toBeDefined();
  });

  it("include the specials only if that was chosen", async () => {
    const specials = matched(9, "Frieren", 0);
    const app = await openSeason([show(1, "Frieren", specials)]);
    await app.click("Add Frieren, specials");
    (await app.requestOf("/matches/1/candidates")).flush(
      candidates(specials, { currentSeries: pickerSeries(9, "Frieren") })
    );
    await app.shows("many that have nothing to do with this show");
    const wanted = document.querySelector<HTMLSelectElement>(".adds select");
    if (!wanted) throw new Error("There is nothing to choose.");
    wanted.value = "only";
    wanted.dispatchEvent(new Event("change"));
    await settle();
    await app.click("Add");
    expect(await app.answer(seasonsAdded(9, { seasons: [0] }))).toEqual({
      tvdbId: 9,
      season: 0,
      confirmSpecials: true,
      laterSeasons: false,
    });
  });

  it("can be completed with later ones that have aired, one by one", async () => {
    const app = await openSeason([sequel(), show(2, "The next", matched(9, "Frieren", 3))]);
    await app.click("Add Frieren, season 2");
    await app.answer(seasonsAdded(9, { seasons: [2], releasedLaterSeasons: [3, 4], message: "Added it." }));
    await app.click("Add seasons 3 and 4");
    expect(app.find("Adding Frieren, season 3")).toBeDefined();
    expect(await app.answer(seasonsAdded(9, { seasons: [3] }))).toEqual({ tvdbId: 9, season: 3, laterSeasons: true });
    expect(app.find("Add Frieren, season 3")).toBeUndefined();
    await app.answer({ message: "Sonarr is busy.", code: "series-busy" }, 503);
    await app.shows("Season 4 of “Frieren, season 2” was not added. Sonarr is busy.");
  });

  it("can be completed with later ones that are not monitored", async () => {
    const app = await openSeason([sequel()]);
    await app.click("Choose the seasons of Frieren, season 2");
    await app.click("Only season 2");
    await app.answer(seasonsAdded(9, { offerLaterSeasons: true }));
    await app.click("Add later seasons");
    expect(await app.answer(seasonsAdded(9))).toEqual({ tvdbId: 9, season: 2, laterSeasons: true });
  });
});

describe("a season that can't be added yet", () => {
  const code = "season-not-listed";

  it("can be waited for", async () => {
    const app = await openSeason([sequel()]);
    await app.click("Add Frieren, season 2");
    await app.answer({ message: "Sonarr doesn't have season 2.", code, seasons: [1], canWait: true }, 409);
    expect(app.text()).toContain("“Frieren, season 2” was not added. Sonarr doesn't have season 2.");
    await app.click("Wait for it");
    const body = await app.answer(seasonsAdded(9, { outcome: "waiting", seasons: [], message: "It is not there yet." }));
    expect(body).toEqual({ tvdbId: 9, season: 2, laterSeasons: true, waitForSeason: true });
    expect(app.text()).toContain("It is not there yet.");
  });

  it("is only explained if waiting is of no use", async () => {
    const app = await openSeason([sequel()]);
    await app.click("Add Frieren, season 2");
    await app.answer({ message: "The series is gone.", code, seasons: [1], canWait: false }, 409);
    expect(app.text()).toContain("“Frieren, season 2” was not added. The series is gone.");
    expect(app.find("Wait for it")).toBeUndefined();
    expect(app.find("Add Frieren, season 2")).toBeDefined();
  });

  it("can be tried again when Sonarr is busy, and dismissed", async () => {
    const app = await openSeason([sequel()]);
    await app.click("Add Frieren, season 2");
    await app.answer({ message: "Sonarr is busy.", code: "series-busy" }, 503);
    await app.click("Try again");
    await app.answer({ message: "Sonarr is busy.", code: "series-busy" }, 503);
    await app.click("Dismiss");
    app.http.expectNone("/series");
  });
});

it("says that it is still working on it", async () => {
  const app = await openSeason([sequel()]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    app.find("Add Frieren, season 2")?.click();
    await vi.advanceTimersByTimeAsync(SLOW_MS);
  } finally {
    vi.useRealTimers();
  }
  await app.shows("Sonarr is still working on “Frieren, season 2”. That can take a minute or more.");
});

describe("adding a movie", () => {
  it("uses Radarr, and says what it does", async () => {
    const app = await openSeason([movie(1, "A Movie", matchedMovie("matched", "A Movie"))], undefined, "?tab=movies");
    expect(app.text()).toContain("TheTVDB and TMDB, shows from");
    expect(app.find("Choose the seasons of A Movie")).toBeUndefined();
    await app.click("Add A Movie");
    const request = await app.requestOf("/movies");
    expect(request.request.body).toEqual({ tmdbId: 5 });
    const message = "Added A Movie to Radarr, which looks for it once it is available.";
    request.flush({ outcome: "waiting", tmdbId: 5, title: "A Movie", searching: false, message });
    await app.shows(message);
    expect(app.query("article")?.textContent).toContain("In Radarr");
  });

  it("explains why Radarr refused it", async () => {
    const app = await openSeason([movie(1, "A Movie", matchedMovie("matched", "A Movie"))], undefined, "?tab=movies");
    await app.click("Add A Movie");
    const error = { message: "It is not monitored.", code: "movie-unmonitored" };
    (await app.requestOf("/movies")).flush(error, { status: 409, statusText: "" });
    await app.shows("“A Movie” was not added. It is not monitored.");
    expect(app.find("Add A Movie")).toBeDefined();
  });

  it("does not depend on Sonarr", async () => {
    const down = { state: "unreachable", reason: "It is down.", lastChecked: null } as const;
    const shows = [show(1, "Frieren"), movie(2, "A Movie", matchedMovie("matched", "A Movie"))];
    const app = await openSeason(shows, { sonarr: down, radarr: RADARR });
    expect(app.text()).toContain("Nothing can be added to Sonarr at the moment. It is down.");
    expect(app.text()).not.toContain("added to Radarr");
    expect(app.find("Add Frieren")?.getAttribute("aria-disabled")).toBe("true");
    await app.click("Movies 1");
    expect(app.text()).not.toContain("Nothing can be added");
    expect(app.find("Add A Movie")).toBeDefined();
    expect(app.find("Add A Movie")?.getAttribute("aria-disabled")).not.toBe("true");
  });
});

describe("when the list leaves out what was added", () => {
  const added = seasonsAdded(9, { seasons: [2], releasedLaterSeasons: [3], message: "Added it." });

  it("keeps the card for now, with the focus and the next step", async () => {
    const app = await openSeason([sequel()], undefined, "?added=hide");
    app.find("Add Frieren, season 2")?.focus();
    await app.click("Add Frieren, season 2");
    await app.answer(added);
    expect(app.query("article")?.textContent).toContain("In Sonarr");
    expect(document.activeElement?.textContent).toContain("In Sonarr");
    expect(app.find("Add season 3")).toBeDefined();
  });

  it("keeps the card in the list of those to review too", async () => {
    const app = await openSeason([show(1, "Frieren", doubtful(9))], undefined, "?view=review");
    await app.click("Add Frieren");
    (await app.requestOf("/matches/1/candidates")).flush(
      candidates(doubtful(9), { candidates: [candidate(9, "Frieren", 2)], currentSeries: pickerSeries(9, "Frieren") })
    );
    await settle();
    const seasons = document.querySelector<HTMLSelectElement>("app-match-option select");
    if (!seasons) throw new Error("There is no season to choose.");
    seasons.value = "2";
    seasons.dispatchEvent(new Event("change"));
    await settle();
    await app.click("Use this and add");
    (await app.requestOf({ url: "/matches/1", method: "PUT" })).flush(sequel());
    await settle();
    expect(app.query("article")?.textContent).toContain("Adding…");
    await app.answer(added);
    expect(app.query("article")?.textContent).toContain("In Sonarr");
    await app.click("Add season 3");
    expect(await app.answer(seasonsAdded(9, { seasons: [3] }))).toMatchObject({ season: 3 });
  });
});
