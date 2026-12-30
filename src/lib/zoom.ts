import { create } from "zustand";
import { transport } from "./transport";

const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const KEY = "zoom";

const saved = () => {
  const scale = Number(localStorage.getItem(KEY));
  return STEPS.includes(scale) ? scale : 1;
};

/** How large everything is drawn, on this PC. `changes` counts up, so the new size can be shown for a moment. */
export const useZoom = create(() => ({ scale: saved(), changes: 0 }));

const apply = () =>
  import("@tauri-apps/api/webview")
    .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(useZoom.getState().scale))
    .catch((error) => console.warn("Could not change the size", error));

/** One step larger or smaller; 0 goes back to normal. */
export function zoom(step: number) {
  const at = STEPS.indexOf(useZoom.getState().scale) + step;
  const scale = step ? STEPS[Math.max(0, Math.min(STEPS.length - 1, at))] : 1;
  localStorage.setItem(KEY, String(scale));
  useZoom.setState(({ changes }) => ({ scale, changes: changes + 1 }));
  apply();
}

const KEYS: Record<string, number> = { "+": 1, "=": 1, "-": -1, _: -1, "0": 0 };

/** Ctrl with +, - or 0. Shift with + or - works as well, unless that is someone typing one. */
export function zoomKey(event: KeyboardEvent) {
  const step = KEYS[event.key];
  if (step === undefined || event.altKey) return false;
  const typing = event.target instanceof Element && !!event.target.closest("input, textarea");
  if (!event.ctrlKey && (!event.shiftKey || !step || typing)) return false;
  zoom(step);
  return true;
}

function onWheel(event: WheelEvent) {
  if (!event.ctrlKey || !event.deltaY) return;
  event.preventDefault();
  zoom(event.deltaY < 0 ? 1 : -1);
}

/** Phones have a size of their own. */
export function startZoom() {
  if (transport.remote) return;
  if (useZoom.getState().scale !== 1) apply();
  addEventListener("wheel", onWheel, { passive: false });
}
