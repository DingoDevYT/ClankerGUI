# ClankerGUI

A Windows desktop app for Claude Code, with an Android app that controls it from anywhere.

![A chat in ClankerGUI, with helpers on the conveyor above the typing bar](docs/desktop.png)

## Download

**[Download for Windows](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI-Setup.exe)** and open it. It installs, puts ClankerGUI on your desktop and Start menu, and starts it. It looks for new versions by itself and shows **Update now** when there is one. Your chats stay.

- If you downloaded this whole folder instead, double-click **Install or open ClankerGUI** in it. It installs ClankerGUI the first time and opens it after that.
- It is not signed, so Windows may say it protected your PC. Choose **More info**, then **Run anyway**.
- You need Windows 10 or 11 and [Claude Code](https://code.claude.com/docs/en/setup), signed in with your own account. If it is missing, the app shows how to get it.

**[Download for Android](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI.apk)** (Android 10 or newer) if you want your chats on your phone too:

1. To use it away from home, install [Tailscale](https://tailscale.com/download) on the PC and the phone, signed in to the same account. At home, your own Wi-Fi works without it. You can also do this later: a paired phone picks it up by itself the next time it is at home.
2. In ClankerGUI on the PC, open **Settings → Phone**, switch on **ClankerGUI app on your phone** and choose **Pair a phone**. If Windows Firewall asks, allow it on private networks.
3. Scan the code inside the phone app. From then on it finds your PC by itself, also when addresses change.

This is an early version. The phone app has not been tried on many phones yet.

## What it does

- Your existing chats from the Claude app and the terminal are already there, read straight from your PC. When you carry one on, it becomes a copy and the original stays as it was.
- Pinned chats stay at the top. Your pins and extensions from the Claude app, such as Blender, come along. So does Claude in Chrome, if you have it on by default in Claude Code.
- Chats keep working while ClankerGUI updates, or when you close it. Open it again and you are back in the middle of them.
- Send now: Claude drops the step it is on, reads your queued message at once and goes on from there.
- How much of your plan is used is always in view, as a ring, a bar or a number. Under each reply it says about how much of it that reply took.
- Settings for each session: its name, icon and colour, everything you chose when you set it up, and a search through all its pictures, video and sound.
- Pictures, video and sound that Claude makes show up right in the chat. Open one to look through all of them with the arrow keys, or to find the file in its folder. Paste or drop anything in: pictures, files, folders, long text.
- What Claude leaves running in the background, and the times it plans for itself, in a list for each chat, with a button to stop each job.
- More than one Claude account: change between them with one click, or keep a chat on one of them. Each signs in through Claude Code itself, and they share your chats, skills and settings.
- Model and effort are chosen for each chat.
- Many chats at once, grouped by project. Every helper Claude sends out stays in view.
- Permission requests you can answer on the PC or the phone, and a permission level for each chat.
- A setup screen for new chats, which you can skip: the kind of job, skills and tools, and how hard to work. Save your choices as loadouts.
- Processor and memory limits for what Claude runs, enforced by Windows.
- Overnight mode, which stops at a time or a usage limit and writes a morning report.
- Ctrl and +, − or 0 makes everything larger, smaller or normal again.
- Styles: nine built in, or describe your own and watch the app change.

![Picking a style, and making your own](docs/styles.png)

ClankerGUI is not made by or connected with Anthropic. It runs the `claude` command on your PC with the login that command already has.

## Build it yourself

You need [Node.js](https://nodejs.org) and what [Tauri needs on Windows](https://tauri.app/start/prerequisites/).

```
npm install
npm run tauri dev      # run with live reload
npm run tauri build    # app and installer in src-tauri/target/release
npm test               # interface tests
cd src-tauri && cargo test
```

The Android app is in `android`. It needs JDK 17 in `JAVA_HOME`, the Android SDK, and a signing key of your own: `android/release.jks` with the alias `clankergui`, and its password in `android/keystore.properties` as `password=…`. Then run `gradlew.bat assembleRelease`. Keep both files safe and private, because without them no update can install over the version on your phone.

## Publish a new version

Commit your changes, then:

```
npm run release 0.2.0 "What is new"
```

It tests, builds and signs that version and puts it in the repo's releases, where every copy of the app finds it. `src-tauri/updater.key` signs updates. Keep it safe and private: whoever has it can update everyone's app, and without it nobody's app accepts another update.

In a fork, make your own key with `npx tauri signer generate -w src-tauri/updater.key`, put its public half in `src-tauri/tauri.conf.json`, and change the repo's name there and in `scripts/release.mjs`.

## How it fits together

`src-tauri/src/hub.rs` owns every chat: it runs turns, queues messages, saves, and tells every screen what happened. The desktop window and paired phones are equal clients of it. [docs/remote.md](docs/remote.md) lists the commands, the events and the rules phones are held to.

| Path | What it holds |
| --- | --- |
| `src-tauri/src/hub.rs` | Chats, running turns, queues, connected screens |
| `src-tauri/src/providers/mod.rs` | The `Provider` trait, the events every provider sends, and the registry |
| `src-tauri/src/providers/claude_cli.rs` | Runs `claude`, keeps its process warm, translates its output, Claude's own Remote Control |
| `src-tauri/src/providers/claude_past.rs` | Finds the chats you already have with Claude Code, and reads their transcripts |
| `src-tauri/src/providers/claude_extensions.rs` | Gives chats the tool servers you added to the Claude app |
| `src-tauri/src/remote.rs` | The server for phones: pairing, sign-in, what a phone may do |
| `src-tauri/src/accounts.rs` | More than one account: which sign-in Claude Code uses for a chat |
| `src-tauri/src/allowance.rs` | What a reply takes of the plan |
| `src-tauri/src/keeper.rs` | The small process that keeps a chat's Claude running without the app, and how the app finds it again |
| `src-tauri/src/pace.rs`, `job.rs` | Pace: what Claude is told, and the processor and memory limits Windows enforces |
| `src-tauri/prompts/` | The words Claude gets on top of its own instructions, for every chat and for each pace |
| `src-tauri/src/media.rs` | Finds the pictures, video and sound in a chat, and serves them to the page |
| `src/lib/paste.ts`, `src-tauri/src/clipboard.rs` | Pasting anything, anywhere |
| `src-tauri/src/setup.rs` | What the setup screen decides: the brief Claude gets, and the permissions it is held to |
| `src-tauri/src/overnight.rs`, `report.rs` | Overnight mode and the morning report |
| `src-tauri/src/styles.rs`, `src/styles/` | Styles: the ready-made ones, the file format, and the brief for making your own |
| `src-tauri/src/store.rs` | Chats and settings in SQLite, in `%APPDATA%\com.clankergui.desktop` |
| `src/lib/store.ts` | App state and everything the interface can do |
| `src/lib/transport.ts` | How the interface reaches the hub, on the PC and on a phone |
| `src/lib/tools.ts` | How each tool is named, its icon, and which form Clank takes |
| `src/mascot/forms.ts` | Clank's forms, as plain coordinates |
| `src/styles.css` | Colours for both themes, and text styles |
| `src/styles/spec.ts` | Everything a style can say. The checks, the picker and the brief for Claude (`guide.md`) are made from it |
| `src/styles/presets` | The built-in styles, in the same files as anyone's own |
| `src/styles/sheet.ts`, `safe.css` | What keeps a style away from permission requests, Settings and the way back |
| `src-tauri/installer.nsh` | Makes the installer one click |
| `scripts/release.mjs` | Publishes a new version |
| `src-tauri/src/styles.rs` | Style folders, their history, and the add-on pages |
| `android/` | The phone app: pairing, alerts with "Allow once", and the interface itself |

## Adding a provider

Implement `Provider` in a new file under `src-tauri/src/providers`, then swap it in for the matching `PlannedProvider` in `ProviderRegistry::new`. Providers without sessions of their own can use `TurnRequest::history`.

## Adding a form for Clank

Add an entry to `forms` with a visor and up to nine plates. Anything can then use it with `<Mascot form="name" />`.
