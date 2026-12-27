import { describe, expect, it } from "vitest";

import { commonBeginning, compareTitles, isTooShort, mainTitle, normalizeTitle, parseTitle, plainTitle } from "./titles";

describe("normalizeTitle", () => {
  it.each([
    ["MURCIÉLAGO", "murcielago"],
    ["Let's Go! Karaoke？", "lets go karaoke"],
    ["ＴＳＵＧＵＭＩ　ＰＲＯＪＥＣＴ", "tsugumi project"],
    ["Mera×Death & Co.", "mera x death and co"],
    // The marks of these letters are not accents.
    ["ガールズ＆パンツァー", "ガールズ and パンツァー"],
    ["느린 장마", "느린 장마"],
  ])("%s", (title, expected) => {
    expect(normalizeTitle(title)).toBe(expected);
  });
});

describe("parseTitle", () => {
  it.each([
    ["Blue Box Season 2", "blue box", 2, undefined],
    ["Shangri-La Frontier 3rd season", "shangri la frontier", 3, undefined],
    ["Asura S2", "asura", 2, undefined],
    ["The Final Season", "the final season", undefined, undefined],
    ["Kaiju No. 8 Season 2", "kaiju no 8", 2, undefined],
    ["One Punch Man Season 3 Part 2", "one punch man", 3, 2],
    ["The Misfit of Demon King Academy II (Cour 2)", "the misfit of demon king academy ii", undefined, 2],
    ["Chitose Is in the Ramune Bottle 2nd Cour", "chitose is in the ramune bottle", undefined, 2],
    ["黒岩メダカに私の可愛いが通じない 第2期", "黒岩メダカに私の可愛いが通じない", 2, undefined],
    ["ゆるキャン△ SEASON３", "ゆるキャン", 3, undefined],
    ["镇魂街 第五季", "镇魂街", 5, undefined],
    ["四十二 第十二季", "四十二", 12, undefined],
    ["ラーメン赤猫 其の二", "ラーメン赤猫", undefined, 2],
    ["魔法の姉妹ルルットリリィ 第2クール", "魔法の姉妹ルルットリリィ", undefined, 2],
    ["Kaiju No. 8", "kaiju no 8", undefined, undefined],
    // Its number does not count the seasons.
    ["斗破苍穹 年番4", "斗破苍穹", undefined, undefined],
  ])("%s", (title, base, season, part) => {
    expect(parseTitle(title)).toMatchObject({ base, season, part });
  });

  it.each([
    ["Overlord IV", "overlord", 4],
    ["Mu Shen Ji 5", "mu shen ji", 5],
    ["狂王2", "狂王", 2],
    ["Mob Psycho 100", "mob psycho 100", undefined],
    ["Steins;Gate 0", "steins gate 0", undefined],
  ])("takes the number of %s for a season only if it is a sequel", (title, base, season) => {
    expect(parseTitle(title, true)).toMatchObject({ base, season });
    expect(parseTitle(title)).toMatchObject({ base: normalizeTitle(title), isNumbered: false });
  });
});

describe("compareTitles", () => {
  it.each([
    ["Ramen Aka Neko", "Ramen Akaneko"],
    ["Koukou Seikatsu", "Kōkō Seikatsu"],
    ["Magic Knight Rayearth (2026)", "Magic Knight Rayearth"],
    ["厨病激発ボーイ (TV)", "厨病激発ボーイ"],
    ["怪獣８号", "怪獣8号"],
  ])("sees that %s is %s", (a, b) => {
    expect(compareTitles(a, b).score).toBe(1);
  });

  it("does not take an OVA for the show that it belongs to", () => {
    expect(compareTitles("A Show (OVA)", "A Show")).toEqual({ score: 0, prefix: "theirs" });
    expect(compareTitles("A Show", "A Show (OVA)")).toEqual({ score: 0, prefix: "ours" });
    expect(compareTitles("A Show (OVA)", "A Show (OVA)").score).toBe(1);
  });

  it("tells a longer title from a similar one", () => {
    expect(compareTitles("Mercedes", "Mercedes and the Waning Moon").prefix).toBe("ours");
    expect(compareTitles("鬼滅の刃 柱稽古編", "鬼滅の刃").prefix).toBe("theirs");
    expect(compareTitles("Star Gate", "Starfleet").prefix).toBeUndefined();
    expect(compareTitles("Fool Night", "Flavortown Food Fight").score).toBeLessThan(0.6);
  });

  it("finds nothing in common with a title that is only punctuation", () => {
    expect(compareTitles("!!!", "???")).toEqual({ score: 0 });
  });
});

it.each([
  ["WIXOSS DIVA(A)LIVE", "wixoss diva a live"],
  ["厨病激発ボーイ (TV)", "厨病激発ボーイ"],
  ["怪獣８号", "怪獣8号"],
  ["Youkai Watch ♪", "youkai watch"],
  ["Occultic;Nine", "occultic nine"],
  ["Frieren: Beyond Journey's End", undefined],
])("searches for %s as %s too", (title, expected) => {
  expect(plainTitle(title)).toBe(expected);
});

it("finds the main title and the common beginning", () => {
  expect(mainTitle("Tokyo Revengers: Chibi Reve")).toBe("Tokyo Revengers");
  expect(mainTitle("Laid-Back Camp")).toBeUndefined();
  expect(commonBeginning("Demon Slayer: Hashira Arc", "Demon Slayer: Hanabi Arc")).toBe("demon slayer");
  expect(commonBeginning("百妖谱·洛阳篇", "百妖谱 司府篇")).toBe("百妖谱");
  expect(commonBeginning("Star", "Start")).toBeUndefined();
});

it("knows titles that say too little", () => {
  expect(["SBR", "!", "狂"].filter(isTooShort)).toHaveLength(3);
  expect(["Bless", "火旺"].filter(isTooShort)).toEqual([]);
});
