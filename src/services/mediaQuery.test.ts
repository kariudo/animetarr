import { describe, expect, it } from "vitest";

import { anichartQuery } from "./graphQLQuery";
import { mediaByIdQuery } from "./mediaQuery";

const count = (text: string, character: string) => text.split(character).length - 1;

describe("mediaByIdQuery", () => {
  it("asks for one show, with the fields of the season query", () => {
    expect(mediaByIdQuery).toContain("media(id: $id, type: ANIME, isAdult: false) {");
    expect(count(mediaByIdQuery, "{")).toBe(count(mediaByIdQuery, "}"));
    // Every field that the season query asks for, at the top level of a show.
    for (const field of ["idMal", "synonyms", "countryOfOrigin", "relations {", "airingSchedule("]) {
      expect(anichartQuery).toContain(field);
      expect(mediaByIdQuery).toContain(field);
    }
  });
});
