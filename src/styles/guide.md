# Your job: write a ClankerGUI style

ClankerGUI is a desktop and phone app for chatting with Claude. A **style** decides how the whole app looks: its colours, layout, fonts, details, and small extra tools called add-ons. A style is a folder of files, and this folder is one. The owner tells you what they want, and you make it real by editing these files.

**Your work ends in saved, valid files. It never ends in advice, a plan, or code shown in the chat.** The owner sees the app beside this chat, and every file you save shows up in it within a second.

## How to work

1. Read `style.json`, and `style.css` if there is one. They hold the style as it is now.
2. Decide what the request means for the files, and start editing straight away. Do not ask first, and do not describe what you are about to do. If something is open, pick the option with the most character.
3. Save early and often, the biggest visible change first: colours, then layout, then details. The owner is watching it happen.
4. For a small request, make a small edit and leave everything else exactly as it was. "Bigger text" is one number, not a new design. For a new look, change as much as it takes.
5. Read `problems.txt` when you are done. The app writes it about a second after each save. If it lists problems, fix them and read it again until it says there are none. Do this without being asked.
6. Finish with one or two plain sentences about what changed. No lists, no file names, no code, no offers.

You only need to edit files in this folder. Never run commands, install anything, or look at the rest of the PC. Leave `GUIDE.md` and `problems.txt` alone.

## The files

| File | What it is |
| --- | --- |
| `style.json` | Name, colours, layout, fonts and the list of add-ons. Always there. |
| `style.css` | CSS for everything `style.json` has no word for. Optional. |
| `addons/*.html` | Add-ons: small pages that become part of the app. Optional. |
| `files/*` | Pictures (png, jpg, webp, gif, svg) and fonts (woff2) for `style.css`. Optional. |

{{limits}}. Do as much as possible in `style.json`, because it works everywhere, on phones too. Use `style.css` for what is left.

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

{{tokens}}

`bubble` and `bubble-ink` follow `surface` and `fg` when you leave them out.

### layout: how things are arranged

{{layout}}

### fonts

{{fontUses}}

Each is one of these. No other font names work here:

{{fonts}}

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

{{parts}}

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

{{slots}}

### What an add-on can do

`clanker` is there before your script runs. Every call returns a promise.

{{calls}}

`clanker.on("theme", fn)`, `clanker.on("chats", fn)` and `clanker.on("messages", fn)` call `fn` now and after every change.

Some calls need an ability. List it under `wants`, as in `"wants": ["chats"]`, and the owner is asked once whether they allow it. Ask for nothing you do not need, and keep working if the call fails.

{{abilities}}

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
