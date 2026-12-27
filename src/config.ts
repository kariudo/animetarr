// Reads and checks the settings once, at startup. Everything else receives the
// typed result instead of reading process.env.
import { z } from "zod";

import { DEFAULT_PORT, type Env } from "./envFile";
import { parseProxy, type ProxySetting } from "./services/clientAddress";

/** A setting that is absent or empty. */
const required = z.string("is missing").min(1, "is missing");

/** Absent and blank both mean "not set". */
const optional = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

/**
 * What a match needs so that it isn't marked for review. It was chosen by
 * comparing matches with the community mapping; see the README.
 */
export const DEFAULT_THRESHOLD = 85;

const port = z
  .string()
  .optional()
  .transform((value) => value?.trim() || String(DEFAULT_PORT))
  .refine((value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535, {
    error: "must be a port number from 1 to 65535",
  })
  .transform(Number);

/**
 * Without one pair of quotes around the whole value. Older templates showed
 * quotes in places where Docker keeps them as part of the value.
 */
const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
const unquoted = required.transform(unquote);

const address = unquoted
  .refine(isHttpUrl, {
    error: "must be an http:// or https:// address without a user name",
  })
  .transform((value) => value.replace(/\/+$/, ""));

// It is sent as a header, where other characters are not allowed.
const arrKey = required.transform((value) => value.trim()).refine(
  (value) => /^[\x21-\x7e]+$/.test(value),
  { error: "contains spaces or characters that an API key cannot have" }
);

// Only adding needs it, so a bad value doesn't stop the server.
const profileId = unquoted.transform((value) => (/^\d+$/.test(value) ? value : undefined));

const settings = z.object({
  API_PORT: port,
  PASSWORD: required,
  SONARR_API_BASE_URL: address,
  SONARR_API_KEY: arrKey,
  SONARR_QUALITY_PROFILE_ID: profileId,
  SONARR_BASE_PATH: required,
  TVDB_API_KEY: optional,
  TVDB_PIN: optional,
  MATCH_THRESHOLD: z
    .string()
    .default("")
    .transform((value) => unquote(value) || String(DEFAULT_THRESHOLD))
    .refine((value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 100, {
      error: "must be a whole number from 1 to 100",
    })
    .transform(Number),
  TRUSTED_PROXIES: z
    .string()
    .default("")
    .transform((value) => unquote(value).split(/[\s,]+/).filter(Boolean).map(parseProxy))
    .refine((proxies) => !proxies.includes(undefined), {
      error: "must be a list of IP addresses, networks such as 172.18.0.0/16, or host names",
    })
    .transform((proxies) => proxies.filter((proxy) => proxy !== undefined)),
  FRAME_ANCESTORS: z
    .string()
    .default("")
    .transform((value) => unquote(value).split(/[\s,]+/).filter(Boolean).map(parseOrigin))
    .refine((origins) => !origins.includes(undefined), {
      error: "must be a list of addresses such as https://ha.home.example.com, without a path",
    })
    .transform((origins) => origins.filter((origin) => origin !== undefined)),
  PUBLIC_URL: z
    .string()
    .default("")
    .transform(unquote)
    .refine((value) => value === "" || isOrigin(value), {
      error: "must be an address such as https://animetarr.home.example.com, without a path",
    })
    .transform((value) => (value === "" ? undefined : new URL(value).origin)),
});

/** From which stage on Radarr looks for a movie, with its own names for them. */
const AVAILABILITIES = ["announced", "inCinemas", "released"] as const;

const radarrSettings = z.object({
  RADARR_API_BASE_URL: address,
  RADARR_API_KEY: arrKey,
  RADARR_QUALITY_PROFILE_ID: profileId,
  RADARR_BASE_PATH: required,
  RADARR_MINIMUM_AVAILABILITY: z
    .string()
    .default("")
    .transform((value) => unquote(value) || "released")
    .transform((value) => AVAILABILITIES.find((one) => one.toLowerCase() === value.toLowerCase()))
    .refine((value) => value !== undefined, {
      error: `must be ${AVAILABILITIES.slice(0, -1).join(", ")} or ${AVAILABILITIES.at(-1)}`,
    }),
});

/** Those that have no default, so that any of them means that Radarr is wanted. */
const RADARR_REQUIRED = [
  "RADARR_API_BASE_URL",
  "RADARR_API_KEY",
  "RADARR_QUALITY_PROFILE_ID",
  "RADARR_BASE_PATH",
];

const dataSettings = z.object({
  DATA_DIR: z.string().default("").transform((value) => unquote(value) || undefined),
  /** Set by the image, not by users, so that a mounted .env can set DATA_DIR. */
  IMAGE_DATA_DIR: optional,
});

interface ArrConfig {
  baseUrl: string;
  apiKey: string;
  /**
   * Digits, kept as text because that is how it is sent to Sonarr. Undefined
   * if the setting is not a whole number; then nothing can be added.
   */
  qualityProfileId?: string;
  rootFolderPath: string;
}

export interface RadarrConfig extends ArrConfig {
  minimumAvailability: (typeof AVAILABILITIES)[number];
}

export interface Config {
  port: number;
  password: string;
  /** Reverse proxies whose word is taken for who sent a request. */
  trustedProxies: ProxySetting[];
  /** Origins that may show the UI in a frame. */
  frameAncestors: string[];
  /** The origin at which browsers open the UI, which passkeys need to know. */
  publicUrl?: string;
  sonarr: ArrConfig;
  /** Undefined if it isn't set up, which is fine: movies can't be added then. */
  radarr?: RadarrConfig;
  tvdb: {
    /** Overrides the built-in application key. */
    apiKey?: string;
    pin?: string;
  };
  /** Matches with a lower confidence need to be reviewed. */
  matchThreshold: number;
  data: {
    dir: string;
    /** The user did not choose the directory. */
    isDefault: boolean;
    /** Running in Animetarr's image, where data needs a mounted volume. */
    inImage: boolean;
  };
}

/** Names every missing or invalid setting, but never shows a value. */
export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Missing or invalid settings:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

export function parseConfig(env: Env): Config {
  const result = settings.safeParse(env);
  const wantsRadarr = RADARR_REQUIRED.some((name) => unquote(env[name] ?? ""));
  const radarr = wantsRadarr ? radarrSettings.safeParse(env) : undefined;
  if (!result.success || radarr?.success === false) {
    const problems = [...problemsOf(result.error), ...problemsOf(radarr?.error)];
    if (radarr?.error) {
      problems.push("To use Animetarr without Radarr, remove or empty all RADARR_ settings.");
    }
    throw new ConfigError(problems);
  }
  const values = result.data;
  return {
    port: values.API_PORT,
    password: values.PASSWORD,
    trustedProxies: values.TRUSTED_PROXIES,
    frameAncestors: values.FRAME_ANCESTORS,
    publicUrl: values.PUBLIC_URL,
    sonarr: {
      baseUrl: values.SONARR_API_BASE_URL,
      apiKey: values.SONARR_API_KEY,
      qualityProfileId: values.SONARR_QUALITY_PROFILE_ID,
      rootFolderPath: values.SONARR_BASE_PATH,
    },
    radarr: radarr && {
      baseUrl: radarr.data.RADARR_API_BASE_URL,
      apiKey: radarr.data.RADARR_API_KEY,
      qualityProfileId: radarr.data.RADARR_QUALITY_PROFILE_ID,
      rootFolderPath: radarr.data.RADARR_BASE_PATH,
      minimumAvailability: radarr.data.RADARR_MINIMUM_AVAILABILITY,
    },
    tvdb: { apiKey: values.TVDB_API_KEY, pin: values.TVDB_PIN },
    matchThreshold: values.MATCH_THRESHOLD,
    data: readDataConfig(env),
  };
}

/** Each setting once, with its first problem. */
function problemsOf(error: z.ZodError | undefined): string[] {
  const problems = new Map<string, string>();
  for (const issue of error?.issues ?? []) {
    const name = issue.path.join(".");
    if (!problems.has(name)) problems.set(name, `${name} ${issue.message}`);
  }
  return [...problems.values()];
}

/** Only where the data is, for which the other settings needn't be there. */
export function readDataConfig(env: Env): Config["data"] {
  const values = dataSettings.parse(env);
  return {
    dir: values.DATA_DIR ?? values.IMAGE_DATA_DIR ?? "data",
    isDefault: values.DATA_DIR === undefined,
    inImage: values.IMAGE_DATA_DIR !== undefined,
  };
}

/**
 * The origin of an http:// or https:// address that has nothing else. It ends
 * up in a header, where a semicolon would start another rule. Policies can't
 * hold IPv6 addresses.
 */
function parseOrigin(value: string): string | undefined {
  const url = URL.parse(value);
  if (!url || !isOrigin(value)) return undefined;
  return /^https?:\/\/[a-z\d._-]+(:\d+)?$/.test(url.origin) ? url.origin : undefined;
}

/** Whether it is an http:// or https:// address that has nothing else. */
function isOrigin(value: string): boolean {
  const url = URL.parse(value);
  // Whatever else it has is part of `href` too.
  return isHttpUrl(value) && url?.href === `${url?.origin}/`;
}

function isHttpUrl(value: string): boolean {
  const url = URL.parse(value);
  return (
    url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === ""
  );
}
