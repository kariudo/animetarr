import { expect, it } from "vitest";

import { presentable } from "./sonarr";

const config = { apiKey: "sonarr-key", baseUrl: "http://sonarr:8989/api/v3" };
const show = (message: string) => presentable(message, config);

it.each([
  ["at http://nas/x now", "at [address] now"],
  ["(10.0.0.5:8989), 10.0.0.6.", "([address]), [address]."],
  ["[fe80::1]:80/x or fd00::7: gone", "[address] or [address]: gone"],
  ["sonarr.lan:8989/api, localhost:80", "[address] [address]"],
  ["Refused (sonarr:8989) for sonarr-key", "Refused ([address]) for [API key]"],
])("hides the addresses in %s", (message, shown) => {
  expect(show(message)).toBe(shown);
});

it.each([
  "Blade Runner:2049",
  "tvdbId:12345 status:404",
  "a::b, Foo::Bar and 12:30:45",
  "2026-12-27T12:30:45Z",
  "Sonarr version 4.0.14.293",
  "Root folder /tv/anime does not exist",
])("leaves %s as it is", (message) => {
  expect(show(message)).toBe(message);
});

it.each([
  ["http://sonarr:8989", "Sonarr:8989 but sonarr:89890, my-sonarr:8989", "[address] but sonarr:89890, my-sonarr:8989"],
  ["http://a:8", "Extra:8 at a:8", "Extra:8 at [address]"],
  ["http://nas/sonarr", "nas:80/x or nas", "[address]/x or nas"],
  ["https://nas", "nas:443, nas:80", "[address], nas:80"],
])("hides only the address %s in %s", (baseUrl, message, shown) => {
  expect(presentable(message, { ...config, baseUrl })).toBe(shown);
});

it("drops messages that are too long, or have markup", () => {
  expect(show("x".repeat(201))).toBeUndefined();
  expect(show("<b>no</b>")).toBeUndefined();
});
