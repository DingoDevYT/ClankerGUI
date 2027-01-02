# Recipes for changing ClankerGUI

Each recipe names every file it touches. For how things look, try a style first: it needs no code, works on phones, and survives updates. [styles.md](styles.md) is the whole guide, and in the app **Settings → Styles → Tweak this one** has Claude change one while you watch.

Changing the app itself means building your own copy: see "Build it yourself" and "Publish a new version" in [CONTRIBUTING.md](../CONTRIBUTING.md).

- [Looks](#looks): [colours](#change-the-colours), [a built-in style](#add-a-built-in-style), [a layout choice](#add-a-layout-choice-for-styles), [a font](#add-a-font), [a place for add-ons](#add-a-place-for-add-ons)
- [Clank](#clank): [a form](#add-a-form), [a colour](#add-a-colour), [what he turns into](#change-what-he-turns-into-for-a-tool)
- [Parts of the window](#parts-of-the-window): [a settings tab](#add-a-tab-to-settings), [a side panel tab](#add-a-tab-to-the-side-panel), [a shortcut](#add-a-shortcut), [a menu item](#add-something-to-a-chats-menu)
- [Behaviour](#behaviour): [a setting](#add-a-setting), [something a chat remembers](#add-something-each-chat-remembers), [a command](#add-a-command), [an event](#add-an-event), [a kind of job](#add-a-kind-of-job), [a tool for Claude](#give-claude-a-tool-of-the-apps-own), [what Claude is told](#change-what-claude-is-told)
- [Another provider](#another-provider)

## Looks

### Change the colours

For everyone who uses your copy: change `src/styles.css` (light first, then `:root[data-theme="dark"]`) and the same values in `TOKENS` in `src/styles/spec.ts`. A test compares the two and measures that text stays readable.

In components, use the token as a Tailwind colour: `bg-surface`, `text-muted`, `border-line`, `bg-accent text-accent-ink`. For a new token, add it to `TOKENS`, to both themes in `src/styles.css`, and to `@theme inline` there.

### Add a built-in style

Make a folder in `src/styles/presets` with a `style.json`, and a `style.css`, `addons` or `files` if it needs them. Then add the folder's name to `ORDER` in `src/styles/presets.ts`, which decides where it stands. `npm test` checks it. The easiest way: make it in the app, then copy its folder from `%APPDATA%\com.clankergui.desktop\styles`, without `GUIDE.md` and `problems.txt`.

### Add a layout choice for styles

1. `LAYOUT` in `src/styles/spec.ts`: a name, what it is `about`, its `choices` (or `min` and `max`, or `letters`), and `start`, which is what ClankerGUI does by itself.
2. If CSS can do it: a rule in `src/styles/layout.css` under `[data-yourname="choice"]`, all lower case. The mark is there whenever a style chooses something else than `start`.
3. If a component has to do it: `useLayout("yourName")` from `src/styles/runtime.ts` returns the choice.

The checks, the guide Claude reads and [styles.md](styles.md) follow from step 1. Run `npm run docs` to write styles.md again.

### Add a font

Put the woff2 in the project (or add its `@fontsource-variable` package), declare it in `src/styles/fonts.css`, and add it to `FONTS` in `src/styles/spec.ts`.

### Add a place for add-ons

1. `SLOTS` in `src/styles/spec.ts`, with how large an add-on may be there.
2. `<StyleSlot name="your-slot" />` where it goes. It draws nothing while no style uses it.

### Let styles reach something new

Give the element `data-part="your-name"` and add the name to `PARTS` in `src/styles/spec.ts`, with what it is.

## Clank

### Add a form

An entry in `forms` in `src/mascot/forms.ts`: a visor, up to nine plates, and a mood. Coordinates go from −50 to 50 with y pointing down, and later plates lie on top. `box(x, y, width, height, radius, colour, turn)` and `shape([four corners])` make plates. Any form changes smoothly into any other, because all of them have the same pieces. Then use it: `<Mascot form="name" />`.

To let people pick it for a chat, add it to `ICONS` in `src/components/SessionSettings.tsx`.

### Add a colour

At the **end** of `TINTS` in `src/mascot/engine.ts`: a name, the light plate and the dark plate. They are saved by position, so never reorder them. Only the first `TINT_COUNT` are given out by themselves.

### Change what he turns into for a tool

`describeTool` in `src/lib/tools.ts`: the icon, the form, and the words for "doing" and "did", by the tool's name. It is used everywhere a tool shows. What he looks like otherwise (waiting for permission, done, something went wrong) is `chatLook` in `src/lib/crew.ts`.

## Parts of the window

### Add a tab to Settings

In `src/components/SettingsDialog.tsx`: its name in `TABS` (and in `PHONE_TABS` if a phone may use it), and a line that draws your component while `tab` is that name. Put the component in a file of its own unless it is a few lines.

A chat's own settings work the same way, with `TABS` in `src/components/SessionSettings.tsx`.

### Add a tab to the side panel

1. Its id in `PanelTab` in `src/lib/store.ts`.
2. Its id and name in `TABS` in `src/components/SidePanel.tsx`, and a line that draws it.
3. To open it from elsewhere: `useApp.setState({ panel: "yours" })`.

### Add a shortcut

`SHORTCUTS` in `src/App.tsx`: the letter that goes with Ctrl, and what it does. Name it in the `label` of the button that does the same.

### Add something to a chat's menu

`ChatRow` in `src/components/Sidebar.tsx` has a `Menu` with a `MenuItem` for each action. What it does belongs in `src/lib/store.ts`, as a function that calls `api` and passes problems to `report`.

## Behaviour

### Add a setting

1. `Settings` in `src-tauri/src/store.rs`, with a value in its `Default`. Old settings get that value.
2. `Settings` in `src/lib/types.ts`, and the same value at the top of `src/lib/store.ts`.
3. Read it with `useApp((s) => s.settings.yours)`, and change it with `changeSettings({ yours })`, which saves and tells every screen.
4. Phones may only change settings that `Hub::save_settings` takes over by name. Add yours there if it is harmless.

### Add something each chat remembers

1. `ConversationMeta` in `src-tauri/src/store.rs`, with `#[serde(default)]`. Then in the same file: the `META` list, `read_meta`, `save`, `save_meta`, and the list of columns in `Store::init` that older databases gain.
2. `ConversationMeta` in `src/lib/types.ts`. The compiler then shows where chats are made: `Hub::send`, `Hub::follow_past` and `Hub::follow_cloud` in the backend, and `submitDraft` in the interface.
3. If it is chosen like the model is, add it to `ChatOptions` in `src-tauri/src/hub.rs` and `src/lib/types.ts`, and to `pickOptions` in `src/lib/store.ts`. A phone's choice is checked in `Hub::check_options`.

### Add a command

1. The work itself, as a function of `Hub`.
2. A `#[tauri::command]` in `src-tauri/src/main.rs`, and its name in `generate_handler!`.
3. If phones may use it: a line in `Remote::call` in `src-tauri/src/remote.rs`. Think about what a stolen phone could do with it.
4. A line in `src/lib/api.ts`, and one in the table in [remote.md](remote.md).

### Add an event

- **About the app**: a variant of `ServerEvent` in `src-tauri/src/hub.rs` and `src/lib/types.ts`, sent with `state.emit(…)`, and taken in by `receive` in `src/lib/store.ts`. If it is something that lasts, put it in `Snapshot` too, or whoever connects later never hears of it.
- **About a reply**: a variant of `ProviderEvent` in `src-tauri/src/providers/mod.rs` and `src/lib/types.ts`, what it does to a message in both `src-tauri/src/conversation.rs` and `src/lib/conversation.ts`, and a case in `fixtures/events.json`.

### Add a kind of job

The first question on the setup screen. Three places:

1. `Job` in `src-tauri/src/setup.rs`, and in `brief` there what Claude is told for it.
2. `ChatSetup["job"]` in `src/lib/types.ts`.
3. `JOBS` in `src/lib/setup.ts`: its name, Clank's form and colour, the permissions it starts with, and the skills and tools it switches on.

### Give Claude a tool of the app's own

For something only the app can do, such as starting a lane:

1. What it is called and takes, in `tools` in `src-tauri/src/hub/lanes.rs`, and what it does, in `use_tool` there. Claude reads the text it returns. An `Err` tells Claude what went wrong.
2. How it shows in the chat: `LANE_TOOLS` in `src/lib/tools.ts`.

Chats use these without asking, so a tool must never do more than the chat itself may. Answer at once, because Claude waits for it.

### Change what Claude is told

- **Every chat**: `src-tauri/prompts/working.md`. For yourself only, without building anything: **Settings → Power → House rules**.
- **A pace**: `src-tauri/prompts/blitz.md`, `src-tauri/prompts/balanced.md` and `src-tauri/prompts/quiet.md`, or the same settings tab.
- **A chat's setup**: `ChatSetup::brief` in `src-tauri/src/setup.rs`.
- **Making styles**: `src/styles/guide.md`.

A chat that is already running hears about a change with its next message.

## Another provider

Implement `Provider` from `src-tauri/src/providers/mod.rs` in a new file beside it, then swap it in for the matching `PlannedProvider` in `ProviderRegistry::new`. The least it needs:

- `info`: its id, its name, and the permission modes it has.
- `status` and `catalog`: whether it is ready, and which models, commands and tools there are.
- `run_turn`: send `request.prompt`, turn what comes back into `ProviderEvent`s for `events`, and return when the reply is done. Listen to `control` meanwhile: `cancel` stops it, `replies` answers a `PermissionRequest`, `notes` are messages sent in between, and `changes` is another model or mode.

If it keeps no session of its own, `TurnRequest::history` has the earlier messages. If it does, send `ProviderEvent::Session` once, and find it again in `TurnRequest::resume`. `src-tauri/src/providers/fake.rs` is the smallest complete example.

One whose chats run on its own computers says `cloud: true` and implements `cloud_chats`, `cloud_chat` and `change_cloud_chat`, as `src-tauri/src/providers/claude_cloud.rs` does.
