import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";

import { ClientAddresses, parseProxy, type ProxySetting } from "./clientAddress";

function request(from: string, forwardedFor?: string): IncomingMessage {
  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", { value: from });
  const req = new IncomingMessage(socket);
  if (forwardedFor !== undefined) req.headers["x-forwarded-for"] = forwardedFor;
  return req;
}

const trusting = (...proxies: string[]): ProxySetting[] =>
  proxies.map(parseProxy).filter((proxy) => proxy !== undefined);

describe("ClientAddresses", () => {
  it("ignores the header by default, and says once what to do", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const clients = new ClientAddresses();
    await expect(clients.of(request("::ffff:172.18.0.2", "198.51.100.1"))).resolves.toBe("172.18.0.2");
    await expect(clients.of(request("172.18.0.2", "198.51.100.2"))).resolves.toBe("172.18.0.2");
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]).toEqual([expect.stringContaining("TRUSTED_PROXIES")]);
  });

  it.each([
    ["the address that the proxy added", "198.51.100.1", "198.51.100.1"],
    ["not what the visitor made up", "203.0.113.9, 198.51.100.1", "198.51.100.1"],
    ["what comes before another trusted proxy", "203.0.113.9, 198.51.100.1, 172.18.0.9", "198.51.100.1"],
    ["the proxy if there is nothing usable", "203.0.113.9, unknown", "172.18.0.2"],
    ["the proxy if it is empty", "", "172.18.0.2"],
    ["an IPv6 address", "2001:db8::1", "2001:db8::1"],
  ])("uses %s", async (_case, header, expected) => {
    const clients = new ClientAddresses(trusting("172.18.0.0/16"));
    await expect(clients.of(request("172.18.0.2", header))).resolves.toBe(expected);
  });

  it("does not believe others when a proxy is set", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const clients = new ClientAddresses(trusting("172.18.0.2"));
    await expect(clients.of(request("172.18.0.1", "198.51.100.1"))).resolves.toBe("172.18.0.1");
  });

  it("follows a proxy with a name to its new address", async () => {
    let address = "172.18.0.2";
    const clients = new ClientAddresses(trusting("caddy"), () => Promise.resolve([address]));
    await expect(clients.of(request("172.18.0.2", "198.51.100.1"))).resolves.toBe("198.51.100.1");

    address = "172.18.0.7";
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
    await expect(clients.of(request("172.18.0.7", "198.51.100.1"))).resolves.toBe("198.51.100.1");
    vi.useRealTimers();
  });

  it("trusts nobody while a name can't be found", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const clients = new ClientAddresses(trusting("caddy"), () => Promise.reject(new Error()));
    await expect(clients.of(request("172.18.0.2", "198.51.100.1"))).resolves.toBe("172.18.0.2");
  });
});

describe("parseProxy", () => {
  it.each(["true", "*", "0.0.0.0/0", "::/0", "10.0.0.0/33", "10.0.0.0/", "10.0.0", "a/8", "http://caddy"])(
    "refuses %s",
    (text) => expect(parseProxy(text)).toBeUndefined()
  );
});
