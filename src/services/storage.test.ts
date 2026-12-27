import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { findMount, openStorage } from "./storage";

let warnings: string[];
beforeEach(() => {
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((message: string) => void warnings.push(message));
});

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "animetarr-data-"));
  onTestFinished(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true });
  });
  return dir;
}

function open(...args: Parameters<typeof openStorage>) {
  const storage = openStorage(...args);
  onTestFinished(() => storage.db.close());
  return storage;
}

const mountLine = (point: string, type = "ext4", root = "/") =>
  `36 35 98:0 ${root} ${point} rw master:1 - ${type} /dev/x rw\n`;
const containerRoot = mountLine("/", "overlay");

const local = { isDefault: true, inImage: false };
const image = { isDefault: true, inImage: true };
// Root can write anywhere, so these directories would not be refused.
const itAsUser = process.getuid?.() === 0 ? it.skip : it;

describe("openStorage", () => {
  it("creates the directory and the file", () => {
    const dir = join(newDir(), "a", "b");
    const { file, db, lifetime } = open({ ...local, dir });
    expect(lifetime).toBe("lasting");
    expect(file).toBe(join(dir, "animetarr.db"));
    expect(existsSync(join(dir, "animetarr.db"))).toBe(true);
    expect(db.prepare("SELECT * FROM kv").all()).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("keeps the files private, and makes existing ones private", () => {
    const dir = newDir();
    const file = join(dir, "animetarr.db");
    const modes = () => ["", "-wal", "-shm"].map((suffix) => statSync(file + suffix).mode & 0o777);
    const first = open({ ...local, dir });
    expect(modes()).toEqual([0o600, 0o600, 0o600]);
    for (const suffix of ["", "-wal", "-shm"]) chmodSync(file + suffix, 0o644);
    expect(first.db.isOpen).toBe(true);
    open({ ...local, dir });
    expect(modes()).toEqual([0o600, 0o600, 0o600]);
  });

  it("warns that data is lost with the container when nothing is mounted", () => {
    const dir = newDir();
    expect(open({ ...image, dir }, containerRoot)).toMatchObject({
      file: join(dir, "animetarr.db"),
      lifetime: "container",
    });
    expect(warnings).toEqual([expect.stringContaining(`${dir} is not on a volume`)]);
  });

  it("warns about a mount in memory, but not about a volume", () => {
    const dir = newDir();
    const inMemory = open({ ...image, dir }, containerRoot + mountLine(dir, "tmpfs"));
    expect(inMemory.lifetime).toBe("container");
    expect(warnings).toHaveLength(1);
    expect(open({ ...image, dir }, containerRoot + mountLine(dir)).lifetime).toBe("lasting");
    open({ ...image, dir }, containerRoot + mountLine(dir, "tmpfs", "/host/dir"));
    expect(warnings).toHaveLength(1);
  });

  itAsUser("runs in memory when the default directory can't be written to", () => {
    const dir = newDir();
    chmodSync(dir, 0o500);
    for (const config of [local, image]) {
      warnings = [];
      const { file, db, lifetime } = open({ ...config, dir }, containerRoot);
      expect(file).toBeUndefined();
      expect(lifetime).toBe("process");
      expect(db.prepare("SELECT * FROM kv").all()).toEqual([]);
      expect(warnings).toEqual([expect.stringMatching(/EACCES[^]*only kept in memory/)]);
    }
  });

  itAsUser("refuses a mounted directory it can't write to, and says who needs access", () => {
    const dir = newDir();
    chmodSync(dir, 0o500);
    const owner = `${process.getuid?.()}:${process.getgid?.()}`;
    expect(() => openStorage({ ...image, dir }, containerRoot + mountLine(dir))).toThrow(
      new RegExp(`${dir} \\(EACCES\\).*uid ${process.getuid?.()}.*sudo chown -R ${owner}.*podman unshare chown -R ${owner}.*:Z`)
    );
  });

  itAsUser("refuses a chosen directory it can't write to", () => {
    const dir = newDir();
    chmodSync(dir, 0o500);
    expect(() => openStorage({ dir, isDefault: false, inImage: false })).toThrow(/DATA_DIR/);
  });

  itAsUser("refuses to hide existing data that it can't write to", () => {
    const dir = newDir();
    const file = join(dir, "animetarr.db");
    writeFileSync(file, "data");
    chmodSync(file, 0o400);
    expect(() => openStorage({ ...local, dir })).toThrow(`can't write to ${file}`);
  });

  it("refuses to hide existing data that it can't read", () => {
    const dir = newDir();
    writeFileSync(join(dir, "animetarr.db"), "not a database".repeat(100));
    expect(() => openStorage({ ...local, dir })).toThrow(/damaged or is not a database/);
  });

  it("runs in memory when something else has the name of the default directory", () => {
    const dir = join(newDir(), "data");
    writeFileSync(dir, "a file");
    expect(open({ ...local, dir }).file).toBeUndefined();
    rmSync(dir);
    mkdirSync(dir);
    expect(open({ ...local, dir }).file).toBeDefined();
  });
});

describe("findMount", () => {
  it.each([
    ["/data", containerRoot, { point: "/", isTemporary: false }],
    ["/data", containerRoot + mountLine("/data"), { point: "/data", isTemporary: false }],
    ["/data/sub", mountLine("/data") + containerRoot, { point: "/data", isTemporary: false }],
    ["/data", containerRoot + mountLine("/database"), { point: "/", isTemporary: false }],
    ["/data", mountLine("/data") + mountLine("/data", "tmpfs"), { point: "/data", isTemporary: true }],
    ["/my data", containerRoot + mountLine("/my\\040data"), { point: "/my data", isTemporary: false }],
    ["/data", "", undefined],
  ])("finds the mount of %s", (path, mounts, expected) => {
    expect(findMount(path, mounts)).toEqual(expected);
  });
});
