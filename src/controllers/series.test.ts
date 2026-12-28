import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Sonarr } from "../services/sonarr";
import { type FakeSeries, fakeSonarr } from "../testing/fakeSonarr";
import { listen, type StubReply } from "../testing/stubServer";
import { errorHandler } from "./errors";
import { series } from "./series";

beforeEach(() => {
  for (const method of ["warn", "error"] as const) vi.spyOn(console, method).mockReturnValue();
});

/** A series that its owner has set up with care. */
const customised = (changes: Partial<FakeSeries> = {}): FakeSeries => ({
  id: 3,
  tvdbId: 5,
  title: "Re:ZERO",
  monitored: true,
  monitorNewItems: "none",
  qualityProfileId: 2,
  path: "/other/Custom Name",
  rootFolderPath: "/other",
  tags: [1, 4],
  seriesType: "standard",
  seasonFolder: false,
  somethingNew: { from: "a later version" },
  seasons: [
    { seasonNumber: 0, monitored: false },
    { seasonNumber: 1, monitored: false, statistics: { totalEpisodeCount: 25, episodeFileCount: 3 } },
    { seasonNumber: 2, monitored: true, extra: "kept" },
    { seasonNumber: 3, monitored: false },
  ],
  ...changes,
});

async function start(
  setup: Parameters<typeof fakeSonarr>[0] = {},
  qualityProfileId: string | undefined = "4"
) {
  const sonarr = await fakeSonarr(setup);
  const app = express().use(
    express.json(),
    series(
      new Sonarr(
        { baseUrl: sonarr.baseUrl, apiKey: "key", rootFolderPath: "/anime", qualityProfileId },
        { timeoutMs: 300, retryDelayMs: 1 },
        1
      )
    ),
    errorHandler
  );
  const baseUrl = await listen(app);
  const read = async (response: Response) => {
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
  return {
    ...sonarr,
    get: async (path: string) => read(await fetch(baseUrl + path)),
    remove: async (path: string) => read(await fetch(baseUrl + path, { method: "DELETE" })),
    /** The addresses of the requests to delete something. */
    deleted: () => sonarr.requests.filter(({ method }) => method === "DELETE").map(({ url }) => url),
    add: async (body: unknown) =>
      read(
        await fetch(baseUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ),
  };
}

const update = { name: "RefreshSeries", seriesId: 3, seriesIds: [3] };
const seasonSearch = (seasonNumber: number) => ({ name: "SeasonSearch", seriesId: 3, seasonNumber });

describe("adding a new series", () => {
  it("monitors only the chosen season without later ones", async () => {
    const { add, sent } = await start({ onTvdb: [0, 1, 2, 3] });
    expect(await add({ tvdbId: 5, season: 2, laterSeasons: false })).toEqual({
      status: 200,
      body: {
        outcome: "added",
        tvdbId: 5,
        title: "New Show",
        seasons: [2],
        knownSeasons: [0, 1, 2, 3].map((season) => ({ season, monitored: season === 2 })),
        searching: true,
        monitorNewItems: "none",
        releasedLaterSeasons: null,
        offerLaterSeasons: false,
        message:
          "Added New Show to Sonarr with season 2. Later seasons are not followed: those that TheTVDB lists from now on are not monitored.",
      },
    });
    expect(sent("POST", "/series")).toEqual([
      {
        tvdbId: 5,
        title: "New Show",
        titleSlug: "new",
        images: [],
        qualityProfileId: "4",
        rootFolderPath: "/anime",
        seasonFolder: true,
        monitored: true,
        seriesType: "anime",
        monitorNewItems: "none",
        seasons: [
          { seasonNumber: 0, monitored: false },
          { seasonNumber: 1, monitored: false },
          { seasonNumber: 2, monitored: true },
          { seasonNumber: 3, monitored: false },
        ],
        addOptions: { searchForMissingEpisodes: true },
      },
    ]);
    // Sonarr searches by itself when it has added the series.
    expect(sent("POST", "/command")).toEqual([]);
  });

  it("monitors all seasons, and later ones, but not the specials", async () => {
    const { add, sent } = await start({ onTvdb: [0, 1, 2] });
    expect(await add({ tvdbId: 5, allSeasons: true })).toMatchObject({
      status: 200,
      body: {
        outcome: "added",
        seasons: [1, 2],
        message:
          "Added New Show to Sonarr with all of its seasons. Sonarr monitors every season that TheTVDB lists from now on.",
      },
    });
    expect(sent("POST", "/series")).toMatchObject([
      { monitorNewItems: "all", seasons: [{ monitored: false }, { monitored: true }, { monitored: true }] },
    ]);
  });

  it("adds nothing if Sonarr doesn't have the season, unless told to wait for it", async () => {
    const { add, sent } = await start({ onTvdb: [0, 1] });
    expect(await add({ tvdbId: 5, season: 2 })).toEqual({
      status: 409,
      body: {
        code: "season-not-listed",
        message: "Sonarr doesn't have season 2 of New Show yet.",
        seasons: [0, 1],
        canWait: true,
      },
    });
    expect(sent("POST", "/series")).toEqual([]);

    expect(await add({ tvdbId: 5, season: 2, waitForSeason: true })).toMatchObject({
      status: 200,
      body: { outcome: "waiting", seasons: [], searching: false },
    });
    expect(sent("POST", "/series")).toMatchObject([
      { monitorNewItems: "all", seasons: [{ monitored: false }, { monitored: false }] },
    ]);
  });

  it("adds the specials only if that is confirmed", async () => {
    const { add, requests, sent } = await start({ onTvdb: [0, 1] });
    expect(await add({ tvdbId: 5, season: 0 })).toMatchObject({
      status: 409,
      body: { code: "confirm-specials" },
    });
    expect(requests).toHaveLength(0);
    expect(await add({ tvdbId: 5, season: 0, confirmSpecials: true })).toMatchObject({
      status: 200,
      body: { outcome: "added", seasons: [0] },
    });
    expect(sent("POST", "/series")).toMatchObject([
      { seasons: [{ seasonNumber: 0, monitored: true }, { seasonNumber: 1, monitored: false }] },
    ]);
  });

  it("can't wait for specials, which Sonarr never monitors by itself", async () => {
    const { add } = await start({ onTvdb: [1] });
    expect(
      await add({ tvdbId: 5, season: 0, confirmSpecials: true, waitForSeason: true })
    ).toMatchObject({ status: 409, body: { code: "season-not-listed", canWait: false } });
  });

  it.each([
    { tvdbId: 5, season: null },
    { tvdbId: 5, season: -1 },
    { tvdbId: 5, season: 1.5 },
    { tvdbId: 5, season: "2" },
    { tvdbId: 5, seasonNumber: 2 },
    { tvdbId: 5, allSeasons: false },
    { tvdbId: 5, confirmSpecials: true },
    { tvdbId: 5, season: 2, allSeasons: true },
    { tvdbId: 5, laterSeasons: true },
    { tvdbId: 5, season: 2, waitForSeason: true, laterSeasons: false },
  ])("refuses %j rather than adding every season", async (body) => {
    const { add, requests } = await start({ onTvdb: [1, 2] });
    expect((await add(body)).status).toBe(400);
    expect(requests).toHaveLength(0);
  });
});

describe("adding to a series that is in Sonarr", () => {
  it("changes only the chosen season and searches only that", async () => {
    const before = customised();
    const { add, sent } = await start({ library: [customised()] });
    expect(await add({ tvdbId: 5, season: 3 })).toMatchObject({
      status: 200,
      body: { outcome: "seasons-added", seasons: [3], searching: true },
    });
    before.seasons[3].monitored = true;
    expect(sent("PUT", "/series/3")).toEqual([before]);
    expect(sent("POST", "/command")).toEqual([seasonSearch(3)]);
    expect(sent("POST", "/series")).toEqual([]);
  });

  it("neither writes nor searches if the season is monitored already", async () => {
    const { add, requests } = await start({ library: [customised()] });
    expect(await add({ tvdbId: 5, season: 2 })).toMatchObject({
      status: 200,
      body: { outcome: "unchanged", seasons: [], searching: false },
    });
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
  });

  it("adds the other seasons one by one, without the specials", async () => {
    const { add, sent, library } = await start({ library: [customised()] });
    expect(await add({ tvdbId: 5, allSeasons: true })).toMatchObject({
      body: {
        outcome: "seasons-added",
        seasons: [1, 3],
        monitorNewItems: "none",
        message:
          "Sonarr now also monitors seasons 1 and 3 of Re:ZERO. Later seasons are not followed: those that TheTVDB lists from now on are not monitored.",
      },
    });
    expect(library[0].seasons.map((season) => season.monitored)).toEqual([false, true, true, true]);
    expect(sent("POST", "/command")).toEqual([update, seasonSearch(1), seasonSearch(3)]);
  });

  it("does not need a quality profile", async () => {
    const { add } = await start({ library: [customised()] }, "");
    expect((await add({ tvdbId: 5, season: 3 })).status).toBe(200);
  });

  it("keeps both of two seasons that are added at once", async () => {
    const { add, library } = await start({ library: [customised()] });
    await Promise.all([add({ tvdbId: 5, season: 1 }), add({ tvdbId: 5, season: 3 })]);
    expect(library[0].seasons.map((season) => season.monitored)).toEqual([false, true, true, true]);
  });

  it.each(["none", "all"])(
    "lets Sonarr update a series that lacks the season (new seasons: %s)",
    async (monitorNewItems) => {
      const { add, sent, library } = await start({
        library: [customised({ monitorNewItems })],
        onTvdb: [0, 1, 2, 3, 4],
      });
      expect(await add({ tvdbId: 5, season: 4 })).toMatchObject({
        status: 200,
        body: { outcome: "seasons-added", seasons: [4], searching: true },
      });
      expect(sent("POST", "/command")).toEqual([
        update,
        seasonSearch(4),
      ]);
      expect(library[0]).toMatchObject({ monitorNewItems, seasons: [{}, {}, {}, {}, { monitored: true }] });
    }
  );

  it("waits for a season only if Sonarr monitors new ones, which it doesn't change unasked", async () => {
    const off = await start({ library: [customised()] });
    expect(await off.add({ tvdbId: 5, season: 9 })).toMatchObject({
      status: 409,
      body: { code: "season-not-listed", canWait: true, seasons: [0, 1, 2, 3] },
    });
    expect(await off.add({ tvdbId: 5, season: 9, waitForSeason: true })).toMatchObject({
      status: 409,
      body: {
        message:
          "Sonarr doesn't have season 9 of Re:ZERO yet, and is set not to monitor new seasons of it. To wait for it, also add later seasons.",
      },
    });
    expect(off.sent("PUT", "/series/3")).toEqual([]);

    // Sonarr 3 has no such setting, and always does.
    for (const monitorNewItems of ["all", undefined]) {
      const on = await start({ library: [customised({ monitorNewItems })] });
      expect(await on.add({ tvdbId: 5, season: 9 })).toMatchObject({ body: { canWait: true } });
      expect(await on.add({ tvdbId: 5, season: 9, waitForSeason: true })).toMatchObject({
        status: 200,
        body: { outcome: "waiting", seasons: [], searching: false },
      });
      expect(on.sent("PUT", "/series/3")).toEqual([]);
    }
  });

  it.each<[string, Partial<FakeSeries>, number, string]>([
    ["not monitored", { monitored: false }, 409, "series-unmonitored"],
    ["still being added", { addOptions: { monitor: "unknown" } }, 503, "series-busy"],
  ])("changes nothing if the series is %s", async (_case, changes, status, code) => {
    const { add, requests } = await start({ library: [customised(changes)] });
    expect(await add({ tvdbId: 5, season: 3 })).toMatchObject({ status, body: { code } });
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
  });

  it("writes nothing if a season can't be read, since that would drop it", async () => {
    const broken: unknown[] = [{ ...customised(), seasons: [{ seasonNumber: 3, monitored: false }, {}] }];
    const { add, sent } = await start({
      override: ({ method }) => (method === "GET" ? { json: broken } : undefined),
    });
    expect((await add({ tvdbId: 5, season: 3 })).status).toBe(502);
    expect(sent("PUT", "/series/3")).toEqual([]);
  });

  it.each<[string, StubReply, number, string, string?]>([
    [
      "refuses",
      { status: 400, json: [{ errorMessage: "Quality Profile does not exist" }] },
      422,
      "Sonarr refused the change: Quality Profile does not exist",
    ],
    [
      "does not confirm",
      { status: 202, json: customised() },
      502,
      "Sonarr did not confirm the change. Check Sonarr before trying again.",
      "outcome-unknown",
    ],
    [
      "does not answer",
      "stall",
      504,
      "Sonarr did not answer within 0.3 seconds. The season may still be monitored now, but was not searched for. Check Sonarr before trying again.",
      "outcome-unknown",
    ],
  ])("does not search if Sonarr %s", async (_case, reply, status, message, code?) => {
    const { add, sent } = await start({
      library: [customised()],
      override: ({ method }) => (method === "PUT" ? reply : undefined),
    });
    expect(await add({ tvdbId: 5, season: 3 })).toEqual({ status, body: { message, code } });
    expect(sent("PUT", "/series/3")).toHaveLength(1);
    expect(sent("POST", "/command")).toEqual([]);
  });

  it("says so if only the search fails", async () => {
    const { add } = await start({
      library: [customised()],
      override: ({ method, url }) => (method === "POST" && url === "/command" ? { status: 500, json: {} } : undefined),
    });
    expect(await add({ tvdbId: 5, season: 3 })).toMatchObject({
      status: 200,
      body: { outcome: "seasons-added", seasons: [3], searching: false },
    });
  });
});

describe("later seasons", () => {
  const past = "2020-01-01T00:00:00Z";
  const future = "2999-01-01T00:00:00Z";
  /** Seasons 1 to 3 have aired, 4 has a date and 5 doesn't have one yet. */
  const episodes = [
    ...[0, 1, 2, 3].map((seasonNumber) => ({ seasonNumber, airDateUtc: past })),
    { seasonNumber: 4, airDateUtc: future },
    { seasonNumber: 5 },
  ];
  const monitored = (series: FakeSeries) =>
    series.seasons.filter((season) => season.monitored).map((season) => season.seasonNumber);

  it("follows a new series, but only offers seasons that have aired", async () => {
    const { add, library, sent } = await start({ onTvdb: [0, 1, 2, 3, 4, 5], episodes });
    expect(await add({ tvdbId: 5, season: 2 })).toMatchObject({
      status: 200,
      body: {
        outcome: "added",
        seasons: [2, 4, 5],
        searching: true,
        monitorNewItems: "all",
        releasedLaterSeasons: [3],
        message:
          "Added New Show to Sonarr with season 2. It also monitors seasons 4 and 5, which have not aired yet. " +
          "Sonarr monitors every season that TheTVDB lists from now on. Not added, since already released: season 3.",
      },
    });
    expect(monitored(library[0])).toEqual([2, 4, 5]);
    expect(sent("POST", "/command")).toEqual([]);
  });

  it("does not follow a series of which only the specials are added", async () => {
    const { add, library } = await start({ onTvdb: [0, 1, 4], episodes });
    expect(await add({ tvdbId: 5, season: 0, confirmSpecials: true })).toMatchObject({
      body: { seasons: [0], monitorNewItems: "none", releasedLaterSeasons: null },
    });
    expect(monitored(library[0])).toEqual([0]);
  });

  it("restores a chosen season that Sonarr unmonitored while adding", async () => {
    let isFirst = true;
    const fake = await start({
      onTvdb: [1, 2],
      override: ({ method, url }) => {
        if (method === "GET" && url === "/command" && isFirst && fake.library.length > 0) {
          isFirst = false;
          fake.library[0].seasons[0].monitored = false;
        }
        return undefined;
      },
    });
    expect(await fake.add({ tvdbId: 5, season: 1 })).toMatchObject({
      body: { outcome: "added", seasons: [1], searching: true },
    });
    expect(monitored(fake.library[0])).toEqual([1]);
    // The search that Sonarr did when it added the series has missed it.
    expect(fake.sent("POST", "/command")).toEqual([
      { name: "SeasonSearch", seriesId: 100, seasonNumber: 1 },
    ]);
  });

  it("does not say that it searches if the search for a restored season fails", async () => {
    let isFirst = true;
    const fake = await start({
      onTvdb: [1, 2],
      override: ({ method, url }) => {
        if (method === "GET" && url === "/command" && isFirst && fake.library.length > 0) {
          isFirst = false;
          fake.library[0].seasons[0].monitored = false;
        }
        return method === "POST" && url === "/command" ? { status: 500, json: {} } : undefined;
      },
    });
    expect(await fake.add({ tvdbId: 5, season: 1 })).toMatchObject({
      body: { outcome: "added", seasons: [1], searching: false },
    });
  });

  it("reports a series as added even if it can't be looked at afterwards", async () => {
    const { add } = await start({
      onTvdb: [1, 2],
      override: ({ url }) => (url === "/command" ? { status: 500, json: {} } : undefined),
    });
    const { status, body } = await add({ tvdbId: 5, season: 1 });
    expect(status).toBe(200);
    expect(body).toMatchObject({ outcome: "added", monitorNewItems: "all", releasedLaterSeasons: null });
    expect(JSON.stringify(body)).toContain("could not be checked");
  });

  it("changes nothing else in a series that is there already", async () => {
    const before = customised({ seasons: [0, 1, 2, 3, 4].map((seasonNumber) => ({ seasonNumber, monitored: seasonNumber === 2 })) });
    const { add, sent } = await start({ library: [structuredClone(before)], episodes });
    expect(await add({ tvdbId: 5, season: 1, laterSeasons: true })).toMatchObject({
      body: { outcome: "seasons-added", seasons: [1, 4], monitorNewItems: "all", releasedLaterSeasons: [3] },
    });
    for (const number of [1, 4]) before.seasons[number].monitored = true;
    expect(sent("PUT", "/series/3")).toEqual([{ ...before, monitorNewItems: "all" }]);
    expect(sent("POST", "/command")).toEqual([update, seasonSearch(1)]);
  });

  it.each([
    [false, "all", null],
    [false, "none", null],
    [undefined, "all", [3]],
    [undefined, "none", null],
  ])(
    "keeps the setting with laterSeasons %s and new seasons %s",
    async (laterSeasons, monitorNewItems, releasedLaterSeasons) => {
      const { add, library, sent } = await start({
        library: [customised({ monitorNewItems })],
        episodes,
      });
      const { body } = await add({ tvdbId: 5, season: 1, laterSeasons });
      expect(body).toMatchObject({ seasons: [1], monitorNewItems, releasedLaterSeasons });
      expect(JSON.stringify(body)).toContain(
        monitorNewItems === "all"
          ? "Sonarr monitors every season that TheTVDB lists from now on."
          : "Later seasons are not followed"
      );
      expect(library[0].monitorNewItems).toBe(monitorNewItems);
      expect(sent("POST", "/command")).toEqual([seasonSearch(1)]);
    }
  );

  it("offers unmonitored seasons that have not aired, but leaves them alone", async () => {
    // Somebody may have unmonitored season 4 on purpose.
    const { add, library, sent } = await start({
      library: [
        customised({
          monitorNewItems: "all",
          seasons: [2, 3, 4].map((seasonNumber) => ({ seasonNumber, monitored: seasonNumber === 2 })),
        }),
      ],
      episodes,
    });
    expect(await add({ tvdbId: 5, season: 2 })).toMatchObject({
      body: {
        outcome: "unchanged",
        seasons: [],
        releasedLaterSeasons: [3],
        offerLaterSeasons: true,
        message:
          "Sonarr already monitors season 2 of Re:ZERO. Sonarr monitors every season that TheTVDB lists from now on. " +
          "Not added, since already released: season 3. " +
          "Not monitored, although not aired yet: season 4. To change that, also add later seasons.",
      },
    });
    expect(sent("PUT", "/series/3")).toEqual([]);
    expect(await add({ tvdbId: 5, season: 2, laterSeasons: true })).toMatchObject({
      body: { outcome: "later-seasons-added", seasons: [4], offerLaterSeasons: false },
    });
    expect(monitored(library[0])).toEqual([2, 4]);
  });

  it("can finish a new series that could not be looked at", async () => {
    let isBroken = true;
    const { add, library } = await start({
      onTvdb: [0, 1, 2, 3, 4],
      episodes,
      override: ({ url }) =>
        isBroken && url === "/command" ? { status: 500, json: {} } : undefined,
    });
    const request = { tvdbId: 5, season: 2 };
    const first = await add(request);
    expect(first).toMatchObject({
      body: { outcome: "added", releasedLaterSeasons: null, offerLaterSeasons: true },
    });
    expect(JSON.stringify(first.body)).toContain("add it again later, together with later seasons.");
    expect(monitored(library[0])).toEqual([2]);
    isBroken = false;
    // The same request can't tell why season 4 is unmonitored, so it only says so.
    expect(await add(request)).toMatchObject({
      body: { outcome: "unchanged", releasedLaterSeasons: [3], offerLaterSeasons: true },
    });
    expect(monitored(library[0])).toEqual([2]);
    expect(await add({ ...request, laterSeasons: true })).toMatchObject({
      body: {
        outcome: "later-seasons-added",
        seasons: [4],
        releasedLaterSeasons: [3],
        offerLaterSeasons: false,
      },
    });
    expect(monitored(library[0])).toEqual([2, 4]);
  });

  it("does not wait for seasons of a series that is gone from TheTVDB", async () => {
    const { add, sent } = await start({
      library: [customised({ status: "deleted", monitorNewItems: "all" })],
      episodes,
    });
    for (const laterSeasons of [undefined, true]) {
      const { status, body } = await add({ tvdbId: 5, season: 9, waitForSeason: true, laterSeasons });
      expect(status).toBe(409);
      expect(body).toMatchObject({ code: "season-not-listed", canWait: false });
      expect(JSON.stringify(body)).toContain("TheTVDB no longer has this series");
    }
    expect(sent("PUT", "/series/3")).toEqual([]);
    // The seasons that Sonarr has can still be added.
    const { body } = await add({ tvdbId: 5, season: 1 });
    expect(body).toMatchObject({ outcome: "seasons-added", seasons: [1] });
    expect(JSON.stringify(body)).toContain("won't learn of new seasons");
  });

  it("can start to follow a series whose season is monitored already", async () => {
    const { add, library } = await start({ library: [customised()], episodes });
    const request = { tvdbId: 5, season: 2, laterSeasons: true };
    expect(await add(request)).toMatchObject({
      body: { outcome: "later-seasons-added", seasons: [], searching: false, releasedLaterSeasons: [3] },
    });
    expect(library[0].monitorNewItems).toBe("all");
    expect(await add(request)).toMatchObject({ body: { outcome: "unchanged" } });
  });

  it("updates the series before it is told to monitor new seasons", async () => {
    // Otherwise Sonarr would take season 3, which it had missed, for a new one.
    const { add, library } = await start({
      library: [customised({ seasons: [{ seasonNumber: 1, monitored: false }] })],
      onTvdb: [1, 2, 3],
      episodes,
    });
    expect(await add({ tvdbId: 5, season: 1, laterSeasons: true })).toMatchObject({
      body: {
        seasons: [1],
        // As Sonarr has them after the change.
        knownSeasons: [
          { season: 1, monitored: true },
          { season: 2, monitored: false },
          { season: 3, monitored: false },
        ],
        releasedLaterSeasons: [2, 3],
      },
    });
    expect(monitored(library[0])).toEqual([1]);
  });

  it("reports seasons that Sonarr finds and monitors by its own setting", async () => {
    const { add } = await start({
      library: [customised({ monitorNewItems: "all", seasons: [{ seasonNumber: 1, monitored: true }] })],
      onTvdb: [1, 3, 4],
      episodes,
    });
    const { body } = await add({ tvdbId: 5, season: 1, laterSeasons: true });
    expect(body).toMatchObject({ seasons: [3, 4], searching: false, releasedLaterSeasons: [] });
    expect(JSON.stringify(body)).toContain("just learned of season 3 and monitors it too");
  });

  it("waits for a sequel by following the series", async () => {
    const { add, library } = await start({ library: [customised()], episodes });
    expect(
      await add({ tvdbId: 5, season: 9, waitForSeason: true, laterSeasons: true })
    ).toMatchObject({ status: 200, body: { outcome: "waiting", seasons: [], monitorNewItems: "all" } });
    expect(library[0]).toMatchObject({ monitorNewItems: "all" });
    expect(monitored(library[0])).toEqual([2]);
  });
});

describe("a series that was deleted in Sonarr", () => {
  it("is only added again if that is wanted", async () => {
    const { add, library } = await start({ onTvdb: [1, 2] });
    const again = { tvdbId: 5, season: 2, waitForSeason: true };
    expect(await add({ ...again, onlyExisting: true })).toMatchObject({
      status: 409,
      body: { message: "The series is no longer in Sonarr.", code: "series-not-in-library" },
    });
    expect(library).toEqual([]);
    expect(await add(again)).toMatchObject({ status: 200 });
    expect(await add({ ...again, onlyExisting: true })).toMatchObject({ status: 200, body: { outcome: "unchanged" } });
  });

  it("is told in the same way if that happens while it is being updated", async () => {
    const { add, sent, library } = await start({
      library: [customised()],
      override: ({ method, url }) => {
        if (method === "POST" && url === "/command") library.length = 0;
        return undefined;
      },
    });
    expect(await add({ tvdbId: 5, season: 9, waitForSeason: true, onlyExisting: true })).toMatchObject({
      status: 409,
      body: { message: "Re:ZERO is no longer in Sonarr.", code: "series-not-in-library" },
    });
    expect(sent("POST", "/series")).toEqual([]);
  });
});

describe("Sonarr's updates from TheTVDB", () => {
  const running = (id: number, body: unknown, status = "started") => ({
    id,
    name: "RefreshSeries",
    status,
    body,
  });

  it.each([
    ["this series", { seriesIds: [3] }],
    ["the whole library", { seriesIds: [] }],
    ["this series, in Sonarr 3", { seriesId: 3 }],
    ["the whole library, in Sonarr 3", {}],
  ])("are waited for if they are of %s", async (_case, body) => {
    let polls = 0;
    const { add, sent } = await start({
      library: [customised()],
      override: ({ method, url }) => {
        if (method === "PUT") expect(polls).toBeGreaterThanOrEqual(4);
        if (method !== "GET" || url !== "/command") return undefined;
        return { json: [running(1, body, ++polls < 4 ? "started" : "completed"), running(2, { seriesIds: [8] })] };
      },
    });
    expect((await add({ tvdbId: 5, season: 3 })).status).toBe(200);
    expect(sent("PUT", "/series/3")).toHaveLength(1);
  });

  it("make Animetarr give up after 30 more looks, without changing anything", async () => {
    const { add, sent, requests } = await start({
      library: [customised()],
      override: ({ url }) => (url === "/command" ? { json: [running(1, {})] } : undefined),
    });
    expect(await add({ tvdbId: 5, season: 3 })).toEqual({
      status: 503,
      body: { code: "series-busy", message:
          "Sonarr is updating its whole library, which can take a while. Try again when it is done.",
      },
    });
    expect(requests.filter(({ url }) => url === "/command")).toHaveLength(31);
    expect(sent("PUT", "/series/3")).toEqual([]);
  });

  it("make Animetarr give up on the one that it started as well", async () => {
    const { add, sent, requests } = await start({ library: [customised()], refresh: "started" });
    expect(await add({ tvdbId: 5, season: 9 })).toMatchObject({
      status: 503,
      body: {
        code: "series-busy",
        message: "Sonarr is still updating Re:ZERO. Try again in a moment.",
      },
    });
    expect(requests.filter(({ url }) => url === "/command/7")).toHaveLength(30);
    expect(sent("PUT", "/series/3")).toEqual([]);
  });

  it("are noticed if they undo a change, which is then made again", async () => {
    const updates: unknown[] = [];
    const fake = await start({
      library: [customised()],
      override: ({ method, url }) => {
        if (method === "GET" && url === "/command") {
          // It began before the change and ended after it.
          if (fake.library[0].seasons[3].monitored && updates.length === 0) {
            fake.library[0] = customised();
            updates.push(running(1, { seriesIds: [3] }, "completed"));
          }
          return { json: updates };
        }
        return undefined;
      },
    });
    expect(await fake.add({ tvdbId: 5, season: 3 })).toMatchObject({ body: { seasons: [3], searching: true } });
    expect(fake.sent("PUT", "/series/3")).toHaveLength(2);
    expect(fake.library[0].seasons[3].monitored).toBe(true);
  });

  it("make Animetarr give up if they undo a change three times", async () => {
    let updates = 0;
    const fake = await start({
      library: [customised()],
      override: ({ method, url }) => {
        if (method !== "GET" || url !== "/command") return undefined;
        if (fake.library[0].seasons[3].monitored) {
          fake.library[0] = customised();
          updates++;
        }
        return {
          json: Array.from({ length: updates }, (_, id) => running(id, { seriesIds: [3] }, "completed")),
        };
      },
    });
    expect(await fake.add({ tvdbId: 5, season: 3 })).toEqual({
      status: 503,
      body: {
        code: "series-busy",
        message:
          "Updates in Sonarr keep undoing the change to Re:ZERO, so nothing was searched for. Try again in a moment.",
      },
    });
    expect(fake.sent("PUT", "/series/3")).toHaveLength(3);
    expect(fake.sent("POST", "/command")).toEqual([]);
  });

  it.each([
    ["not waited for if they are of the library and began before a series was added", "started", [1, 4]],
    ["waited for if they were still queued then", "queued", [1]],
  ])("are %s", async (_case, status, seasons) => {
    const { add } = await start({
      onTvdb: [1, 4],
      episodes: [
        { seasonNumber: 1, airDateUtc: "2020-01-01T00:00:00Z" },
        { seasonNumber: 4, airDateUtc: "2999-01-01T00:00:00Z" },
      ],
      override: ({ method, url }) =>
        method === "GET" && url === "/command" ? { json: [running(1, {}, status)] } : undefined,
    });
    expect(await add({ tvdbId: 5, season: 1 })).toMatchObject({
      status: 200,
      body: { outcome: "added", seasons, offerLaterSeasons: seasons.length === 1 },
    });
  });

  it("don't make a confirmed change fail if they can't be read afterwards", async () => {
    const fake = await start({
      library: [customised()],
      override: ({ method, url }) =>
        method === "GET" && url === "/command" && fake.sent("PUT", "/series/3").length > 0
          ? { status: 500, json: {} }
          : undefined,
    });
    expect(await fake.add({ tvdbId: 5, season: 3 })).toMatchObject({
      status: 200,
      body: { seasons: [3], searching: true },
    });
  });

  it.each(["failed", "aborted", "cancelled", "orphaned"])(
    "are reported if they end as %s",
    async (refresh) => {
      const { add, sent } = await start({ library: [customised()], refresh });
      for (const request of [
        { season: 9 },
        { season: 9, waitForSeason: true, laterSeasons: true },
        { season: 1, laterSeasons: true },
        { allSeasons: true },
      ]) {
        const { status, body } = await add({ tvdbId: 5, ...request });
        expect(status).toBe(502);
        expect(body).toMatchObject({ code: "update-failed" });
      }
      expect(sent("PUT", "/series/3")).toEqual([]);
    }
  );
});

describe("searching again", () => {
  it("searches a season that is monitored already", async () => {
    const { add, sent } = await start({ library: [customised()] });
    expect(await add({ tvdbId: 5, season: 2, searchAgain: true })).toMatchObject({
      body: { outcome: "unchanged", seasons: [], searching: true },
    });
    expect(sent("POST", "/command")).toEqual([seasonSearch(2)]);
    expect(sent("PUT", "/series/3")).toEqual([]);
  });

  it("sends a change only once, even if Sonarr answers 503", async () => {
    const { add, sent } = await start({
      library: [customised()],
      override: ({ method }) => (method === "PUT" ? { status: 503, json: {} } : undefined),
    });
    expect((await add({ tvdbId: 5, season: 3 })).status).toBe(502);
    expect(sent("PUT", "/series/3")).toHaveLength(1);
  });
});

describe("GET /library", () => {
  it("lists the seasons of every series, as far as they can be read", async () => {
    const { get } = await start({
      override: () => ({
        json: [customised(), { tvdbId: 6, monitored: false, seasons: "?" }, { title: "no id" }],
      }),
    });
    const none = { episodeCount: 0, fileCount: 0 };
    expect(await get("/library")).toEqual({
      status: 200,
      body: [
        {
          tvdbId: 5,
          monitored: true,
          monitorNewItems: "none",
          status: null,
          seasons: [
            { season: 0, monitored: false, ...none },
            { season: 1, monitored: false, episodeCount: 25, fileCount: 3 },
            { season: 2, monitored: true, ...none },
            { season: 3, monitored: false, ...none },
          ],
        },
        { tvdbId: 6, monitored: false, monitorNewItems: "all", status: null, seasons: null },
      ],
    });
  });

  it("tells an empty library from one that can't be read", async () => {
    expect(await (await start()).get("/library")).toEqual({ status: 200, body: [] });
    const { get } = await start({ override: () => ({ status: 401, text: "" }) });
    expect(await get("/library")).toEqual({
      status: 502,
      body: { message: "Sonarr rejected the API key. Check SONARR_API_KEY." },
    });
  });
});

describe("removing a series", () => {
  const other = customised({ id: 8, tvdbId: 6, title: "Other" });
  const keepingFiles = "/series/3?deleteFiles=false&addImportListExclusion=false";
  const deletingFiles = "/series/3?deleteFiles=true&addImportListExclusion=false";
  const lose: StubReply = "stall";

  it("tells what the series has", async () => {
    const { get } = await start({
      library: [customised({ statistics: { episodeFileCount: 12, sizeOnDisk: 5000 } }), other],
    });
    expect(await get("/5")).toEqual({
      status: 200,
      body: { tvdbId: 5, title: "Re:ZERO", seasonCount: 3, fileCount: 12, sizeOnDisk: 5000 },
    });
    expect(await get("/6")).toMatchObject({ body: { title: "Other", fileCount: null, sizeOnDisk: null } });
    expect(await get("/7")).toMatchObject({ status: 404, body: { code: "series-not-in-library" } });
  });

  it("deletes only that series by Sonarr's own id, and keeps the files", async () => {
    const { remove, deleted, library } = await start({ library: [other, customised()] });
    expect(await remove("/5")).toEqual({
      status: 200,
      body: {
        outcome: "removed",
        tvdbId: 5,
        title: "Re:ZERO",
        files: "kept",
        message: "Removed Re:ZERO from Sonarr. Its files were kept.",
      },
    });
    expect(deleted()).toEqual([keepingFiles]);
    expect(library).toEqual([other]);
    expect(await remove("/5?deleteFiles=false")).toMatchObject({ status: 200, body: { outcome: "already-gone" } });
    expect(deleted()).toHaveLength(1);
  });

  it("deletes the files only if that is asked for", async () => {
    const { remove, deleted } = await start({ library: [customised()] });
    expect(await remove("/5?deleteFiles=true")).toMatchObject({ body: { outcome: "removed", files: "deleting" } });
    expect(deleted()).toEqual([deletingFiles]);
  });

  it.each([
    "/5?deleteFiles=1",
    "/5?deleteFiles=TRUE",
    "/5?deleteFiles=",
    "/5?deleteFiles=true&deleteFiles=false",
    "/5?deletefiles=true",
    "/0",
    "/5x",
  ])("refuses %s", async (path) => {
    const { remove, requests } = await start({ library: [customised()] });
    expect((await remove(path)).status).toBe(400);
    expect(requests).toEqual([]);
  });

  it.each([
    ["another series", [other]],
    ["more than one", [customised(), other]],
    ["the same one twice", [customised(), customised({ id: 4 })]],
    ["one without an id", [{ tvdbId: 5, title: "Re:ZERO" }]],
    ["no list", customised()],
  ])("deletes nothing if Sonarr answers with %s", async (_what, json) => {
    const { remove, deleted } = await start({ override: ({ method }) => (method === "GET" ? { json } : undefined) });
    expect((await remove("/5?deleteFiles=true")).status).toBe(502);
    expect(deleted()).toEqual([]);
  });

  it.each([
    ["", "kept"],
    ["?deleteFiles=true", "unknown"],
  ])("looks whether it is gone after a lost answer (%s)", async (query, files) => {
    const { remove, deleted, library } = await start({
      library: [customised()],
      override: ({ method }) => {
        if (method !== "DELETE") return undefined;
        library.length = 0;
        return lose;
      },
    });
    expect(await remove(`/5${query}`)).toMatchObject({ status: 200, body: { outcome: "removed", files } });
    expect(deleted()).toHaveLength(1);
  });

  it("doesn't claim that files were kept if an earlier attempt may have deleted them", async () => {
    let isDown = false;
    const { remove, deleted, library } = await start({
      library: [customised()],
      override: ({ method }) => {
        if (isDown) return { status: 503, text: "" };
        if (method !== "DELETE") return undefined;
        library.length = 0;
        isDown = true;
        return lose;
      },
    });
    expect(await remove("/5?deleteFiles=true")).toMatchObject({ status: 504, body: { code: "outcome-unknown" } });
    isDown = false;
    expect(await remove("/5?deleteFiles=true")).toEqual({
      status: 200,
      body: {
        outcome: "already-gone",
        tvdbId: 5,
        title: null,
        files: "unknown",
        message:
          "The series is not in Sonarr any more. An earlier attempt may have removed it, and its files if they were to be deleted.",
      },
    });
    expect(deleted()).toHaveLength(1);
  });

  it.each<[string, StubReply, number, string | undefined]>([
    ["the answer is lost", lose, 504, "outcome-unknown"],
    ["a proxy fails", { status: 502, text: "" }, 502, "outcome-unknown"],
    ["Sonarr fails", { status: 500, json: {} }, 502, undefined],
    ["Sonarr is busy", { status: 429, json: {} }, 503, undefined],
    ["Sonarr refuses", { status: 400, json: { message: "No." } }, 422, undefined],
    ["it only seems to work", { text: "<html>" }, 502, undefined],
  ])("says so if the series is still there after %s, and doesn't try again", async (_what, answer, status, code) => {
    const { remove, deleted } = await start({
      library: [customised()],
      override: ({ method }) => (method === "DELETE" ? answer : undefined),
    });
    const message: unknown = expect.any(String);
    expect(await remove("/5")).toEqual({ status, body: { message, ...(code ? { code } : {}) } });
    expect(deleted()).toHaveLength(1);
  });

  it("claims nothing if it can't look afterwards", async () => {
    let isDown = false;
    const { remove } = await start({
      library: [customised()],
      override: ({ method }) => {
        if (isDown) return { status: 503, text: "" };
        isDown = method === "DELETE";
        return undefined;
      },
    });
    expect(await remove("/5")).toMatchObject({ status: 502, body: { code: "outcome-unknown" } });
  });

  it("waits until the series has been added", async () => {
    const { add, remove, library, requests } = await start({ onTvdb: [1] });
    const [added, removed] = await Promise.all([
      add({ tvdbId: 5, season: 1 }),
      new Promise((resolve) => setTimeout(resolve, 5)).then(() => remove("/5")),
    ]);
    expect(added).toMatchObject({ body: { outcome: "added" } });
    expect(removed).toMatchObject({ body: { outcome: "removed" } });
    expect(library).toEqual([]);
    const methods = requests.map(({ method }) => method);
    expect(methods.lastIndexOf("POST")).toBeLessThan(methods.indexOf("DELETE"));
  });
});
