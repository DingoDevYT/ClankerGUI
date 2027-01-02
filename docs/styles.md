# Making a style

A style decides how all of ClankerGUI looks: colours, layout, fonts, details, and small extra tools called add-ons. It is a folder of files, it works on phones too, and it survives updates of the app.

- **In the app**: **Settings → Styles**. Choose **Tweak this one** under a style you like, or **Start from scratch**, and tell Claude what you want. You see every change as it is saved.
- **By hand**: open a style that way, then edit its files with any editor. They are in `%APPDATA%\com.clankergui.desktop\styles`, in a folder with a `style.json` for each style. The app shows a change within a second while the studio is open, and says what is wrong with it.
- **Sharing**: **Save to a file** in a style's menu, and **Bring one in** for one from somebody else. Styles cannot run anything on the PC, and an add-on asks before it reads or sends messages.

The rest of this page is what Claude gets to read. `npm run docs` writes it from `src/styles/guide.md` and `src/styles/spec.ts`, so change those and not this file.

## The files

| File | What it is |
| --- | --- |
| `style.json` | Name, colours, layout, fonts and the list of add-ons. Always there. |
| `style.css` | CSS for everything `style.json` has no word for. Optional. |
| `addons/*.html` | Add-ons: small pages that become part of the app. Optional. |
| `files/*` | Pictures (png, jpg, webp, gif, svg) and fonts (woff2) for `style.css`. Optional. |

At most 40 files, 1 MB each and 4 MB together. Do as much as possible in `style.json`, because it works everywhere, on phones too. Use `style.css` for what is left.

## style.json

A complete, correct example:

```json
{
  "format": 1,
  "name": "Night Garden",
  "author": "Sam",
  "description": "Deep greens with a warm lantern glow",
  "from": "clanker",
  "tokens": {
    "dark": { "bg": "#101a14", "sidebar": "#15221a", "surface": "#1d2d23", "hover": "#2a3f32", "line": "#2c4034", "fg": "#eef4ea", "muted": "#b9c9bb", "faint": "#93a898", "accent": "#f2b95c", "accent-ink": "#2b1a02", "accent-text": "#f2b95c", "bubble": "#24382c", "bubble-ink": "#eef4ea" },
    "light": { "bg": "#f3f7ef", "sidebar": "#e6eee0", "surface": "#ffffff", "hover": "#d7e3d0", "line": "#cddac6", "fg": "#17241b", "muted": "#435548", "faint": "#56695b", "accent": "#f2b95c", "accent-ink": "#2b1a02", "accent-text": "#7a5200", "bubble": "#dcebd3", "bubble-ink": "#17241b" }
  },
  "layout": { "sidebar": "flat", "corners": 1.4, "textSize": 16.5, "home": "question", "question": "{greeting}, {name}. What shall we grow?" },
  "fonts": { "text": "nunito", "headings": "source-serif" },
  "addons": [{ "file": "addons/lantern.html", "name": "Lantern", "slot": "sidebar-bottom", "height": 64 }]
}
```

`format`, `name`, `author`, `description` and `from` are described by the example; give a new look a short name of its own, and never change `format` or `from`. Everything else is optional. What you leave out stays as ClankerGUI has it, shown in the tables as "normally".

### tokens: colours

Write them as `#rrggbb`. **Always set both `dark` and `light`**: the owner switches between them, so a colour changed in one needs its partner in the other. Text needs a contrast of at least 4.5 to 1 with what is behind it. `problems.txt` measures that for you.

| Token | Where it shows | Dark, normally | Light, normally |
| --- | --- | --- | --- |
| `bg` | Behind the chat | `#151618` | `#faf8f3` |
| `sidebar` | Sidebar and side panel | `#1b1d1f` | `#f1eee6` |
| `surface` | Message box, menus, code and cards | `#232528` | `#ffffff` |
| `hover` | Under the pointer, and selected things | `#303337` | `#e7e3d8` |
| `line` | Borders and dividers | `#34373b` | `#ddd8cb` |
| `fg` | Main text | `#f4f1ea` | `#201d18` |
| `muted` | Second-rank text and icons | `#bcbebf` | `#57524a` |
| `faint` | Hints, times and placeholders | `#9a9da2` | `#6f695e` |
| `accent` | Fill of the main buttons, and the text cursor | `#f6c445` | `#f6c445` |
| `accent-ink` | Text on accent | `#231a05` | `#231a05` |
| `accent-text` | Accent used as text on bg and surface | `#f6c445` | `#7d5b00` |
| `bubble` | Behind your own messages | `#232528` | `#ffffff` |
| `bubble-ink` | Text of your own messages | `#f4f1ea` | `#201d18` |
| `danger` | Errors and deleting | `#f0948a` | `#b03a2e` |
| `ok` | Things that went well | `#7dd6a0` | `#2d7148` |
| `add` | Behind lines added to a file | `#1f3529` | `#dcebdc` |
| `remove` | Behind lines removed from a file | `#3f2728` | `#f6dfdb` |
| `code-keyword` | Code: keywords and tags | `#f3a08f` | `#a83a2c` |
| `code-string` | Code: strings | `#96d9a8` | `#2d7148` |
| `code-number` | Code: numbers | `#f2c877` | `#8a5a00` |
| `code-title` | Code: names of functions and classes | `#a9c1ff` | `#3b56b0` |
| `code-type` | Code: types and attributes | `#8fd6dc` | `#1c6f78` |

`bubble` and `bubble-ink` follow `surface` and `fg` when you leave them out.

### layout: how things are arranged

| Name | What it does | Values | Normally |
| --- | --- | --- | --- |
| `sidebar` | How the list of chats looks | `"tinted"`: each project on a wash of its own colour; `"flat"`: one plain surface; `"rail"`: a narrow strip that opens under the pointer | `"tinted"` |
| `sidebarSide` | Where the sidebar is on a wide window | `"left"`; `"right"` | `"left"` |
| `sidebarWidth` | How wide the sidebar is | number from 200 to 360, in pixels | `288` |
| `newChat` | The New chat button | `"button"`: a big button in the accent colour; `"row"`: a plain row like the chats | `"button"` |
| `chats` | How chats are grouped | `"projects"`: by project folder; `"recent"`: one list, newest first | `"projects"` |
| `chatIcons` | What stands in front of a chat's name | `"clank"`: Clank, showing what it is doing; `"dot"`: a dot, only while it works or has news; `"none"`: nothing | `"clank"` |
| `usage` | How much of the plan is used, at the bottom of the sidebar, unless the owner picked a look for it themselves | `"ring"`: a ring that fills up, with the number in it; `"bar"`: a short bar with the number beside it; `"number"`: only the number; `"off"`: nothing | `"ring"` |
| `modelPicker` | Where the model is chosen | `"box"`: in the message box; `"header"`: at the top left, above the chat | `"box"` |
| `home` | The first screen | `"workshop"`: Clank's workshop with everything that is running; `"question"`: a question with the message box | `"workshop"` |
| `question` | The line above the message box in a new chat. {greeting} becomes Morning, Afternoon or Evening, and {name} the owner's name | text, up to 80 letters | `"What are we building?"` |
| `placeholder` | The hint in the empty message box of a new chat | text, up to 60 letters | `"Ask anything, or type / for commands"` |
| `bubbles` | Which messages sit in a bubble | `"you"`: only the owner's; `"both"`: the owner's and Claude's; `"none"`: neither | `"you"` |
| `box` | Shape of the message box | `"card"`: a rounded card with its buttons inside, below the text; `"pill"`: one slim row, with the other choices underneath; `"line"`: no card: a line above and the text on the page itself | `"card"` |
| `boxPlace` | Where the message box is in a new chat | `"center"`: in the middle, under the question; `"bottom"`: at the bottom | `"center"` |
| `width` | How wide the messages may get | number from 36 to 72, in rem | `44` |
| `density` | How much room everything gets | `"compact"`: tight; `"normal"`; `"roomy"`: generous | `"normal"` |
| `corners` | How round corners are: 0 is square, 1 is normal, 2 is very round | number from 0 to 2, in times normal | `1` |
| `textSize` | Size of messages and of the text you type | number from 13 to 22, in pixels | `15.5` |
| `clank` | The mascot by the message box and in a new chat | `"big"`; `"normal"`; `"small"`; `"off"`: not there | `"normal"` |
| `conveyor` | The conveyor belt that carries the work of helpers to Clank | `true` or `false` | `true` |

### fonts

| Name | Used for | Normally |
| --- | --- | --- |
| `text` | Everything not named below | `"instrument-sans"` |
| `answers` | Claude's messages | the same as text |
| `headings` | The question in a new chat, and headings in messages | the same as text |
| `code` | Code, commands and file names | `"cascadia-code"` |

Each is one of these. No other font names work here:

| Font | Character |
| --- | --- |
| `"instrument-sans"` | clear and a little warm; what ClankerGUI uses |
| `"inter"` | neutral, very legible |
| `"google-sans-flex"` | geometric and friendly |
| `"nunito"` | soft, with rounded ends |
| `"source-serif"` | a calm book serif |
| `"jetbrains-mono"` | fixed width, for a terminal feel |
| `"cascadia-code"` | fixed width; what ClankerGUI uses for code |
| `"system-sans"` | what the device itself uses |
| `"system-serif"` | a classic serif |

## style.css

Plain CSS that only reaches the app itself. Hold on to the names in the table below, written as `[data-part="name"]`, never to class names. Example:

```css
/* A soft lantern glow behind the chat, and a line under the header. */
[data-theme="dark"] [data-part="app"] {
  background: radial-gradient(60rem 30rem at 80% -10%, #24402f, var(--bg));
}

[data-part="header"] {
  border-bottom: 1px solid var(--line);
}

[data-part="chat"][data-on] {
  background: var(--hover);
  box-shadow: inset 3px 0 var(--accent);
}

[data-part="answer"] h2 {
  color: var(--accent-text);
}

@keyframes my-glow {
  50% { opacity: 0.6; }
}

[data-part="send"] {
  border-radius: 50%;
  animation: my-glow 4s ease-in-out infinite;
}
```

- Colours: use the tokens as `var(--bg)`, `var(--accent)` and so on, so dark and light both work. Begin a selector with `[data-theme="dark"]` or `[data-theme="light"]` for something that belongs to one of them.
- Also there: `var(--shadow)`, the shadow under floating things, which you may set on `[data-part="app"]`; and `var(--corners)`.
- `@media`, `@container`, `@supports`, `@keyframes` and `@font-face` work. Names of keyframes and fonts must begin with `my-`. `@import`, `@layer`, `@property` and `@scope` do not work.
- Nothing can be loaded from the web. `url("files/paper.png")` and `data:` addresses work.
- Menus, dialogs, Settings and permission requests cannot be changed with CSS. Menus follow your tokens; the others always look the same, so the owner can trust them.
- Never hide anything the owner needs: the message box, Send, the list of chats, New chat, Settings. On phones (`@media (width < 48rem)`) the sidebar slides in from the side; check that your sizes fit a screen 360 pixels wide.

| Part | What it is |
| --- | --- |
| `app` | The whole window |
| `header` | The bar above the chat |
| `main-chat` | The way from a lane to its main chat, before the title |
| `title` | The chat's title in it |
| `sidebar` | The sidebar |
| `sidebar-top` | Its first row |
| `home-button` | The app's name in that row |
| `new-chat` | The New chat button |
| `chats` | The list of chats |
| `project` | One project's chats |
| `project-name` | Its name |
| `chat` | One chat in the list; [data-on] is the open one, [data-running] one at work |
| `chat-title` | That chat's name |
| `lanes` | The lanes of a chat, below it in the list |
| `sidebar-bottom` | The sidebar's last row |
| `account` | The account in use, or whether Claude is there, in that row |
| `account-picture` | An account's picture or first letter, wherever it shows |
| `usage` | How much of the plan is used, in that row |
| `home` | The first screen |
| `workshop` | Clank's workshop on it |
| `greeting` | The greeting in the workshop |
| `counts` | How many chats are working, and how much of the plan is used |
| `needs-you` | The card of a chat that waits for an answer |
| `start` | The Start something new bar |
| `fresh` | The screen of a new chat |
| `question` | The question on it |
| `messages` | The part that scrolls, with all messages |
| `column` | The column the messages and the message box are in |
| `yours` | One of the owner's messages, with its attachments |
| `bubble` | The text of it |
| `edit` | The pencil beside it |
| `editing` | What sending a changed message does, above the message box |
| `from-chat` | A message from another chat: what a lane was told, or how it ended |
| `reply` | One of Claude's messages |
| `answer` | Text in it, with p, ul, table, code and so on inside |
| `answers` | What the owner answered to Claude's questions, in the reply |
| `code` | A block of code |
| `files` | Files Claude handed over, with a button to download each |
| `media` | The pictures, video and sound under it |
| `steps` | What Claude did between texts |
| `step` | One of those: a file read, a command run |
| `summary` | Time and tokens under a finished reply |
| `perch` | The row above the message box where Clank stands |
| `clank` | Clank, wherever he is drawn |
| `conveyor` | The conveyor belt with the helpers |
| `status` | What the chat is doing right now |
| `lanes-button` | How many lanes the chat has, in that row |
| `jobs` | The button at the end of that row, when something runs in the background or is scheduled |
| `archived` | Stands in place of the message box when the chat is archived |
| `composer` | The message box with everything around it |
| `message-box` | The box itself |
| `message-input` | The text field |
| `message-tools` | The buttons inside the box |
| `message-options` | The choices under the box when box is pill |
| `send` | The Send button |
| `stop` | The Stop button |
| `panel` | The side panel |
| `panel-tabs` | Its tabs; [aria-pressed=true] is the open one |
| `addon` | The frame of an add-on |

## Add-ons

An add-on is one HTML file that shows inside the app in a frame of its own: a timer, a to-do list, a row of buttons that write a message. List it in `style.json` under `addons` with `file`, `name` and `slot`, and, if you want, `height`, `width` and `wants`.

A complete, correct example, `addons/checklist.html`:

```html
<style>
  form { display: flex; gap: 6px; }
  input[type="text"] { flex: 1; min-width: 0; padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
  ul { list-style: none; margin: 8px 0 0; padding: 0; max-height: 110px; overflow-y: auto; }
  label { display: flex; gap: 8px; padding: 3px 0; }
  :checked + span { color: var(--faint); text-decoration: line-through; }
</style>
<form><input type="text" aria-label="New task" placeholder="Add a task"><button>Add</button></form>
<ul></ul>
<script>
  const list = document.querySelector("ul");
  let tasks = [];

  function draw() {
    list.replaceChildren(...tasks.map((task) => {
      const row = document.createElement("li");
      row.innerHTML = '<label><input type="checkbox"><span></span></label>';
      row.querySelector("span").textContent = task.text;
      const box = row.querySelector("input");
      box.checked = task.done;
      box.onchange = () => { task.done = box.checked; clanker.save(tasks); };
      return row;
    }));
  }

  document.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    const input = document.querySelector("input");
    if (!input.value.trim()) return;
    tasks.push({ text: input.value.trim(), done: false });
    input.value = "";
    clanker.save(tasks);
    draw();
  };

  clanker.load().then((saved) => { tasks = saved ?? []; draw(); });
</script>
```

and its line in `style.json`: `{ "file": "addons/checklist.html", "name": "Checklist", "slot": "sidebar-top", "height": 160 }`

- The frame has a clear background and already has the app's font and colours: use `var(--fg)`, `var(--accent)` and the other tokens, and give it no background of its own unless you want a card. `var(--font-code)` is there too.
- Everything is in the one file: no web addresses, no libraries, no `import`, no `localStorage`, no `alert`. Buttons need words or an `aria-label`.
- Set `height` to what the content really needs. The frame grows by itself if it turns out too small, up to the slot's most; what is taller still is cut off. A sidebar is only about 260 pixels wide.

### Slots

| Slot | Where | Room |
| --- | --- | --- |
| `sidebar-top` | In the sidebar, between New chat and the list of chats | up to 320 high, as wide as its place |
| `sidebar-bottom` | In the sidebar, under the list of chats | up to 320 high, as wide as its place |
| `header` | In the bar above the chat, on the right | up to 36 high and 320 wide |
| `above-message-box` | Between the messages and the message box | up to 160 high, as wide as its place |
| `message-buttons` | Among the buttons in the message box | up to 32 high and 200 wide |
| `home` | On the first screen | up to 480 high, as wide as its place |
| `panel` | A tab of its own in the side panel, as big as the panel | all of it |
| `corner` | Floating at the bottom right, over the chat | up to 320 high and 320 wide |

### What an add-on can do

`clanker` is there before your script runs. Every call returns a promise.

| Call | What it does | Needs |
| --- | --- | --- |
| `clanker.theme()` | { dark, tokens }: whether it is dark now, and every colour by name | nothing |
| `clanker.write("text")` | adds text to the message box, for the owner to look over and send | nothing |
| `clanker.suggest("Take a break?", { send: "Summarise where we are" })` | asks the owner with a small card; true if they agreed. What happens then is { send: text }, { open: chatId } or { newChat: true } | nothing |
| `clanker.resize(120)` | changes the frame's height, up to the slot's most | nothing |
| `clanker.save(value)` | remembers up to 8 KB of JSON on this device; localStorage does not work here | nothing |
| `clanker.load()` | what was saved, or null | nothing |
| `clanker.chats()` | { open, chats: [{ id, title, project, running, needsYou, unread }], usage: [{ window, percent }] } | `chats` |
| `clanker.messages()` | the last 20 as [{ from: "you" or "claude", text }] | `messages` |
| `clanker.send("text")` | sends a message in the open chat | `send` |
| `clanker.change({ theme: "dark" })` | sets theme ("dark", "light" or "system"), model or pace ("blitz", "balanced" or "quiet") | `settings` |

`clanker.on("theme", fn)`, `clanker.on("chats", fn)` and `clanker.on("messages", fn)` call `fn` now and after every change.

Some calls need an ability. List it under `wants`, as in `"wants": ["chats"]`, and the owner is asked once whether they allow it. Ask for nothing you do not need, and keep working if the call fails.

| Ability | What the owner is asked |
| --- | --- |
| `chats` | See the names of your chats, which are working, and how much of your plan is used |
| `messages` | Read the messages in the chat you have open |
| `send` | Send messages for you in the chat you have open |
| `settings` | Change your theme, model and pace |

No add-on can go online or answer a permission request.

## What makes a style good

- **One idea, carried through.** A harbour at dusk is not "blue": it is slate water, a violet sky, a single warm lamp as the accent, calm and roomy. Decide on the mood, then let colours, corners, font and wording all follow it.
- **Surfaces in small steps.** `bg`, `sidebar`, `surface` and `hover` are close relatives, a few steps lighter or darker. Tint them all slightly towards the mood; plain grey or pure black looks unfinished.
- **One accent.** It is for the main button and little else. Everything loud means nothing is.
- **Light is its own design**, not the dark one turned inside out: paler, still tinted, with a darker `accent-text`.
- **Details over decoration.** A gradient, a fine line or a texture used once beats effects everywhere. Movement is slow and rare.
- Reading comes first. No patterns behind text, no text smaller than it was.

## problems.txt

It says `No problems.` or gives one line for each thing to fix, with the file, the line, and what is expected. If it still shows an older time than your last save, wait a moment and read it again.
