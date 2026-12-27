// Runs the matcher on replies of AniList, TheTVDB and the mapping, recorded on
// 2026-12-27 and shortened to the fields and search results that matter.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  anichartMediaSchema,
  tvdbSeriesDetailsSchema,
  tvdbSeriesSchema,
} from "../models";
import { anilistShow } from "../testing/anilistShow";
import recorded from "../testing/fixtures/matching.json";
import { stubMatcher } from "../testing/stubMatcher";

const fixtures = z
  .object({
    shows: z.record(z.string(), z.looseObject({ id: z.number() })),
    mapping: z.record(
      z.string(),
      z.object({ tvdbId: z.number(), season: z.number().optional() })
    ),
    searches: z.record(z.string(), z.array(tvdbSeriesSchema)),
    series: z.record(z.string(), tvdbSeriesDetailsSchema.nullable()),
  })
  .parse(recorded);

function recordedAs<T>(replies: Record<string, T>, key: string): T {
  if (!(key in replies)) throw new Error(`Nothing was recorded for "${key}".`);
  return replies[key];
}

const matchRecorded = async (id: number, withMapping: boolean) => {
  const { matcher } = stubMatcher({
    mapping: withMapping ? fixtures.mapping : {},
    search: (query, year) => recordedAs(fixtures.searches, year ? `${query}|${year}` : query),
    series: (tvdbId) => recordedAs(fixtures.series, String(tvdbId)) ?? undefined,
  });
  const show = anichartMediaSchema.parse(anilistShow(id, null, fixtures.shows[id]));
  return (await matcher.matchAll([show]))[0];
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 27) });
  vi.spyOn(console, "debug").mockReturnValue();
});
afterEach(() => void vi.useRealTimers());

// "search" leaves out the mapping, although it has the show.
it.each<
  [
    id: number,
    mode: "all" | "search",
    title: string,
    status: string,
    confidence: number,
    method: string,
    tvdbId: number | null,
    season: number | null,
  ]
>([
  // Numbered sequels
  [189123, "all", "Blue Box Season 2", "matched", 95, "mapping", 429934, 2],
  [189123, "search", "Blue Box Season 2", "matched", 90, "search", 429934, 2],
  [195604, "search", "Black Clover Season 2", "matched", 90, "search", 331753, 2],
  [195516, "search", "The Apothecary Diaries Season 3", "matched", 90, "search", 431162, 3],
  [204363, "all", "SAKAMOTO DAYS Season 2", "matched", 90, "relation", 423732, 2],
  [189323, "all", "Shangri-La Frontier Season 3", "matched", 90, "relation", 421855, 3],
  // Sequels without a number
  [166240, "search", "Demon Slayer: Kimetsu no Yaiba Hashira Training Arc", "matched", 88, "search", 348545, 5],
  [199068, "all", "The Prince of Tennis II U-17 WORLD CUP: Final Member Selection Match", "matched", 90, "relation", 254899, 5],
  [210482, "all", "STEEL BALL RUN JoJo's Bizarre Adventure 2nd - 3rd STAGE", "matched", 90, "relation", 262954, 6],
  // Split cours
  [198727, "all", "Chitose Is in the Ramune Bottle 2nd Cour", "matched", 90, "mapping", 453057, 1],
  [204747, "all", "One Punch Man Season 3 Part 2", "matched", 90, "relation", 293088, 3],
  [151803, "search", "TIGER & BUNNY 2 Part 2", "matched", 90, "search", 246381, 2],
  // Shows without an English title, or that TheTVDB has under another one
  [219866, "all", "Isekai Douraku ni Akitara", "matched", 90, "search", 486140, 1],
  [220422, "all", "Mob-gao Reijou: Otomege Sekai no Akuyaku Reijou ni Tensei Shita noni Doushite Kou Natta", "matched", 90, "search", 486204, 1],
  [213457, "search", "Fool Night", "matched", 90, "search", 479566, 1],
  // Spin-offs, which are at most one of the specials
  [218532, "all", "Maomao no Hitorigoto 3rd Season", "needs-review", 73, "relation", 431162, 0],
  [188034, "all", "Girls und Panzer: Motto Love Love Sakusen desu!", "needs-review", 73, "relation", 262098, 0],
  [132467, "search", "Tokyo Revengers: Chibi Reve", "needs-review", 68, "search", 393478, null],
  [101083, "search", "Overlord: Ple Ple Pleiades 2", "matched", 90, "search", 424322, 2],
  // Shows that TheTVDB does not have
  [177636, "all", "NINJA SKOOLER Pilot Film", "unmatched", 0, "search", null, null],
  [214872, "all", "Wonder Drug", "unmatched", 0, "search", null, null],
  // Titles that are only found in another form
  [100654, "search", "Tomica Hyper Rescue Drive Head Kidou Kyuukyuu Keisatsu (ONA)", "matched", 90, "search", 327169, 2],
  // Chinese shows
  [168085, "all", "White Cat Legend 3", "matched", 90, "search", 380350, 3],
  [216620, "all", "Spiritual Realm Walker", "matched", 90, "search", 482135, 1],
  [221557, "all", "The Great Ruler 3", "needs-review", 80, "search", 434678, null],
  [205907, "all", "Huo Wang", "needs-review", 80, "search", 471440, 1],
  [101920, "search", "Soul Land", "matched", 90, "search", 342329, 1],
  // Remakes and other series with the same name
  [178868, "search", "Magic Knight Rayearth (2026)", "matched", 90, "search", 452013, 1],
  [155890, "search", "BARTENDER Glass of God", "matched", 90, "search", 426262, 1],
  [181951, "all", "Spice and Wolf: MERCHANT MEETS THE WISE WOLF Season 2", "matched", 90, "relation", 417147, 2],
  [97881, "search", "Cardcaptor Sakura: Clear Card", "matched", 90, "search", 454838, 1],
  [171630, "all", "THE ONE PIECE", "matched", 90, "search", 464521, 1],
  // Another year on TheTVDB
  [168564, "all", "ROLY POLY PEOPLES", "needs-review", 43, "search", 451895, 1],
  // Mapping entries that other dates on TheTVDB speak against
  [213020, "all", "Juuheisou-gata Joshikousei", "needs-review", 80, "mapping", 478865, 1],
  [209895, "all", "Jujutsu Kaisen: Shimetsu Kaiyuu - Kouhen", "needs-review", 80, "mapping", 377543, 3],
  // Mapping entries that are wrong by now
  [179876, "all", "DARK MACHINE THE ANIMATION", "matched", 90, "search", 480909, 1],
  [130777, "all", "Mewkledreamy Mix!", "matched", 90, "mapping", 376043, 2],
])("matches %i (%s): %s", async (id, mode, _title, status, confidence, method, tvdbId, season) => {
  const match = await matchRecorded(id, mode === "all");
  expect(match).toMatchObject({
    status,
    confidence,
    method,
    target: tvdbId === null ? null : { kind: "series", tvdbId, season },
  });
});

it("explains a match and keeps the other candidates", async () => {
  expect(await matchRecorded(195516, false)).toMatchObject({
    reasons: [
      'Same title, apart from the season: "The Apothecary Diaries", in more than one language.',
      "Season 3 started on 2026-10-02, like this show.",
    ],
    candidates: [
      { target: { tvdbId: 431162, season: 3 }, confidence: 90 },
      // A live-action series with the same name.
      { target: { tvdbId: 482073 }, title: "The Apothecary Diaries (2027)" },
    ],
  });
});
