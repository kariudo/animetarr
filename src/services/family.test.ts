import { describe, expect, it } from "vitest";

import { RECORDED } from "../testing/families";
import {
  familyOf,
  type FamilyShow,
  familyWords,
  growFamily,
  isCrossover,
  nameFamily,
  startFrom,
} from "./family";

const ONE_PIECE = 21;
const CONAN = 235;
const LUPIN = 1412;
const PRECURE = 603;
const LUPIN_VS_CONAN = 6115;

const family = (id: number, shows = RECORDED) => {
  const { members, missing, words } = familyOf(id, shows);
  expect(missing).toEqual([]);
  return { members, words, titles: [...members.values()].map(({ title }) => title) };
};
/** Members whose title doesn't show that they belong. */
const others = (id: number, name: RegExp) => family(id).titles.filter((title) => !name.test(title)).sort();

/** A show with only what the rules look at. */
const show = (id: number, title: string, ...relations: [string, number, string?][]): FamilyShow => ({
  id,
  format: "TV",
  title: { romaji: title, english: title, native: null },
  relations: {
    edges: relations.map(([relationType, other, name = `Show ${other}`]) => ({
      relationType,
      node: {
        id: other,
        format: "TV",
        title: { romaji: name, english: name, native: null },
        siteUrl: null,
        type: "ANIME",
      },
    })),
  },
});
const ids = (shows: FamilyShow[], start = 1) => [
  ...familyOf(start, new Map(shows.map((one) => [one.id, one]))).members.keys(),
];

describe("the family of a recorded show", () => {
  it("has the films, specials, recaps, spin-offs and the remake of One Piece", () => {
    const { titles } = family(ONE_PIECE);
    expect(titles).toHaveLength(66);
    expect(titles).toEqual(
      expect.arrayContaining([
        "One Piece Film: Red",
        "THE ONE PIECE",
        "ONE PIECE FAN LETTER",
        "One Piece Log: Fish-Man Island Saga",
        "MONSTERS: 103 Mercies Dragon Damnation",
        "CHOPPER's",
      ])
    );
    expect(others(ONE_PIECE, /one piece/i)).toEqual([
      "Backlight",
      "CHOPPER's",
      "CHOPPER's Season 2",
      // AniList calls it a part of the same video about One Piece.
      "Dragon Ball: Annecy Festival 60th Anniversary",
      "Fleeting Lullaby",
      "I'm invincible",
      "MONSTERS: 103 Mercies Dragon Damnation",
      "New Genesis",
      "The Great Tongari Island Treasure Hunting Adventure",
      "The World's Continuation",
      "Tot Musica",
      "Utakata Lullaby",
      "Where the Wind Blows",
    ]);
  });

  it("does not have what only shares characters or an event with it", () => {
    const { members } = family(ONE_PIECE);
    // Dragon Ball Z, Dragon Ball Super, Toriko, and a special with all of them.
    for (const id of [813, 21175, 10033, 106492]) expect(members.has(id)).toBe(false);
    expect(others(223, /dragon ball/i)).toEqual([]);
    expect(others(10033, /toriko/i)).toEqual([]);
  });

  it("keeps Conan and Lupin apart, which have two crossovers", () => {
    const conan = family(CONAN);
    expect(conan.members.has(LUPIN_VS_CONAN)).toBe(true);
    expect(conan.members.has(LUPIN)).toBe(false);
    expect(others(CONAN, /conan|case closed|kogoro/i)).toEqual(["Magic Kaito", "Magic Kaito 1412"]);

    const lupin = family(LUPIN);
    expect(lupin.members.has(LUPIN_VS_CONAN)).toBe(true);
    expect(lupin.members.has(CONAN)).toBe(false);
    expect(others(LUPIN, /lupin/i)).toEqual([]);
  });

  it("is only the crossover itself when it starts from one", () => {
    expect(family(LUPIN_VS_CONAN).titles).toEqual([
      "Lupin the 3rd Vs Detective Conan",
      "Lupin the 3rd Vs Detective Conan: The Movie",
    ]);
  });

  it("has the films that AniList only relates by their characters, if they have the name", () => {
    const { members, words } = family(PRECURE);
    expect(words.romaji).toEqual(["precure"]);
    expect(RECORDED.get(PRECURE)?.relations?.edges).toContainEqual(
      expect.objectContaining({ relationType: "CHARACTER" })
    );
    // Precure Miracle Universe, and Ojamajo Doremi, a show of the same studio.
    expect(members.has(106858)).toBe(true);
    expect(members.has(1486)).toBe(false);
    expect(others(PRECURE, /precure|glitter force/i)).toEqual([
      "Cure Miracle to Mofurun no Mahou Lesson",
      "Petit☆Dream Stars!: Let's La Cooking? Showtime!",
      "Watashi dake no Okosama Lunch",
    ]);
  });

  it("has nothing else that is called K or Monster", () => {
    expect(others(14467, /^K($|:)/)).toEqual([]);
    expect(family(19).titles).toEqual(["Monster"]);
  });

  it("does not join shows that meet in Isekai Quartet", () => {
    expect(others(20832, /overlord/i)).toEqual([]);
    expect(others(21355, /re:/i)).toEqual([]);
  });

  it("is the same from nearly every show of it", () => {
    for (const [start, most] of [[ONE_PIECE, 62], [CONAN, 66], [LUPIN, 58], [PRECURE, 60]]) {
      const all = [...family(start).members.keys()].sort();
      const same = all.filter((id) => {
        const { members } = familyOf(id, RECORDED);
        // Never more, whatever it starts from.
        const beyond = [...members.keys()].filter((one) => !all.includes(one));
        expect(beyond, `from ${id}`).toEqual([]);
        return members.size === all.length;
      });
      expect(same.length, `from ${start}`).toBeGreaterThanOrEqual(most);
    }
  });
});

describe("the rules", () => {
  it("follow a chain of any length, and both directions", () => {
    const shows = [show(1, "A", ["SEQUEL", 2]), show(2, "B", ["SEQUEL", 3]), show(3, "C"), show(4, "D", ["PREQUEL", 3])];
    expect(ids(shows)).toEqual([1, 2, 3, 4]);
  });

  it("go from a part to the whole only where the start is a part", () => {
    const shows = [
      show(1, "A", ["SIDE_STORY", 2]),
      show(2, "Both", ["PARENT", 1], ["PARENT", 3]),
      show(3, "B", ["SIDE_STORY", 2], ["SIDE_STORY", 4]),
      show(4, "B's film", ["PARENT", 3]),
    ];
    expect(ids(shows)).toEqual([1, 2]);
    expect(ids(shows, 4)).toEqual([4, 3, 2]);
    expect(ids(shows, 2)).toEqual([2]);
  });

  it("go up from a part of several seasons, also if others are between them", () => {
    const shows = [
      show(1, "Recap", ["PARENT", 2], ["PARENT", 4]),
      show(2, "S1", ["SEQUEL", 3]),
      show(3, "S2", ["SEQUEL", 4]),
      show(4, "S3"),
    ];
    expect(ids(shows).sort()).toEqual([1, 2, 3, 4]);
    // Without S2 it can't be told yet, so that is asked for.
    const some = new Map([1, 2, 4].map((id) => [id, shows[id - 1]]));
    expect(familyOf(1, some)).toMatchObject({ missing: [3] });
  });

  it("take an unclear relation if the other show calls it its parent, or has the name", () => {
    const unclear = (...back: [string, number][]) => [
      show(1, "Naruto", ["OTHER", 2, "Rock Lee"], ["OTHER", 3, "Naruto x Ninku"], ["CHARACTER", 4, "Jump Heroes"]),
      show(2, "Rock Lee", ...back),
      ...[5, 6].map((id) => show(id, `Naruto ${id}`, ["PARENT", 1])),
    ];
    expect(ids(unclear(["PARENT", 1])).sort()).toEqual([1, 2, 3, 5, 6]);
    expect(ids(unclear(["OTHER", 1])).sort()).toEqual([1, 3, 5, 6]);
  });

  it("don't go up from a show whose own relations are not known", () => {
    // A season lists show 3, and says nothing about the crossover 2 itself.
    const shows = [show(3, "B", ["SIDE_STORY", 2])];
    expect([...growFamily([startFrom(2)], shows).keys()]).toEqual([2]);
  });

  it("find new shows of a season through each other", () => {
    const known = familyOf(1, new Map([[1, show(1, "A")]]));
    const season = [show(9, "A 3", ["PREQUEL", 8]), show(8, "A 2", ["PREQUEL", 1]), show(7, "Z")];
    const members = growFamily(known.members.values(), season, known.words);
    expect([...members.keys()]).toEqual([1, 8, 9]);
    expect(members.get(9)?.via).toEqual({ id: 8, relation: "SEQUEL" });
  });
});

describe("familyWords", () => {
  const words = (...titles: string[]) =>
    familyWords(titles.map((romaji) => ({ romaji, english: null, native: null }))).romaji;

  it("are those of most titles, without what says nothing", () => {
    expect(words("Fate/Zero", "Fate/Apocrypha", "Fate/Extra", "Emiya-san")).toEqual(["fate"]);
    expect(words("The Movie", "The Movie 2")).toEqual([]);
    expect(words("K", "K: Return of Kings", "K: Missing Kings", "K 2")).toEqual([]);
    expect(words("Nisemonogatari", "Owarimonogatari")).toEqual([]);
  });
});

describe("what a family is a part of", () => {
  it("is found through similar titles only", () => {
    const shows = [
      show(1, "Pocket Pets Horizons", ["OTHER", 2, "Pocket Pets"], ["OTHER", 3, "Iolite"]),
      show(2, "Pocket Pets"),
      show(3, "Iolite"),
    ];
    expect(familyOf(1, new Map(shows.map((one) => [one.id, one]))).near).toMatchObject([{ id: 2 }]);
  });

  it.each([
    [["Dragon Ball", "Dragon Ball Super: Beerus"], ["dragon", "ball"], "Dragon Ball"],
    [["Yu-Gi-Oh! Duel Monsters", "Yu-Gi-Oh! VRAINS"], ["yu", "gi", "oh"], "Yu-Gi-Oh!"],
    [["The Apothecary Diaries", "The Apothecary Diaries Season 2"], ["apothecary", "diaries"], "The Apothecary Diaries"],
    [["Hunter x Hunter", "Hunter x Hunter: Phantom Rouge"], ["hunter", "x"], "Hunter x Hunter"],
    [["Re:ZERO -Starting Life-"], ["re", "zero", "starting", "life"], "Re:ZERO -Starting Life-"],
    [["Hell's Paradise: Jigokuraku", "Hell's Paradise Season 2"], ["hells", "paradise"], "Hell's Paradise"],
    [["Laid-Back Camp", "Laid-Back Camp Season 2"], ["camp"], "Laid-Back Camp"],
    [["Time Bokan", "Time Patrol Tai"], ["time"], "Time Bokan"],
    [["Please Teacher!", "Please Twins!"], ["please"], "Please Teacher!"],
    [["K", "K: SEVEN STORIES"], ["seven", "stories"], "K"],
    [["Sword Story 3rd Season", "Sword Story"], ["sword", "story"], "Sword Story"],
  ])("is called what the titles share, as the oldest series writes it: %s", (titles, english, name) => {
    // In another order, and with an older film.
    const members = titles.map((title, index) => startFrom(index + 2, title, "TV")).reverse();
    expect(nameFamily([...members, startFrom(1, "Some Film", "MOVIE")], { romaji: [], english })).toBe(name);
  });

  it("is called like the show that it starts from if the oldest series has another name", () => {
    const words = { romaji: [], english: [] };
    const oldest = { ...startFrom(1, "Tsubasa", "TV"), via: { id: 2, relation: "ALTERNATIVE" } };
    expect(nameFamily([startFrom(2, "xxxHOLiC", "TV"), oldest], words)).toBe("xxxHOLiC");
    expect(nameFamily([startFrom(2, "Tsubasa Tokyo Revelations", "OVA"), oldest], words)).toBe("Tsubasa");
  });

  it.each([
    [223, "Dragon Ball"],
    [ONE_PIECE, "ONE PIECE"],
    [CONAN, "Detective Conan"],
    [8888, "Code Geass: Akito the Exiled"],
    [14467, "K"],
  ])("names recorded families: %s", (id, name) => {
    const { members, words } = family(id);
    expect(nameFamily([...members.values()], words)).toBe(name);
  });

  it.each([
    ["Conan vs. Kid vs. Yaiba", ["yaiba"], true],
    ["NARUTO×NINKU", ["naruto"], true],
    ["Hunter x Hunter: Phantom Rouge", ["hunter", "x"], false],
    ["Yu-Gi-Oh! ARC-V", ["yu", "gi", "oh"], false],
  ])("knows a crossover by its title: %s", (title, english, expected) => {
    expect(isCrossover({ romaji: title, english: null, native: null }, { romaji: [], english })).toBe(expected);
  });
});
