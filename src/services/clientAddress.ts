// Finds out who sent a request that came through a reverse proxy.
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { BlockList, isIP, isIPv4 } from "node:net";

/** An address in a new container may change, so names are looked up again. */
const LOOKUP_LIFETIME_MS = 30_000;

export type ProxySetting =
  | { kind: "name"; name: string }
  | { kind: "network"; address: string; prefix: number };

/** Parse one entry of TRUSTED_PROXIES. Undefined if it is not valid. */
export function parseProxy(text: string): ProxySetting | undefined {
  const [address, prefix, ...rest] = text.split("/");
  if (isIP(address)) {
    const bits = isIPv4(address) ? 32 : 128;
    const length = prefix === undefined ? bits : /^\d+$/.test(prefix) ? Number(prefix) : NaN;
    // A length of 0 would be everyone, so that anyone could forge an address.
    if (rest.length > 0 || !(length >= 1 && length <= bits)) return undefined;
    return { kind: "network", address, prefix: length };
  }
  // Some would write "true", as for other apps, but that is no host name.
  const isName = /^(?=.*[a-z])[a-z\d_]([\w.-]{0,251}[a-z\d])?$/i.test(text);
  return isName && !/^(true|false|yes|no|all|any)$/i.test(text)
    ? { kind: "name", name: text }
    : undefined;
}

/**
 * Anyone can send an X-Forwarded-For header, so it only counts when it comes
 * from a proxy that the user has named. By default there are none, and the
 * address is that of the connection.
 */
export class ClientAddresses {
  private readonly networks = new BlockList();
  private readonly names: string[] = [];
  private readonly lookups = new Map<string, { expiresAt: number; addresses: Promise<string[]> }>();
  private hasAdvised = false;

  constructor(
    proxies: readonly ProxySetting[] = [],
    private readonly resolve: (name: string) => Promise<string[]> = resolveName
  ) {
    for (const proxy of proxies) {
      if (proxy.kind === "name") this.names.push(proxy.name);
      else {
        const family = isIPv4(proxy.address) ? "ipv4" : "ipv6";
        this.networks.addSubnet(proxy.address, proxy.prefix, family);
      }
    }
  }

  async of(req: IncomingMessage): Promise<string> {
    let client = plain(req.socket.remoteAddress ?? "");
    const header = req.headers["x-forwarded-for"];
    if (header === undefined) return client;
    // Every proxy adds the address that it got the request from to the end. So
    // go back from there, and stop at the first one that isn't known: whatever
    // is before it may be made up.
    const senders = String(header).split(",").map((text) => plain(text.trim()));
    if (!(await this.isTrusted(client))) {
      this.advise(client);
      return client;
    }
    while (senders.length > 0 && (await this.isTrusted(client))) {
      const sender = senders.pop() ?? "";
      if (!isIP(sender)) break;
      client = sender;
    }
    return client;
  }

  private async isTrusted(address: string): Promise<boolean> {
    if (!isIP(address)) return false;
    if (this.networks.check(address, isIPv4(address) ? "ipv4" : "ipv6")) return true;
    const known = await Promise.all(this.names.map((name) => this.addressesOf(name)));
    return known.flat().includes(address);
  }

  private addressesOf(name: string): Promise<string[]> {
    const now = Date.now();
    const known = this.lookups.get(name);
    if (known && known.expiresAt > now) return known.addresses;
    const addresses = this.resolve(name).then(
      (found) => found.map(plain),
      () => {
        console.warn(`Unable to find the address of the trusted proxy ${name}.`);
        return [];
      }
    );
    this.lookups.set(name, { expiresAt: now + LOOKUP_LIFETIME_MS, addresses });
    return addresses;
  }

  /** Once, since otherwise nobody would know why everyone is locked out. */
  private advise(address: string): void {
    if (this.hasAdvised) return;
    this.hasAdvised = true;
    console.warn(
      `A sign-in came through ${address}, which says that it is a proxy. If it is your reverse proxy, ` +
        "set TRUSTED_PROXIES so that failed sign-ins are counted for each visitor, not for all of " +
        "them together. See the README."
    );
  }
}

async function resolveName(name: string): Promise<string[]> {
  return (await lookup(name, { all: true })).map(({ address }) => address);
}

/** An IPv4 address that arrived over IPv6 (::ffff:192.0.2.1) as plain IPv4. */
function plain(address: string): string {
  const match = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return match ? match[1] : address;
}
