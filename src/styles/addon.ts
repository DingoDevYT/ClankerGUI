import { ABILITIES, type Ability, CALLS, type Call, type Manifest, type Mode } from "./spec.ts";

/** Part of every message, so an older add-on keeps getting what it was written for. */
export const VERSION = 1;

/** Runs in the frame. It only saves add-ons some typing: every limit is kept on the other side. */
function prelude(version: number, calls: string[]) {
  const waiting = new Map<number, [(value: unknown) => void, (error: Error) => void]>();
  const listeners: Record<string, ((value: unknown) => void)[]> = {};
  let last = 0;
  const call = (name: string, value?: unknown) =>
    new Promise((resolve, reject) => {
      waiting.set(++last, [resolve, reject]);
      parent.postMessage({ clanker: version, id: last, call: name, value }, "*");
    });
  const paint = ({ dark, tokens, fonts }: { dark: boolean; tokens: Record<string, string>; fonts: Record<string, string> }) => {
    const root = document.documentElement;
    root.dataset.theme = root.style.colorScheme = dark ? "dark" : "light";
    for (const [name, value] of Object.entries({ ...tokens, ...fonts })) root.style.setProperty(`--${name}`, value);
  };
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.clanker !== version) return;
    if (data.event) {
      if (data.event === "theme") paint(data.value);
      for (const listen of listeners[data.event] ?? []) listen(data.value);
      return;
    }
    const [resolve, reject] = waiting.get(data.id) ?? [];
    waiting.delete(data.id);
    if (data.error === undefined) resolve?.(data.value);
    else reject?.(new Error(data.error));
  });
  // Keys pressed in the frame never reach the app by themselves.
  addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.altKey && e.key === "0") call("home");
  });
  const on = (event: string, listen: (value: unknown) => void) => {
    (listeners[event] ??= []).push(listen);
    call(event).then(listen, (error) => console.warn(String(error)));
  };
  // A frame that turns out too small grows as far as its slot allows, so nothing is cut off.
  let tallest = 0;
  const fit = () => {
    const needs = Math.ceil(document.body.scrollHeight);
    if (needs > innerHeight + 1 && needs > tallest) call("resize", (tallest = needs));
  };
  addEventListener("load", () => new ResizeObserver(fit).observe(document.body));
  addEventListener("load", () => new MutationObserver(fit).observe(document.body, { childList: true, subtree: true, characterData: true }));
  Object.assign(window, { clanker: Object.freeze({ on, ...Object.fromEntries(calls.map((name) => [name, (...values: unknown[]) => call(name, values.length > 1 ? values : values[0])])) }) });
  call("theme").then((theme) => paint(theme as Parameters<typeof paint>[0]));
}

const BASE = `*{box-sizing:border-box}html{-webkit-text-size-adjust:none;text-size-adjust:none;background:transparent;color:var(--fg);font:450 14px/1.45 var(--font-text)}body{margin:0;overflow:hidden}
button,input,textarea,select{font:inherit;color:inherit}button{border:0;border-radius:8px;padding:6px 12px;background:var(--hover);cursor:pointer}
::placeholder{color:var(--faint);opacity:1}:focus-visible{outline:2px solid var(--accent);outline-offset:1px}`;

/** The page an add-on's frame shows: its own HTML after `clanker` and the look of the app. */
export const addonPage = (html: string) =>
  `<!doctype html><meta charset="utf-8"><style>${BASE}</style><script>(${prelude})(${VERSION},${JSON.stringify(Object.keys(CALLS))})</script>\n${html}`;

export const themeFor = ({ tokens }: Manifest, mode: Mode, families: Record<string, string>) => ({
  dark: mode === "dark",
  tokens: tokens[mode],
  fonts: { "font-text": families.text, "font-code": families.code, "font-headings": families.headings },
});

export interface Ask {
  id: number;
  call: Call | "home";
  value: unknown;
}

/** Reads a message from a frame; null for anything that is not a call this version knows. */
export function readAsk(data: unknown): Ask | null {
  const { clanker, id, call, value } = (data ?? {}) as Record<string, unknown>;
  if (clanker !== VERSION || typeof id !== "number" || typeof call !== "string") return null;
  return call === "home" || Object.hasOwn(CALLS, call) ? { id, call: call as Ask["call"], value } : null;
}

/** The ability a call needs and does not have, in the owner's words; null if it may go ahead. */
export function missing(call: Ask["call"], granted: Ability[]) {
  const needs = call === "home" ? null : CALLS[call].needs;
  return needs && !granted.includes(needs) ? ABILITIES[needs] : null;
}

/**
 * Browsers from before Connection-Allowlist would let an add-on send out what it knows, so
 * there it does not run.
 */
export const canSeal = (agent: string) => Number(/Chrom(?:e|ium)\/(\d+)/.exec(agent)?.[1] ?? 0) >= 152;
