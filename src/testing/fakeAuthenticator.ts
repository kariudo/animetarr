import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { z } from "zod";

/** The part of the server's options that matters here. */
export const creationOptions = z.looseObject({
  challenge: z.string(),
  rp: z.object({ id: z.string() }),
  user: z.looseObject({ id: z.string() }),
});
export const requestOptions = z.looseObject({ challenge: z.string(), rpId: z.string() });

/** What a browser or a device would get wrong, or an attacker would try. */
export interface Flaws {
  origin?: string;
  rpId?: string;
  isVerified?: boolean;
  isSynced?: boolean;
  counter?: number;
  userHandle?: string;
  /** The page around the frame that asked. */
  topOrigin?: string;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();
const encode = (data: string | Uint8Array) => Buffer.from(data).toString("base64url");

/** A device or a password manager with one passkey, and the browser it is used in. */
export class FakeAuthenticator {
  private readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  private readonly credentialId = randomBytes(16);
  readonly id = encode(this.credentialId);
  private userHandle = "none";
  private counter = 0;

  constructor(
    private readonly origin: string,
    /** A synced one never counts. */
    private readonly isSynced = false
  ) {}

  create(options: z.infer<typeof creationOptions>, flaws: Flaws = {}): RegistrationResponseJSON {
    this.userHandle = options.user.id;
    const { x = "", y = "" } = this.keys.publicKey.export({ format: "jwk" });
    const publicKey = isoCBOR.encode(
      new Map<number, number | Uint8Array<ArrayBuffer>>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(Buffer.from(x, "base64url"))],
        [-3, new Uint8Array(Buffer.from(y, "base64url"))],
      ])
    );
    const length = Buffer.alloc(2);
    length.writeUInt16BE(this.credentialId.length);
    const attested = Buffer.concat([Buffer.alloc(16), length, this.credentialId, publicKey]);
    const authData = Buffer.concat([this.authData(options.rp.id, 0x40, flaws), attested]);
    const attestation = new Map<string, string | Uint8Array<ArrayBuffer> | Map<string, string>>([
      ["fmt", "none"],
      ["attStmt", new Map<string, string>()],
      ["authData", new Uint8Array(authData)],
    ]);
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: this.clientData("webauthn.create", options.challenge, flaws),
        attestationObject: encode(isoCBOR.encode(attestation)),
        transports: ["internal"],
      },
    };
  }

  get(options: z.infer<typeof requestOptions>, flaws: Flaws = {}): AuthenticationResponseJSON {
    const authData = this.authData(options.rpId, 0, flaws);
    const clientData = this.clientData("webauthn.get", options.challenge, flaws);
    const signed = Buffer.concat([authData, sha256(Buffer.from(clientData, "base64url"))]);
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientData,
        authenticatorData: encode(authData),
        signature: encode(sign("sha256", signed, this.keys.privateKey)),
        userHandle: flaws.userHandle ?? this.userHandle,
      },
    };
  }

  private clientData(type: string, challenge: string, { origin, topOrigin }: Flaws): string {
    const frame = topOrigin === undefined ? { crossOrigin: false } : { crossOrigin: true, topOrigin };
    return encode(JSON.stringify({ type, challenge, origin: origin ?? this.origin, ...frame }));
  }

  private authData(rpId: string, extraFlags: number, flaws: Flaws): Buffer {
    const verified = (flaws.isVerified ?? true) ? 0x04 : 0;
    const flags = 0x01 | verified | ((flaws.isSynced ?? this.isSynced) ? 0x18 : 0) | extraFlags;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(flaws.counter ?? (this.isSynced ? 0 : ++this.counter));
    return Buffer.concat([sha256(flaws.rpId ?? rpId), Buffer.from([flags]), counter]);
  }
}
