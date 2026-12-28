import { Clipboard } from "@angular/cdk/clipboard";
import { TestBed } from "@angular/core/testing";
import type { Media } from "@api";
import { describe, expect, it, vi } from "vitest";

import { openApp, settle } from "../../testing/app";
import { media, season, show } from "../../testing/shows";
import { IS_FRAMED } from "../core/framed";

const trailer = { id: "dQw4w9WgXcQ", site: "youtube", thumbnail: null };

async function openSeason(overrides: Partial<Media>) {
  const app = await openApp("/dashboard/2026/fall");
  (await app.requestOf("/seasons/2026/fall")).flush(season([{ ...show(1, "Frieren"), media: media(1, "Frieren", overrides) }]));
  await settle();
  return app;
}

describe("the trailer", () => {
  it("is loaded only while it is open, and tells YouTube no more than it needs", async () => {
    const app = await openSeason({ trailer });
    expect(app.query("iframe")).toBeNull();
    app.find("Play the trailer of Frieren")?.focus();
    await app.click("Play the trailer of Frieren");
    await app.shows("Open on YouTube");
    const player = app.query("iframe");
    expect(player?.getAttribute("src")).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0");
    expect(player?.getAttribute("referrerpolicy")).toBe("strict-origin");
    expect(player?.title).toBe("Trailer of Frieren");
    expect(app.find("Open on YouTube")?.getAttribute("href")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(app.find("Copy link")).toBeUndefined();
    await app.click("Close");
    expect(app.query("iframe")).toBeNull();
    expect(document.activeElement).toBe(app.find("Play the trailer of Frieren"));
  });

  it("is searched for if AniList has none that can be played", async () => {
    const app = await openSeason({ trailer: { ...trailer, id: "nonsense" } });
    expect(app.find("Play the trailer of Frieren")).toBeUndefined();
    expect(app.find("Look for a trailer of Frieren on YouTube")?.getAttribute("href")).toContain("search_query=Frieren%20pv");
  });

  it("has a link to copy in a frame, whose links may not work", async () => {
    TestBed.overrideProvider(IS_FRAMED, { useValue: true });
    const app = await openSeason({ trailer });
    const copy = vi.spyOn(TestBed.inject(Clipboard), "copy").mockReturnValue(true);
    await app.click("Play the trailer of Frieren");
    await app.click("Copy link");
    expect(copy).toHaveBeenCalledWith("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await app.shows("The link was copied.");
  });

  it("has the search to copy as well, if there is no trailer", async () => {
    TestBed.overrideProvider(IS_FRAMED, { useValue: true });
    const app = await openSeason({});
    const copy = vi.spyOn(TestBed.inject(Clipboard), "copy").mockReturnValue(true);
    await app.click("Look for a trailer of Frieren on YouTube");
    await app.shows("copy the link");
    expect(app.query("iframe")).toBeNull();
    expect(app.find("Search on YouTube")?.getAttribute("href")).toContain("search_query=Frieren%20pv");
    await app.click("Copy link");
    expect(copy).toHaveBeenCalledWith(expect.stringContaining("search_query=Frieren%20pv"));
  });
});

describe("the details", () => {
  it("have the whole description, and give the focus back", async () => {
    const app = await openSeason({ description: "Long story.\n\n~!She dies!~The end.", synonyms: ["Elf"], averageScore: 91, trailer });
    expect(app.text()).toContain("Score 91%");
    app.find("More about Frieren")?.focus();
    await app.click("More about Frieren");
    await app.shows("AniList titles");
    const text = app.query("app-details-dialog")?.textContent;
    expect(text).toContain("Long story.\n\nThe end.");
    expect(text).toContain("Elf");
    await app.click("Play the trailer");
    await app.shows("Open on YouTube");
    app.query("app-trailer-dialog button")?.click();
    await settle();
    expect(app.query("app-details-dialog")).not.toBeNull();
    await app.click("Close");
    expect(document.activeElement).toBe(app.find("More about Frieren"));
  });

  it("aren't needed to see that there is no score", async () => {
    const app = await openSeason({ popularity: 0 });
    expect(app.query(".number")).toBeNull();
    expect(app.text()).toContain("About it.");
  });
});
