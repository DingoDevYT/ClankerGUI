import type { Theme } from "./types";

const KEY = "theme";
const prefersDark = matchMedia("(prefers-color-scheme: dark)");
let current: Theme = "dark";

function render() {
  const dark = current === "dark" || (current === "system" && prefersDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  dispatchEvent(new Event("themechange"));
}

prefersDark.addEventListener("change", render);

export const isLight = () => document.documentElement.dataset.theme === "light";

/** Read before settings load from disk, so the window does not flash the wrong theme. */
export const cachedTheme = () => (localStorage.getItem(KEY) as Theme | null) ?? "dark";

export function applyTheme(theme: Theme) {
  current = theme;
  localStorage.setItem(KEY, theme);
  render();
}
