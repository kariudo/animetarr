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
  // The manga that it is based on doesn't make it a sequel, nor does a remake.
  expect(continuity("A Show", related("PREQUEL", "MANGA"), related("ALTERNATIVE"))).toBe("new");
});

it("returns only what is safe and useful", () => {
  const shown = media({
    description: "<i>Text</i><br>",
    trailer: { id: "abc", site: "youtube", thumbnail: null },
    externalLinks: [
      { site: "Official Site", url: "https://show.test/" },
      { site: "Bad", url: "javascript:alert(1)" },
    ],
    relations: { edges: [related("SOURCE", "MANGA"), related("SEQUEL")] },
  });
  expect(shown).toMatchObject({
    description: "Text",
    trailer: { id: "abc", site: "youtube" },
    externalLinks: [{ site: "Official Site" }],
    relations: { edges: [{ relationType: "SEQUEL" }] },
  });
  expect(shown).not.toHaveProperty("rankings");
  expect(media({ trailer: { id: "abc", site: null, thumbnail: null } }).trailer).toBeNull();
  expect(media({ description: "<br>" }).description).toBeNull();
});
