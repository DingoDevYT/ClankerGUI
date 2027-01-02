export interface Choice {
  id: string;
  name: string;
  description: string;
}

export interface Model extends Choice {
  /** The full name behind a short one such as "opus". */
  full: string;
  /** How hard it can be told to think, least first. */
  efforts: string[];
  /** A newer one took its place. */
  older: boolean;
}

export interface Catalog {
  models: Model[];
  commands: Choice[];
  /** Connected tool servers, such as Blender or Roblox Studio. */
  tools: Choice[];
}

export interface ProviderInfo {
  id: string;
  name: string;
  available: boolean;
  /** Its chats run on its own computers and come from there. None start here. */
  cloud: boolean;
  modes: Choice[];
}

export interface ProviderStatus {
  ready: boolean;
  version: string | null;
  path: string | null;
  message: string | null;
}

export interface Hunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}

export interface FileChange {
  path: string;
  created: boolean;
  hunks: Hunk[];
}

export interface TurnSummary {
  stopped: boolean;
  durationMs: number | null;
  outputTokens: number | null;
  /** In dollars at list prices, whatever plan you have. */
  cost?: number;
  /** About how much of the plan that is; missing until the plan has been measured. */
  share?: { percent: number; window: UsageWindow["id"] };
}

export type ToolInput = Record<string, unknown>;

/** A file Claude handed over. */
export interface SentFile {
  name: string;
  /** Where it was as it was sent, which for a cloud session is not on the PC. */
  path: string;
  /** In bytes. */
  size: number;
  /** What it can be fetched by, if it was sent to the cloud. */
  id: string | null;
  sha256: string | null;
}

export interface PermissionRequest {
  id: string;
  toolId: string | null;
  tool: string;
  input: ToolInput;
  reason: string | null;
  alwaysLabel: string | null;
}

export type Decision = "allow" | "always" | "deny";

export type ProviderEvent =
  | { type: "session"; sessionId: string }
  | { type: "status"; text: string | null }
  | { type: "modeChanged"; mode: string }
  | { type: "heard"; id: string; text: string }
  | { type: "textDelta"; text: string; parentId: string | null }
  | { type: "thinkingDelta"; text: string; parentId: string | null }
  | { type: "helperStarted"; id: string; name: string; kind: string | null; at: number }
  | { type: "helperFinished"; id: string; outcome: HelperOutcome; report: string; at: number }
  | { type: "toolCall"; id: string; name: string; parentId: string | null; input: ToolInput | null }
  | { type: "toolResult"; id: string; output: string; isError: boolean; change: FileChange | null; media?: string[]; files?: SentFile[] }
  | ({ type: "permissionRequest" } & PermissionRequest)
  | { type: "permissionClosed"; id: string }
  | { type: "raw"; stream: "stdout" | "stderr"; line: string }
  | { type: "done"; summary: TurnSummary }
  | { type: "failed"; message: string };

export type HelperOutcome = "completed" | "failed" | "stopped";

/** A sub-agent. It lives on the tool call that started it. */
export interface HelperInfo {
  name: string;
  kind: string | null;
  /** Milliseconds since 1970. */
  startedAt: number;
  endedAt: number | null;
  outcome: HelperOutcome | null;
}

export interface ToolPart {
  type: "tool";
  id: string;
  name: string;
  parentId: string | null;
  input: ToolInput | null;
  output?: string;
  isError?: boolean;
  change?: FileChange | null;
  /** Pictures it handed back, saved as files. */
  media?: string[];
  files?: SentFile[];
  helper?: HelperInfo;
}

export interface TextPart {
  type: "text" | "thinking";
  text: string;
  /** The helper that wrote this; missing on the main reply. */
  parentId?: string;
}

export type Part = TextPart | ToolPart;

export interface Message {
  id: string;
  role: "user" | "assistant";
  parts: Part[];
  attachments?: string[];
  /** What the setup screen had Claude told along with the first message. */
  setup?: string;
  /** The chat that wrote it, when it was not you: a lane, or the main chat of one. */
  by?: { chat: string };
  summary?: TurnSummary;
  error?: string;
  /** When a reply began, in milliseconds since 1970. */
  startedAt?: number;
}

/** A message of yours that is being changed. Once it is sent, the chat goes on from there. */
export interface Editing {
  message: string;
  /** Whether what Claude changed since is put back. */
  files: boolean;
  /** What was in the message box before. */
  typed: Draft;
  /** What was sent, until the chat is back there. */
  sent?: Draft;
}

/** A picture, video or sound that a reply shows. */
export interface Media {
  path: string;
  kind: "image" | "video" | "audio";
  /** Where the page loads it from; see `mediaUrl`. */
  id: string;
  /** The part of the message it belongs under. */
  part: number;
}

export interface ConversationMeta {
  id: string;
  title: string;
  provider: string;
  model: string;
  /** "default", or one of the model's `efforts`. */
  effort: string;
  mode: string;
  pace: PaceId;
  /** Null when the setup screen was skipped. */
  setup: ChatSetup | null;
  cwd: string | null;
  sessionId: string | null;
  updatedAt: number;
  pinned: boolean;
  /** The form of Clank picked for it, and his colour; null leaves them to `restingForm` and `tintFor`. */
  icon: string | null;
  tint: number | null;
  /** The account it always works as; null follows `settings.account`. */
  account: string | null;
  /** The chat it works beside, if it is a lane. */
  parent: string | null;
  /** When it was put away, in milliseconds since 1970. */
  archivedAt: number | null;
}

export interface Conversation extends ConversationMeta {
  messages: Message[];
}

/** What `get_conversation` returns: `seq` is the last batch already applied to it. */
export type FetchedConversation = Conversation & { seq: number };

export type PaceId = "blitz" | "balanced" | "quiet";

/** How hard a chat may push, both in what Claude is told and in what Windows allows. */
export interface Pace {
  /** Added to Claude's instructions. */
  prompt: string;
  /** The most of the whole PC's processor and memory this chat may use, in percent. */
  cpu: number;
  memory: number;
}

export type Leave = "no" | "ask" | "yes";

/** What the setup screen decides for a chat. Limits are enforced by the CLI and Windows, not just asked for. */
export interface ChatSetup {
  job: "fix" | "game" | "app" | "write" | "research" | "video" | null;
  goal: string;
  /** Files and folders to read first. */
  files: string[];
  note: string;
  /** Slash command names, as in Catalog.commands. */
  skills: string[];
  /** Connected tool servers this chat may use; null leaves them all on. */
  tools: string[] | null;
  can: { edit: Leave; run: Leave; web: Leave; publish: Leave };
  /** Overrides the pace's processor share for this chat, in percent. */
  cpu: number | null;
}

/** Saved choices that start a chat in one tap. */
export interface Loadout {
  id: string;
  name: string;
  cwd: string | null;
  pace: PaceId;
  model: string;
  effort: string;
  setup: ChatSetup;
}

export type Theme = "dark" | "light" | "system";

/** A Claude account besides the one Claude Code is signed in to by itself. */
export interface Account {
  id: string;
  /** What you call it. */
  name: string;
  /** A small picture, as a `data:` address. */
  picture: string | null;
  /** It can never be the one in use, so only its cloud sessions and chats given to it work as it. */
  onlyAssigned?: boolean;
}

export interface AccountStatus {
  id: string;
  signedIn: boolean;
  email: string | null;
  organization: string | null;
  /** Such as "max_20x" or "team". */
  plan: string | null;
}

export interface Settings {
  theme: Theme;
  /** What the app calls you. */
  name: string;
  claudePath: string | null;
  defaultCwd: string | null;
  provider: string;
  model: string;
  effort: string;
  mode: string;
  pace: PaceId;
  /** Make every chat controllable from the Claude app, through Claude's own Remote Control. */
  remoteControl: boolean;
  /** Your own standing instructions, added to every chat. */
  housePrompt: string;
  paces: Record<PaceId, Pace>;
  /** The most all chats together may use of the processor, in percent. */
  totalCpu: number;
  loadouts: Loadout[];
  /** Skills picked on the setup screen, latest first. */
  recentSkills?: string[];
  accounts: Account[];
  /** What you call Claude Code's own account. */
  ownAccount: string;
  ownPicture: string | null;
  /** The account chats work as that have none of their own; "" is Claude Code's own. */
  account: string;
  /** How the plan's usage shows in the sidebar, and which window; null goes by the style, and by the fuller one. */
  usageLook: UsageLook | null;
  usageWindow: UsageWindow["id"] | null;
  /** The look of the app, and of projects that have their own, by folder in lower case. See src/styles. */
  style: string;
  projectStyles: Record<string, string>;
  /** What add-ons may do, by style and file. An ability the owner turned down starts with "-". */
  styleGrants: Record<string, Record<string, string[]>>;
  /** Goes up when a style in use changes, so every screen loads it again. */
  styleRevision: number;
}

export interface Draft {
  text: string;
  attachments: string[];
  /** See `Message`. */
  by?: Message["by"];
}

export interface QueuedMessage extends Draft {
  id: string;
  /** On its way into the reply being written. */
  sending: boolean;
}

export interface RunState {
  startedAt: number;
  status: string | null;
  permissions: PermissionRequest[];
}

export type ChatOptions = Pick<ConversationMeta, "provider" | "model" | "effort" | "mode" | "pace" | "setup" | "cwd" | "account" | "parent">;

/** A folder you made in the list of chats. It has nothing to do with where a chat works. */
export interface Folder {
  id: string;
  name: string;
  /** Its colour; null goes by its id. */
  tint: number | null;
}

/** How you arranged the list of chats. */
export interface Arrangement {
  folders: Folder[];
  /** Every chat that has a place, from top to bottom. Those that are not in it are newer, and come first. */
  order: string[];
  /** The folder of each chat that is in one. */
  places: Record<string, string>;
}

/** Everything a client needs to draw its first screen. */
export interface Snapshot {
  /** Of the app on the PC. */
  version: string;
  /** Identifies this connection, so queued messages can come back to where they were typed. */
  client: string;
  /** True for phones and browsers, which get a smaller set of commands. */
  remote: boolean;
  settings: Settings;
  providers: ProviderInfo[];
  chats: ConversationMeta[];
  arrangement: Arrangement;
  runs: Record<string, RunState>;
  queues: Record<string, QueuedMessage[]>;
  overnight: OvernightState | null;
  /** How much of each account's plan is used, as last heard. */
  usage: Record<string, UsageWindow[]>;
  /** Chats that can be controlled from the Claude app right now, with their claude.ai address. */
  remoteLinks: Record<string, string>;
  /** Jobs and schedules, for chats that have any. */
  background: Record<string, Background>;
  /** How chats in the cloud stood when that was last heard. */
  cloud: Record<string, CloudChat>;
  /** Physical memory in the PC, in bytes. */
  totalMemory: number;
}

/** A command or a sub-agent that goes on by itself. */
export interface BackgroundJob {
  /** Empty when it is not known, and then it cannot be stopped by itself. */
  id: string;
  /** Claude Code's name for the kind, such as "local_bash" or "local_agent". */
  kind: string;
  description: string;
  startedAt: number;
}

/** Something Claude will do at a set time. */
export interface Schedule {
  id: string;
  /** Minute, hour, day, month and weekday. */
  cron: string;
  /** The same in words, if there are any. */
  text: string;
  prompt: string;
  recurring: boolean;
  /** The next time as Claude last said it; see `nextRun`. */
  nextAt: number | null;
}

/** What goes on in a chat whether or not a reply is being written. */
export interface Background {
  jobs: BackgroundJob[];
  schedules: Schedule[];
  /** Nothing runs for the chat now. Its schedules start again with its next message. */
  asleep: boolean;
  /** The account the jobs run on, whichever is in use by now. The chat stays on it until they are done. */
  account: string;
}

/** A chat that runs on the provider's own computers, as it stands over there. */
export interface CloudChat {
  /** "asking" waits for an answer that can only be given on its own page. */
  status: "idle" | "working" | "asking" | "failed";
  repository: string | null;
  branch: string | null;
  /** Its page on claude.ai. */
  link: string;
}

export type UsageLook = "ring" | "bar" | "number" | "off";

/** One of the plan's usage limits, as the provider reports it. */
export interface UsageWindow {
  id: "five_hour" | "seven_day";
  percent: number;
  resetsAt: number | null;
}

export interface OvernightPlan {
  chats: string[];
  /** Stop once this window reaches this percent; null for no usage limit. */
  usageLimit: { window: UsageWindow["id"]; percent: number } | null;
  /** Stop at this time (ms since 1970); null for no time limit. At least one limit is required. */
  stopAt: number | null;
  /** Anything the owner wants every chat to know. */
  note: string;
  /** Nobody is awake to approve things: turn requests down and carry on, or wait for the morning. */
  whenAsked: "skip" | "wait";
  pace: PaceId;
}

export type OvernightChatState = "working" | "finished" | "waiting" | "paused" | "stopped" | "failed";

export interface OvernightState {
  plan: OvernightPlan;
  startedAt: number;
  /** "wrappingUp" gives chats a few minutes to leave things tidy before they are stopped. */
  phase: "running" | "wrappingUp" | "over";
  endedAt: number | null;
  reason: "time" | "usage" | "finished" | "owner" | null;
  usage: UsageWindow[];
  usageAtStart: UsageWindow[];
  chats: Record<string, OvernightChatState>;
}

export interface MorningReport {
  id: string;
  startedAt: number;
  endedAt: number;
  reason: NonNullable<OvernightState["reason"]>;
  usageAtStart: UsageWindow[];
  usageAtEnd: UsageWindow[];
  chats: MorningReportChat[];
}

export interface MorningReportChat {
  chatId: string;
  title: string;
  state: OvernightChatState;
  /** Null while its summary is still being written. */
  summary: { headline: string; done: string[]; problems: string[]; needsYou: string[] } | null;
  filesChanged: number;
}

/** Sent to every connected client, in order. */
export type ServerEvent =
  | { type: "chat"; meta: ConversationMeta }
  | { type: "chatDeleted"; id: string }
  /** `user` is null when nobody sent anything, such as when a background task wakes Claude up. */
  | { type: "turnStarted"; meta: ConversationMeta; user: Message | null; reply: Message; run: RunState }
  /** `seq` counts batches across all chats, so a freshly fetched chat knows which it already holds. */
  | { type: "turnEvents"; id: string; seq: number; events: ProviderEvent[] }
  | { type: "turnEnded"; meta: ConversationMeta; reply: Message }
  | { type: "queue"; id: string; items: QueuedMessage[] }
  | { type: "queueReturned"; id: string; client: string; draft: Draft }
  | { type: "settings"; settings: Settings }
  | { type: "arrangement"; arrangement: Arrangement }
  | { type: "remoteLink"; id: string; url: string | null }
  | { type: "background"; id: string; background: Background }
  | { type: "cloud"; id: string; chat: CloudChat }
  | { type: "overnight"; state: OvernightState | null }
  | { type: "usage"; account: string; usage: UsageWindow[] }
  | { type: "report"; report: MorningReport };

export interface SendRequest {
  /** Made by the client, so it can show a new chat straight away. */
  conversationId: string;
  draft: Draft;
  /** Used only when this message starts a new chat. */
  options: ChatOptions;
}

export interface RemoteDevice {
  id: string;
  name: string;
  pairedAt: number;
  lastSeenAt: number | null;
  connected: boolean;
}

export interface RemoteStatus {
  enabled: boolean;
  /** Whether phones may come in without Tailscale, on the network this was allowed on. */
  atHome: boolean;
  /** "off" is installed without being connected. */
  tailscale: "on" | "off" | "missing";
  /** Why it could not start, if it could not. */
  problem: string | null;
  /** Addresses a phone could use, best first, with where each is served if it is. */
  addresses: { address: string; kind: "tailscale" | "lan"; url: string | null }[];
  devices: RemoteDevice[];
}

export interface Pairing {
  /** Goes in the QR code. The secret is after the #, which browsers never send. */
  url: string;
  expiresAt: number;
}
