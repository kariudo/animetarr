// Writes the licenses of the npm packages that ended up in a bundle.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The directory of the package that a file is in, such as node_modules/a. */
function packageOf(path) {
  const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path);
  return match?.[1];
}

/**
 * @param {string} title What the bundle is.
 * @param {string[]} files The files in it, relative to the current directory.
 * @param {string} output
 */
export function writeLicenses(title, files, output) {
  const packages = [...new Set(files.map(packageOf).filter((path) => path !== undefined))];
  const entries = packages.map((path) => {
    const { name, version, license } = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    const file = readdirSync(path).find((entry) => /^licen[sc]e(\.|$)/i.test(entry));
    // Some only name their license in package.json.
    const text = file && readFileSync(join(path, file), "utf8").trim();
    return `${name} ${version} (${license})\n\n${text ?? "The package has no license text."}\n`;
  });
  if (!existsSync(dirname(output))) throw new Error(`There is no directory for ${output}.`);
  const line = `\n${"-".repeat(80)}\n\n`;
  writeFileSync(output, `${title}\n${"=".repeat(title.length)}\n\n${entries.sort().join(line)}`);
}
