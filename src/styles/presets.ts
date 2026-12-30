import type { Files } from "./spec";

const found = import.meta.glob<string>("./presets/*/**/*.{json,css,html}", { query: "?raw", import: "default", eager: true });

/** The styles that come with the app, in the same files as anyone's own. */
export const builtIns: Record<string, Files> = {};
for (const [path, text] of Object.entries(found)) {
  const [, id, file] = /^\.\/presets\/([^/]+)\/(.+)$/.exec(path)!;
  (builtIns[id] ??= {})[file] = text;
}

/** The order they are listed in. */
export const ORDER = ["clanker", "like-claude", "like-chatgpt", "like-gemini", "like-copilot", "like-grok", "like-cursor", "terminal", "cotton"];
