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

it("drops messages that are too long, or have markup", () => {
  expect(show("x".repeat(201))).toBeUndefined();
  expect(show("<b>no</b>")).toBeUndefined();
});
