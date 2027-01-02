# How ClankerGUI fits together

`src-tauri/src/hub.rs` owns every chat: it runs turns, queues messages, saves, and tells every screen what happened. The desktop window and paired phones are equal clients of it. [remote.md](remote.md) lists the commands, the events and the rules phones are held to.

## The life of a message

1. `Composer.tsx` holds what is typed as a draft in `src/lib/store.ts`. `submitDraft` shows it at once and calls `send_message`.
2. `Hub::send` saves it, or queues it if a reply is being written. `Hub::start` hands a `TurnRequest` to the chat's provider and gives every client a `turnStarted` event.
3. The provider (`src-tauri/src/providers/claude_cli.rs`) has a `claude` process for the chat, or starts one through a keeper, and writes the message to it. `Translator` turns each line it answers into `ProviderEvent`s.
4. `Hub::run` collects those for 33 ms, applies them to the message (`src-tauri/src/conversation.rs`), saves now and then, and sends them on as `turnEvents`.
5. `receive` in `src/lib/store.ts` applies the same events in the same way (`src/lib/conversation.ts`), and React draws the difference.
6. When the provider returns, `turnEnded` carries the finished reply, and the next queued message starts.

A turn can also begin without anyone here: from another chat, from the Claude app, from a background job that ends, from a schedule, or in the cloud. The provider reports those through `Outside`, and from step 4 on they are like any other.

## Lanes

A lane is an ordinary chat with a `parent`. Claude starts and follows lanes with tools the app has itself (`src-tauri/src/hub/lanes.rs`), and no server runs for those: each `claude` is told of a tool server of the type `sdk`, sends what it has to say to it as a control request (`mcp_message`), and `Outside::tools` answers on the same line. After a restart the app reads such requests again, so it waits until it has caught up and then answers only those that nobody answered.

A message that a chat wrote has `by`, with the id of that chat. With `report` in it, `Hub::finish` sends how the reply ended back to that chat.

## What runs where

- **The app** (`clankergui.exe`): the hub, the window and the server for phones.
- **A keeper for each chat** (`clankergui-keeper.exe`, the same program under another name): holds that chat's `claude` process in a Windows job with its limits, and writes down what it says. The app can close, crash or update, and finds its keepers again on the next start (`Provider::reattach`).
- **Short-lived `claude` processes**: for the list of models, for usage, and for cloud sessions. They ask through control requests, which use none of the plan.

## Where data is

| Place | What |
| --- | --- |
| `%APPDATA%\com.clankergui.desktop\clankergui.db` | Chats, settings, paired phones and schedules, in SQLite |
| `images` beside it | Pasted pictures and files, and pictures that tools handed back |
| `styles` | Your own styles, a folder each |
| `accounts` | A folder for each further account, where Claude Code keeps its sign-in |
| `keepers`, `overnight`, `workspace` | Running chats, overnight mode, and the folder for chats that have none |
| `localStorage` of the window | What belongs to this screen only: panel widths and the size of the interface |

Claude Code's own transcripts stay where it keeps them.

## The interface

- **State** is one Zustand store, `src/lib/store.ts`: `useApp((s) => s.chats)` in components, plain functions such as `sendNow(id)` to do things. Components hold only what nobody else needs, such as whether a row is open.
- **Building blocks** are in `src/components/ui.tsx`: `Icon`, `IconButton`, `Button`, `Menu` with `MenuItem` and `MenuLabel`, `Segments` and `CopyButton`. Use these before making another.
- **Styles** are data. `src/styles/spec.ts` lists everything a style can say; the checks, the picker and the guides are made from that list. `src/styles/runtime.ts` loads the style in use, and `useLayout("usage")` tells a component what it chose.
- **Phones** get the same interface over a WebSocket. `src/lib/transport.ts` hides the difference; `useApp((s) => s.remote)` is true there, for the few things only the PC can do.

## Files

### Backend, in `src-tauri/src`

| File | What it holds |
| --- | --- |
| `src-tauri/src/main.rs` | The commands the window may call, and starting everything |
| `src-tauri/src/hub.rs` | Chats, running turns, queues, connected screens, chats in the cloud |
| `src-tauri/src/hub/lanes.rs` | Lanes: the tools Claude has for them, and reporting back |
| `src-tauri/src/conversation.rs` | How an event changes a message |
| `src-tauri/src/store.rs` | The database, and `Settings` |
| `src-tauri/src/providers/mod.rs` | The `Provider` trait, the events every provider sends, and the registry |
| `src-tauri/src/providers/claude_cli.rs` | Runs `claude`, keeps its process warm, translates its output, Claude's own Remote Control |
| `src-tauri/src/providers/claude_cloud.rs` | Cloud sessions, which `claude` reads and writes with its own sign-in |
| `src-tauri/src/providers/claude_past.rs` | Finds the chats you already have with Claude Code, and reads their transcripts |
| `src-tauri/src/providers/claude_extensions.rs` | Gives chats the tool servers you added to the Claude app |
| `src-tauri/src/providers/planned.rs`, `src-tauri/src/providers/fake.rs` | Providers that have no adapter yet, and the ones for tests |
| `src-tauri/src/accounts.rs` | More than one account: which sign-in Claude Code uses for a chat |
| `src-tauri/src/keeper.rs` | The small process that keeps a chat's Claude running without the app, and how the app finds it again |
| `src-tauri/src/pace.rs`, `src-tauri/src/job.rs` | Pace: what Claude is told, and the processor and memory limits Windows enforces |
| `src-tauri/src/setup.rs` | What the setup screen decides: the brief Claude gets, and the permissions it is held to |
| `src-tauri/prompts/working.md` | What every chat is told on top of Claude's own instructions. Beside it is a file for each pace |
| `src-tauri/src/allowance.rs` | What a reply takes of the plan |
| `src-tauri/src/media.rs`, `src-tauri/src/images.rs` | Finds the pictures, video and sound in a chat and serves them; saves pasted ones |
| `src-tauri/src/clipboard.rs` | Files copied in Explorer |
| `src-tauri/src/overnight.rs`, `src-tauri/src/report.rs` | Overnight mode and the morning report |
| `src-tauri/src/styles.rs` | Style folders, their history, and the add-on pages |
| `src-tauri/src/remote.rs` | The server for phones: pairing, sign-in, what a phone may do |
| `src-tauri/installer.nsh` | Makes the installer one click |

### Interface, in `src`

| File | What it holds |
| --- | --- |
| `src/App.tsx` | The frame: sidebar, chat, side panel, dialogs, shortcuts, the phone's back button |
| `src/components/Sidebar.tsx`, `src/components/Cloud.tsx`, `src/components/Archive.tsx` | The list of chats, the cloud sessions in it, and the archived ones at its end |
| `src/components/Accounts.tsx`, `src/components/Avatar.tsx`, `src/components/Usage.tsx` | The account in use with its picture, and how much of the plan is used |
| `src/components/Chat.tsx`, `src/components/MessageView.tsx`, `src/components/Activity.tsx` | A chat, its messages, and what Claude did between them |
| `src/components/Composer.tsx`, `src/components/Pickers.tsx` | The message box, the queue, and the choices for a chat |
| `src/components/PermissionCard.tsx` | A question that needs a yes or no |
| `src/components/QuestionCard.tsx`, `src/lib/questions.ts` | Claude's own questions, with answers to choose from, and what was answered |
| `src/components/Perch.tsx`, `src/components/Conveyor.tsx`, `src/components/HelpersPanel.tsx` | Clank and what helpers are doing |
| `src/components/ChatList.tsx`, `src/lib/arrange.ts`, `src/lib/drag.ts` | The list of chats: your folders and order, and moving things by mouse or finger |
| `src/components/Lanes.tsx`, `src/lib/lanes.ts` | Lanes: below their main chat in the list, in the side panel, and the messages they send |
| `src/components/SidePanel.tsx`, `src/components/Jobs.tsx` | The side panel and its tabs |
| `src/components/SetupScreen.tsx`, `src/components/SetupParts.tsx`, `src/components/SessionSettings.tsx` | Setting up a chat, and changing that later |
| `src/components/SettingsDialog.tsx` | Settings, with a component for each tab |
| `src/components/Media.tsx`, `src/components/Files.tsx` | Pictures, video and sound under a reply, and the viewer; files Claude handed over |
| `src/components/OvernightDialog.tsx`, `src/components/MorningReport.tsx` | Overnight mode |
| `src/components/StylePicker.tsx`, `src/components/StyleStudio.tsx`, `src/components/StyleSlot.tsx` | Picking a style, making one, and the add-ons in it |
| `src/lib/store.ts` | App state and everything the interface can do |
| `src/lib/api.ts`, `src/lib/types.ts` | Every command, and every shape that comes from the backend |
| `src/lib/transport.ts` | How the interface reaches the hub, on the PC and on a phone |
| `src/lib/tools.ts` | How each tool is named, its icon, and which form Clank takes |
| `src/lib/setup.ts` | Kinds of job, loadouts, and which skills are suggested |
| `src/lib/crew.ts` | What Clank and the helpers look like right now |
| `src/lib/paste.ts`, `src/lib/pictures.ts` | Pasting anything, anywhere |
| `src/lib/files.ts` | Which files from a cloud session can be downloaded, and which pictures come by themselves |
| `src/mascot/forms.ts`, `src/mascot/engine.ts` | Clank's forms and colours, as plain numbers, and what moves them |
| `src/styles.css` | Colours for both themes, and text styles |
| `src/styles/spec.ts` | Everything a style can say |
| `src/styles/guide.md` | What Claude reads to make a style. [styles.md](styles.md) is the same text with its lists filled in |
| `src/styles/presets` | The built-in styles, in the same files as anyone's own |
| `src/styles/layout.css` | What the choices under `layout` do |
| `src/styles/sheet.ts`, `src/styles/safe.css` | What keeps a style away from permission requests, Settings and the way back |

### The rest

| File | What it holds |
| --- | --- |
| `android` | The phone app: finding the PC, pairing, alerts with "Allow once", updating itself, and the interface itself |
| `fixtures/events.json` | How events change a message, for the tests of both languages |
| `scripts/release.mjs` | Publishes a new version |
| `scripts/check-install.ps1` | Installs the published version on a clean Windows, looks whether it opens, and removes it again |
| `.github/workflows` | Runs the tests for every change, and that install for every release |
