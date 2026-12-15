(() => {
  const root = document.documentElement;

  // Daylight is 07:00–19:00 on the reader's device.
  function applyLocalTheme() {
    const hour = new Date().getHours();
    const theme = hour >= 7 && hour < 19 ? "light" : "dark";
    if (root.dataset.theme === theme) return;

    root.dataset.theme = theme;
    document.dispatchEvent(new Event("themechange"));
  }

  // Check on each local minute boundary, including if the page remains open overnight.
  function checkAtNextMinute() {
    setTimeout(() => {
      applyLocalTheme();
      checkAtNextMinute();
    }, 60_000 - (Date.now() % 60_000));
  }

  applyLocalTheme();
  checkAtNextMinute();
  window.addEventListener("pageshow", applyLocalTheme);
  document.addEventListener("visibilitychange", applyLocalTheme);
})();
