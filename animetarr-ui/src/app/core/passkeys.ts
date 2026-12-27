import { inject, Injectable } from "@angular/core";
import type { Passkey } from "@api";
import {
  browserSupportsWebAuthn,
  sendSignal,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
} from "@simplewebauthn/browser";
import { firstValueFrom } from "rxjs";

import { Api } from "./api";
import { describeError } from "./api-error";
import { IS_FRAMED } from "./framed";
import { Session } from "./session";

declare global {
  interface Document {
    /** Only in Chromium: what the page around a frame lets it do. */
    readonly featurePolicy?: { allowsFeature(feature: string): boolean };
  }
}

/**
 * Whether passkeys can be used in this page. "own-tab" is for a frame, such as
 * in a dashboard: browsers only allow them there if the page around it does,
 * which it rarely does. They work in a tab, which shares the session.
 */
export type PasskeySupport = "ready" | "own-tab" | "unsupported";

/** Asks the browser for passkeys, and the server to check them. */
@Injectable({ providedIn: "root" })
export class Passkeys {
  private readonly api = inject(Api);
  private readonly session = inject(Session);
  private readonly isFramed = inject(IS_FRAMED);

  /** @param action "get" to sign in, "create" to add one. */
  support(action: "get" | "create"): PasskeySupport {
    // Also missing in a frame of a page that uses plain HTTP.
    const isSupported = browserSupportsWebAuthn();
    if (!this.isFramed) return isSupported ? "ready" : "unsupported";
    // Browsers that don't say what is allowed would only fail with an error
    // that looks as if the user had cancelled.
    const isAllowed = document.featurePolicy?.allowsFeature(`publickey-credentials-${action}`) ?? false;
    return isSupported && isAllowed ? "ready" : "own-tab";
  }

  /** Whether signing in with one can work here, and where. */
  async signInSupport(): Promise<PasskeySupport> {
    const { origin } = await firstValueFrom(this.api.passkeySignInInfo());
    return origin === location.origin ? this.support("get") : "unsupported";
  }

  /** @returns Whether the browser kept the cookie, as for the password. */
  async signIn(remember: boolean): Promise<boolean> {
    const optionsJSON = await firstValueFrom(this.api.passkeySignInOptions());
    const response = await startAuthentication({ optionsJSON });
    await firstValueFrom(this.api.signInWithPasskey({ response, remember }));
    return this.session.refresh();
  }

  async add(name: string, password: string): Promise<Passkey> {
    const optionsJSON = await firstValueFrom(this.api.passkeyOptions({ password }));
    const response = await startRegistration({ optionsJSON });
    return firstValueFrom(this.api.addPasskey({ name, response }));
  }

  async remove({ id, host, isCurrent }: Passkey): Promise<void> {
    await firstValueFrom(this.api.removePasskey(id));
    // Lets the password manager forget it too. Not all of them can.
    void sendSignal({ signalName: "unknownCredential", rpID: host, credentialID: id }).catch(
      () => undefined
    );
    if (isCurrent) this.session.expire();
  }

  /** Close the browser's prompt, if there is one. */
  cancel(): void {
    WebAuthnAbortService.cancelCeremony();
  }
}

/** What to tell the user when using or adding a passkey failed. */
export function describePasskeyError(error: unknown, action: "get" | "create"): string {
  // The library keeps the names of the browser's errors.
  switch (error instanceof Error ? error.name : "") {
    case "NotAllowedError":
      // Browsers don't say which it was, for privacy.
      return action === "get"
        ? "No passkey was used. Either you cancelled, it took too long, or this device has none for Animetarr."
        : "No passkey was added. Either you cancelled, or it took too long.";
    case "InvalidStateError":
      return "This device already has a passkey for Animetarr. If that one doesn't work any more, remove it from the list first.";
    case "ConstraintError":
    case "NotSupportedError":
      return "This device can't keep a passkey that asks for a PIN, a fingerprint or your face. Try another device or a password manager.";
    case "SecurityError":
      return "Your browser doesn't allow passkeys at this address.";
    case "AbortError":
      return "";
    default:
      return describeError(error).message;
  }
}
