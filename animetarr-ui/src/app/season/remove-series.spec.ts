import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import type { SeriesInSonarr, SeriesRemoved, ShowResult, Status } from "@api";
import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
import { connections, matched, matchedMovie, season, seasonsAdded, show } from "../../testing/shows";
import { sizeText } from "./remove-dialog";

const series: SeriesInSonarr = { tvdbId: 9, title: "Sousou no Frieren", seasonCount: 2, fileCount: 28, sizeOnDisk: 45 * 1024 ** 3 };
const removed: SeriesRemoved = {
  outcome: "removed",
  tvdbId: 9,
  title: "Sousou no Frieren",
  files: "kept",
  message: "Removed Sousou no Frieren from Sonarr. Its files were kept.",
};
const both = () => [
  show(1, "Frieren", matched(9, "Frieren", 1), true, "monitored"),
  show(2, "Frieren 2", matched(9, "Frieren", 2), true, "monitored"),
];

async function openSeason(shows: ShowResult[], status: Partial<Status> = {}, query = "") {
  const app = await openApp(`/dashboard/2026/fall${query}`);
  (await app.requestOf("/seasons/2026/fall")).flush(season(shows));
  await settle();
  app.http.match(({ url }) => url === "/status").at(-1)?.flush(connections(status));
  await settle();
  return app;
}
type App = Awaited<ReturnType<typeof openSeason>>;

async function ask(app: App, about: Partial<SeriesInSonarr> = {}) {
  app.find("Options for Frieren")?.focus();
  await app.click("Options for Frieren");
  await app.click("Remove from Sonarr…");
  (await app.requestOf({ method: "GET", url: "/series/9" })).flush({ ...series, ...about });
  await settle();
}
const box = () => document.querySelector<HTMLInputElement>("app-remove-dialog input");
const removal = (app: App) => app.requestOf(({ method, url }) => method === "DELETE" && url === "/series/9");

describe("removing a series from Sonarr", () => {
  it("says what goes, keeps the files, and lets every season be added again", async () => {
    const app = await openSeason(both());
    await ask(app);
    const text = app.query("app-remove-dialog")?.textContent.replace(/\s+/g, " ");
    expect(text).toContain("Remove “Sousou no Frieren” from Sonarr?");
    expect(text).toContain("The whole series is removed, with all of its 2 seasons");
    expect(text).toContain("Delete the files too (28 files, 45 GiB)");
    expect(text).toContain("The files stay on the disk.");
    expect(document.activeElement).toBe(app.find("Cancel"));
    await app.click("Remove");
    const request = await removal(app);
    expect(request.request.params.get("deleteFiles")).toBe("false");
    request.flush(removed);
    await app.shows("Its files were kept.");
    expect(app.text()).not.toContain("In Sonarr");
    expect(document.activeElement).toBe(app.find("Options for Frieren"));

    await app.click("Options for Frieren");
    expect(app.find("Remove from Sonarr…")).toBeUndefined();
    expect(document.querySelectorAll("article button.add")).toHaveLength(2);
    await app.click("Add Frieren");
    (await app.requestOf({ method: "POST", url: "/series" })).flush(seasonsAdded(9));
    await app.shows("In Sonarr");
  });

  it("deletes files only if that is ticked, each time anew", async () => {
    const app = await openSeason(both());
    await ask(app);
    box()?.click();
    await settle();
    expect(app.query("app-remove-dialog")?.textContent).toContain("may be gone for good");
    expect(app.find("Remove")).toBeUndefined();
    await app.click("Cancel");
    app.http.expectNone(({ method }) => method === "DELETE");

    await ask(app);
    expect(box()?.checked).toBe(false);
    expect(app.find("Remove")).toBeDefined();
    box()?.click();
    await settle();
    await app.click("Remove and delete files");
    const request = await removal(app);
    expect(request.request.params.get("deleteFiles")).toBe("true");
    request.flush({ ...removed, files: "deleting", message: "Sonarr was told to delete its files too." });
    await app.shows("was told to delete its files too.");
  });

  it("doesn't offer to delete files if there are none", async () => {
    const app = await openSeason(both());
    await ask(app, { fileCount: 0, sizeOnDisk: 0 });
    expect(box()).toBeNull();
    expect(app.text()).toContain("Sonarr has no files of it.");
  });

  it("claims nothing if the answer is lost, and asks Sonarr again first", async () => {
    const app = await openSeason(both());
    await ask(app);
    box()?.click();
    await settle();
    await app.click("Remove and delete files");
    (await removal(app)).error(new ProgressEvent("error"));
    await app.shows("It is not known whether the series of “Frieren” was removed.");
    expect(app.find("Remove")?.getAttribute("aria-disabled")).toBe("true");
    (await app.requestOf({ method: "GET", url: "/series/9" })).flush(series);
    await settle();
    expect(box()?.checked).toBe(false);
    expect(app.find("Remove")?.getAttribute("aria-disabled")).not.toBe("true");
    expect(app.query("article")?.textContent).toContain("In Sonarr");
  });

  it("tells the result also if the browser has closed the dialog meanwhile", async () => {
    const app = await openSeason(both());
    const removeAndLeave = async () => {
      await ask(app);
      await app.click("Remove");
      const request = await removal(app);
      // As the Back button does.
      TestBed.inject(MatDialog).closeAll();
      await settle();
      expect(app.query("app-remove-dialog")).toBeNull();
      return request;
    };
    (await removeAndLeave()).flush({ message: "Sonarr refused." }, { status: 422, statusText: "" });
    await app.shows("The series of “Frieren” was not removed. Sonarr refused.");
    (await removeAndLeave()).flush(removed);
    await app.shows("Its files were kept.");
    expect(document.querySelectorAll("article button.add")).toHaveLength(2);
  });

  it("closes if the series is gone already", async () => {
    const app = await openSeason(both());
    await app.click("Options for Frieren");
    await app.click("Remove from Sonarr…");
    const gone = { message: "The series is not in Sonarr.", code: "series-not-in-library" };
    (await app.requestOf({ method: "GET", url: "/series/9" })).flush(gone, { status: 404, statusText: "" });
    await app.shows("The series is not in Sonarr any more.");
    expect(app.query("app-remove-dialog")).toBeNull();
    expect(app.find("Add Frieren")).toBeDefined();
  });

  it("is only there for a series in Sonarr, and disabled while Sonarr can't be used", async () => {
    const movie: ShowResult = { ...show(3, "Film", matchedMovie("matched"), true), libraryMovie: "monitored" };
    const down = { state: "unreachable", reason: "Sonarr could not be reached.", lastChecked: null } as const;
    const app = await openSeason([...both(), movie, show(4, "New")], { sonarr: down });
    for (const name of ["On TMDB", "New"]) {
      await app.click(`Options for ${name}`);
      expect(app.find("Never show this franchise")).toBeDefined();
      expect(app.find("Remove from Sonarr…")).toBeUndefined();
      document.querySelector<HTMLElement>(".cdk-overlay-transparent-backdrop")?.click();
      await settle();
    }
    await app.click("Options for Frieren");
    expect(app.find("Remove from Sonarr…")?.getAttribute("aria-disabled")).toBe("true");
    await app.click("Remove from Sonarr…");
    app.http.expectNone("/series/9");
  });
});

it("writes sizes as Sonarr does", () => {
  expect([0, 1536, 1024 ** 4 * 2.25].map(sizeText)).toEqual(["0 bytes", "1.5 KiB", "2.3 TiB"]);
});
