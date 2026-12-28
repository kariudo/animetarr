import { describe, expect, it } from "vitest";

import { media } from "../../testing/shows";
import { detailsOf, linksOf, otherTitlesOf } from "./show-details";

const NOW = Date.UTC(2026, 11, 27);
const valueOf = (name: string, overrides: Parameters<typeof media>[2]) =>
  detailsOf(media(1, "A", overrides), NOW, "en").find((detail) => detail.name === name)?.value;

describe("the details of a show", () => {
  it("leave out what is not known", () => {
    const unknown = { status: null, genres: [], popularity: 0, countryOfOrigin: null, startDate: null };
    expect(detailsOf(media(1, "A", unknown), NOW, "en")).toEqual([{ name: "Format", value: "TV · 12 episodes · 24 min" }]);
  });

  it("are written for people", () => {
    expect(valueOf("Status", { status: "NOT_YET_RELEASED" })).toBe("Not aired yet");
    expect(valueOf("Status", { status: "SOMETHING_NEW" })).toBe("Something new");
    expect(valueOf("Source", { source: "LIGHT_NOVEL" })).toBe("Light novel");
    expect(valueOf("Score", { averageScore: null, meanScore: 71 })).toBe("71% on AniList");
    expect(valueOf("Popularity", { popularity: 12_345 })).toBe("12,345 users of AniList");
    expect(valueOf("Produced in", { countryOfOrigin: "TW" })).toBe("Taiwan");
    expect(valueOf("Produced in", { countryOfOrigin: "?" })).toBe("?");
  });

  it("have the next episode until it has aired", () => {
    const at = (time: number) => ({ nextAiringEpisode: { episode: 4, airingAt: time / 1000 } });
    expect(valueOf("Next episode", at(NOW + 3_600_000))).toContain("Episode 4 on Dec 2");
    expect(valueOf("Next episode", at(NOW - 1))).toBeUndefined();
  });

  it("list every other title once, in its language", () => {
    const title = { english: "Frieren", romaji: "Sousou no Frieren", native: "葬送のフリーレン" };
    expect(otherTitlesOf(media(1, "", { title, synonyms: ["Frieren", "Sousou no Frieren", "Frieren at the Funeral"] }), "Frieren")).toEqual([
      { title: "Sousou no Frieren", lang: "ja-Latn" },
      { title: "葬送のフリーレン", lang: "ja" },
      { title: "Frieren at the Funeral" },
    ]);
  });

  it("tell links with the same name apart, by as little of the address as it takes", () => {
    const externalLinks = [
      { site: "Official Site", url: "https://www.show.test/" },
      { site: "Official Site", url: "https://show-en.test/" },
      { site: "Twitter", url: "https://x.com/show" },
      { site: "Twitter", url: "https://x.com/show_en/" },
      { site: "Twitter", url: "https://x.com/show" },
      { site: "YouTube", url: "https://youtube.com/playlist?list=1" },
      { site: "YouTube", url: "https://youtube.com/playlist?list=2" },
    ];
    expect(linksOf(media(1, "A", { siteUrl: null, externalLinks })).map(({ name }) => name)).toEqual([
      "Official Site (show.test)",
      "Official Site (show-en.test)",
      "Twitter (x.com/show)",
      "Twitter (x.com/show_en)",
      "YouTube (youtube.com/playlist?list=1)",
      "YouTube (youtube.com/playlist?list=2)",
    ]);
  });

  it("link to its pages", () => {
    const externalLinks = [{ site: "Official Site", url: "https://show.test" }, { site: "X", url: null }];
    expect(linksOf(media(1, "A", { siteUrl: "https://anilist.co/anime/1", idMal: 2, externalLinks }))).toEqual([
      { name: "AniList", url: "https://anilist.co/anime/1" },
      { name: "MyAnimeList", url: "https://myanimelist.net/anime/2" },
      { name: "Official Site", url: "https://show.test" },
    ]);
  });
});
