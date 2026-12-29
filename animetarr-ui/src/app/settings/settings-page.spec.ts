import { TestBed } from "@angular/core/testing";
import type { PasskeySettings } from "@api";
import { describe, expect, it } from "vitest";

import { openApp, PREFERENCES, settle } from "../../testing/app";
import { browserError, passkey, passkeySettings, stubPasskeys } from "../../testing/passkeys";
import { IS_FRAMED } from "../core/framed";
import { suggestName } from "./add-passkey";

const OPTIONS = {
  challenge: "AQID",
  rp: { id: "localhost", name: "Animetarr" },
  user: { id: "AQID", name: "Animetarr", displayName: "Animetarr" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
};

async function openSettings(settings: PasskeySettings) {
  const app = await openApp("/settings");
  const answer = async (next: PasskeySettings) => {
    app.http.expectOne({ url: "/passkeys", method: "GET" }).flush(next);
    await settle();
  };
  const type = async (name: string, value: string) => {
    const field = app.query(`input[name=${name}]`);
    if (!(field instanceof HTMLInputElement)) throw new Error(`There is no field ${name}.`);
    field.value = value;
    field.dispatchEvent(new Event("input"));
    await settle();
  };
  await answer(settings);
  return { ...app, answer, type };
}

describe("the settings page", () => {
  it("needs a sign-in", async () => {
    const app = await openApp("/settings", false);
    expect(app.query("input[name=password]")).not.toBeNull();
    app.http.expectNone("/passkeys");
  });

  it("lists the passkeys, and says which don't work", async () => {
    stubPasskeys();
    const app = await openSettings(
      passkeySettings({
        passkeys: [
          passkey("1", { name: "Phone", isCurrent: true, lastUsedAt: "2026-12-20T12:00:00.000Z" }),
          passkey("2", { problem: "password-changed" }),
          passkey("3", { problem: "other-host", host: "old.example.com" }),
        ],
      })
    );
    const items = [...document.querySelectorAll("li")].map((item) => item.textContent);
    expect(items[0]).toMatch(/Phone.*Last used.*You are signed in with it here/s);
    expect(items[1]).toMatch(/Never used.*the password was changed/s);
    expect(items[2]).toContain("it was made for old.example.com");
    expect(app.find("Add a passkey")).toBeDefined();
    expect(app.query(".banner")).toBeNull();
  });

  it.each<[Partial<PasskeySettings>, string]>([
    [{ origin: null, problem: "not-set" }, "They need HTTPS and a domain name"],
    [{ origin: "http://anime.example.com", problem: "not-https" }, "only allow them over HTTPS"],
    [{ origin: "https://192.168.1.5", problem: "ip-address" }, "not at an IP address"],
    [{ origin: "https://anime.example.com" }, "you opened Animetarr at " + location.origin],
  ])("explains %o", async (settings, reason) => {
    stubPasskeys();
    const app = await openSettings(passkeySettings(settings));
    expect(app.text()).toContain(reason);
    expect(app.find("Add a passkey")).toBeUndefined();
  });

  it("explains a browser without passkeys", async () => {
    const app = await openSettings(passkeySettings());
    expect(app.text()).toContain("This browser doesn't support passkeys.");
  });

  it("offers a tab in a frame, and loads again on the way back", async () => {
    stubPasskeys();
    TestBed.overrideProvider(IS_FRAMED, { useValue: true });
    const app = await openSettings(passkeySettings());
    const link = app.find("Open the settings in their own tab");
    expect(link?.getAttribute("href")).toBe("/settings");
    expect(app.find("Add a passkey")).toBeUndefined();
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    await app.answer(passkeySettings({ passkeys: [passkey("1")] }));
    expect(app.text()).toContain("Passkey 1");
  });

  it.each([
    ["container", "lost when the container is recreated"],
    ["process", "lost whenever the server stops"],
  ] as const)("warns when data only lasts as long as the %s", async (dataLifetime, warning) => {
    const app = await openSettings(passkeySettings({ dataLifetime }));
    expect(app.text()).toContain(warning);
  });

  it("offers to try again when they can't be loaded", async () => {
    const app = await openApp("/settings");
    app.http.expectOne("/passkeys").error(new ProgressEvent("error"));
    await settle();
    expect(app.query("[role=alert]")?.textContent).toContain("can't be reached");
    await app.click("Try again");
    app.http.expectOne("/passkeys");
  });
});

describe("adding a passkey", () => {
  it("asks for the password first, and then the browser", async () => {
    const { create } = stubPasskeys();
    const app = await openSettings(passkeySettings());
    await app.click("Add a passkey");
    await app.type("name", " Phone ");
    await app.click("Continue");
    expect(app.query("mat-dialog-container [role=alert]")?.textContent).toBe("Enter the password.");
    await app.type("password", "secret");
    await app.click("Continue");
    const options = app.http.expectOne({ url: "/passkeys/options", method: "POST" });
    expect(options.request.body).toEqual({ password: "secret" });
    expect(create).not.toHaveBeenCalled();
    options.flush(OPTIONS);
    await settle();
    const added = app.http.expectOne({ url: "/passkeys", method: "POST" });
    expect(added.request.body).toMatchObject({ name: "Phone", response: { id: "AQID" } });
    added.flush(passkey("AQID", { name: "Phone" }));
    await settle();
    await app.answer(passkeySettings({ passkeys: [passkey("AQID", { name: "Phone" })] }));
    expect(app.text()).toContain("“Phone” was added.");
    expect(app.query("mat-dialog-container")).toBeNull();
  });

  it("stays signed in when the password is wrong", async () => {
    stubPasskeys();
    const app = await openSettings(passkeySettings());
    await app.click("Add a passkey");
    await app.type("password", "guess");
    await app.click("Continue");
    app.http
      .expectOne("/passkeys/options")
      .flush({ message: "That password is not right." }, { status: 403, statusText: "" });
    await settle();
    expect(app.query("mat-dialog-container [role=alert]")?.textContent).toBe("That password is not right.");
  });

  it.each([
    ["NotAllowedError", "you cancelled"],
    ["InvalidStateError", "already has a passkey"],
    ["ConstraintError", "Try another device"],
  ])("explains %s", async (name, message) => {
    const { create } = stubPasskeys();
    create.mockRejectedValue(browserError(name));
    const app = await openSettings(passkeySettings());
    await app.click("Add a passkey");
    await app.type("password", "secret");
    await app.click("Continue");
    app.http.expectOne("/passkeys/options").flush(OPTIONS);
    await settle();
    expect(app.query("mat-dialog-container [role=alert]")?.textContent).toContain(message);
    expect(app.find("Continue")?.getAttribute("aria-disabled")).not.toBe("true");
  });

  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)", "iPhone"],
    ["Mozilla/5.0 (Linux; Android 16) Chrome/140", "Android device"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0)", "Linux PC"],
    ["something else", "Passkey"],
  ])("suggests a name for %s", (userAgent, name) => {
    expect(suggestName(userAgent)).toBe(name);
  });
});

describe("a passkey in the list", () => {
  it("can be renamed", async () => {
    const app = await openSettings(passkeySettings({ passkeys: [passkey("1")] }));
    await app.click("Rename Passkey 1");
    await app.type("name", "Laptop");
    await app.click("Rename");
    const request = app.http.expectOne({ url: "/passkeys/1", method: "PATCH" });
    expect(request.request.body).toEqual({ name: "Laptop" });
    request.flush(null);
    await settle();
    await app.answer(passkeySettings({ passkeys: [passkey("1", { name: "Laptop" })] }));
    expect(app.find("Rename Laptop")).toBeDefined();
  });

  it("is removed after a question, and the password manager is told", async () => {
    const { signalUnknownCredential } = stubPasskeys();
    const app = await openSettings(passkeySettings({ passkeys: [passkey("1")] }));
    await app.click("Remove Passkey 1");
    await app.click("Cancel");
    await app.answer(passkeySettings({ passkeys: [passkey("1")] }));
    await app.click("Remove Passkey 1");
    await app.click("Remove");
    app.http.expectOne({ url: "/passkeys/1", method: "DELETE" }).flush(null);
    await settle();
    await app.answer(passkeySettings());
    expect(signalUnknownCredential).toHaveBeenCalledWith({ rpId: location.hostname, credentialId: "1" });
    expect(app.text()).toContain("“Passkey 1” was removed.");
    expect(document.activeElement?.id).toBe("passkeys-heading");
  });

  it("ends this session if it was started with it", async () => {
    stubPasskeys();
    const app = await openSettings(passkeySettings({ passkeys: [passkey("1", { isCurrent: true })] }));
    await app.click("Remove Passkey 1");
    expect(app.text()).toContain("That includes this one");
    await app.click("Remove");
    app.http.expectOne({ url: "/passkeys/1", method: "DELETE" }).flush(null);
    await settle();
    expect(app.query("input[name=password]")).not.toBeNull();
    app.http.expectNone("/passkeys");
  });
});

describe("the tabs", () => {
  it("can be turned off, but not all of them", async () => {
    const app = await openApp("/settings", true, { ...PREFERENCES, hiddenTabs: ["shorts", "extras", "music"] });
    const toggles = () => [...document.querySelectorAll<HTMLButtonElement>("app-shown-tabs button")];
    const states = () => toggles().map((toggle) => toggle.getAttribute("aria-checked"));
    expect(states()).toEqual(["true", "true", "true", "false", "false", "false"]);
    toggles()[1].click();
    await settle();
    const change = await app.requestOf({ method: "PATCH", url: "/preferences" });
    expect(change.request.body).toEqual({ hiddenTabs: ["web", "shorts", "extras", "music"] });
    change.flush({});
    toggles()[0].click();
    await settle();
    expect(toggles()[2].getAttribute("aria-disabled")).toBe("true");
    toggles()[2].click();
    await settle();
    expect(states()).toEqual(["false", "false", "true", "false", "false", "false"]);
  });
});
