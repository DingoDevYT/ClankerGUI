import { transport } from "./transport.ts";
import type {
  AccountStatus,
  Arrangement,
  Catalog,
  ChatOptions,
  Decision,
  Draft,
  FetchedConversation,
  Media,
  MorningReport,
  OvernightPlan,
  Pairing,
  ProviderStatus,
  RemoteStatus,
  SendRequest,
  Settings,
  UsageWindow,
} from "./types.ts";

const call = <T>(method: string, params?: Record<string, unknown> | ArrayBuffer) => transport.call<T>(method, params);

const base64 = (bytes: ArrayBuffer) =>
  btoa(new Uint8Array(bytes).reduce((text, byte) => text + String.fromCharCode(byte), ""));

/** The address of a picture, video or sound the backend gave an id. */
export const mediaUrl = (id: string) => (transport.remote ? "/media/" : "http://media.localhost/") + id;

/** Saves it on the phone itself. */
export const saveMedia = (id: string) => location.assign(`${mediaUrl(id.split("?")[0])}?keep`);

export const api = {
  providerStatus: (provider: string) => call<ProviderStatus>("provider_status", { provider }),
  providerCatalog: (provider: string, cwd: string, account: string) => call<Catalog>("provider_catalog", { provider, cwd, account }),

  /** Who each account is, Claude Code's own first. */
  accounts: () => call<AccountStatus[]>("accounts"),
  accountAdd: (name: string) => call<string>("account_add", { name }),
  /** Comes back once the sign-in window is closed. */
  accountSignIn: (id: string) => call<void>("account_sign_in", { id }),
  accountRemove: (id: string) => call<void>("account_remove", { id }),

  getConversation: (id: string) => call<FetchedConversation>("get_conversation", { id }),
  /** Asks for news of the chats in the cloud, which otherwise comes every few minutes. */
  lookInCloud: () => call<void>("look_in_cloud"),
  renameConversation: (id: string, title: string) => call<void>("rename_conversation", { id, title }),
  pinConversation: (id: string, pinned: boolean) => call<void>("pin_conversation", { id, pinned }),
  /** Archiving ends what the chat has going on. Its lanes go and come along. */
  archiveConversation: (id: string, archived: boolean) => call<void>("archive_conversation", { id, archived }),
  arrange: (arrangement: Arrangement) => call<void>("arrange", { arrangement }),
  setChatIcon: (id: string, icon: string | null, tint: number | null) => call<void>("set_chat_icon", { id, icon, tint }),
  deleteConversation: (id: string) => call<void>("delete_conversation", { id }),
  setChatOptions: (conversationId: string, options: ChatOptions) =>
    call<void>("set_chat_options", { conversationId, options }),

  sendMessage: (request: SendRequest) => call<void>("send_message", { request }),
  /** Takes the chat back to this message and goes on from there with the draft. Resolves once it does. */
  editMessage: (conversationId: string, messageId: string, draft: Draft, files: boolean) => call<void>("edit_message", { conversationId, messageId, draft, files }),
  /** Resolves to what the message was, or null if it is on its way already. */
  removeQueued: (conversationId: string, itemId: string) => call<Draft | null>("remove_queued", { conversationId, itemId }),
  sendNow: (conversationId: string, itemId: string) => call<void>("send_now", { conversationId, itemId }),
  stopMessage: (conversationId: string) => call<void>("stop_message", { conversationId }),
  stopJob: (conversationId: string, jobId: string) => call<void>("stop_job", { conversationId, jobId }),
  /** `message` tells Claude what to do instead of a declined action. */
  answerPermission: (conversationId: string, requestId: string, decision: Decision, message: string | null, answers: Record<string, string>) =>
    call<void>("answer_permission", { conversationId, requestId, decision, message, answers }),

  saveSettings: (settings: Settings) => call<void>("save_settings", { settings }),

  saveImage: (bytes: ArrayBuffer) => call<string>("save_image", transport.remote ? { data: base64(bytes) } : bytes),
  /** For a file that was pasted without a place of its own. Headers only hold plain text, so its name is encoded. */
  saveFile: (name: string, bytes: ArrayBuffer) =>
    transport.call<string>("save_file", bytes, { headers: { name: base64(new TextEncoder().encode(name).buffer as ArrayBuffer) } }),
  /** Where files that were copied in Explorer are. */
  copiedFiles: () => call<string[]>("copied_files"),
  /** What a chat shows, by message: in its replies, in the `latest` few of them, or `all` there is, with what was sent. */
  media: (conversationId: string, which: "shown" | "latest" | "all") => call<Record<string, Media[]>>("media", { conversationId, which }),
  mediaFile: (path: string) => call<string | null>("media_file", { path }),
  /** For a phone: an id to save a file by that Claude handed over. */
  keepFile: (path: string) => call<string>("media_file", { path, keep: true }),
  /** Downloads files from a cloud session. Resolves to where each of them is; what did not arrive is left out. */
  fetchFiles: (conversationId: string, ids: string[], into: "downloads" | "chat") => call<Record<string, string>>("fetch_files", { conversationId, ids, into }),
  /** Where those are that were downloaded before. */
  filePlaces: (ids: string[]) => call<Record<string, string>>("file_places", { ids }),
  readTextFile: (path: string) => call<string>("read_text_file", { path }),
  /** Resolves to the address to put in the frame. */
  setPreview: (html: string) => call<string>("set_preview", { html }),

  setRemoteControl: (conversationId: string, enabled: boolean) =>
    call<string | null>("set_remote_control", { conversationId, enabled }),

  /** Puts the latest chats in the Claude app, or takes all of them out, as the setting says. */
  followRemoteSetting: () => call<void>("follow_remote_setting"),

  /** For one account, or the one in use. */
  usage: (account?: string) => call<UsageWindow[]>("usage", { account }),
  overnightStart: (plan: OvernightPlan) => call<void>("overnight_start", { plan }),
  overnightEnd: (report: boolean) => call<void>("overnight_end", { report }),
  morningReports: () => call<MorningReport[]>("morning_reports"),

  remoteStatus: () => call<RemoteStatus>("remote_status"),
  /** `atHome` allows the network the PC is on to be used without Tailscale; null leaves that as it is. */
  remoteEnable: (enabled: boolean, atHome: boolean | null) => call<RemoteStatus>("remote_enable", { enabled, atHome }),
  remotePair: () => call<Pairing>("remote_pair"),
  remoteRevoke: (id: string) => call<RemoteStatus>("remote_revoke", { id }),

  /** The version waiting in the repo, or null if this is the newest. */
  updateCheck: () => call<string | null>("update_check"),
  updateInstall: () => call<void>("update_install"),
};
