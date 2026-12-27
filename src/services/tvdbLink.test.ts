import { describe, expect, it } from "vitest";

import { parseQuery } from "./tvdbLink";

describe("parseQuery", () => {
  it.each(["frieren", "Sousou no Frieren", "  a 1  ", "12345678901", "1.5", "-3", "thetvdb", "9 lives"])(
    "takes %j as a title",
    (text) => {
      expect(parseQuery(text)).toEqual({ type: "text", text: text.trim() });
    }
  );

  it("takes a number as an id or as a title", () => {
    expect(parseQuery(" 86 ")).toEqual({ type: "number", id: 86, text: "86" });
  });

  it.each(["0", "00", "2147483648", "9999999999"])("takes %s as a title, not as an id", (text) => {
    expect(parseQuery(text)).toEqual({ type: "text", text });
  });

  it.each([
    ["https://thetvdb.com/series/frieren", { type: "slug", slug: "frieren" }],
    ["HTTP://WWW.THETVDB.COM/series/Frieren", { type: "slug", slug: "frieren" }],
    ["thetvdb.com/series/frieren/", { type: "slug", slug: "frieren" }],
    ["www.thetvdb.com/series/frieren#top", { type: "slug", slug: "frieren" }],
    ["https://thetvdb.com/series/frieren/seasons/official/3", { type: "slug", slug: "frieren", season: 3 }],
    ["https://thetvdb.com/series/frieren/seasons/aired/0", { type: "slug", slug: "frieren", season: 0 }],
    ["https://thetvdb.com/series/frieren/seasons/default/2?x=1", { type: "slug", slug: "frieren", season: 2 }],
    ["https://thetvdb.com/series/frieren/allseasons/official", { type: "slug", slug: "frieren" }],
    // A slug first, since it can be a number as well.
    ["https://thetvdb.com/series/24", { type: "slug", slug: "24", orId: 24 }],
    ["https://thetvdb.com/series/0", { type: "slug", slug: "0" }],
    ["https://thetvdb.com/series/99999999999", { type: "slug", slug: "99999999999" }],
    ["https://thetvdb.com/series/24/seasons/official/2", { type: "slug", slug: "24", orId: 24, season: 2 }],
    ["https://thetvdb.com/dereferrer/series/81189", { type: "id", tvdbId: 81189 }],
    ["https://thetvdb.com/?tab=series&id=81189", { type: "id", tvdbId: 81189 }],
    ["https://thetvdb.com/index.php?tab=series&id=81189&lid=7", { type: "id", tvdbId: 81189 }],
  ])("reads the address %s", (address, reference) => {
    expect(parseQuery(address)).toMatchObject({ type: "reference", kind: "url", reference });
  });

  it("explains a season in an order that Sonarr does not use", () => {
    const query = parseQuery("https://thetvdb.com/series/frieren/seasons/dvd/2");
    expect(query).toMatchObject({ reference: { type: "slug", slug: "frieren" } });
    expect(JSON.stringify(query)).toContain("Sonarr does not use");
    expect(JSON.stringify(query)).not.toContain('"season"');
  });

  it.each([
    "https://example.com/series/frieren",
    "https://thetvdb.com.example.com/series/frieren",
    "https://example.com/?u=https://thetvdb.com/series/frieren",
    "https://user@example.com/thetvdb.com/series/x",
    "https://thetvdb.com@example.com/series/x",
    "https://thetvdb.com/movies/frieren",
    "https://thetvdb.com/series",
    "https://thetvdb.com/series/not valid!",
    "https://thetvdb.com/series/" + "a".repeat(101),
    "https://thetvdb.com/?tab=series&id=abc",
    "https://thetvdb.com/?tab=movie&id=5",
    "ftp://thetvdb.com/series/x",
    "javascript://thetvdb.com/series/x",
    "https://",
  ])("refuses %s", (address) => {
    expect(parseQuery(address)).toBeUndefined();
  });
});

it.each([
  ["https://www.themoviedb.org/movie/916224-suzume", 916224],
  ["themoviedb.org/movie/916224?language=de", 916224],
  ["https://www.themoviedb.org/tv/916224", undefined],
  ["https://www.themoviedb.org/movie/12a", undefined],
])("reads the movie in %s", (address, tmdbId) => {
  expect(parseQuery(address)).toEqual(
    tmdbId ? { type: "reference", kind: "url", reference: { type: "movie", tmdbId } } : undefined
  );
});
