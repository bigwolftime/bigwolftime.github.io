const sidebarToggle = document.querySelector(".sidebar-toggle");
// Compact layouts use a disclosure menu and keep their state separate from the desktop rail.
const compactSidebar = window.matchMedia("(max-width: 48rem)");
const sidebarPreference = "loffer.sidebar.collapsed";
let desktopCollapsed = false;
let compactCollapsed = true;

try {
  desktopCollapsed = localStorage.getItem(sidebarPreference) === "true";
} catch {
  // The menu still works when browser storage is unavailable.
}

// Keep the layout and the button's announced state in sync at either viewport size.
function updateSidebar() {
  const collapsed = compactSidebar.matches ? compactCollapsed : desktopCollapsed;
  const action = collapsed ? "展开菜单" : "收起菜单";

  document.body.classList.toggle("sidebar-collapsed", collapsed);
  sidebarToggle.setAttribute("aria-expanded", String(!collapsed));
  sidebarToggle.setAttribute("aria-label", action);
  sidebarToggle.title = action;
}

sidebarToggle.hidden = false;
updateSidebar();
compactSidebar.addEventListener("change", updateSidebar);

sidebarToggle.addEventListener("click", () => {
  if (compactSidebar.matches) {
    compactCollapsed = !compactCollapsed;
  } else {
    desktopCollapsed = !desktopCollapsed;
    try {
      localStorage.setItem(sidebarPreference, String(desktopCollapsed));
    } catch {
      // The current page can still retain the choice.
    }
  }
  updateSidebar();
});
