import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { type Env, loadEnvFile, parseEnvFile } from "./envFile";

describe("parseEnvFile", () => {
  // Expected values were taken from dotenv 8.6.0, which earlier versions used.
  it.each([
    ["an unquoted #", "PASSWORD=abc#123", "abc#123"],
    ["a # after a space", "PASSWORD=abc # 123", "abc # 123"],
    ["double quotes", 'PASSWORD="abc#123"', "abc#123"],
    ["single quotes", "PASSWORD='abc 123'", "abc 123"],
    ["backquotes", "PASSWORD=`abc`", "`abc`"],
    ["an escaped newline in double quotes", 'PASSWORD="a\\nb"', "a\nb"],
    ["an escaped newline without quotes", "PASSWORD=a\\nb", "a\\nb"],
    ["quotes within the value", 'PASSWORD=a"b"c', 'a"b"c'],
    ["a comment after quotes", 'PASSWORD="abc" # x', '"abc" # x'],
    ["spaces around it", "  PASSWORD =  abc  ", "abc"],
    ["an = in the value", "PASSWORD=a=b", "a=b"],
    ["no value", "PASSWORD=", ""],
    ["a byte order mark", "\uFEFFPASSWORD=abc", "abc"],
  ])("reads a value with %s", (_case, text, expected) => {
    expect(parseEnvFile(text)).toEqual({ PASSWORD: expected });
  });

  it("handles CRLF, comments, blank lines and a stray quote", () => {
    expect(parseEnvFile('# note\r\nA="1"\r\n\r\nB="2\r\nnonsense\r\nC=3\r\n')).toEqual({
      A: "1",
      B: '"2',
      C: "3",
    });
  });
});

describe("loadEnvFile", () => {
  function envFile(text: string): string {
    const dir = mkdtempSync(join(tmpdir(), "animetarr-"));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    const path = join(dir, ".env");
    writeFileSync(path, text);
    return path;
  }

  it("lets variables that are already set win, even if empty", () => {
    const env: Env = { A: "real", B: "" };
    loadEnvFile(envFile("A=file\nB=file\nC=file"), env);
    expect(env).toEqual({ A: "real", B: "", C: "file" });
  });

  it("does without a file, and warns about one it can't read", () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const path = envFile("");
    const env: Env = {};
    loadEnvFile(`${path}.missing`, env);
    expect(warn).not.toHaveBeenCalled();
    loadEnvFile(join(path, ".."), env); // Docker mounts a directory if the file is missing.
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("EISDIR"));
    expect(env).toEqual({});
  });
});
