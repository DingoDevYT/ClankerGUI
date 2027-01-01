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
- Put a chat away without losing it: archived chats wait at the end of the list, with a search, and come back with one click.
- Pinned chats stay at the top. Your pins and extensions from the Claude app, such as Blender, come along. So does Claude in Chrome, if you have it on by default in Claude Code.
- Chats keep working while ClankerGUI updates, or when you close it. Open it again and you are back in the middle of them.
- Send now: Claude drops the step it is on, reads your queued message at once and goes on from there.
- How much of your plan is used is always in view, as a ring, a bar or a number. Under each reply it says about how much of it that reply took.
- Settings for each session: its name, icon and colour, everything you chose when you set it up, and a search through all its pictures, video and sound.
- Pictures, video and sound that Claude makes show up right in the chat. Open one to look through all of them with the arrow keys, or to find the file in its folder. Paste or drop anything in: pictures, files, folders, long text.
- What Claude leaves running in the background, and the times it plans for itself, in a list for each chat, with a button to stop each job.
- More than one Claude account, each with its own name and picture: change between them with one click, or keep a chat on one of them. Nothing that is running stops when you do. Each signs in through Claude Code itself, and they share your chats, skills and settings.
- The cloud sessions of every account, right in the sidebar: read them, write to them and follow them as they work, without changing accounts. Name, pin and archive them too.
- Model and effort are chosen for each chat.
- Many chats at once, grouped by project. Every helper Claude sends out stays in view.
- Lanes: chats that work beside a main chat, at the same time. Ask Claude to spin some up, or start one yourself. They stand below their main chat with what each is doing, and can report back to it.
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

## Change it

| Page | What it is for |
| --- | --- |
| [docs/guide.md](docs/guide.md) | Everything the app can do, and where to find it |
| [docs/styles.md](docs/styles.md) | Making a style: colours, layout, fonts and add-ons, without touching the app itself |
| [docs/customize.md](docs/customize.md) | Recipes for changing the app: a colour, a form for Clank, a setting, a tab, a command, another provider |
| [docs/architecture.md](docs/architecture.md) | How the parts work together, and what each file holds |
| [docs/remote.md](docs/remote.md) | The commands and events, and the link to the phone |
| [AGENTS.md](AGENTS.md) | The rules and checks. AI agents such as Claude Code read it by themselves, so you can open this folder in ClankerGUI and ask for the change you want |
