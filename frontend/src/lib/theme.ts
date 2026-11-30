export type ThemeMode = "light" | "dark" | "system";

export function getTheme(): ThemeMode {
  try {
    return (localStorage.getItem("ck_theme") as ThemeMode) || "system";
  } catch {
    return "system";
  }
}

export function applyTheme(mode: ThemeMode) {
  try {
    localStorage.setItem("ck_theme", mode);
  } catch {
    /* ignore */
  }
  const dark = mode === "dark" || (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  const swap = () => {
    root.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0b0b12" : "#f6f5fb");
  };
  const d = document as Document & { startViewTransition?: (cb: () => void) => void };
  if (d.startViewTransition && root.dataset.theme !== (dark ? "dark" : "light")) d.startViewTransition(swap);
  else swap();
}

export function getLite(): boolean {
  return document.documentElement.dataset.lite === "1";
}

export function setLite(on: boolean) {
  try {
    localStorage.setItem("ck_lite", on ? "1" : "0");
  } catch {
    /* ignore */
  }
  if (on) document.documentElement.dataset.lite = "1";
  else delete document.documentElement.dataset.lite;
}

if (typeof window !== "undefined") {
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (getTheme() === "system") applyTheme("system");
  });
}
