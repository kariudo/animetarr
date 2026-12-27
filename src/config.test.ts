import { describe, expect, it } from "vitest";

import { ConfigError, parseConfig } from "./config";

const valid = {
  API_PORT: "4123",
  PASSWORD: "abc#123",
  SONARR_API_BASE_URL: "http://sonarr.test:8989/api/v3/",
  SONARR_API_KEY: "key",
  SONARR_QUALITY_PROFILE_ID: "3",
  SONARR_BASE_PATH: "/downloads/anime/",
};

function problemsOf(env: Record<string, string | undefined>): string[] {
  try {
    parseConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  return [];
}

describe("parseConfig", () => {
  it("returns typed settings", () => {
    expect(parseConfig({ ...valid, TVDB_API_KEY: " custom ", TVDB_PIN: "1234" })).toEqual({
      port: 4123,
      password: "abc#123",
      trustedProxies: [],
      frameAncestors: [],
      sonarr: {
        baseUrl: "http://sonarr.test:8989/api/v3",
        apiKey: "key",
        qualityProfileId: "3",
        rootFolderPath: "/downloads/anime/",
      },
      tvdb: { apiKey: "custom", pin: "1234" },
      matchThreshold: 85,
      data: { dir: "data", isDefault: true, inImage: false },
    });
  });

  it("prefers DATA_DIR to the directory of the image", () => {
    const image = { ...valid, IMAGE_DATA_DIR: "/data" };
    expect(parseConfig(image).data).toEqual({ dir: "/data", isDefault: true, inImage: true });
    expect(parseConfig({ ...image, DATA_DIR: " /other " }).data).toEqual({
      dir: "/other",
      isDefault: false,
      inImage: true,
    });
  });

  it.each(["", " ", '""', "''"])("treats DATA_DIR=%s as not set", (value) => {
    expect(parseConfig({ ...valid, DATA_DIR: value }).data).toMatchObject({ dir: "data", isDefault: true });
  });

  it.each(["\"/my data\"", "'/my data'", " /my data "])("reads DATA_DIR=%s", (value) => {
    expect(parseConfig({ ...valid, DATA_DIR: value }).data.dir).toBe("/my data");
  });

  it("does not need a port or TheTVDB settings", () => {
    const config = parseConfig({ ...valid, API_PORT: undefined, TVDB_API_KEY: "", TVDB_PIN: " " });
    expect(config.port).toBe(3000);
    expect(config.tvdb).toEqual({ apiKey: undefined, pin: undefined });
  });

  it.each(['"', "'"])("accepts a Sonarr address and profile wrapped in %s", (quote) => {
    const { sonarr } = parseConfig({
      ...valid,
      SONARR_API_BASE_URL: `${quote}http://sonarr.test/api/v3${quote}`,
      SONARR_QUALITY_PROFILE_ID: `${quote}3${quote}`,
    });
    expect(sonarr).toMatchObject({ baseUrl: "http://sonarr.test/api/v3", qualityProfileId: "3" });
  });

  it.each(["HD", "3.5", "\"3'", "''3''"])("starts with the malformed profile %s", (value) => {
    const { sonarr } = parseConfig({ ...valid, SONARR_QUALITY_PROFILE_ID: value });
    expect(sonarr.qualityProfileId).toBeUndefined();
  });

  it.each([
    ["70", 70],
    ['"100"', 100],
    [" ", 85],
  ])("reads MATCH_THRESHOLD=%s", (value, expected) => {
    expect(parseConfig({ ...valid, MATCH_THRESHOLD: value }).matchThreshold).toBe(expected);
  });

  it("reads the origins that may show the UI", () => {
    const value = '"https://Dash.example.com/, http://192.168.1.5:8123 http://nas:80"';
    expect(parseConfig({ ...valid, FRAME_ANCESTORS: value }).frameAncestors).toEqual([
      "https://dash.example.com",
      "http://192.168.1.5:8123",
      "http://nas",
    ]);
  });

  it.each([
    ["https://Anime.example.com/", "https://anime.example.com"],
    ['"https://anime.example.com:8443"', "https://anime.example.com:8443"],
    ["http://192.168.1.5:3000", "http://192.168.1.5:3000"],
    [" ", undefined],
    ['""', undefined],
  ])("reads PUBLIC_URL=%s", (value, expected) => {
    expect(parseConfig({ ...valid, PUBLIC_URL: value }).publicUrl).toBe(expected);
  });

  it("names every missing setting", () => {
    expect(problemsOf({ PASSWORD: "" })).toEqual([
      "PASSWORD is missing",
      "SONARR_API_BASE_URL is missing",
      "SONARR_API_KEY is missing",
      "SONARR_QUALITY_PROFILE_ID is missing",
      "SONARR_BASE_PATH is missing",
    ]);
  });

  it.each([
    ["API_PORT", "s3cret"],
    ["API_PORT", "70000"],
    ["MATCH_THRESHOLD", "s3cret"],
    ["MATCH_THRESHOLD", "0"],
    ["MATCH_THRESHOLD", "101"],
    ["SONARR_API_BASE_URL", "\"http://s3cret'"],
    ["SONARR_API_BASE_URL", "http://user:s3cret@sonarr.test"],
    ["SONARR_API_BASE_URL", "s3cret:8989"],
    ["SONARR_API_KEY", "s3cret\nkey"],
    ["FRAME_ANCESTORS", "s3cret.example"],
    ["FRAME_ANCESTORS", "*"],
    ["FRAME_ANCESTORS", "https://*.s3cret.example"],
    ["FRAME_ANCESTORS", "https://s3cret.example/path"],
    ["FRAME_ANCESTORS", "https://s3cret.example;script-src"],
    ["FRAME_ANCESTORS", "https://user@s3cret.example"],
    ["FRAME_ANCESTORS", "javascript:s3cret"],
    ["PUBLIC_URL", "s3cret.example"],
    ["PUBLIC_URL", "https://s3cret.example/anime"],
    ["PUBLIC_URL", "https://user@s3cret.example"],
    ["PUBLIC_URL", "ftp://s3cret.example"],
    ["PUBLIC_URL", "https://*.s3cret.example"],
    ["PUBLIC_URL", "https://[fd00::5]"],
    ["PUBLIC_URL", "https://a.example,https://s3cret.example"],
  ])("names an invalid %s without its value", (name, value) => {
    const problems = problemsOf({ ...valid, [name]: value });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^${name} `));
    expect(problems[0]).not.toContain("s3cret");
  });
});

describe("the settings of Radarr", () => {
  const radarr = {
    RADARR_API_BASE_URL: "http://radarr.test:7878/api/v3/",
    RADARR_API_KEY: "key",
    RADARR_QUALITY_PROFILE_ID: "4",
    RADARR_BASE_PATH: "/movies/anime",
  };

  it("are optional, also when they are empty", () => {
    expect(parseConfig(valid).radarr).toBeUndefined();
    const empty = Object.fromEntries(Object.keys(radarr).map((name) => [name, '""']));
    expect(parseConfig({ ...valid, ...empty, RADARR_MINIMUM_AVAILABILITY: "released" }).radarr).toBeUndefined();
  });

  it("are read like those of Sonarr", () => {
    expect(parseConfig({ ...valid, ...radarr }).radarr).toEqual({
      baseUrl: "http://radarr.test:7878/api/v3",
      apiKey: "key",
      qualityProfileId: "4",
      rootFolderPath: "/movies/anime",
      minimumAvailability: "released",
    });
    const early = { ...valid, ...radarr, RADARR_MINIMUM_AVAILABILITY: "inCinemas" };
    expect(parseConfig(early).radarr?.minimumAvailability).toBe("inCinemas");
    const other = { ...valid, ...radarr, RADARR_QUALITY_PROFILE_ID: "HD" };
    expect(parseConfig(other).radarr?.qualityProfileId).toBeUndefined();
  });

  it("have to be complete and valid", () => {
    const problems = problemsOf({ ...valid, RADARR_API_KEY: "secret", RADARR_MINIMUM_AVAILABILITY: "soon" }).join(" ");
    for (const name of ["API_BASE_URL", "QUALITY_PROFILE_ID", "BASE_PATH", "MINIMUM_AVAILABILITY"]) {
      expect(problems).toContain(`RADARR_${name}`);
    }
    expect(problems).toContain("without Radarr");
    expect(problems).not.toContain("secret");
  });
});
