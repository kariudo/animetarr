import { describe, expect, it } from "vitest";

import { type AnichartMedia, GetTitle } from "./AnichartMedia";

// AniList returns null for titles it does not have.
const media = (english: string | null, romaji: string | null) =>
  ({ title: { english, romaji, native: "葬送のフリーレン" } }) as AnichartMedia;

describe("GetTitle", () => {
  it("prefers English, then romaji, then the native title", () => {
    expect(GetTitle(media("Frieren", "Sousou no Frieren"))).toBe("Frieren");
    expect(GetTitle(media(null, "Sousou no Frieren"))).toBe("Sousou no Frieren");
    expect(GetTitle(media(null, null))).toBe("葬送のフリーレン");
  });
});
