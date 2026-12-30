import { open } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { transport } from "./transport";

/** What only the PC can do, with the nearest thing a phone's browser offers. */
export function openLink(url: string) {
  if (transport.remote) window.open(url, "_blank", "noopener");
  else openUrl(url).catch(() => {});
}

export function showFolder(path: string) {
  if (!transport.remote) revealItemInDir(path).catch(() => {});
}

export const pickFolder = (defaultPath?: string | null) => open({ directory: true, defaultPath: defaultPath ?? undefined });

export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // Browsers only offer the clipboard on https pages, and a phone may be on plain http.
  const box = document.createElement("textarea");
  box.value = text;
  document.body.append(box);
  box.select();
  document.execCommand("copy");
  box.remove();
}
