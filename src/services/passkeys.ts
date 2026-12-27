// Passkeys: signing in with the key of a device instead of the password.
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type VerifiedAuthenticationResponse,
  type VerifiedRegistrationResponse,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { COSEALG } from "@simplewebauthn/server/helpers";

import { errorCode, HttpError } from "../errors";
import type { DataLifetime, Passkey, PasskeySettings, PublicUrlProblem } from "../models/api";
import { type Challenge, Challenges } from "./challenges";
import type { Database } from "./db";
import { PasskeyStore, type StoredPasskey } from "./passkeyStore";

const NAME = "Animetarr";
/** How long the browser waits for the user. The challenge lasts as long. */
const CEREMONY_MS = 5 * 60_000;
/**
 * What every authenticator has at least one of. Fixed here, and not left to the
 * library, whose choice depends on what this Node.js can verify: a passkey has
 * to go on working when the data is moved to another one.
 */
const ALGORITHMS = [COSEALG.ES256, COSEALG.EdDSA, COSEALG.RS256];

export interface PasskeyOptions {
  /** PUBLIC_URL. The expected origin comes from here only, never from a request. */
  publicUrl?: string;
  /** Origins that may show the UI in a frame, and let it use passkeys there. */
  frameAncestors?: readonly string[];
  dataLifetime?: DataLifetime;
}

/** Why a passkey was refused. The message is for the user. */
export class PasskeyError extends HttpError {
  /** @param reason For the log. It never holds what the browser sent. */
  constructor(readonly reason: string, message: string, code?: string) {
    super(401, message, { code });
    this.name = "PasskeyError";
  }
}

export class Passkeys {
  readonly challenges = new Challenges(CEREMONY_MS);
  private readonly store: PasskeyStore;
  private readonly problem: PublicUrlProblem | null;

  constructor(
    db: Database,
    private readonly password: string,
    private readonly options: PasskeyOptions = {}
  ) {
    this.store = new PasskeyStore(db);
    this.problem = problemOf(options.publicUrl);
  }

  /**
   * Where a passkey can be used to sign in, or null if there is none. One that
   * was refused because the password changed counts, since it works again if the
   * password is changed back, which only using it can tell.
   */
  signInOrigin(): string | null {
    const address = this.address();
    return address && this.store.getAll().some(({ rpId }) => rpId === address.rpId)
      ? address.origin
      : null;
  }

  settings(currentId: string | null): PasskeySettings {
    return {
      origin: this.options.publicUrl ?? null,
      problem: this.problem,
      dataLifetime: this.options.dataLifetime ?? "lasting",
      passkeys: this.store.getAll().map((passkey) => this.describe(passkey, currentId)),
    };
  }

  isKnown(id: string): boolean {
    return this.store.get(id) !== undefined;
  }

  // Signing in

  signInOptions(challenge: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return generateAuthenticationOptions({
      rpID: this.requireAddress().rpId,
      challenge: new Uint8Array(Buffer.from(challenge, "base64url")),
      // No list of passkeys: the browser knows which ones it has for this site,
      // and strangers needn't learn their ids.
      allowCredentials: [],
      userVerification: "required",
      timeout: CEREMONY_MS,
    });
  }

  /**
   * Check the answer of a passkey, and record that it was used.
   *
   * @throws PasskeyError if it is refused.
   */
  async verifySignIn(response: AuthenticationResponseJSON, challenge: Challenge): Promise<void> {
    const { origin, rpId } = this.requireAddress();
    const { publicKey } = this.require(response.id);
    let result: VerifiedAuthenticationResponse;
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge.value,
        expectedOrigin: origin,
        expectedRPID: rpId,
        expectedTopOrigin: this.topOrigins(),
        requireUserVerification: true,
        // The counter is compared below, where it is known what kind it is.
        credential: { id: response.id, publicKey, counter: 0 },
      });
    } catch (error) {
      throw invalid(error);
    }
    if (!result.verified) throw invalid();

    // Nothing waits from here on, so that of two answers with the same
    // challenge or counter only one gets through. The passkey is read again,
    // because it may have been removed in the meantime.
    challenge.use();
    const passkey = this.require(response.id);
    if (this.hashUser(response.response.userHandle ?? "") !== passkey.userHash) {
      this.store.markPasswordChanged(passkey.id);
      throw new PasskeyError(
        "it was added under another password",
        "The password was changed after this passkey was added. Sign in with the password, then add the passkey again.",
        "password-changed"
      );
    }
    const { newCounter, credentialDeviceType } = result.authenticationInfo;
    // Whether a passkey can be synced never changes, says the specification.
    if ((credentialDeviceType === "multiDevice") !== passkey.isSynced) {
      throw new PasskeyError(
        "it can be synced now and could not before, or the other way round",
        "This passkey was refused, because it has changed since it was added. Sign in with the password, remove it in the settings and add it again."
      );
    }
    if (isCopy(passkey, newCounter)) {
      throw new PasskeyError(
        "its counter went back, so there may be a copy of its key",
        "This passkey was refused, because it may have been copied. Sign in with the password, and remove it in the settings."
      );
    }
    this.store.recordUse(passkey.id, newCounter);
  }

  // Adding

  addOptions(challenge: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const { rpId } = this.requireAddress();
    return generateRegistrationOptions({
      rpName: NAME,
      rpID: rpId,
      userName: NAME,
      userDisplayName: NAME,
      userID: new Uint8Array(Buffer.from(userHandleFor(challenge), "base64url")),
      challenge: new Uint8Array(Buffer.from(challenge, "base64url")),
      attestationType: "none",
      // So that a device doesn't get a second one. One that no longer works
      // may be replaced.
      excludeCredentials: this.store
        .getAll()
        .filter((passkey) => passkey.rpId === rpId && !passkey.passwordChanged)
        .map(({ id, transports }) => ({ id, transports })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      supportedAlgorithmIDs: ALGORITHMS,
      timeout: CEREMONY_MS,
    });
  }

  /** @throws HttpError if the answer is not valid. */
  async add(name: string, response: RegistrationResponseJSON, challenge: Challenge): Promise<Passkey> {
    const { origin, rpId } = this.requireAddress();
    let result: VerifiedRegistrationResponse;
    try {
      result = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge.value,
        expectedOrigin: origin,
        expectedRPID: rpId,
        expectedTopOrigin: this.topOrigins(),
        requireUserVerification: true,
        supportedAlgorithmIDs: ALGORITHMS,
      });
    } catch (error) {
      throw notAdded(error);
    }
    if (!result.verified) throw notAdded();

    challenge.use();
    const { credential, credentialDeviceType } = result.registrationInfo;
    if (this.isKnown(credential.id)) throw new HttpError(409, "This passkey was added before.");
    const passkey: StoredPasskey = {
      id: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      isSynced: credentialDeviceType === "multiDevice",
      transports: credential.transports ?? [],
      rpId,
      userHash: this.hashUser(userHandleFor(challenge.value)),
      passwordChanged: false,
      name,
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    this.store.add(passkey);
    return this.describe(passkey, null);
  }

  // Managing. An id that isn't there was removed in another tab.

  rename(id: string, name: string): void {
    if (!this.store.rename(id, name)) throw notFound();
  }

  /** Remove it, and end the sessions that were started with it. */
  remove(id: string): void {
    if (!this.store.delete(id)) throw notFound();
  }

  private describe(passkey: StoredPasskey, currentId: string | null): Passkey {
    const isElsewhere = this.address() !== null && passkey.rpId !== this.address()?.rpId;
    return {
      id: passkey.id,
      name: passkey.name,
      createdAt: new Date(passkey.createdAt).toISOString(),
      lastUsedAt: passkey.lastUsedAt === null ? null : new Date(passkey.lastUsedAt).toISOString(),
      host: passkey.rpId,
      problem: isElsewhere ? "other-host" : passkey.passwordChanged ? "password-changed" : null,
      isCurrent: passkey.id === currentId,
    };
  }

  private address(): { origin: string; rpId: string } | null {
    const { publicUrl } = this.options;
    if (publicUrl === undefined || this.problem !== null) return null;
    // The whole host name, not its domain, so that other hosts can't use them.
    return { origin: publicUrl, rpId: new URL(publicUrl).hostname };
  }

  private requireAddress(): { origin: string; rpId: string } {
    const address = this.address();
    if (!address) throw new HttpError(409, "Passkeys need a suitable PUBLIC_URL. See the settings page.");
    return address;
  }

  private require(id: string): StoredPasskey {
    const passkey = this.store.get(id);
    if (!passkey) throw new PasskeyError("it was removed", "This passkey was removed. Use the password instead.");
    return passkey;
  }

  /** For a frame whose parent lets it use passkeys. */
  private topOrigins(): string[] {
    return [...(this.options.frameAncestors ?? [])];
  }

  /**
   * Ties a passkey to the password, so that changing the password shuts out
   * everyone, also whoever added a passkey while they knew it.
   *
   * The user handle is random, and only the passkey holds it. So, as with the
   * sessions, nobody can guess the password from what is stored.
   */
  private hashUser(userHandle: string): string {
    return createHmac("sha256", this.password).update(`passkey ${userHandle}`).digest("base64url");
  }
}

/** A random one for every passkey. The challenge is that, and is used only once. */
function userHandleFor(challenge: string): string {
  return createHmac("sha256", "user handle").update(challenge).digest("base64url");
}

/**
 * A passkey that stays on one device counts its signatures, if it counts at all,
 * so a number that doesn't rise means that another device has the same key.
 * Synced ones are on several devices by design: they send 0, or numbers that
 * mean nothing.
 */
function isCopy({ isSynced, counter }: StoredPasskey, newCounter: number): boolean {
  return !isSynced && (counter > 0 || newCounter > 0) && newCounter <= counter;
}

function problemOf(publicUrl: string | undefined): PublicUrlProblem | null {
  if (publicUrl === undefined) return "not-set";
  const { protocol, hostname } = new URL(publicUrl);
  if (isIP(hostname)) return "ip-address";
  // Browsers treat these as safe, because nothing leaves the computer.
  const isLocal = hostname === "localhost" || hostname.endsWith(".localhost");
  return protocol === "https:" || isLocal ? null : "not-https";
}

/** The library's messages quote the request, so only its codes are logged. */
const describeCause = (error: unknown) =>
  `its answer is not valid${errorCode(error) ? ` (${errorCode(error)})` : ""}`;

const invalid = (error?: unknown) =>
  new PasskeyError(describeCause(error), "This passkey was not accepted. Try again, or use the password.");

const notAdded = (error?: unknown) => {
  console.warn(`A passkey was not added: ${describeCause(error)}.`);
  return new HttpError(400, "The passkey was not accepted, so it was not added. Try again.");
};

const notFound = () => new HttpError(404, "This passkey was already removed.");
