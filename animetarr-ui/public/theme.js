// Runs before anything is drawn, so that a chosen theme doesn't flash. The UI
// itself changes it later; see src/app/core/theme.ts.
(() => {
  try {
    const theme = localStorage.getItem("theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch {
    // Storage is blocked, so follow the system.
  }
})();
