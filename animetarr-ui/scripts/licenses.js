// Adds the icons and the palette of Catppuccin, which Angular doesn't know about,
// to the licenses of the packages and fonts in the bundle. The server shows them
// at /licenses.txt.
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const bundled = new URL("../../dist/ui/3rdpartylicenses.txt", import.meta.url);
const icons = new URL("../src/icons/LICENSE.txt", import.meta.url);
const palette = new URL("../src/schemes/CATPPUCCIN-LICENSE.txt", import.meta.url);

const text = [
  "User interface\n==============",
  readFileSync(bundled, "utf8").trim(),
  `Material Symbols, and the GitHub icon of Material Design Icons\n\n${readFileSync(icons, "utf8").trim()}`,
  `The palette of Catppuccin\n\n${readFileSync(palette, "utf8").trim()}`,
].join(`\n\n${"-".repeat(80)}\n\n`);
writeFileSync(new URL("ui-licenses.txt", bundled), `${text}\n\n`);
rmSync(bundled);
