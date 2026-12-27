import type { Passkey, PasskeySettings } from "@api";
import { vi } from "vitest";

const buffer = () => new Uint8Array([1, 2, 3]).buffer;

/** What the browser returns, both when adding a passkey and when using it. */
const credential = {
  id: "AQID",
  rawId: buffer(),
  type: "public-key",
  authenticatorAttachment: "platform",
  getClientExtensionResults: () => ({}),
  response: {
    clientDataJSON: buffer(),
    attestationObject: buffer(),
    authenticatorData: buffer(),
    signature: buffer(),
    userHandle: buffer(),
    getTransports: () => ["internal"],
  },
};

/** A browser with passkeys, which jsdom doesn't have. */
export function stubPasskeys() {
  const get = vi.fn(() => Promise.resolve<unknown>(credential));
  const create = vi.fn(() => Promise.resolve<unknown>(credential));
  const signalUnknownCredential = vi.fn(() => Promise.resolve());
  vi.stubGlobal("PublicKeyCredential", Object.assign(class {}, { signalUnknownCredential }));
  Object.defineProperty(navigator, "credentials", { configurable: true, value: { get, create } });
  return { get, create, signalUnknownCredential };
}

/** An error as browsers throw it. */
export const browserError = (name: string) => new DOMException("Not for the user.", name);

export function passkey(id: string, extra: Partial<Passkey> = {}): Passkey {
  return {
    id,
    name: `Passkey ${id}`,
    createdAt: "2026-12-01T12:00:00.000Z",
    lastUsedAt: null,
    host: location.hostname,
    problem: null,
    isCurrent: false,
    ...extra,
  };
}

export function passkeySettings(extra: Partial<PasskeySettings> = {}): PasskeySettings {
  return { origin: location.origin, problem: null, dataLifetime: "lasting", passkeys: [], ...extra };
}
