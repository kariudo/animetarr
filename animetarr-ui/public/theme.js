// Runs before anything is drawn, so that a chosen theme doesn't flash. The UI
// itself changes it later; see src/app/core/theme.ts, which has the same colors.
(() => {
  // The background of each, for the bars of the browser.
  const colors = {
    light: "#f6f8f6",
    dark: "#0c1211",
    "catppuccin-latte": "#eff1f5",
    "catppuccin-frappe": "#292c3c",
    "catppuccin-macchiato": "#1e2030",
    "catppuccin-mocha": "#181825",
    synthwave: "#150a2b",
  };
  try {
    const theme = localStorage.getItem("theme");
    if (!Object.hasOwn(colors, theme)) return;
    document.documentElement.dataset.theme = theme;
    // The first one counts. Those for the system's light and dark follow it.
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = colors[theme];
    document.querySelector("meta[name=theme-color]").before(meta);
  } catch {
    // Storage is blocked, so follow the system.
  }
})();
