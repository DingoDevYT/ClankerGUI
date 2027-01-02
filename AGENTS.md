# Working on ClankerGUI

A Windows desktop app for Claude Code (Tauri 2: Rust backend, React 19 and Tailwind 4 interface), with an Android app that shows the same interface. This file is for whoever changes the code, a person or an AI agent.

## Start here

| You want to | Read |
| --- | --- |
| Change how it looks, without code | [docs/styles.md](docs/styles.md), or let Claude do it in the app: **Settings → Styles → Tweak this one** |
| Add or change something in the app | [docs/customize.md](docs/customize.md): a recipe for each kind of change, with every file it touches |
| Know how the parts work together | [docs/architecture.md](docs/architecture.md): what each file holds, and the life of a message |
| Use the commands, events or the phone link | [docs/remote.md](docs/remote.md) |
| Know what the app can do | [docs/guide.md](docs/guide.md) |
| Help someone install it, or find out why it does not start | [docs/install.md](docs/install.md) |
| Build, publish or send a change | [CONTRIBUTING.md](CONTRIBUTING.md) |

## Commands

```
npm install
npm run tauri dev                  # the app, with live reload of the interface
npm test                           # interface tests
npx tsc --noEmit                   # types
cd src-tauri && cargo test         # backend tests, about half a minute
cd src-tauri && cargo clippy --all-targets
npm run docs                       # writes docs/styles.md again after a change to what styles can do
npm run tauri build                # app and installer
```

An installed ClankerGUI and the one from `npm run tauri dev` use the same chats, and only one of them runs at a time. To try something beside the installed one, build with another `identifier`: `npx tauri build --debug --no-bundle --config '{"identifier":"com.clankergui.test"}'`. Its data is then in `%APPDATA%\com.clankergui.test`.

## Rules that keep it working

- **The backend owns the chats.** The interface draws what events tell it, and never decides by itself what a chat holds. The PC's window and every phone are equal.
- **Two places apply events to a message**: `src/lib/conversation.ts` and `src-tauri/src/conversation.rs`. They must agree. `fixtures/events.json` tests both, so a new kind of event gets a case there.
- **Types exist twice**: Rust structs with `rename_all = "camelCase"`, and `src/lib/types.ts`. Change both.
- **A phone may do less.** `Remote::call` in `src-tauri/src/remote.rs` lists all it may call. Never let one skip permissions, choose which program runs, or read files no chat shows.
- **Old data stays readable.** New columns are added in `Store::init`, new settings have a default, and new fields of `About` in `claude_cli.rs` need `#[serde(default)]`: without it, chats that ran through an update are cut off.
- **Never read or store a sign-in.** Claude Code has it; the app only says which folder to use.
- **Permission requests, Settings and the way back out of a style are safe from styles.** They are drawn in `#safe` (`inSafety`, `Shield`), which no style reaches.
- **Nothing asks Claude something without a reason.** Usage, models and cloud sessions are read with control requests, which cost nothing.

## How the code is written

- The shortest thing that fully works, with the words of the code around it. No option, layer or dependency nobody needs yet.
- A comment says why, not what, in plain English. `shortcut:` marks a known limit, and says when to do better.
- Text people see is short and friendly, says what happened and what to do, and uses no jargon: "chat", not "session object".
- Colours are the tokens from `src/styles.css` (`bg-surface`, `text-muted`), never fixed values, so every style and both themes work. Sizes are in `rem`, so the interface can be made larger.
- Anything a style should be able to reach has a `data-part`, listed in `PARTS` in `src/styles/spec.ts`. A test compares the two.
- Buttons without words have an `aria-label`, everything works with the keyboard, and it all has to fit a phone 360 pixels wide.
- Something with a branch in it gets a test beside it. Tests are named after what they promise.

## Before you say it is done

Run the four checks above, then open the app and use what you changed, in dark and light, and at phone width if it shows there. When you add or change a command, a file, a style option or a feature, change its page in `docs` too: a test checks that the paths and names there exist.
