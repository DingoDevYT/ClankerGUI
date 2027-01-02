import { ABILITIES, type Addon, DEFAULT, type Files, type Font, FONT_USES, FONTS, type FontUse, FORMAT, LAYOUT, type Layout, type Manifest, MAX_ADDONS, type Mode, READABLE, SLOTS, type Token, TOKENS } from "./spec.ts";

type Loose = Record<string, unknown>;

export const MODES: Mode[] = ["dark", "light"];
const isObject = (value: unknown): value is Loose => typeof value === "object" && value !== null && !Array.isArray(value);
const keys = <T extends object>(object: T) => Object.keys(object) as (keyof T & string)[];
const show = (value: unknown) => JSON.stringify(value)?.slice(0, 60) ?? "nothing";
const oneOf = (names: string[]) => names.map((name) => `"${name}"`).join(", ");

/** The name most like what was written, for pointing out a slip. */
function nearest(word: string, names: string[]) {
  const pairs = (text: string) => new Set([...text.toLowerCase()].slice(1).map((c, i) => text[i].toLowerCase() + c));
  const own = pairs(word);
  const score = (name: string) => [...pairs(name)].filter((p) => own.has(p)).length / Math.max(1, own.size);
  const best = names.reduce((a, b) => (score(b) > score(a) ? b : a));
  return score(best) >= 0.4 ? ` Did you mean "${best}"?` : "";
}

export function luminance(hex: string) {
  const digits = hex.length < 6 ? [...hex.slice(1)].map((c) => c + c).join("") : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(digits.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function checkTokens(given: unknown, problems: string[]) {
  const tokens = Object.fromEntries(MODES.map((mode) => [mode, Object.fromEntries(keys(TOKENS).map((t) => [t, TOKENS[t][mode]]))])) as Manifest["tokens"];
  if (given === undefined) return tokens;
  if (!isObject(given)) {
    problems.push('"tokens" must be an object with "dark" and "light".');
    return tokens;
  }
  for (const mode of keys(given)) {
    if (!MODES.includes(mode as Mode)) problems.push(`tokens has "${mode}", but only knows "dark" and "light".`);
  }
  for (const mode of MODES) {
    const own = given[mode];
    if (own === undefined) continue;
    if (!isObject(own)) {
      problems.push(`tokens.${mode} must be an object of colours.`);
      continue;
    }
    for (const [name, value] of Object.entries(own)) {
      if (!(name in TOKENS)) problems.push(`tokens.${mode} has no colour called "${name}".${nearest(name, keys(TOKENS))}`);
      else if (typeof value !== "string" || !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) problems.push(`tokens.${mode}.${name} is ${show(value)}, but must be a colour like "#1a2b3c".`);
      else tokens[mode][name as Token] = value.toLowerCase();
    }
    // Your own bubbles are cards unless a style says otherwise.
    if (!("bubble" in own)) tokens[mode].bubble = tokens[mode].surface;
    if (!("bubble-ink" in own)) tokens[mode]["bubble-ink"] = tokens[mode].fg;
  }
  return tokens;
}

/** Text that is too close to what it stands on, one line for each. */
export function hardToRead(tokens: Manifest["tokens"]) {
  return MODES.flatMap((mode) =>
    READABLE.flatMap(([text, on]) =>
      on.flatMap((back) => {
        const ratio = contrast(tokens[mode][text], tokens[mode][back]);
        const way = luminance(tokens[mode][back]) > 0.18 ? "darker" : "lighter";
        // Rounded down, so that a miss never reads as 4.5.
        return ratio >= 4.5 ? [] : [`Hard to read in ${mode}: ${text} (${tokens[mode][text]}) on ${back} (${tokens[mode][back]}) has a contrast of ${Math.floor(ratio * 10) / 10}, and needs 4.5. Make ${text} ${way}, or move ${back} away from it.`];
      }),
    ),
  );
}

function checkLayout(given: unknown, problems: string[]): Layout {
  const layout = Object.fromEntries(keys(LAYOUT).map((k) => [k, LAYOUT[k].start])) as Loose;
  if (given !== undefined && !isObject(given)) problems.push('"layout" must be an object.');
  for (const [name, value] of Object.entries(isObject(given) ? given : {})) {
    const rule = LAYOUT[name as keyof Layout] as { choices?: object; min?: number; max?: number; letters?: number; start: unknown } | undefined;
    const wrong = (must: string) => problems.push(`layout.${name} is ${show(value)}, but must be ${must}.`);
    // Styles from before 0.14 said how chats are grouped, which is up to the owner now.
    if (name === "chats") continue;
    if (!rule) problems.push(`layout has no "${name}".${nearest(name, keys(LAYOUT))}`);
    else if (rule.choices && !(typeof value === "string" && Object.hasOwn(rule.choices, value))) wrong(`one of ${oneOf(keys(rule.choices))}`);
    else if (rule.min !== undefined && !(typeof value === "number" && value >= rule.min && value <= rule.max!)) wrong(`a number from ${rule.min} to ${rule.max}`);
    else if (rule.letters && !(typeof value === "string" && value.trim() && value.length <= rule.letters)) wrong(`text of at most ${rule.letters} letters`);
    else if (typeof rule.start === "boolean" && typeof value !== "boolean") wrong("true or false");
    else layout[name] = value;
  }
  return layout as Layout;
}

function checkFonts(given: unknown, problems: string[]): Record<FontUse, Font> {
  const own: Partial<Record<FontUse, Font>> = {};
  if (given !== undefined && !isObject(given)) problems.push('"fonts" must be an object.');
  for (const [use, font] of Object.entries(isObject(given) ? given : {})) {
    if (!(use in FONT_USES)) problems.push(`fonts has no "${use}". It knows ${oneOf(keys(FONT_USES))}.`);
    else if (typeof font !== "string" || !Object.hasOwn(FONTS, font)) problems.push(`fonts.${use} is ${show(font)}, but must be one of ${oneOf(keys(FONTS))}.`);
    else own[use as FontUse] = font as Font;
  }
  const text = own.text ?? "instrument-sans";
  return { text, answers: own.answers ?? text, headings: own.headings ?? text, code: own.code ?? "cascadia-code" };
}

function checkAddon(given: unknown, index: number, files: Files, problems: string[]): Addon[] {
  const at = `addons[${index}]`;
  if (!isObject(given)) {
    problems.push(`${at} must be an object with "file", "name" and "slot".`);
    return [];
  }
  const { file, name, slot, height, width, wants = [], ...rest } = given;
  const before = problems.length;
  for (const key of keys(rest)) problems.push(`${at} has no "${key}".`);
  if (typeof file !== "string" || !/^addons\/[^/\\]+\.html$/.test(file)) problems.push(`${at}.file is ${show(file)}, but must be a path like "addons/timer.html".`);
  else if (files[file] === undefined) problems.push(`${at}.file is "${file}", but there is no such file yet.`);
  if (typeof name !== "string" || !name.trim() || name.length > 40) problems.push(`${at}.name must be a short name the owner will see.`);
  if (typeof slot !== "string" || !Object.hasOwn(SLOTS, slot)) problems.push(`${at}.slot is ${show(slot)}, but must be one of ${oneOf(keys(SLOTS))}.`);
  if (!Array.isArray(wants) || !wants.every((w) => typeof w === "string" && Object.hasOwn(ABILITIES, w))) problems.push(`${at}.wants is ${show(wants)}, but must be a list of ${oneOf(keys(ABILITIES))}, or be left out.`);
  if (problems.length > before) return [];
  const room: { height: number; width?: number } = SLOTS[slot as Addon["slot"]];
  const size = (side: "height" | "width", value: unknown, most = 0, usual: number) => {
    if (value === undefined || !most) return Math.min(usual, most);
    if (typeof value === "number" && value >= 16 && value <= most) return value;
    problems.push(`${at}.${side} is ${show(value)}, but must be a number from 16 to ${most} in the slot "${slot}".`);
    return Math.min(usual, most);
  };
  return [{ file: file as string, name: (name as string).trim(), slot: slot as Addon["slot"], height: size("height", height, room.height, 96), width: size("width", width, room.width, 160), wants: wants as Addon["wants"] }];
}

/** The place in a JSON text that a parse error is about, in words. */
function jsonError(text: string, error: unknown) {
  const message = String(error instanceof Error ? error.message : error);
  const position = Number(/position (\d+)/.exec(message)?.[1] ?? Number.NaN);
  const line = Number.isNaN(position) || message.includes("line ") ? "" : ` (line ${text.slice(0, position).split("\n").length})`;
  return `style.json is not valid JSON: ${message}${line}`;
}

/**
 * Reads style.json. What it does not understand is listed and falls back to the ClankerGUI
 * look; without a manifest there is nothing to show at all.
 */
export function readManifest(files: Files): { manifest: Manifest | null; problems: string[] } {
  const text = files["style.json"];
  if (!text?.trim()) return { manifest: null, problems: ["There is no style.json."] };
  let given: unknown;
  try {
    given = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { manifest: null, problems: [jsonError(text, error)] };
  }
  if (!isObject(given)) return { manifest: null, problems: ["style.json must hold one object, { … }."] };
  const problems: string[] = [];
  const { format = FORMAT, name, author = "", description = "", from = DEFAULT, tokens, layout, fonts, addons = [], ...rest } = given;
  if (format !== FORMAT) return { manifest: null, problems: [`This style is written in format ${show(format)}, and this ClankerGUI reads format ${FORMAT}.`] };
  const known = ["name", "author", "description", "from", "tokens", "layout", "fonts", "addons"];
  for (const key of keys(rest)) problems.push(`style.json has no "${key}".${nearest(key, known)}`);
  if (typeof name !== "string" || !name.trim() || name.length > 40) problems.push('"name" must be a name of at most 40 letters.');
  for (const [key, value] of Object.entries({ author, description, from })) if (typeof value !== "string" || value.length > 300) problems.push(`"${key}" must be a short text.`);
  if (!Array.isArray(addons)) problems.push('"addons" must be a list.');
  const list = Array.isArray(addons) ? addons : [];
  if (list.length > MAX_ADDONS) problems.push(`A style can have at most ${MAX_ADDONS} add-ons.`);
  const manifest: Manifest = {
    name: typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : "Unnamed style",
    author: String(author).slice(0, 300),
    description: String(description).slice(0, 300),
    from: String(from).slice(0, 60),
    tokens: checkTokens(tokens, problems),
    layout: checkLayout(layout, problems),
    fonts: checkFonts(fonts, problems),
    addons: list.slice(0, MAX_ADDONS).flatMap((a, i) => checkAddon(a, i, files, problems)),
  };
  const used = new Set(manifest.addons.map((a) => a.file));
  for (const file of keys(files)) if (file.startsWith("addons/") && !used.has(file) && !problems.some((p) => p.includes(file))) problems.push(`"${file}" is not listed under "addons" in style.json, so it does not show.`);
  return { manifest, problems: [...problems, ...hardToRead(manifest.tokens)] };
}
