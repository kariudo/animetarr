import type { DataLifetime } from "@api";
import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
import { connections, season, show } from "../../testing/shows";

async function open(dataLifetime: DataLifetime) {
  const app = await openApp("/dashboard/2026/fall");
  (await app.requestOf("/seasons/2026/fall")).flush(season([show(1, "Frieren")]));
  await settle();
  app.http.match(({ url }) => url === "/status").at(-1)?.flush(connections({ dataLifetime }));
  await settle();
  return app;
}

describe("the warning about data that is not kept", () => {
  it.each([
    ["container", "What you save is lost with the next update"],
    ["process", "What you save is lost whenever Animetarr stops"],
  ] as const)("is there if it only lasts as long as the %s", async (lifetime, text) => {
    const app = await open(lifetime);
    expect(app.text()).toContain(text);
    expect(app.find("How to keep your data")?.getAttribute("href")).toContain("#keeping-your-data");
  });

  it("isn't there with a volume", async () => {
    expect((await open("lasting")).find("How to keep your data")).toBeUndefined();
  });

  it("can be hidden for good, in this browser", async () => {
    const app = await open("container");
    await app.click("Don't show again");
    expect(app.text()).not.toContain("What you save is lost");
    expect(document.activeElement).toBe(app.query("h1"));
    expect(localStorage.getItem("dataWarning")).toBe("hidden");
  });
});
