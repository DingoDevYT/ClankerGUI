# One backend, many screens

The desktop window and any paired phone are equal clients of the Rust backend. The backend owns every chat: it applies events, saves, queues and runs turns. Clients draw what they are told. The exact shapes are in `src/lib/types.ts`; `fixtures/events.json` pins how events change a message, and both the TypeScript and the Rust reducers are tested against it.

## Commands

Same names and camelCase arguments everywhere. The desktop calls them with Tauri `invoke`. Phones send `{"id", "method", "params"}` over the WebSocket and get `{"id", "result"}` or `{"id", "error"}` back.

| Command | Arguments | Returns | Phone |
| --- | --- | --- | --- |
| `connect` | desktop: `events: Channel<ServerEvent>` | `Snapshot` | sent by the server after sign-in |
| `provider_status` | `provider` | `ProviderStatus` | yes |
| `provider_catalog` | `provider, cwd, account?` | `Catalog`, for the account in use if none is named | yes |
| `accounts` | | `AccountStatus[]`: who each account is, Claude Code's own first | no |
| `account_add` | `name` | id; it still has to sign in | no |
| `account_sign_in` | `id` | nothing; opens Claude Code's own sign-in and waits until its window closes | no |
| `account_remove` | `id` | nothing; signs it out and forgets it | no |
| `get_conversation` | `id` | `FetchedConversation`: includes a reply still being written, and the `seq` of the last batch in it. A chat in the cloud is read again as well; what is new follows as a `chat` event | yes |
| `look_in_cloud` | | nothing; asks for news of the chats in the cloud, at most every 5 seconds. It also happens by itself every few minutes | yes |
| `send_message` | `request: SendRequest` | nothing; starts a turn, or queues if one is running. With `parent` in its options, a new chat becomes a lane of that one | yes |
| `edit_message` | `conversationId, messageId, draft, files: boolean` | nothing; takes the chat back to before that message of the owner's and goes on with the draft, which ends whatever the chat has going on. With `files`, what Claude changed since is put back first. If more than one answer goes, the chat as it was is kept, archived. A `chat` event with a later time tells everyone to read the chat again | yes |
| `remove_queued` | `conversationId, itemId` | the `Draft` it was, to put back in the message box, or null if it is on its way already | yes |
| `send_now` | `conversationId, itemId` | nothing; the running reply drops its current step and reads the queued message at once | yes |
| `stop_message` | `conversationId` | nothing | yes |
| `stop_job` | `conversationId, jobId` | nothing; ends one job in the background, and a `background` event follows | yes |
| `answer_permission` | `conversationId, requestId, decision, message: string or null, answers?: Record<question, answer>` | nothing; `answers` is for Claude's own questions, which come as a permission request for the tool `AskUserQuestion` | yes |
| `set_chat_options` | `conversationId, options: ChatOptions` | nothing | yes, limited |
| `rename_conversation` | `id, title` | nothing; a chat in the cloud is renamed there too | yes |
| `arrange` | `arrangement: Arrangement` | nothing; keeps the folders and the order of the list of chats, for every device. What is gone is left out, and an `arrangement` event says how it stands | yes |
| `archive_conversation` | `id, archived: boolean` | nothing; puts a chat away with its lanes, which ends their work, or brings them back. A chat in the cloud is archived there too | yes |
| `delete_conversation` | `id` | nothing; not for chats in the cloud | yes |
| `save_settings` | `settings` | nothing | theme, name, model, effort, mode, pace, `loadouts`, `recentSkills`, `usageLook`, `usageWindow` and `account` only |
| `save_image` | raw bytes on desktop, `{ data }` in base64 on phones | path | yes |
| `save_file` | raw bytes, with the name in base64 as the header `name` | path | no |
| `copied_files` | | paths of files copied in Explorer | no |
| `media` | `conversationId, which` | `Record<message id, Media[]>`: files its replies name or made with `"shown"`, only the last few replies with `"latest"`, and all there is, with what was sent, with `"all"` | yes |
| `media_file` | `path, keep?` | id to load it by, or null. With `keep` it is for saving the file: `GET /media/<id>?keep` | files attached in a chat, and with `keep` those Claude handed over |
| `fetch_files` | `conversationId, ids, into: "downloads" or "chat"` | `Record<id, path>`; brings files a cloud session sent to the PC, up to 35 MB each | yes |
| `file_places` | `ids` | `Record<id, path>`, for files that were fetched before and are still there | yes |
| `pin_conversation` | `id, pinned` | nothing; a chat in the cloud is pinned there too | yes |
| `set_chat_icon` | `id, icon: string or null, tint: number or null` | nothing; null goes back to the automatic one | yes |
| `read_text_file` | `path` | text | files changed in a chat only |
| `set_preview` | `html` | URL to put in the frame | yes |
| `styles` | `action: { do, … }`; the actions are listed in `src-tauri/src/styles.rs` | depends on the action | yes, but saving to a file happens on the PC |
| `set_remote_control` | `conversationId, enabled` | address or null; starts the chat's process if needed | no |
| `follow_remote_setting` | | nothing; puts the five latest chats in the Claude app, or takes all out | no |
| `usage` | `account?` | `UsageWindow[]` | yes |
| `overnight_start` | `plan: OvernightPlan` | nothing | yes |
| `overnight_end` | `report: boolean` | nothing; also used in the morning once it is over | yes |
| `morning_reports` | | `MorningReport[]`, newest first | yes |
| `remote_status` | | `RemoteStatus` | no |
| `remote_enable` | `enabled, atHome: boolean or null` | `RemoteStatus`; `atHome` allows the network the PC is on to be used without Tailscale | no |
| `remote_pair` | | `Pairing` | no |
| `remote_revoke` | `id` | `RemoteStatus` | no |
| `update_check` | | the newer version in the repo, or null | yes |
| `update_install` | | nothing; the app closes, updates and opens again | yes |

## Control from anywhere

Two independent ways:

1. **Claude's Remote Control** (the main one). With `settings.remoteControl` on, or per chat, the CLI process gets the control request `{"subtype": "remote_control", "enabled": true, "name": <title>}` and answers with a claude.ai address. The chat then appears in the Claude phone app and on claude.ai/code, through Anthropic's servers. Checked with CLI 2.1.335; the request is used by the official SDK but is not in its public docs, so treat a refusal as "not available" and say so.
2. **The phone link below**: ClankerGUI's own interface on a phone, over a home network or Tailscale.

A turn can therefore start without us: a message sent from the Claude app, or a background task finishing. The provider reports those as outside turns, and the hub shows them like any other.

## Chats in the cloud

A provider with `cloud: true` has chats that run on its own computers. The hub lists them for every account (`Provider::cloud_chats`), keeps them as chats with the same id, and reads what was said when one is opened. How each stands over there comes as a `cloud` event and in `Snapshot.cloud`.

Claude Code answers for these with its own sign-in, through the control requests `list_cloud_sessions`, `get_cloud_session`, `get_cloud_session_transcript` and `update_cloud_session` on its stdin, and `claude -p --cloud <id>` sends a message. Checked with CLI 2.1.335. A file that Claude sends with SendUserFile has an id: a message that names it under `file_attachments`, with `shouldQuery: false`, has Claude Code download it without any use of the plan. It passes on up to 35 MB. From here nobody can answer a permission request over there or stop a session, so the interface links to its page on claude.ai for that. Sessions that run on a PC and are only controlled from elsewhere are left out.

## Phone link

- Off until switched on in Settings. Listens on port 7717 at each address phones may use, never on all of them (`0.0.0.0`), and looks every five seconds for addresses that came or went.
- Tailscale addresses (100.64.0.0/10) are always used when there are any: they are encrypted, work from anywhere and never change. The PC's address on a home network is plain HTTP, so it is used only on the network it was allowed on. That network is known by its router's hardware address, because 192.168.0.x is the same in many places, and the PC can get another address there at any time.
- A pairing link names the best address and the others: `http://<address>/#pair=<code>&at=<address>,<address>`. After signing in, a phone gets `{"addresses"}` with the snapshot and whenever they change, and keeps them. So a phone that was paired at home learns the Tailscale address by itself.
- The Android app asks at all addresses at once, with a head start for the one that worked last. If none answers and it is on the PC's home network, it looks through that network once a minute while it is open.
- `GET /health?proof=<random>` also answers `{"proofs": [...]}`, one for each paired phone: `base64url(sha256(sha256(token) + sha256(random + "\n" + host)))`. The Android app hands over its token only to a PC that has proved this way that it knows it, for the very address that was asked.
- `GET /` serves the built web app. `POST /pair {code, name}` returns `{token}`. `GET /ws` is the socket: the first message must be `{"token"}` within five seconds, and the reply is `{"snapshot"}` or a close with code 4401.
- After that the server sends `{"event": ServerEvent}`, without `raw` events, which would be most of the traffic. It also sends `{"ping": true}` every 20 seconds; a client that hears nothing for 45 reconnects.
- No valid sign-in within five seconds closes with 4408, which means try again. Only 4401 means the token is dead.
- The phone app's background service signs in with `{"token", "alerts": true}`. That socket gets the snapshot, chats, queues, the start and end of turns and permission events, and nothing else. It does not count as somewhere to return a draft. While it runs, the page inside the app closes its own socket whenever it is hidden.
- `#chat=<id>` in the address opens that chat; tapping an alert in the phone app leads there.
- `GET /media/<id>` serves a picture, video or sound, whole or in ranges. With `?keep` it is saved instead of shown, and can also be any file Claude handed over. Ids are random, and only signed-in phones are told them.
- The snapshot holds the `version` of the app. A page that was loaded from another one loads itself again, with the chat that is open and what was typed, so a phone is up to date as soon as the PC is.
- A phone may have the PC look for a new version and install it (`update_check`, `update_install`). It cannot choose what: only the newest release counts, and only if it is signed.
- `GET /health` answers `{"app": "clankergui"}` without signing in.
- Pairing codes are 128-bit, single use, last five minutes and die after ten wrong tries. Device tokens are 256-bit; only their SHA-256 is stored. Revoking a device drops its socket at once.
- The `Host` header must be the served address, and `Origin` must match it, so other web pages cannot reach it.
- A phone can never set `claudePath`, pick `bypassPermissions`, open a folder no chat has used, or manage phone access. It also cannot start a chat, or save a loadout, whose commands run without asking, let the commands of an older chat do so, or take a chat's setup away. A lane it starts may have what its main chat has, and no more.
