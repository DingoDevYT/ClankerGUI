/**
 * Everything a style can say. The checks, the settings page and the brief Claude gets are
 * all made from these lists, so a new entry here is known everywhere at once.
 */

export const FORMAT = 1;
export const DEFAULT = "clanker";

export type Mode = "dark" | "light";

/** Colours, each with where it shows. The values are the ClankerGUI look, which fills in whatever a style leaves out. */
export const TOKENS = {
  bg: { dark: "#151618", light: "#faf8f3", about: "Behind the chat" },
  sidebar: { dark: "#1b1d1f", light: "#f1eee6", about: "Sidebar and side panel" },
  surface: { dark: "#232528", light: "#ffffff", about: "Message box, menus, code and cards" },
  hover: { dark: "#303337", light: "#e7e3d8", about: "Under the pointer, and selected things" },
  line: { dark: "#34373b", light: "#ddd8cb", about: "Borders and dividers" },
  fg: { dark: "#f4f1ea", light: "#201d18", about: "Main text" },
  muted: { dark: "#bcbebf", light: "#57524a", about: "Second-rank text and icons" },
  faint: { dark: "#9a9da2", light: "#6f695e", about: "Hints, times and placeholders" },
  accent: { dark: "#f6c445", light: "#f6c445", about: "Fill of the main buttons, and the text cursor" },
  "accent-ink": { dark: "#231a05", light: "#231a05", about: "Text on accent" },
  "accent-text": { dark: "#f6c445", light: "#7d5b00", about: "Accent used as text on bg and surface" },
  bubble: { dark: "#232528", light: "#ffffff", about: "Behind your own messages" },
  "bubble-ink": { dark: "#f4f1ea", light: "#201d18", about: "Text of your own messages" },
  danger: { dark: "#f0948a", light: "#b03a2e", about: "Errors and deleting" },
  ok: { dark: "#7dd6a0", light: "#2d7148", about: "Things that went well" },
  add: { dark: "#1f3529", light: "#dcebdc", about: "Behind lines added to a file" },
  remove: { dark: "#3f2728", light: "#f6dfdb", about: "Behind lines removed from a file" },
  "code-keyword": { dark: "#f3a08f", light: "#a83a2c", about: "Code: keywords and tags" },
  "code-string": { dark: "#96d9a8", light: "#2d7148", about: "Code: strings" },
  "code-number": { dark: "#f2c877", light: "#8a5a00", about: "Code: numbers" },
  "code-title": { dark: "#a9c1ff", light: "#3b56b0", about: "Code: names of functions and classes" },
  "code-type": { dark: "#8fd6dc", light: "#1c6f78", about: "Code: types and attributes" },
} satisfies Record<string, Record<Mode, string> & { about: string }>;

export type Token = keyof typeof TOKENS;

/** Text and what it is read on. Each pair needs a contrast of at least 4.5 to 1. */
export const READABLE: [text: Token, on: Token[]][] = [
  ["fg", ["bg", "sidebar", "surface", "hover", "add", "remove"]],
  ["muted", ["bg", "sidebar", "surface"]],
  ["faint", ["bg", "sidebar", "surface"]],
  ["accent-ink", ["accent"]],
  ["accent-text", ["bg", "surface"]],
  ["bubble-ink", ["bubble"]],
  ["danger", ["bg", "surface"]],
  ["ok", ["bg", "surface"]],
  ["code-keyword", ["surface"]],
  ["code-string", ["surface"]],
  ["code-number", ["surface"]],
  ["code-title", ["surface"]],
  ["code-type", ["surface"]],
];

interface Pick {
  choices: Record<string, string>;
  start: string;
}
interface Amount {
  min: number;
  max: number;
  start: number;
  unit: string;
}
interface Words {
  letters: number;
  start: string;
}
interface Switch {
  start: boolean;
}
type Option = (Pick | Amount | Words | Switch) & { about: string };

/** How things are arranged. `start` is what ClankerGUI does by itself. */
export const LAYOUT = {
  sidebar: {
    about: "How the list of chats looks",
    choices: { tinted: "each project on a wash of its own colour", flat: "one plain surface", rail: "a narrow strip that opens under the pointer" },
    start: "tinted",
  },
  sidebarSide: { about: "Where the sidebar is on a wide window", choices: { left: "left", right: "right" }, start: "left" },
  sidebarWidth: { about: "How wide the sidebar is", min: 200, max: 360, start: 288, unit: "pixels" },
  newChat: { about: "The New chat button", choices: { button: "a big button in the accent colour", row: "a plain row like the chats" }, start: "button" },
  chats: { about: "How chats are grouped", choices: { projects: "by project folder", recent: "one list, newest first" }, start: "projects" },
  chatIcons: {
    about: "What stands in front of a chat's name",
    choices: { clank: "Clank, showing what it is doing", dot: "a dot, only while it works or has news", none: "nothing" },
    start: "clank",
  },
  usage: {
    about: "How much of the plan is used, at the bottom of the sidebar, unless the owner picked a look for it themselves",
    choices: { ring: "a ring that fills up, with the number in it", bar: "a short bar with the number beside it", number: "only the number", off: "nothing" },
    start: "ring",
  },
  modelPicker: { about: "Where the model is chosen", choices: { box: "in the message box", header: "at the top left, above the chat" }, start: "box" },
  home: { about: "The first screen", choices: { workshop: "Clank's workshop with everything that is running", question: "a question with the message box" }, start: "workshop" },
  question: { about: "The line above the message box in a new chat. {greeting} becomes Morning, Afternoon or Evening, and {name} the owner's name", letters: 80, start: "What are we building?" },
  placeholder: { about: "The hint in the empty message box of a new chat", letters: 60, start: "Ask anything, or type / for commands" },
  bubbles: { about: "Which messages sit in a bubble", choices: { you: "only the owner's", both: "the owner's and Claude's", none: "neither" }, start: "you" },
  box: {
    about: "Shape of the message box",
    choices: { card: "a rounded card with its buttons inside, below the text", pill: "one slim row, with the other choices underneath", line: "no card: a line above and the text on the page itself" },
    start: "card",
  },
  boxPlace: { about: "Where the message box is in a new chat", choices: { center: "in the middle, under the question", bottom: "at the bottom" }, start: "center" },
  width: { about: "How wide the messages may get", min: 36, max: 72, start: 44, unit: "rem" },
  density: { about: "How much room everything gets", choices: { compact: "tight", normal: "normal", roomy: "generous" }, start: "normal" },
  corners: { about: "How round corners are: 0 is square, 1 is normal, 2 is very round", min: 0, max: 2, start: 1, unit: "times normal" },
  textSize: { about: "Size of messages and of the text you type", min: 13, max: 22, start: 15.5, unit: "pixels" },
  clank: { about: "The mascot by the message box and in a new chat", choices: { big: "big", normal: "normal", small: "small", off: "not there" }, start: "normal" },
  conveyor: { about: "The conveyor belt that carries the work of helpers to Clank", start: true },
} satisfies Record<string, Option>;

type Start<T> = T extends { choices: infer C } ? keyof C & string : T extends { start: boolean } ? boolean : T extends { start: number } ? number : string;
export type Layout = { [K in keyof typeof LAYOUT]: Start<(typeof LAYOUT)[K]> };

export const FONTS = {
  "instrument-sans": { family: '"Instrument Sans Variable", "Segoe UI", system-ui, sans-serif', about: "clear and a little warm; what ClankerGUI uses" },
  inter: { family: '"Inter Variable", "Segoe UI", system-ui, sans-serif', about: "neutral, very legible" },
  "google-sans-flex": { family: '"Google Sans Flex Variable", "Segoe UI", system-ui, sans-serif', about: "geometric and friendly" },
  nunito: { family: '"Nunito Variable", "Segoe UI", system-ui, sans-serif', about: "soft, with rounded ends" },
  "source-serif": { family: '"Source Serif 4 Variable", Georgia, serif', about: "a calm book serif" },
  "jetbrains-mono": { family: '"JetBrains Mono Variable", "Cascadia Code", Consolas, monospace', about: "fixed width, for a terminal feel" },
  "cascadia-code": { family: '"Cascadia Code", "Cascadia Mono", Consolas, monospace', about: "fixed width; what ClankerGUI uses for code" },
  "system-sans": { family: '"Segoe UI", system-ui, sans-serif', about: "what the device itself uses" },
  "system-serif": { family: 'Georgia, "Times New Roman", serif', about: "a classic serif" },
};

export type Font = keyof typeof FONTS;

export const FONT_USES = {
  text: { about: "Everything not named below", start: "instrument-sans" },
  answers: { about: "Claude's messages", start: "the same as text" },
  headings: { about: "The question in a new chat, and headings in messages", start: "the same as text" },
  code: { about: "Code, commands and file names", start: "cascadia-code" },
};

export type FontUse = keyof typeof FONT_USES;

/** Names for style.css to hold on to. Class names change; these do not. */
export const PARTS = {
  app: "The whole window",
  header: "The bar above the chat",
  "main-chat": "The way from a lane to its main chat, before the title",
  title: "The chat's title in it",
  sidebar: "The sidebar",
  "sidebar-top": "Its first row",
  "home-button": "The app's name in that row",
  "new-chat": "The New chat button",
  chats: "The list of chats",
  project: "One project's chats",
  "project-name": "Its name",
  chat: "One chat in the list; [data-on] is the open one, [data-running] one at work",
  "chat-title": "That chat's name",
  lanes: "The lanes of a chat, below it in the list",
  "sidebar-bottom": "The sidebar's last row",
  account: "The account in use, or whether Claude is there, in that row",
  "account-picture": "An account's picture or first letter, wherever it shows",
  usage: "How much of the plan is used, in that row",
  home: "The first screen",
  workshop: "Clank's workshop on it",
  greeting: "The greeting in the workshop",
  counts: "How many chats are working, and how much of the plan is used",
  "needs-you": "The card of a chat that waits for an answer",
  start: "The Start something new bar",
  fresh: "The screen of a new chat",
  question: "The question on it",
  messages: "The part that scrolls, with all messages",
  column: "The column the messages and the message box are in",
  yours: "One of the owner's messages, with its attachments",
  bubble: "The text of it",
  edit: "The pencil beside it",
  editing: "What sending a changed message does, above the message box",
  "from-chat": "A message from another chat: what a lane was told, or how it ended",
  reply: "One of Claude's messages",
  answer: "Text in it, with p, ul, table, code and so on inside",
  answers: "What the owner answered to Claude's questions, in the reply",
  code: "A block of code",
  files: "Files Claude handed over, with a button to download each",
  media: "The pictures, video and sound under it",
  steps: "What Claude did between texts",
  step: "One of those: a file read, a command run",
  summary: "Time and tokens under a finished reply",
  perch: "The row above the message box where Clank stands",
  clank: "Clank, wherever he is drawn",
  conveyor: "The conveyor belt with the helpers",
  status: "What the chat is doing right now",
  "lanes-button": "How many lanes the chat has, in that row",
  jobs: "The button at the end of that row, when something runs in the background or is scheduled",
  archived: "Stands in place of the message box when the chat is archived",
  composer: "The message box with everything around it",
  "message-box": "The box itself",
  "message-input": "The text field",
  "message-tools": "The buttons inside the box",
  "message-options": "The choices under the box when box is pill",
  send: "The Send button",
  stop: "The Stop button",
  panel: "The side panel",
  "panel-tabs": "Its tabs; [aria-pressed=true] is the open one",
  addon: "The frame of an add-on",
};

export type Part = keyof typeof PARTS;

interface SlotInfo {
  about: string;
  /** Pixels. Slots without a width are as wide as the place they are in. */
  height: number;
  width?: number;
}

export const SLOTS = {
  "sidebar-top": { about: "In the sidebar, between New chat and the list of chats", height: 320 },
  "sidebar-bottom": { about: "In the sidebar, under the list of chats", height: 320 },
  header: { about: "In the bar above the chat, on the right", height: 36, width: 320 },
  "above-message-box": { about: "Between the messages and the message box", height: 160 },
  "message-buttons": { about: "Among the buttons in the message box", height: 32, width: 200 },
  home: { about: "On the first screen", height: 480 },
  panel: { about: "A tab of its own in the side panel, as big as the panel", height: 0 },
  corner: { about: "Floating at the bottom right, over the chat", height: 320, width: 320 },
} satisfies Record<string, SlotInfo>;

export type Slot = keyof typeof SLOTS;

/** What an add-on has to ask for, in the words the owner sees. */
export const ABILITIES = {
  chats: "See the names of your chats, which are working, and how much of your plan is used",
  messages: "Read the messages in the chat you have open",
  send: "Send messages for you in the chat you have open",
  settings: "Change your theme, model and pace",
};

export type Ability = keyof typeof ABILITIES;

/** What add-ons can call on `clanker`. All but `on` return a promise. */
export const CALLS = {
  theme: { use: "clanker.theme()", needs: null, about: "{ dark, tokens }: whether it is dark now, and every colour by name" },
  write: { use: 'clanker.write("text")', needs: null, about: "adds text to the message box, for the owner to look over and send" },
  suggest: {
    use: 'clanker.suggest("Take a break?", { send: "Summarise where we are" })',
    needs: null,
    about: "asks the owner with a small card; true if they agreed. What happens then is { send: text }, { open: chatId } or { newChat: true }",
  },
  resize: { use: "clanker.resize(120)", needs: null, about: "changes the frame's height, up to the slot's most" },
  save: { use: "clanker.save(value)", needs: null, about: "remembers up to 8 KB of JSON on this device; localStorage does not work here" },
  load: { use: "clanker.load()", needs: null, about: "what was saved, or null" },
  chats: { use: "clanker.chats()", needs: "chats", about: "{ open, chats: [{ id, title, project, running, needsYou, unread }], usage: [{ window, percent }] }" },
  messages: { use: "clanker.messages()", needs: "messages", about: 'the last 20 as [{ from: "you" or "claude", text }]' },
  send: { use: 'clanker.send("text")', needs: "send", about: "sends a message in the open chat" },
  change: { use: 'clanker.change({ theme: "dark" })', needs: "settings", about: 'sets theme ("dark", "light" or "system"), model or pace ("blitz", "balanced" or "quiet")' },
} satisfies Record<string, { use: string; needs: Ability | null; about: string }>;

export type Call = keyof typeof CALLS;

export interface Addon {
  file: string;
  name: string;
  slot: Slot;
  height: number;
  width: number;
  wants: Ability[];
}

/** A style.json that has been checked and filled in. */
export interface Manifest {
  name: string;
  author: string;
  description: string;
  /** The style it began as. */
  from: string;
  tokens: Record<Mode, Record<Token, string>>;
  layout: Layout;
  fonts: Record<FontUse, Font>;
  addons: Addon[];
}

/** What a style is made of: `style.json`, `style.css`, `addons/*.html` and `files/*`, by path. */
export type Files = Record<string, string>;

export const MAX_ADDONS = 6;
export const LIMITS = "At most 40 files, 1 MB each and 4 MB together";
