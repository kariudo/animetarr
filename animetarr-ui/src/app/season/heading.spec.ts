import type { Media, ShowMatch, ShowResult } from "@api";
import { describe, expect, it } from "vitest";

import { openApp, settle } from "../../testing/app";
import { chosen, described, doubtful, matched, matchedMovie, media, movie, season, show, unmatched } from "../../testing/shows";
import { distinguish, headingOf, isLegible, nameOf, type Named, seasonTextOf, textOf } from "./heading";
import { arrange, type ListOptions } from "./show-list";

const listed = (one: ShowResult) => ({ ...one, isReported: false });
const heading = (one: Named) => {
  const { title, season: number, detail } = headingOf(one);
  return [title, number, detail];
};

describe("what a show is called", () => {
  it("is the title of its match once that is certain", () => {
    expect(heading(show(1, "Sousou no Frieren 2", matched(9, "Frieren", 2)))).toEqual(["Frieren", "Season 2", ""]);
    expect(heading(show(1, "Extra", matched(9, "Frieren", 0)))).toEqual(["Frieren", "Specials", "Extra"]);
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

describe("what a show is about", () => {
  const about = (match: ShowMatch, description: string | null, continuity: Media["continuity"] = "sequel"): ShowResult => ({
    ...show(1, "Elf 2", described(match, "An elf travels after the king is dead.")),
    media: media(1, "Elf 2", { description, continuity }),
  });
  const story = "She meets the demon, who was her father.";

  it("is the text of the series, if there is one", () => {
    expect(textOf(about(matched(9, "Elf", 2), story))).toEqual({
      text: "An elf travels after the king is dead.",
      source: "TheTVDB",
      isSuggestion: false,
    });
    expect(textOf(about(matchedMovie("matched"), story))).toMatchObject({ source: "TMDB", isSuggestion: false });
    expect(textOf(about(doubtful(9), story))).toMatchObject({ source: "TheTVDB", isSuggestion: true });
    for (const match of [unmatched, matched(9, "Elf", 2)]) {
      const own = { text: story, source: "AniList", isSuggestion: false };
      expect(textOf({ ...about(unmatched, story), match })).toEqual(own);
    }
  });

  it("is that of AniList if the user said that the match is wrong", () => {
    expect(textOf({ ...about(matched(9, "Elf", 2), story), isReported: true }).source).toBe("AniList");
  });

  it("has what AniList says about the season apart, unless that adds nothing", () => {
    const season = (...[match, text, continuity]: Parameters<typeof about>) => seasonTextOf(about(match, text, continuity));
    const sequel = matched(9, "Elf", 2);
    expect(season(sequel, story)).toEqual({ label: "About this season", text: story, isSpoiler: true, isRetelling: false });
    expect(season(matched(9, "Elf", 0), story)?.label).toBe("About this special");
    // The second half of a first season.
    expect(season(matched(9, "Elf", 1), story)?.label).toBe("About this season");
    const retelling = { label: "AniList's description", text: story, isSpoiler: false, isRetelling: true };
    expect(season(matched(9, "Elf", 1), story, "new")).toEqual(retelling);
    expect(season(matchedMovie("matched"), story, "new")).toEqual(retelling);
    for (const continuity of ["sequel", "spin-off"] as const) {
      expect(season(matchedMovie("matched"), story, continuity)).toEqual({
        label: "About this movie",
        text: story,
        isSpoiler: true,
        isRetelling: false,
      });
    }
    expect(season(matched(9, "Elf", 1), "An elf travels after the king is dead.", "new")).toBeUndefined();
    for (const text of [
      null,
      "The second season of Elf!",
      "Third season of Elf.\n\n(Source: Somewhere)",
      "The second cour of the third season of Elf.",
      "The final season of Elf.",
      "Sequel to Elf.",
      "The second season of Dr. ELF.",
      "An elf travels, after the king is dead.",
    ]) {
      expect(season(sequel, text)).toBeUndefined();
    }
    expect(season(sequel, "The second season of Elf.\n\nNote: It is made by someone else.")).toBeDefined();
    expect(season(sequel, "The second season of Elf. She finds her father.")).toBeDefined();
    expect(season(sequel, "Sequel to “Elf.” She finds her father.")).toBeDefined();
    expect(season(sequel, null)).toBeUndefined();
  });

  it("is AniList's text for a first season if the other one says next to nothing", () => {
    const long = "An elf travels. ".repeat(10);
    const sourceOf = (show: ShowResult, description: string) =>
      textOf({ ...show, match: described(show.match, description) }).source;
    const first = about(matched(9, "Elf", 1), long, "new");
    expect(sourceOf(first, "Upcoming entry in the Elf series.")).toBe("AniList");
    expect(seasonTextOf({ ...first, match: described(first.match, "Upcoming entry in the Elf series.") })).toBeUndefined();
    expect(sourceOf(first, "x".repeat(100))).toBe("TheTVDB");
    expect(sourceOf(about(matched(9, "Elf", 1), "Not much longer than it.", "new"), "Upcoming entry in it.")).toBe("TheTVDB");
    for (const other of [
      about(matched(9, "Elf", 2), long, "new"),
      about(matched(9, "Elf", 1), long, "sequel"),
      about(matched(9, "Elf", 1), long, "spin-off"),
      about(doubtful(9, "Elf", 1), long, "new"),
      about(matchedMovie("matched"), long, "new"),
    ]) {
      expect(sourceOf(other, "Upcoming entry.")).not.toBe("AniList");
    }
  });

  it("has both texts to judge a guess by", () => {
    expect(seasonTextOf(about(doubtful(9, "Elf", 1), story, "new"))).toEqual({ label: "About “Elf 2”", text: story, isSpoiler: false, isRetelling: false });
    expect(seasonTextOf(about(doubtful(9, "Elf", 2), story))?.isSpoiler).toBe(true);
  });
});

describe("a season that AniList counts differently", () => {
  const detail = (title: string, season: number, onTheTVDB: string, romaji?: string) => {
    const { detail } = headingOf({
      media: media(1, title, romaji ? { title: { english: title, romaji, native: null } } : {}),
      match: matched(9, onTheTVDB, season),
    });
    return detail;
  };

  it.each([
    ["Elf Season 2", 1, "Elf"],
    ["Elf 2nd Season", 1, "Elf"],
    ["Elf Second Season", 4, "Elf"],
    ["Elf 2", 1, "Elf"],
    ["Elf III", 2, "Elf"],
    ["Elf Cour 2", 1, "Elf"],
    ["Elf Season 2 Part 2", 2, "Elf"],
    ["ELF RUN 1st STAGE", 6, "Elf"],
    ["Elf Mini Anime", 0, "Elf"],
  ])("is shown with its title there: %s as season %i", (title, season, onTheTVDB) => {
    expect(detail(title, season, onTheTVDB)).toBe(title);
  });

  it.each([
    ["Elf", 1, "Elf"],
    ["Elf Season 2", 2, "Elf"],
    ["Elf 2nd Season", 2, "Elf"],
    ["Elf II", 2, "Elf"],
    ["Elf: The War Arc", 4, "Elf"],
    ["Elf No. 8", 1, "Elf No. 8"],
    ["Elf 100", 1, "Elf"],
    ["Elf X", 1, "The Elf"],
    ["Elf II: The Cup", 5, "Elf II"],
    ["Elf Season 2", 1, "Elf Season 2"],
  ])("isn't there if nothing is odd: %s as season %i of %s", (title, season, onTheTVDB) => {
    expect(detail(title, season, onTheTVDB)).toBe("");
  });

  it("can be only in the Japanese title", () => {
    expect(detail("Elf", 1, "The Elf", "Erufu 2nd Season")).toBe("Erufu 2nd Season");
    expect(detail("Elf", 2, "The Elf", "Erufu 2nd Season")).toBe("");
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
  const ids = (change: Partial<ListOptions>, kept?: Parameters<typeof arrange>[2]) =>
    arrange(shows, { ...options, ...change }, kept).shows.map((one) => one.media.id);

  it("is sorted by what is shown, except for what was just changed", () => {
    expect(ids({})).toEqual([3, 1, 2, 4]);
    expect(ids({}, new Map([[1, listed(show(1, "Zoku Alpha", unmatched))]]))).toEqual([3, 2, 4, 1]);
  });

  it("is searched by every title", () => {
    expect(ids({ query: "zoku" })).toEqual([1]);
    expect(ids({ query: "alpha" })).toEqual([3, 1]);
    expect(ids({ query: "third" })).toEqual([4]);
    expect(ids({ query: "delta" })).toEqual([4]);
  });
});

describe("the season on a card", () => {
  it.each([
    ["a later one", matched(9, "Elf", 2), "Elf Season 2", "Season 2"],
    ["the specials", matched(9, "Elf", 0), "Elf Specials", "Specials"],
    ["one that is not known", matched(9, "Elf", null), "Elf Season not known", undefined],
    ["none, for a movie", matchedMovie("matched"), "On TMDB", undefined],
  ])("is seen before the format, but read with the title: %s", async (_, match, name, chip) => {
    const app = await openApp("/dashboard/2026/fall");
    (await app.requestOf("/seasons/2026/fall")).flush(season([show(1, "Elf", match)]));
    await settle();
    expect(app.query("article h2")?.textContent.replace(/\s+/g, " ").trim()).toBe(name);
    const [first] = app.query("article .facts")?.children ?? [];
    expect(first.getAttribute("aria-hidden")).toBe(chip ? "true" : null);
    if (chip) expect(first.textContent).toBe(chip);
    else expect(first.classList).toContain("category");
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

    app.find("Options for Finale, season 2")?.focus();
    await app.click("Options for Finale, season 2");
    const panel = app.query("[role=dialog]");
    const parts = [...(panel?.querySelectorAll("dd") ?? [])].map((part) => part.textContent.replace(/\s+/g, " ").trim());
    expect(parts).toEqual(["The End Owari", "Finale on TheTVDB, season 2", "95% sure The dates agree."]);
    expect(app.find("Finale on TheTVDB")?.getAttribute("href")).toBe("https://www.thetvdb.com/dereferrer/series/9");
    panel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
    await settle();
    expect(app.query("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(app.find("Options for Finale, season 2"));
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

  it("leads to what gives away more than the card", async () => {
    const story = "Now <b>she</b> meets the demon.";
    const match = described(matched(9, "Elf", 2), "An elf travels.");
    const app = await openSeason([{ ...show(1, "Elf 2", match), media: media(1, "Elf 2", { description: story, continuity: "sequel" }) }]);
    expect(app.query("article .description")?.textContent).toContain("An elf travels.");
    expect(app.text()).not.toContain("meets the demon");

    await app.click("More about Elf, season 2");
    await app.shows("From TheTVDB, about the whole series");
    const details = () => app.query("mat-dialog-container details");
    expect(details()?.hasAttribute("open")).toBe(false);
    expect(details()?.querySelector("summary")?.textContent).toContain("may give away what happened before");
    await app.click("Close");

    app.find("Options for Elf, season 2")?.focus();
    await app.click("Options for Elf, season 2");
    await app.click("About this season");
    await app.shows("From AniList");
    expect(details()?.hasAttribute("open")).toBe(true);
    expect(document.activeElement).toBe(details()?.querySelector("summary"));
    // Plain text, whatever is in it.
    expect(details()?.textContent).toContain(story);
    await app.click("Close");
    expect(document.activeElement).toBe(app.find("Options for Elf, season 2"));
  });

  it("doesn't have AniList's text for a new show, which is folded up in the details", async () => {
    const match = described(matched(9, "Elf"), "An elf travels after the king is dead.");
    const app = await openSeason([{ ...show(1, "Elf", match), media: media(1, "Elf", { description: "She was at his side for ten years." }) }]);
    await app.click("Options for Elf");
    expect(app.query(".panel")?.textContent).not.toContain("description");
    document.querySelector<HTMLElement>(".cdk-overlay-backdrop")?.click();
    await app.click("More about Elf");
    await app.shows("AniList's description");
    const details = app.query("mat-dialog-container details");
    expect(details?.hasAttribute("open")).toBe(false);
    expect(details?.textContent).toContain("She was at his side for ten years.");
    expect(details?.textContent).not.toContain("give away");
  });

  it("warns of what gives away the story before a movie", async () => {
    const match = described(matchedMovie("matched"), "They meet again.");
    const about = { description: "She is the singer, as the last one told.", continuity: "sequel" } as const;
    const app = await openSeason([{ ...show(1, "Elf", match), media: media(1, "Elf", about) }]);
    app.query("article .description button")?.click();
    await app.shows("About this movie");
    const details = app.query("mat-dialog-container details");
    expect(details?.hasAttribute("open")).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toContain("may give away what happened before");
  });

  it("isn't there for a guess, whose card says what its text is about", async () => {
    const app = await openSeason([show(1, "Elf 2", described(doubtful(9, "Elf"), "An elf travels."))]);
    expect(app.query("article .description p")?.textContent.trim()).toBe("Suggested series: An elf travels.");
    await app.click("More about Elf 2");
    await app.shows("From TheTVDB, about the suggested series “Elf”");
    expect(app.query("mat-dialog-container details")?.hasAttribute("open")).toBe(true);
  });

  it("says that the user chose it", async () => {
    const app = await openSeason([show(1, "Frieren", chosen(9, "Frieren"))]);
    await app.click("Options for Frieren");
    expect(app.query("[role=dialog]")?.textContent).toContain("You chose it.");
  });
});
