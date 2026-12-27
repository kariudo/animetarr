import type { HttpRequest } from "@angular/common/http";
import type { SeasonResult, ShowResult, Status } from "@api";
import { describe, expect, it, vi } from "vitest";

import { openApp, settle, until } from "../../testing/app";
import { connections, season, show } from "../../testing/shows";

const down: Status["sonarr"] = {
  state: "unreachable",
  reason: "Sonarr could not be reached (ECONNREFUSED).",
  lastChecked: "2026-12-27T12:00:00.000Z",
};
const library = { status: "error", message: "Sonarr could not be reached (ECONNREFUSED)." } as const;

const isStatus = ({ url }: HttpRequest<unknown>) => url === "/status";

async function openWith(status: Status, shows: ShowResult[] = [show(1, "Frieren")], overrides: Partial<SeasonResult> = {}) {
  const app = await openApp("/dashboard/2026/fall");
  (await app.requestOf("/seasons/2026/fall")).flush(season(shows, overrides));
  await settle();
  // Asked when the page opened, and again once the season was there.
  app.http.match(isStatus).at(-1)?.flush(status);
  await settle();
  return app;
}

describe("the connections", () => {
  it("are quiet when all is well, with the details one click away", async () => {
    const reason = "Sonarr could be newer.";
    const status = connections();
    const app = await openWith({ ...status, sonarr: { ...status.sonarr, reason } });
    expect(app.query("[role=alert]")).toBeNull();
    await app.click("Connections: all is well");
    await app.shows("Sonarr Connected");
    expect(app.text()).toContain("Version 4.0.1");
    expect(app.text()).toContain(reason);
    expect(app.text()).toContain("Radarr Not set up");
  });

  it("say what is wrong, and keep from adding", async () => {
    const app = await openWith(connections({ sonarr: down }), [show(1, "Frieren", undefined, null)], { library });
    expect(app.find("Connections: Problem with Sonarr")).toBeDefined();
    const alert = app.query("[role=alert]")?.textContent.replace(/\s+/g, " ");
    expect(alert).toContain("Nothing can be added to Sonarr at the moment.");
    expect(alert).toContain("It is not known which of these shows are already in Sonarr.");
    expect(alert?.split("ECONNREFUSED")).toHaveLength(2);
    const button = app.find("Add Frieren");
    expect(button?.getAttribute("aria-disabled")).toBe("true");
    button?.click();
    await settle();
    app.http.expectNone("/series");
  });

  it("are checked again, and then the season is up to date", async () => {
    const app = await openWith(connections({ sonarr: down }), [show(1, "Frieren", undefined, null)], { library });
    await app.click("Check again");
    const check = await app.requestOf(isStatus);
    expect(check.request.params.get("refresh")).toBe("true");
    check.flush(connections());
    (await app.requestOf("/seasons/2026/fall")).flush(season([show(1, "Frieren", undefined, true)]));
    await app.shows("In Sonarr");
    expect(app.query("[role=alert]")).toBeNull();
  });

  it("are looked at again by themselves while there is a problem", async () => {
    const timers = vi.spyOn(window, "setInterval");
    const timer = () => timers.mock.calls.find(([, delay]) => delay === 60_000)?.[0];
    const app = await openWith(connections());
    expect(timer()).toBeUndefined();
    await app.click("Add Frieren");
    (await app.requestOf("/series")).flush({ message: "No." }, { status: 502, statusText: "" });
    (await app.requestOf(isStatus)).flush(connections({ sonarr: down }));
    await app.shows("Nothing can be added");
    const look = timer();
    if (typeof look !== "function") throw new Error("There is no timer.");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    Reflect.apply(look, undefined, []);
    (await app.requestOf(isStatus)).flush(connections());
    await until("end of the problem", () => app.query("[role=alert]") === null || undefined);
  });

  it("say that they could not be checked", async () => {
    const app = await openApp("/dashboard/2026/fall");
    (await app.requestOf("/seasons/2026/fall")).flush(season([show(1, "Frieren")]));
    await settle();
    app.http.match(isStatus).at(-1)?.error(new ProgressEvent("error"));
    await app.click("Connections: Connections unknown");
    await app.shows("The connections could not be checked. Animetarr can't be reached.");
    expect(app.find("Add Frieren")?.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("are checked when an add fails because of Sonarr", async () => {
    const app = await openWith(connections());
    await app.click("Add Frieren");
    (await app.requestOf("/series")).flush({ message: "Sonarr could not be reached." }, { status: 502, statusText: "" });
    (await app.requestOf(isStatus)).flush(connections({ sonarr: down }));
    await app.shows("Nothing can be added to Sonarr at the moment.");
  });
});
