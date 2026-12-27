import { describe, expect, it } from "vitest";

import { anilistShow } from "../testing/anilistShow";
import { anichartMediaSchema, GetTitle } from "./AnichartMedia";

// AniList returns null for titles it does not have.
const media = (english: string | null, romaji: string | null) => ({
  title: { english, romaji, native: "葬送のフリーレン" },
});

describe("GetTitle", () => {
  it("prefers English, then romaji, then the native title", () => {
    expect(GetTitle(media("Frieren", "Sousou no Frieren"))).toBe("Frieren");
    expect(GetTitle(media(null, "Sousou no Frieren"))).toBe("Sousou no Frieren");
    expect(GetTitle(media(null, null))).toBe("葬送のフリーレン");
  });
});

describe("anichartMediaSchema", () => {
  it("accepts nulls, ignores unknown fields and drops bad list entries", () => {
    const show = anilistShow(1, null, {
      genres: null,
      synonyms: ["One", null],
      description: null,
      coverImage: null,
      studios: null,
      externalLinks: [{ site: "X", url: "https://x.test" }, { site: 3 }],
      newField: true,
    });
    expect(anichartMediaSchema.parse(show)).toMatchObject({
      genres: [],
      synonyms: ["One"],
      externalLinks: [{ site: "X", url: "https://x.test" }],
    });
  });
});
