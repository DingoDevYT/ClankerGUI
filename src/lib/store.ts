import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { create } from "zustand";
import { accountOf } from "./accounts.ts";
import { inOrder, type Part, partOf, placeChat, placeFolder, UNARRANGED, withFolder, withoutFolder } from "./arrange.ts";
import { api, saveMedia } from "./api.ts";
import { applyEvents, messageText, projectFolder } from "./conversation.ts";
import { picturesToFetch } from "./files.ts";
import { sortLanes } from "./lanes.ts";
import { needs } from "./questions.ts";
import { applyTheme } from "./theme.ts";
import { type Link, transport } from "./transport.ts";
import type {
  Arrangement,
  Background,
  Catalog,
  ChatOptions,
  CloudChat,
  ConversationMeta,
  Decision,
  Draft,
  Editing,
  FetchedConversation,
  Folder,
  Media,
  Message,
  MorningReport,
  OvernightState,
  PermissionRequest,
  ProviderInfo,
  ProviderStatus,
  QueuedMessage,
  RunState,
  SentFile,
  ServerEvent,
  Settings,
  Snapshot,
  UsageWindow,
} from "./types.ts";

export type { Draft };

export interface RawLine {
  id: number;
  stream: "stdout" | "stderr";
  line: string;
}

export type PanelTab = "preview" | "changes" | "helpers" | "jobs" | "raw";

interface AppState {
  ready: boolean;
  /** True on phones and in browsers, which get a smaller set of commands. */
  remote: boolean;
  link: Link;
  settings: Settings;
  providers: ProviderInfo[];
  status: ProviderStatus | null;
  catalogs: Record<string, Catalog>;
  chats: ConversationMeta[];
  arrangement: Arrangement;
  /** The folder whose name is being written. */
  naming: string | null;
  /** The folder the chat that is being started goes in. */
  startIn: string | null;
  /** Chats with their messages: those opened here, and every one with a reply being written. */
  open: Record<string, FetchedConversation>;
  activeId: string | null;
  /** The chat that was picked and is still being read, which takes a moment for a long one. */
  opening: string | null;
  /** What shows while no chat is open. */
  screen: "home" | "setup" | "fresh";
  totalMemory: number;
  /** Choices for the chat that starts with the next message. */
  fresh: ChatOptions;
  drafts: Record<string, Draft>;
  /** The message that is being changed in a chat. */
  editing: Record<string, Editing>;
  queues: Record<string, QueuedMessage[]>;
  runs: Record<string, RunState>;
  unread: Record<string, boolean>;
  /** What the replies of open chats show, by chat and message. */
  media: Record<string, Record<string, Media[]>>;
  raw: Record<string, RawLine[]>;
  overnight: OvernightState | null;
  /** How much of each account's plan is used, as last heard. */
  usage: Record<string, UsageWindow[]>;
  /** Chats that are in the Claude app right now, with their claude.ai address. */
  remoteLinks: Record<string, string>;
  /** Jobs and schedules, for chats that have any. */
  background: Record<string, Background>;
  /** How chats in the cloud stand over there. */
  cloud: Record<string, CloudChat>;
  /** Where files from the cloud are on the PC, and which are on their way, by their ids. */
  places: Record<string, string>;
  fetching: Record<string, boolean>;
  /** Newest first. */
  reports: MorningReport[];
  sidebar: boolean;
  panel: PanelTab | null;
  artifactId: string | null;
  helperId: string | null;
  /** True, or the part of Settings to open. */
  settingsOpen: boolean | "Accounts";
  /** The chat whose settings are open. */
  sessionSettings: string | null;
  /** Where the open chat should scroll to: a message, and a file in it. */
  goTo: { message: string; path: string } | null;
  /** Of the app on the PC. A page on a phone is as old as the version it was loaded from. */
  version: string;
  /** The newer version waiting in the repo, if there is one. */
  update: { version: string | null; installing: boolean };
  /** A problem with the app itself, shown until dismissed. */
  problem: string | null;
}

const NEW = "new";
const MAX_RAW = 1500;
const EMPTY: Draft = { text: "", attachments: [] };

export const useApp = create<AppState>()(() => ({
  ready: false,
  remote: transport.remote,
  link: transport.remote ? "connecting" : "online",
  settings: {
    theme: "dark",
    name: "",
    claudePath: null,
    defaultCwd: null,
    provider: "claude-cli",
    model: "default",
    effort: "default",
    mode: "manual",
    pace: "balanced",
    remoteControl: false,
    housePrompt: "",
    paces: {
      blitz: { prompt: "", cpu: 75, memory: 75 },
      balanced: { prompt: "", cpu: 45, memory: 60 },
      quiet: { prompt: "", cpu: 20, memory: 40 },
    },
    totalCpu: 80,
    loadouts: [],
    accounts: [],
    ownAccount: "",
    ownPicture: null,
    account: "",
    usageLook: null,
    usageWindow: null,
    style: "clanker",
    projectStyles: {},
    styleGrants: {},
    styleRevision: 0,
  },
  providers: [],
  status: null,
  catalogs: {},
  chats: [],
  open: {},
  activeId: null,
  opening: null,
  screen: "home",
  totalMemory: 0,
  fresh: { provider: "claude-cli", model: "default", effort: "default", mode: "manual", pace: "balanced", setup: null, cwd: null, account: null, parent: null },
  drafts: {},
  editing: {},
  version: "",
  arrangement: UNARRANGED,
  naming: null,
  startIn: null,
  queues: {},
  runs: {},
  unread: {},
  media: {},
  raw: {},
  overnight: null,
  usage: {},
  remoteLinks: {},
  background: {},
  cloud: {},
  places: {},
  fetching: {},
  reports: [],
  sidebar: true,
  panel: null,
  artifactId: null,
  helperId: null,
  settingsOpen: false,
  sessionSettings: null,
  goTo: null,
  update: { version: null, installing: false },
  problem: null,
}));

const { getState: get, setState: set } = useApp;

const report = (error: unknown) => set({ problem: String(error) });
const omit = <T>(record: Record<string, T>, key: string) => {
  const { [key]: _, ...rest } = record;
  return rest;
};
const has = (chats: ConversationMeta[], id: string) => chats.some((c) => c.id === id);
const newestFirst = (chats: ConversationMeta[]) => [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
const pickOptions = ({ provider, model, effort, mode, pace, setup, cwd, account, parent }: ChatOptions): ChatOptions => ({ provider, model, effort, mode, pace, setup, cwd, account, parent });

export const activeChat = (s: AppState) => (s.activeId ? s.open[s.activeId] : undefined);
export const chatOptions = (s: AppState): ChatOptions => activeChat(s) ?? s.fresh;
export const activeRun = (s: AppState) => (s.activeId ? s.runs[s.activeId] : undefined);
/** Whether a chat runs in the cloud, where it also gets its model, mode and folder. */
export const inCloud = (s: Pick<AppState, "providers">, chat?: Pick<ConversationMeta, "provider">) => !!chat && s.providers.some((p) => p.cloud && p.id === chat.provider);
export const activeDraft = (s: AppState) => s.drafts[s.activeId ?? NEW] ?? EMPTY;
const NO_QUEUE: QueuedMessage[] = [];
export const activeQueue = (s: AppState) => (s.activeId && s.queues[s.activeId]) || NO_QUEUE;
/** Accounts have models and connectors of their own, so what there is depends on that too. */
export const catalogKey = (s: Pick<AppState, "settings">, chat: ChatOptions) => `${chat.provider}|${chat.cwd ?? ""}|${accountOf(s.settings, chat)}`;
export const catalogFor = (s: AppState, chat: ChatOptions): Catalog | undefined => s.catalogs[catalogKey(s, chat)];
export const activeCatalog = (s: AppState): Catalog | undefined => catalogFor(s, chatOptions(s));
const NO_USAGE: UsageWindow[] = [];
/** How much is used of the account in use. */
export const currentUsage = (s: AppState) => s.usage[s.settings.account] ?? NO_USAGE;

// Startup and settings

let started = false;
let client = "";

export async function start() {
  if (started) return;
  started = true;
  addEventListener("hashchange", openLinked);
  addEventListener("focus", lookInCloud);
  setInterval(lookForUpdateNow, LOOK_EVERY);
  takeUpKept();
  try {
    // A device that is no longer accepted also forgets the chats it was showing.
    const link = (now: Link) => set(now === "unpaired" ? { ...useApp.getInitialState(), link: now } : { link: now });
    await transport.connect({ link, snapshot: receiveSnapshot, event: receive, problem: report });
  } catch (error) {
    report(error);
  }
}

const KEPT = "kept";
const LOOK_EVERY = 30 * 60_000;
const LOOK_AGAIN = 10 * 60_000;
let lookedAt = 0;

/** Without internet there is nothing to say; Settings has a button that does. */
function lookForUpdateNow() {
  if (Date.now() - lookedAt < LOOK_AGAIN) return;
  lookedAt = Date.now();
  lookForUpdate().catch(() => {});
}

/** Loads the page of the new version, with the same chat and what has been typed. */
function startAfresh() {
  const { drafts, activeId } = get();
  sessionStorage.setItem(KEPT, JSON.stringify({ drafts, activeId }));
  location.reload();
}

function takeUpKept() {
  const kept = sessionStorage.getItem(KEPT);
  sessionStorage.removeItem(KEPT);
  if (kept) set(JSON.parse(kept));
}

function receiveSnapshot({ version, client: id, settings, providers, chats, arrangement, runs, queues, overnight, usage, remoteLinks, background, cloud, totalMemory }: Snapshot) {
  const old = get();
  if (old.remote && old.version && old.version !== version) return startAfresh();
  client = id;
  applyTheme(settings.theme);
  const deleted = old.activeId && has(old.chats, old.activeId) && !has(chats, old.activeId);
  const activeId = deleted ? null : old.activeId;
  const finished = Object.keys(old.runs).filter((run) => !runs[run] && run !== activeId);
  set({
    settings,
    providers,
    chats: newestFirst(chats),
    arrangement,
    runs,
    queues,
    overnight,
    usage,
    remoteLinks,
    background,
    cloud,
    totalMemory,
    activeId,
    // Events may have been missed, so only the chat on screen stays, until its new copy arrives.
    open: activeId && old.open[activeId] ? { [activeId]: old.open[activeId] } : {},
    unread: { ...old.unread, ...Object.fromEntries(finished.map((run) => [run, true])) },
    problem: null,
    ready: true,
    version,
    // One that was being installed would have brought another version.
    update: { ...old.update, installing: false },
    ...(!old.ready && { fresh: pickOptions({ ...settings, setup: null, cwd: settings.defaultCwd, account: null, parent: null }) }),
  });
  for (const chat of chats) if (runs[chat.id] || chat.id === activeId) fetchQuietly(chat.id);
  api.morningReports().then(
    (reports) => set({ reports }),
    (error) => console.warn("Could not load the morning reports", error),
  );
  if (old.status?.ready) loadCatalog();
  else checkProvider().catch(report);
  openLinked();
  lookForUpdateNow();
}

/** Someone who comes back may have been busy on claude.ai with the chat that is open. */
function lookInCloud() {
  const { ready, cloud } = get();
  if (ready && (inCloud(get(), activeChat(get())) || Object.values(cloud).some((chat) => chat.status === "working"))) api.lookInCloud().catch(() => {});
}

/** Opens the chat named in the address: tapping an alert in the phone app leads here. */
function openLinked() {
  const id = /^#chat=(.+)/.exec(location.hash)?.[1];
  if (!id || !get().ready) return;
  history.replaceState(null, "", location.pathname);
  if (has(get().chats, decodeURIComponent(id))) openChat(decodeURIComponent(id));
}

export async function checkProvider() {
  const { provider } = get().settings;
  const status = await api.providerStatus(provider);
  set({ status });
  if (status.ready) await loadCatalog();
}

const loading = new Set<string>();

/** For the open chat, or for a folder that has none yet. */
export async function loadCatalog(options = chatOptions(get())) {
  const key = catalogKey(get(), options);
  if (get().catalogs[key] || loading.has(key) || !get().status?.ready) return;
  loading.add(key);
  try {
    const catalog = await api.providerCatalog(options.provider, options.cwd ?? "", accountOf(get().settings, options));
    set((s) => ({ catalogs: { ...s.catalogs, [key]: catalog } }));
  } catch (error) {
    console.warn("Could not list models and commands", error);
  } finally {
    loading.delete(key);
  }
}

export function changeSettings(patch: Partial<Settings>) {
  const settings = { ...get().settings, ...patch };
  set({ settings });
  if (patch.theme) applyTheme(patch.theme);
  if (patch.account !== undefined) loadCatalog();
  return api.saveSettings(settings).catch(report);
}

/** Asks Claude how much of the plan is used. The answer also comes as an event, as it does while chats run. */
export const readUsage = (account = get().settings.account) => api.usage(account).then((usage) => set((s) => ({ usage: { ...s.usage, [account]: usage } })), () => {});

export async function lookForUpdate() {
  const version = await api.updateCheck();
  set((s) => ({ update: { ...s.update, version } }));
}

/** Closes the app and opens the new version, so this only comes back if it failed. */
export function installUpdate() {
  set((s) => ({ update: { ...s.update, installing: true } }));
  api.updateInstall().catch((error) => {
    // On a phone the line to the PC drops as the app there closes, which is how it should go.
    if (get().link !== "online") return;
    set((s) => ({ update: { ...s.update, installing: false } }));
    report(error);
  });
}

// Chats

export function newChat(cwd = get().settings.defaultCwd ?? projectFolder(chatOptions(get()).cwd)) {
  set({ opening: null, activeId: null, screen: "setup", startIn: null, fresh: pickOptions({ ...get().settings, setup: null, cwd, account: null, parent: null }), artifactId: null, helperId: null });
  loadCatalog();
}

/** A chat that goes in a folder, and works where the first one in there does. */
export function newChatIn(folder: string) {
  const { arrangement } = get();
  const first = shownChats().find((chat) => arrangement.places[chat.id] === folder && !inCloud(get(), chat));
  newChat(projectFolder(first?.cwd ?? null) ?? undefined);
  set({ startIn: folder });
}

// The list of chats

/** The chats that stand on their own in the list, from top to bottom. */
const shownChats = () => inOrder(sortLanes(get().chats.filter((chat) => !chat.archivedAt)).mains, get().arrangement.order);

/** Shows a change at once, and takes it back if the backend refuses. */
function arrange(next: Arrangement) {
  const { arrangement: old } = get();
  set({ arrangement: next });
  api.arrange(next).catch((error) => {
    set({ arrangement: old });
    report(error);
  });
}

/** Moves a chat beside another one in a part of the list, or to the top of it. */
export function moveChat(id: string, part: Part, beside?: string, after = false) {
  // One that has only just begun may not be in the list yet.
  const pinned = get().chats.find((c) => c.id === id)?.pinned ?? false;
  arrange(placeChat(get().arrangement, shownChats().map((c) => c.id), id, part, beside, after));
  if (pinned !== (part === "pinned")) pinChat(id, part === "pinned");
}

/** One place up or down in its own part of the list. */
export function nudgeChat(id: string, by: -1 | 1) {
  const { arrangement } = get();
  const part = (chat: ConversationMeta) => partOf(chat, arrangement, inCloud(get(), chat));
  const chats = shownChats();
  const own = chats.find((chat) => chat.id === id);
  const near = own && chats.filter((chat) => part(chat) === part(own));
  const beside = near?.[near.indexOf(own!) + by];
  if (beside) moveChat(id, part(own!), beside.id, by > 0);
}

/** Makes a folder, with this chat in it if there is one, and asks for its name. */
export function addFolder(chat?: string) {
  const id = newId();
  const next = withFolder(get().arrangement, { id, name: "New folder", tint: null });
  arrange(chat ? { ...next, places: { ...next.places, [chat]: id } } : next);
  const pinned = chat && get().chats.find((c) => c.id === chat)?.pinned;
  if (pinned) pinChat(chat, false);
  set({ naming: id });
}

export const changeFolder = (id: string, patch: Partial<Omit<Folder, "id">>) =>
  arrange({ ...get().arrangement, folders: get().arrangement.folders.map((folder) => (folder.id === id ? { ...folder, ...patch } : folder)) });

export const moveFolder = (id: string, beside: string, after: boolean) => arrange(placeFolder(get().arrangement, id, beside, after));
export const removeFolder = (id: string) => arrange(withoutFolder(get().arrangement, id));

export function goHome() {
  set({ opening: null, activeId: null, screen: "home", artifactId: null, helperId: null });
}

/** A chat that works beside this one, in the same way. It starts with its first message. */
export function newLane(main: ConversationMeta) {
  startFresh({ ...pickOptions(main), setup: main.setup && { ...main.setup, goal: "" }, parent: main.id });
  set({ startIn: null, opening: null, activeId: null, artifactId: null, helperId: null });
}

/** Starts a chat from the setup screen: straight away if there is something to say. */
export function startSetUp(options: ChatOptions, draft: Draft) {
  startFresh(options);
  editDraft(draft);
  submitDraft();
}

/** Leaves the setup screen for an empty chat, with or without choices made there. */
export function startFresh(options?: ChatOptions) {
  set((s) => ({ screen: "fresh", fresh: options ?? s.fresh }));
  loadCatalog();
}

/** Has the messages of a chat at hand without opening it. */
export function readChat(id: string) {
  if (!get().open[id]) fetchQuietly(id);
}

/** Chats that were not opened yet are read first, so their settings can show what is in them. */
export function openSessionSettings(id: string) {
  set({ sessionSettings: id });
  readChat(id);
}

/** Leaves the settings for the place in the chat where a file is shown. */
export async function showInChat(id: string, message: string, path: string) {
  set({ sessionSettings: null });
  if (get().activeId !== id) await openChat(id);
  set({ goTo: { message, path } });
}

export async function openChat(id: string) {
  set({ opening: id });
  try {
    if (!get().open[id]) await fetchChat(id);
    // Another chat may have been picked while this one was on its way.
    if (get().opening !== id) return;
    set((s) => ({ opening: null, activeId: id, unread: omit(s.unread, id), artifactId: null, helperId: null }));
    loadCatalog();
  } catch (error) {
    if (get().opening === id) set({ opening: null });
    report(error);
  }
}

const fetches = new Map<string, { events: TurnEvent[]; done: Promise<void> }>();

/** Events that arrive meanwhile wait, then go on top of the copy; `advance` skips those it already holds. */
function fetchChat(id: string) {
  const running = fetches.get(id);
  if (running) return running.done;
  const events: TurnEvent[] = [];
  const done = api
    .getConversation(id)
    .then((copy) =>
      set((s) => ({
        // The list has seen every event, so its title and options are the current ones.
        open: { ...s.open, [id]: { ...events.reduce(advance, copy), ...s.chats.find((c) => c.id === id) } },
      })),
    )
    .then(() => void loadMedia(id))
    .finally(() => fetches.delete(id));
  fetches.set(id, { events, done });
  return done;
}

/** Finds the pictures, video and sound in a chat. Messages that show the same as before keep their list. */
async function loadMedia(id: string, latest = false) {
  const news = await api.media(id, latest ? "latest" : "shown").catch(() => null);
  if (!news) return;
  set((s) => {
    const old = s.media[id] ?? {};
    const found = latest ? { ...old, ...news } : news;
    const same = (message: string) => JSON.stringify(old[message]) === JSON.stringify(found[message]);
    const media = Object.fromEntries(Object.keys(found).map((message) => [message, same(message) ? old[message] : found[message]]));
    return { media: { ...s.media, [id]: media } };
  });
}

const MEDIA_DELAY = 1500;
const looking = new Map<string, ReturnType<typeof setTimeout>>();

/** Looks again shortly after a step or a reply is done, since many steps can end at once. */
function loadMediaSoon(id: string) {
  if (looking.has(id)) return;
  looking.set(id, setTimeout(() => {
    looking.delete(id);
    if (get().open[id]) loadMedia(id, true);
  }, MEDIA_DELAY));
}

// Files Claude handed over

/** Brings files from a cloud session to the PC. */
export async function fetchFiles(chat: string, files: SentFile[], into: "downloads" | "chat") {
  const ids = files.flatMap(({ id }) => (id && !get().fetching[id] ? id : []));
  if (!ids.length) return;
  const mark = (on: boolean) => set((s) => ({ fetching: { ...s.fetching, ...Object.fromEntries(ids.map((id) => [id, on])) } }));
  mark(true);
  try {
    const places = await api.fetchFiles(chat, ids, into);
    set((s) => ({ places: { ...s.places, ...places } }));
    const missing = files.filter(({ id }) => id && !places[id]).map(({ name }) => name);
    // Nobody asked for the pictures that come by themselves.
    if (missing.length && into === "downloads") report(`This did not arrive: ${missing.join(", ")}. It may have been deleted on claude.ai.`);
    if (get().open[chat]) loadMedia(chat);
  } catch (error) {
    if (into === "downloads") report(error);
  } finally {
    mark(false);
  }
}

const PICTURES_DELAY = 500;
const pictures = new Map<string, SentFile[]>();

/** Looks where files are, and has small pictures come by themselves. Every reply of a chat asks at once, so those wait for each other. */
export function findPlaces(chat: string, files: SentFile[]) {
  const waiting = pictures.get(chat);
  pictures.set(chat, [...(waiting ?? []), ...files]);
  if (waiting) return;
  setTimeout(async () => {
    const all = pictures.get(chat)!;
    pictures.delete(chat);
    const places = await api.filePlaces(all.flatMap(({ id }) => id ?? [])).catch(() => ({}));
    set((s) => ({ places: { ...s.places, ...places } }));
    fetchFiles(chat, picturesToFetch(all, get().places), "chat");
  }, PICTURES_DELAY);
}

/** Saves a file on the phone itself, by way of the PC. */
export async function keepOnPhone(chat: string, file: SentFile, place?: string | null) {
  if (!place) await fetchFiles(chat, [file], "downloads");
  const path = place || (file.id && get().places[file.id]);
  if (path) await api.keepFile(path).then(saveMedia, report);
}

const fetchQuietly = (id: string) => fetchChat(id).catch((error) => console.warn("Could not load a chat", error));

const withMeta = (s: AppState, meta: ConversationMeta) => ({
  chats: newestFirst([meta, ...s.chats.filter((c) => c.id !== meta.id)]),
  open: s.open[meta.id] ? { ...s.open, [meta.id]: { ...s.open[meta.id], ...meta } } : s.open,
});

/** Shows a change at once, and takes it back if the backend refuses. */
function changeMeta(id: string, patch: Partial<ConversationMeta>, save: () => Promise<void>) {
  const old = get().chats.find((c) => c.id === id);
  if (old) set((s) => withMeta(s, { ...old, ...patch }));
  return save().catch((error) => {
    if (old) set((s) => withMeta(s, old));
    report(error);
  });
}

export const renameChat = (id: string, title: string) =>
  changeMeta(id, { title }, () => api.renameConversation(id, title));

export const pinChat = (id: string, pinned: boolean) => changeMeta(id, { pinned }, () => api.pinConversation(id, pinned));

export const archiveChat = (id: string, archived: boolean) =>
  changeMeta(id, { archivedAt: archived ? Date.now() : null }, () => api.archiveConversation(id, archived));

export const setChatIcon = (id: string, look: Pick<ConversationMeta, "icon" | "tint">) => changeMeta(id, look, () => api.setChatIcon(id, look.icon, look.tint));

export const deleteChat = (id: string) => api.deleteConversation(id).catch(report);

function forgetChat(id: string) {
  if (get().activeId === id) newChat();
  set((s) => ({
    chats: s.chats.filter((c) => c.id !== id),
    open: omit(s.open, id),
    runs: omit(s.runs, id),
    raw: omit(s.raw, id),
    queues: omit(s.queues, id),
    drafts: omit(s.drafts, id),
    editing: omit(s.editing, id),
    unread: omit(s.unread, id),
    media: omit(s.media, id),
    background: omit(s.background, id),
    cloud: omit(s.cloud, id),
    sessionSettings: s.sessionSettings === id ? null : s.sessionSettings,
  }));
}

/** Changes one chat and nothing else. */
export function changeOptions(id: string, patch: Partial<ChatOptions>) {
  const chat = get().open[id] ?? get().chats.find((c) => c.id === id);
  if (!chat) return;
  const options = pickOptions({ ...chat, ...patch });
  changeMeta(id, patch, () => api.setChatOptions(id, options));
}

/** Changes the open chat, or the one being started, and what the next one starts with. */
export function setOptions(patch: Partial<ChatOptions>) {
  const chat = activeChat(get());
  if (chat) {
    changeOptions(chat.id, patch);
  } else {
    set((s) => ({ fresh: { ...s.fresh, ...patch } }));
  }
  const { cwd: _, setup: __, account: ___, ...remembered } = patch;
  // Bypass has to be picked again for every chat.
  if (remembered.mode === "bypassPermissions") delete remembered.mode;
  if (Object.keys(remembered).length) changeSettings(remembered);
  loadCatalog();
}

// Writing messages

export function editDraft(patch: Partial<Draft>) {
  set((s) => {
    const key = s.activeId ?? NEW;
    return { drafts: { ...s.drafts, [key]: { ...(s.drafts[key] ?? EMPTY), ...patch } } };
  });
}

export function attach(paths: string[]) {
  if (inCloud(get(), activeChat(get()))) return report("Files cannot be sent to a cloud session from here.");
  const { attachments } = activeDraft(get());
  editDraft({ attachments: [...new Set([...attachments, ...paths])] });
}

/** Puts text that was not sent back in front of whatever has been typed since. */
function returnDraft(key: string, { text, attachments }: Draft) {
  set((s) => {
    const typed = s.drafts[key] ?? EMPTY;
    const draft = {
      text: [text, typed.text].filter((t) => t.trim()).join("\n\n"),
      attachments: [...new Set([...attachments, ...typed.attachments])],
    };
    return { drafts: { ...s.drafts, [key]: draft } };
  });
}

/** Like `crypto.randomUUID`, which browsers leave out on plain http pages such as the one phones load. */
const newId = () =>
  "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16),
  );

/** Puts a message you sent in the box again, to go on from there with something else. Nothing changes until that is sent. */
export function startEditing(message: Message) {
  const { activeId: id, editing } = get();
  if (!id || editing[id]?.sent) return;
  const typed = editing[id]?.typed ?? activeDraft(get());
  set((s) => ({ editing: { ...s.editing, [id]: { message: message.id, files: false, typed } } }));
  editDraft({ text: messageText(message), attachments: message.attachments ?? [] });
}

/** Leaves the message as it was, with the box as it was before. */
export const stopEditing = (id: string) =>
  set((s) => (s.editing[id] ? { editing: omit(s.editing, id), drafts: { ...s.drafts, [id]: s.editing[id].typed } } : s));

export const putFilesBack = (id: string, files: boolean) => set((s) => ({ editing: { ...s.editing, [id]: { ...s.editing[id], files } } }));

function submitEdit(id: string, draft: Draft) {
  const { message, files, typed, sent } = get().editing[id];
  if (sent) return;
  set((s) => ({ editing: { ...s.editing, [id]: { message, files, typed, sent: draft } }, drafts: { ...s.drafts, [id]: typed } }));
  api.editMessage(id, message, draft, files).then(
    () => set((s) => ({ editing: omit(s.editing, id) })),
    (error) => {
      // The queue may have come back to the box in the meantime.
      set((s) => ({ editing: { ...s.editing, [id]: { message, files, typed: s.drafts[id] ?? EMPTY } }, drafts: { ...s.drafts, [id]: draft } }));
      report(error);
    },
  );
}

export function submitDraft() {
  const state = get();
  const { text, attachments } = activeDraft(state);
  const draft = { text: text.trim(), attachments };
  if (!draft.text && !attachments.length) return;
  if (state.activeId && state.editing[state.activeId]) return submitEdit(state.activeId, draft);
  editDraft(EMPTY);
  const id = state.activeId ?? newId();
  const options = pickOptions(chatOptions(state));
  if (!state.runs[id]) {
    const title = draft.text.split("\n")[0] || "New chat";
    const chat = activeChat(state) ?? { ...options, id, title, sessionId: null, updatedAt: Date.now(), pinned: false, icon: null, tint: null, archivedAt: null, messages: [], seq: 0 };
    // Named after the chat, so `advance` can swap this stand-in for the real message.
    const user: Message = { id, role: "user", parts: [{ type: "text", text: draft.text }], attachments };
    set((s) => ({ open: { ...s.open, [id]: { ...chat, messages: [...chat.messages, user] } }, activeId: id }));
  }
  const { startIn } = state;
  if (!state.activeId) set({ startIn: null });
  const sending = api.sendMessage({ conversationId: id, draft, options });
  if (startIn && !state.activeId) sending.then(() => moveChat(id, startIn), () => {});
  sending.catch((error) => {
    const exists = has(get().chats, id);
    set((s) => {
      const chat = s.open[id];
      if (!exists) return { open: omit(s.open, id), activeId: s.activeId === id ? null : s.activeId };
      return chat ? { open: { ...s.open, [id]: { ...chat, messages: chat.messages.filter((m) => m.id !== id) } } } : s;
    });
    returnDraft(exists ? id : NEW, draft);
    report(error);
  });
}

/** Takes a message out of the queue and puts it back in the box, to change it or to drop it. */
export async function removeQueued(itemId: string) {
  const { activeId } = get();
  if (!activeId) return;
  const draft = await api.removeQueued(activeId, itemId).catch(report);
  if (draft) returnDraft(activeId, draft);
}

/** Lets the reply being written read a queued message, instead of keeping it for the next one. */
export function sendNow(itemId: string) {
  const { activeId } = get();
  if (activeId) api.sendNow(activeId, itemId).catch(report);
}

/** Puts a chat in the Claude app, or takes it out again. */
export const setRemoteControl = (id: string, enabled: boolean) => api.setRemoteControl(id, enabled).catch(report);

/** Ends one thing that runs in the background of a chat. */
export const stopJob = (id: string, job: string) => api.stopJob(id, job).catch(report);

export function stop() {
  const { activeId } = get();
  if (activeId) api.stopMessage(activeId).catch(report);
}

/** `answers` has what was answered to each of Claude's questions, by the question. */
export function answerPermission(chatId: string, request: PermissionRequest, decision: Decision, message: string | null = null, answers: Record<string, string> = {}) {
  api.answerPermission(chatId, request.id, decision, message, answers).catch(report);
}

// Receiving events

type TurnEvent = Extract<ServerEvent, { type: "turnStarted" | "turnEvents" | "turnEnded" }>;

function receive(event: ServerEvent) {
  switch (event.type) {
    case "chat": {
      const { id, updatedAt } = event.meta;
      const shown = get().open[id];
      // Only the messages of a chat that goes on in another app get newer without a turn here.
      const behind = shown && !get().runs[id] && updatedAt > shown.updatedAt;
      set((s) => withMeta(s, event.meta));
      if (behind && get().activeId === id) fetchQuietly(id);
      else if (behind) set((s) => ({ open: omit(s.open, id) }));
      return;
    }
    case "chatDeleted":
      return forgetChat(event.id);
    case "queue":
      return set((s) => ({ queues: { ...s.queues, [event.id]: event.items } }));
    case "queueReturned":
      if (event.client === client) returnDraft(event.id, event.draft);
      return;
    case "settings":
      applyTheme(event.settings.theme);
      return set({ settings: event.settings });
    case "remoteLink":
      return set((s) => ({ remoteLinks: event.url ? { ...s.remoteLinks, [event.id]: event.url } : omit(s.remoteLinks, event.id) }));
    case "background": {
      const { id, background } = event;
      const any = background.jobs.length + background.schedules.length > 0;
      return set((s) => ({ background: any ? { ...s.background, [id]: background } : omit(s.background, id) }));
    }
    case "cloud": {
      const { id, chat } = event;
      const { cloud, runs, chats, activeId } = get();
      const archived = chats.some((c) => c.id === id && c.archivedAt);
      const stopped = cloud[id]?.status === "working" && chat.status !== "working" && !runs[id] && !archived;
      set((s) => ({ cloud: { ...s.cloud, [id]: chat }, unread: stopped && activeId !== id ? { ...s.unread, [id]: true } : s.unread }));
      if (chat.status === "asking" && cloud[id] && cloud[id].status !== "asking") alertUser(id, "Needs your answer on claude.ai");
      else if (stopped) alertUser(id, chat.status === "failed" ? "Something went wrong" : "Finished");
      return;
    }
    case "arrangement":
      return set({ arrangement: event.arrangement });
    case "overnight":
      return set({ overnight: event.state });
    case "usage":
      return set((s) => ({ usage: { ...s.usage, [event.account]: event.usage } }));
    case "report":
      return set((s) => ({
        reports: [event.report, ...s.reports.filter((r) => r.id !== event.report.id)].sort((a, b) => b.startedAt - a.startedAt),
      }));
    default:
      return receiveTurn(event);
  }
}

function receiveTurn(event: TurnEvent) {
  const id = event.type === "turnEvents" ? event.id : event.meta.id;
  // The sidebar shows what every running chat is doing, so those are loaded without being opened.
  if (event.type === "turnStarted" && !get().open[id]) fetchQuietly(id);
  const fetching = fetches.get(id);
  fetching?.events.push(event);
  set((s) => {
    const meta = event.type === "turnEvents" ? changedMode(s, event) : event.meta;
    const { chats, open } = meta ? withMeta(s, meta) : s;
    const chat = open[id];
    return { chats, open: chat && !fetching ? { ...open, [id]: advance(chat, event) } : open, ...trackRun(s, id, event) };
  });
  if (event.type === "turnEnded" || (event.type === "turnEvents" && event.events.some((e) => e.type === "toolResult"))) loadMediaSoon(id);
  const asked = event.type === "turnEvents" && event.events.find((e) => e.type === "permissionRequest");
  if (asked) alertUser(id, needs(asked.tool));
  if (event.type === "turnEnded" && !event.reply.summary?.stopped) {
    const body = event.reply.error ? "Something went wrong" : "Finished";
    // A queued message starts right after this, and then the chat has not finished yet.
    setTimeout(() => get().runs[id] || alertUser(id, body), 500);
  }
}

function changedMode(s: AppState, { id, events }: Extract<TurnEvent, { type: "turnEvents" }>) {
  const change = events.findLast((e) => e.type === "modeChanged");
  const meta = change && s.chats.find((c) => c.id === id);
  return meta && { ...meta, mode: change.mode };
}

/** What one event does to a chat's messages. */
function advance(chat: FetchedConversation, event: TurnEvent): FetchedConversation {
  const { messages } = chat;
  switch (event.type) {
    case "turnStarted": {
      const { user, reply } = event;
      if (messages.some((m) => m.id === reply.id)) return chat;
      return { ...chat, messages: [...messages.filter((m) => m.id !== chat.id), ...(user ? [user] : []), reply] };
    }
    case "turnEvents": {
      const next = event.seq > chat.seq ? applyEvents(messages, event.events) : messages;
      return next === messages ? chat : { ...chat, messages: next };
    }
    case "turnEnded":
      return { ...chat, messages: messages.map((m) => (m.id === event.reply.id ? event.reply : m)) };
  }
}

let rawId = 0;

function trackRun(s: AppState, id: string, event: TurnEvent): Partial<AppState> {
  if (event.type === "turnStarted") return { runs: { ...s.runs, [id]: event.run } };
  if (event.type === "turnEnded") return { runs: omit(s.runs, id), unread: { ...s.unread, [id]: s.activeId !== id && !event.meta.archivedAt } };
  if (!s.runs[id]) return {};
  let { status, permissions } = s.runs[id];
  const lines: RawLine[] = [];
  for (const e of event.events) {
    if (e.type === "raw") lines.push({ id: rawId++, stream: e.stream, line: e.line });
    else if (e.type === "status") status = e.text;
    else if (e.type === "permissionRequest") permissions = [...permissions.filter((p) => p.id !== e.id), e];
    else if (e.type === "permissionClosed") permissions = permissions.filter((p) => p.id !== e.id);
  }
  return {
    runs: { ...s.runs, [id]: { ...s.runs[id], status, permissions } },
    raw: lines.length ? { ...s.raw, [id]: [...(s.raw[id] ?? []), ...lines].slice(-MAX_RAW) } : s.raw,
  };
}

async function alertUser(id: string, body: string) {
  if (document.hasFocus()) return;
  const title = get().chats.find((c) => c.id === id)?.title ?? "ClankerGUI";
  if (get().remote) {
    document.title = `${body}: ${title}`;
    addEventListener("focus", () => (document.title = "ClankerGUI"), { once: true });
    return;
  }
  try {
    await getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
    if ((await isPermissionGranted()) || (await requestPermission()) === "granted") sendNotification({ title, body });
  } catch (error) {
    console.warn("Could not show an alert", error);
  }
}

// Panels

export function openArtifact(artifactId: string) {
  set({ panel: "preview", artifactId });
}

export function openHelper(helperId: string | null) {
  set({ panel: "helpers", helperId });
}
