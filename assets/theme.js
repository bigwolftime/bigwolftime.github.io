(() => {
  const root = document.documentElement;
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  const preferenceKey = "loffer.theme";
  let preference = "system";

  try {
    const saved = localStorage.getItem(preferenceKey);
    if (saved === "light" || saved === "dark") preference = saved;
  } catch {
    // System appearance is available even when storage is blocked.
  }

  // Apply the selected appearance and notify the comment widget when it changes.
  function applyTheme() {
    const theme = preference === "system" ? (systemTheme.matches ? "dark" : "light") : preference;
    if (root.dataset.theme === theme) return;

    root.dataset.theme = theme;
    document.dispatchEvent(new Event("themechange"));
  }

  applyTheme();
  systemTheme.addEventListener("change", applyTheme);
  window.addEventListener("pageshow", applyTheme);

  // The selector is rendered in the page body after this early theme script.
  document.addEventListener("DOMContentLoaded", () => {
    const selector = document.querySelector("#theme-preference");
    selector.value = preference;
    selector.hidden = false;

    selector.addEventListener("change", () => {
      preference = selector.value;
      try {
        localStorage.setItem(preferenceKey, preference);
      } catch {
        // The selection still applies to the current page.
      }
      applyTheme();
    });

    window.addEventListener("storage", (event) => {
      if (event.key !== preferenceKey && event.key !== null) return;
      const saved = event.newValue;
      preference = saved === "light" || saved === "dark" ? saved : "system";
      selector.value = preference;
      applyTheme();
    });
  });
})();
