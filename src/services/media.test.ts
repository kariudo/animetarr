import { expect, it } from "vitest";

import { anichartMediaSchema } from "../models";
import { anilistShow } from "../testing/anilistShow";
import { categoryOf, toMedia } from "./media";

const media = (overrides: object, title = "A Show") =>
  toMedia(anichartMediaSchema.parse(anilistShow(1, title, overrides)));
const related = (relationType: string, type = "ANIME") => ({
  relationType,
  node: { id: 2, title: null, siteUrl: null, type, format: "TV" },
});

it.each([
  ["TV", 24, "series"],
  ["TV", 15, "series"],
  ["TV", 14, "short"],
  ["TV", null, "series"],
  ["TV", 0, "series"],
  ["TV_SHORT", null, "short"],
  ["TV_SHORT", 24, "short"],
  ["ONA", 24, "web-series"],
  ["ONA", 5, "short"],
  ["OVA", 30, "ova"],
  ["OVA", 3, "short"],
  ["SPECIAL", null, "special"],
  ["SPECIAL", 2, "short"],
  ["MOVIE", 10, "movie"],
  ["MUSIC", 4, "music"],
  [null, null, "unknown"],
  [null, 5, "unknown"],
  ["HOLOGRAM", 24, "unknown"],
])("puts %s of %s minutes in %s", (format, duration, category) => {
  expect(categoryOf({ format, duration })).toBe(category);
});

it("tells new shows from sequels and spin-offs", () => {
  const continuity = (title: string, ...edges: object[]) =>
    media({ relations: { edges } }, title).continuity;
  expect(continuity("A Show")).toBe("new");
  expect(continuity("A Show", related("PREQUEL"), related("PARENT"))).toBe("sequel");
  expect(continuity("A Show: Mini", related("PARENT"))).toBe("spin-off");
  expect(continuity("A Show Season 2")).toBe("sequel");
  expect(continuity("A Show The Final Season")).toBe("sequel");
  expect(continuity("A Show Season 1 Part 2")).toBe("sequel");
  expect(continuity("A Show Season 1")).toBe("new");
  expect(continuity("A Show Part 1")).toBe("new");
  expect(continuity("A Show Final Season Part 1")).toBe("sequel");
  expect(continuity("A Show The Final Season Part 2")).toBe("sequel");
  // The manga that it is based on doesn't make it a sequel, nor does a remake.
  expect(continuity("A Show", related("PREQUEL", "MANGA"), related("ALTERNATIVE"))).toBe("new");
});

it("returns only what is safe and useful", () => {
  const shown = media({
    description: "<i>Text</i><br>",
    trailer: { id: "vfXg_Jy38AE", site: "youtube", thumbnail: null },
    externalLinks: [
      { site: "Official Site", url: "https://show.test/" },
      { site: "Bad", url: "javascript:alert(1)" },
    ],
    relations: { edges: [related("SOURCE", "MANGA"), related("SEQUEL")] },
  });
  expect(shown).toMatchObject({
    description: "Text",
    trailer: { id: "vfXg_Jy38AE", site: "youtube" },
    externalLinks: [{ site: "Official Site" }],
    relations: { edges: [{ relationType: "SEQUEL" }] },
  });
  expect(shown).not.toHaveProperty("rankings");
  expect(media({ description: "<br>" }).description).toBeNull();
});

it.each([
  ["youtube", "vfXg_Jy38AE", "vfXg_Jy38AE"],
  ["youtube", "/vfXg_Jy38AE", "vfXg_Jy38AE"],
  ["youtube", "8TXDk-isqLE ", "8TXDk-isqLE"],
  ["youtube", "https://www.youtube.com/watch?v=plPW5GA1HOQ", "plPW5GA1HOQ"],
  ["youtube", "https://www.youtube.com/watch?t=5&v=plPW5GA1HOQ&list=x", "plPW5GA1HOQ"],
  ["youtube", "https://youtu.be/plPW5GA1HOQ?si=abc", "plPW5GA1HOQ"],
  ["youtube", "https://www.youtube.com/@channel", undefined],
  ["youtube", "abc", undefined],
  ["youtube", 'plPW5GA1HOQ"onload', undefined],
  ["youtube", null, undefined],
  ["dailymotion", "x7tfm2d", "x7tfm2d"],
  ["dailymotion", "https://www.dailymotion.com/video/x7tfm2d", undefined],
  [null, "vfXg_Jy38AE", undefined],
])("finds the id of a trailer on %s in %j", (site, id, expected) => {
  const { trailer } = media({ trailer: { id, site, thumbnail: `https://i.ytimg.com/vi/${id}/x.jpg` } });
  expect(trailer?.id).toBe(expected);
  if (trailer && site === "youtube") {
    expect(trailer.thumbnail).toBe(`https://i.ytimg.com/vi/${expected}/hqdefault.jpg`);
  }
});

it.each([
  ["https://s2.dmcdn.net/a.jpg", "https://s2.dmcdn.net/a.jpg"],
  ["javascript:alert(1)", null],
  [null, null],
])("has the thumbnail %s of another site as %s", (thumbnail, expected) => {
  expect(media({ trailer: { id: "x8abc", site: "dailymotion", thumbnail } }).trailer).toEqual({
    id: "x8abc",
    site: "dailymotion",
    thumbnail: expected,
  });
});
