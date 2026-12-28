import type { ShowResult } from "@api";
import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
import { chosen, doubtful, matched, matchedMovie, media, movie, season, show } from "../../testing/shows";
import { distinguish, headingOf, isLegible, nameOf, type Named } from "./heading";
import { arrange, type ListOptions } from "./show-list";

const listed = (one: ShowResult) => ({ ...one, isReported: false });
const heading = (one: Named) => {
  const { title, season: number, detail } = headingOf(one);
  return [title, number, detail];
};

describe("what a show is called", () => {
  it("is the title of its match once that is certain", () => {
    expect(heading(show(1, "Sousou no Frieren 2", matched(9, "Frieren", 2)))).toEqual(["Frieren", "Season 2", ""]);
    expect(heading(show(1, "Extra", matched(9, "Frieren", 0)))).toEqual(["Frieren", "Specials", ""]);
    expect(heading(movie(1, "Eiga", matchedMovie("matched")))).toEqual(["On TMDB", "", ""]);
    expect(heading(show(1, "AniList", doubtful(9, "Guess")))).toEqual(["AniList", "", ""]);
    expect(heading({ ...show(1, "AniList", matched(9, "Wrong")), isReported: true })).toEqual(["AniList", "", ""]);
  });

  it("says that the season is not known, with the title that may tell", () => {
    const one = show(1, "Chikyuu no Latair Season 2", matched(9, "Latair the Earth", null));
    expect(heading(one)).toEqual(["Latair the Earth", "Season not known", "Chikyuu no Latair Season 2"]);
    expect(nameOf(one)).toBe("Latair the Earth (Chikyuu no Latair Season 2)");
  });

  it("is the title of AniList if the other one can't be read", () => {
    expect(heading(show(1, "Haru to Gen", matched(9, "ハルとゲン ～70歳、はじめての子育て～")))).toEqual(["Haru to Gen", "Season 1", ""]);
    expect(heading(show(1, "Aikatsu Season 2", matched(9, "アイカツ", 2)))).toEqual(["Aikatsu Season 2", "", ""]);
    expect(heading(show(1, "On AniList", matched(9, null)))).toEqual(["On AniList", "Season 1", ""]);
    expect(["アイカツスターズ！～星々のProgress～", "【OSHI NO KO】", "SPY×FAMILY", "Élan", "86", "怪獣8号"].map(isLegible)).toEqual(
      [false, true, true, true, true, false]
    );
  });

  it("tells apart those that would be called the same", () => {
    const shows = [
      show(1, "Frieren Part 1", matched(9, "Frieren", 2)),
      show(2, "Frieren Part 2", matched(9, "Frieren", 2)),
      show(3, "Frieren", matched(9, "Frieren", 1)),
      { ...show(4, "Twin", matched(4, "Twins")), media: media(4, "Twin", { startDate: { year: 2026, month: 11, day: 1 } }) },
      show(5, "Twin", matched(5, "Twins")),
    ].map(listed);
    expect(distinguish(shows).map(nameOf)).toEqual([
      "Frieren, season 2 (Frieren Part 1)",
      "Frieren, season 2 (Frieren Part 2)",
      "Frieren",
      "Twins (Nov 1, 2026)",
      "Twins (Oct 4, 2026)",
    ]);
  });
});

describe("the list", () => {
  const options: ListOptions = {
    tab: "shows",
    sort: "title",
    countries: ["jp"],
    hideAdded: false,
    query: "",
    genres: [],
  };
  const shows = [
    show(1, "Zoku Alpha", matched(1, "Alpha", 2)),
    show(2, "Beta", matched(2, "Beta")),
    show(3, "Alpha", matched(1, "Alpha", 1)),
    { ...show(4, "Gamma", doubtful(4, "Delta")), media: media(4, "Gamma", { synonyms: ["Third"] }) },
  ].map(listed);
  const ids = (change: Partial<ListOptions>, kept?: ReadonlyMap<number, string>) =>
    arrange(shows, { ...options, ...change }, kept).shows.map((one) => one.media.id);

  it("is sorted by what is shown, except for what was just changed", () => {
    expect(ids({})).toEqual([3, 1, 2, 4]);
    expect(ids({}, new Map([[1, "Zoku Alpha"]]))).toEqual([3, 2, 4, 1]);
  });

  it("is searched by every title", () => {
    expect(ids({ query: "zoku" })).toEqual([1]);
    expect(ids({ query: "alpha" })).toEqual([3, 1]);
    expect(ids({ query: "third" })).toEqual([4]);
    expect(ids({ query: "delta" })).toEqual([4]);
  });
});

describe("the menu of a certain match", () => {
  async function openSeason(shows: ShowResult[]) {
    const app = await openApp("/dashboard/2026/fall");
    (await app.requestOf("/seasons/2026/fall")).flush(season(shows));
    await settle();
    return app;
  }

  it("has what the card doesn't mention, and gives the focus back", async () => {
    const one = { ...show(1, "The End"), media: media(1, "The End", { title: { english: "The End", romaji: "Owari", native: null } }) };
    const match = { ...matched(9, "Finale", 2), reasons: ["The dates agree."] };
    const app = await openSeason([{ ...one, match }]);
    const card = app.query("article")?.textContent ?? "";
    expect(card).toContain("Finale Season 2");
    for (const text of ["Matched to", "The End", "Owari"]) expect(card).not.toContain(text);
    expect(app.text()).toContain("Matched with TheTVDB, shows from AniList");

    app.find("About the match of Finale, season 2")?.focus();
    await app.click("About the match of Finale, season 2");
    const panel = app.query("[role=dialog]");
    const parts = [...(panel?.querySelectorAll("dd") ?? [])].map((part) => part.textContent.replace(/\s+/g, " ").trim());
    expect(parts).toEqual(["The End Owari", "Finale on TheTVDB, season 2", "95% sure The dates agree."]);
    expect(app.find("Finale on TheTVDB")?.getAttribute("href")).toBe("https://www.thetvdb.com/dereferrer/series/9");
    panel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
    await settle();
    expect(app.query("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(app.find("About the match of Finale, season 2"));
  });

  it("is not the only place with the titles of AniList", async () => {
    const title = { english: "The End", romaji: "Owari", native: null };
    const trailer = { id: "abc_123-XYZ", site: "youtube", thumbnail: null };
    const app = await openSeason([{ ...show(1, "The End", matched(9, "Finale", 2)), media: media(1, "", { title, trailer }) }]);
    await app.click("More about Finale, season 2");
    await app.shows("AniList titles");
    const dialog = app.query("mat-dialog-container");
    expect(dialog?.querySelector("h2")?.textContent).toBe("Finale, season 2");
    for (const text of ["The End", "Owari"]) expect(dialog?.textContent).toContain(text);
    await app.click("Play the trailer");
    await app.shows("Some videos only play on YouTube itself.");
    expect([...document.querySelectorAll("mat-dialog-container h2")].at(-1)?.textContent).toBe("Finale, season 2");
  });

  it("says that the user chose it", async () => {
    const app = await openSeason([show(1, "Frieren", chosen(9, "Frieren"))]);
    await app.click("About the match of Frieren");
    expect(app.query("[role=dialog]")?.textContent).toContain("You chose it.");
  });
});
