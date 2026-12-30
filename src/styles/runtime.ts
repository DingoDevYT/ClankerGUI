import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { api } from "../lib/api";
import { fileName, messageText, projectFolder } from "../lib/conversation";
import { activeDraft, activeRun, changeSettings, chatOptions, editDraft, newChat, openChat, setOptions, submitDraft, useApp } from "../lib/store";
import { isLight } from "../lib/theme";
import type { PaceId, Theme } from "../lib/types";
import { styles } from "./api";
import { type Ask, missing, themeFor } from "./addon";
import { MODES, readManifest } from "./check";
import { builtIns } from "./presets";
import { makeSheet } from "./sheet";
import { spellOut } from "./spell";
import { type Ability, type Addon, DEFAULT, type Files, FONTS, type FontUse, LAYOUT, type Layout, type Manifest } from "./spec";

export interface Look {
  id: string;
  /** Ours, so what it does to the app is known. Styles from anywhere else are kept off everything that asks for permission. */
  builtIn: boolean;
  files: Files;
  manifest: Manifest;
  sheet: CSSStyleSheet;
  problems: string[];
}

export interface Suggestion {
  addon: string;
  text: string;
  action: { send: string } | { open: string } | { newChat: true };
  answer: (yes: boolean) => void;
}

interface StyleState {
  look: Look;
  /** What the owner's own styles are called, for the lists; filled when the settings page or a menu asks. */
  own: { id: string; folder: string; manifest: Manifest | null; problems: string[] }[];
  suggestion: Suggestion | null;
  /** The style being shaped in the studio, which shows whatever the settings say. */
  studio: string | null;
}

export const families = ({ fonts }: Manifest) => Object.fromEntries(Object.entries(fonts).map(([use, font]) => [use, FONTS[font].family])) as Record<FontUse, string>;

/** Throws, with the reason, if there is nothing usable in the files. */
export function makeLook(id: string, files: Files, builtIn = false): Look {
  const { manifest, problems } = readManifest(files);
  if (!manifest) throw new Error(problems[0]);
  const { sheet, problems: more } = makeSheet(files["style.css"] ?? "", files);
  return { id, builtIn, files, manifest, sheet, problems: [...problems, ...more] };
}

const builtInLooks = new Map<string, Look>();
export function builtInLook(id: string) {
  if (!builtIns[id]) return null;
  if (!builtInLooks.has(id)) builtInLooks.set(id, makeLook(id, builtIns[id], true));
  return builtInLooks.get(id)!;
}

const plain = builtInLook(DEFAULT)!;
export const useStyles = create<StyleState>()(() => ({ look: plain, own: [], suggestion: null, studio: null }));
export const useLayout = <K extends keyof Layout>(name: K): Layout[K] => useStyles((s) => s.look.manifest.layout[name]);

const onTheme = (notify: () => void) => {
  addEventListener("themechange", notify);
  return () => removeEventListener("themechange", notify);
};
export const useLight = () => useSyncExternalStore(onTheme, isLight);

// Putting a look on the page

const base = new CSSStyleSheet();

function baseCss({ tokens, layout, ...rest }: Manifest) {
  const colours = (mode: "dark" | "light") => Object.entries(tokens[mode]).map(([name, value]) => `--${name}:${value}`).join(";");
  const fonts = families(rest as Manifest);
  return `${MODES.map((m) => `:root[data-theme=${m}] [data-styled]{${colours(m)}} :root[data-theme=${m}] body{background:${tokens[m].bg}}`).join("\n")}
[data-part=app]{--font-sans:${fonts.text};--font-mono:${fonts.code};--font-answers:${fonts.answers};--font-headings:${fonts.headings};
--column:${layout.width}rem;--sidebar-width:${layout.sidebarWidth}px;--corners:${layout.corners};--text-size:${layout.textSize / 16}rem;
background:var(--bg);color:var(--fg);font-family:var(--font-sans)}`;
}

/** What layout.css goes by. Only what differs from ClankerGUI is said, so that look never changes by accident. */
export function layoutMarks({ layout, fonts }: Manifest) {
  const marks: Record<string, string> = {};
  for (const [name, { start }] of Object.entries(LAYOUT)) {
    const value = layout[name as keyof Layout];
    if (value !== start && name !== "question" && name !== "placeholder") marks[`data-${name.toLowerCase()}`] = String(value);
  }
  if (Object.values(fonts).some((f, i) => f !== (["instrument-sans", "instrument-sans", "instrument-sans", "cascadia-code"] as const)[i])) marks["data-fonts"] = "";
  return marks;
}

export function apply(look: Look) {
  if (look.id === DEFAULT) {
    document.adoptedStyleSheets = [];
  } else {
    base.replaceSync(baseCss(look.manifest));
    document.adoptedStyleSheets = [base, look.sheet];
  }
  useStyles.setState({ look });
  dispatchEvent(new Event("themechange"));
}

// Choosing one

const CACHE = "style";
const loaded = new Map<string, Look>();
/** Set by the way out, until another style is picked. */
let escaped = false;
let shown = "";

export const folderKey = (cwd: string | null | undefined) => (cwd ?? "").toLowerCase();

/** The folder whose style counts right now: the open chat's, or that of the one being started. */
const currentFolder = (s = useApp.getState()) => folderKey(s.activeId ? s.chats.find((c) => c.id === s.activeId)?.cwd : s.screen === "home" ? null : s.fresh.cwd);

function wanted() {
  const s = useApp.getState();
  const { studio } = useStyles.getState();
  if (studio) return studio;
  if (escaped) return DEFAULT;
  return s.settings.projectStyles[currentFolder(s)] || s.settings.style;
}

export async function readStyle(id: string) {
  const { files } = await styles.read(id);
  return files;
}

async function sync() {
  const id = wanted();
  const key = `${id}@${useApp.getState().settings.styleRevision}`;
  // In the studio, files are read by the studio itself, as they change.
  if (key === shown || (id === useStyles.getState().studio && useStyles.getState().look.id === id)) return;
  shown = key;
  try {
    let look = builtInLook(id) ?? loaded.get(key);
    if (!look) {
      look = makeLook(id, await readStyle(id));
      loaded.set(key, look);
    }
    // Another chat may have been opened while this was on its way.
    if (shown !== key) return;
    apply(look);
    remember(look);
  } catch (error) {
    if (shown !== key) return;
    // An offline phone keeps what it shows; a broken style must never be what it shows.
    if (useApp.getState().link === "online") {
      apply(plain);
      useApp.setState({ problem: `That style could not be used, so this is the ClankerGUI one. ${error instanceof Error ? error.message : error}` });
    } else {
      shown = "";
    }
  }
}

/** So the next start opens in the right look, before anything has been fetched. */
function remember({ id, files, builtIn }: Look) {
  if (id !== useApp.getState().settings.style) return;
  const text = JSON.stringify(builtIn ? { id } : { id, files });
  try {
    if (text.length < 1_000_000) localStorage.setItem(CACHE, text);
    else localStorage.removeItem(CACHE);
  } catch {
    // Storage that is full or switched off only costs a moment in the plain look.
  }
}

/** The way out: works whatever a style has done, and even while the PC cannot be reached. */
export function goHomeStyle() {
  escaped = true;
  shown = "";
  useStyles.setState({ studio: null, suggestion: null });
  apply(plain);
  localStorage.removeItem(CACHE);
  const folder = currentFolder();
  const { projectStyles } = useApp.getState().settings;
  Promise.all([styles.use(DEFAULT, null), projectStyles[folder] && styles.use("", folder)]).then(
    () => (escaped = false),
    () => {},
  );
}

export function startStyles() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE) ?? "null");
    const look = cached && (builtInLook(cached.id) ?? (cached.files && makeLook(cached.id, cached.files)));
    if (look) apply(look);
  } catch {
    localStorage.removeItem(CACHE);
  }
  addEventListener(
    "keydown",
    (e) => {
      // On keyboards where Ctrl+Alt is AltGr, the key may be meant for typing another character.
      if (e.ctrlKey && e.altKey && (e.key === "0" || (e.code === "Digit0" && !e.getModifierState("AltGraph")))) {
        e.preventDefault();
        goHomeStyle();
      }
    },
    true,
  );
  useApp.subscribe((s, old) => {
    if (s.settings !== old.settings || s.activeId !== old.activeId || s.screen !== old.screen || s.fresh !== old.fresh || s.ready !== old.ready || s.link !== old.link) if (s.ready) sync();
  });
  useStyles.subscribe((s, old) => {
    if (s.studio !== old.studio) sync();
  });
}

/** `folder` null means everywhere; an empty id gives a project back to the main style. */
export async function useStyle(id: string, folder: string | null = null) {
  escaped = false;
  await styles.use(id, folder);
}

export async function listOwn() {
  const found = await styles.list();
  useStyles.setState({ own: found.map(({ id, folder, manifest }) => ({ id, folder, ...readManifest({ "style.json": manifest }) })) });
}

/** A new style of the owner's own that begins as another; from scratch means from ClankerGUI. */
export async function copyStyle(id: string, name: string) {
  const files = builtIns[id] ?? (await readStyle(id));
  const { manifest } = readManifest(files);
  // One that cannot be read is copied as it is, to be mended in the studio.
  const author = useApp.getState().settings.name || "Me";
  const made = await styles.create(manifest ? spellOut({ ...manifest, name, author, from: id }, files) : files);
  await listOwn();
  return made;
}

// Add-ons

const NO_ABILITIES: Ability[] = [];
export const granted = (look: Look, file: string) =>
  look.builtIn ? (look.manifest.addons.find((a) => a.file === file)?.wants ?? NO_ABILITIES) : ((useApp.getState().settings.styleGrants[look.id]?.[file] ?? NO_ABILITIES) as Ability[]);

/** Add-ons that want something the owner has not been asked about yet. */
export const unasked = (look: Look, grants: Record<string, Record<string, string[]>>) => {
  const answered = (file: string, want: string) => grants[look.id]?.[file]?.some((g) => g === want || g === `-${want}`);
  return look.builtIn ? [] : look.manifest.addons.filter((a) => a.wants.some((want) => !answered(a.file, want)));
};

const text = (value: unknown, most = 8000) => (typeof value === "string" ? value.slice(0, most) : "");

async function chats() {
  const s = useApp.getState();
  const usage = await api.usage().catch(() => []);
  return {
    open: s.activeId,
    chats: s.chats.slice(0, 200).map(({ id, title, cwd }) => ({ id, title, project: projectFolder(cwd) && fileName(cwd!), running: !!s.runs[id], needsYou: !!s.runs[id]?.permissions.length, unread: !!s.unread[id] })),
    usage: usage.map(({ id, percent }) => ({ window: id === "seven_day" ? "week" : "five hours", percent })),
  };
}

function messages() {
  const { open, activeId } = useApp.getState();
  const all = (activeId && open[activeId]?.messages) || [];
  return all.slice(-20).map((m) => ({ from: m.role === "user" ? "you" : "claude", text: messageText(m) }));
}

/** Chats that run commands without asking are no place for an add-on to speak in by itself. */
function runsFreely() {
  const { mode, setup } = chatOptions(useApp.getState());
  return mode === "bypassPermissions" || setup?.can.run === "yes";
}

function sendNow(message: string) {
  const draft = activeDraft(useApp.getState());
  editDraft({ text: message, attachments: [] });
  submitDraft();
  editDraft(draft);
}

function act(action: Suggestion["action"]) {
  if ("send" in action) sendNow(action.send);
  else if ("open" in action) openChat(action.open);
  else newChat();
}

const suggest = (addon: Addon, said: string, action: Suggestion["action"]) =>
  new Promise<boolean>((resolve) => {
    useStyles.getState().suggestion?.answer(false);
    const answer = (yes: boolean) => {
      useStyles.setState({ suggestion: null });
      if (yes) act(action);
      resolve(yes);
    };
    useStyles.setState({ suggestion: { addon: addon.name, text: said, action, answer } });
  });

const storeKey = (look: Look, addon: Addon) => `addon:${look.id}:${addon.file}`;

/** Does what an add-on asked, if it may. There is no call for answering permission requests, and there never should be. */
export async function answerAddon(look: Look, addon: Addon, { call, value }: Ask, resize: (height: number) => void): Promise<unknown> {
  const lacks = missing(call, granted(look, addon.file));
  if (lacks) throw new Error(`The owner has not allowed this add-on to: ${lacks}.`);
  switch (call) {
    case "home":
      return goHomeStyle();
    case "theme":
      return themeFor(look.manifest, isLight() ? "light" : "dark", families(look.manifest));
    case "resize":
      return resize(Number(value) || 0);
    case "write": {
      const old = activeDraft(useApp.getState()).text;
      return editDraft({ text: `${old && `${old.trimEnd()} `}${text(value)}` });
    }
    case "suggest": {
      const { 0: said, 1: action } = Array.isArray(value) ? value : [value, {}];
      const { send, open, newChat: fresh } = (action ?? {}) as Record<string, unknown>;
      const known = typeof open === "string" && useApp.getState().chats.some((c) => c.id === open);
      const wish = text(send) ? { send: text(send) } : known ? { open } : fresh === true ? { newChat: true as const } : null;
      if (!wish) throw new Error("suggest needs { send: text }, { open: chatId } or { newChat: true }.");
      return suggest(addon, text(said, 200), wish);
    }
    case "save":
      if (JSON.stringify(value ?? null).length > 8000) throw new Error("An add-on can save at most 8 KB.");
      return localStorage.setItem(storeKey(look, addon), JSON.stringify(value ?? null));
    case "load":
      return JSON.parse(localStorage.getItem(storeKey(look, addon)) ?? "null");
    case "chats":
      return chats();
    case "messages":
      return messages();
    case "send": {
      const message = text(value).trim();
      if (!message || !useApp.getState().activeId) throw new Error("There is no chat open, or nothing to send.");
      if (runsFreely() || activeRun(useApp.getState())) return suggest(addon, "Send this message?", { send: message });
      return sendNow(message);
    }
    case "change": {
      const { theme, model, pace } = (value ?? {}) as Record<string, unknown>;
      if (["dark", "light", "system"].includes(theme as string)) changeSettings({ theme: theme as Theme });
      if (["blitz", "balanced", "quiet"].includes(pace as string)) setOptions({ pace: pace as PaceId });
      const { provider, cwd } = chatOptions(useApp.getState());
      if (useApp.getState().catalogs[`${provider}|${cwd ?? ""}`]?.models.some((m) => m.id === model)) setOptions({ model: model as string });
    }
  }
}
