import { api } from "./api.ts";
import { savePictures } from "./pictures.ts";
import { activeDraft, attach, editDraft, newChat, useApp } from "./store.ts";

/** Text this long is easier to work with as a file, both for Claude and in the message box. */
const LONG = 10_000;
/** Marks the boxes a message is written in. */
const BOX = "[data-takes-files]";

/** Attaches files from the clipboard or a file picker, wherever they came from. */
export async function addFiles(files: File[]) {
  const { remote } = useApp.getState();
  const pictures = files.filter((file) => file.type.startsWith("image/"));
  const others = files.filter((file) => !pictures.includes(file));
  if (remote && others.length) throw "From a phone, only pictures can be added.";
  attach(await savePictures(pictures));
  attach(await Promise.all(others.map(async (file) => api.saveFile(file.name, await file.arrayBuffer()))));
}

async function addCopied(files: File[]) {
  // Files copied in Explorer stay where they are, so Claude works on the real ones.
  const paths = useApp.getState().remote ? [] : await api.copiedFiles();
  if (paths.length) attach(paths);
  else await addFiles(files);
}

/** Makes sure there is a message to add to, and puts the cursor in it. */
async function findBox() {
  if (!document.querySelector(BOX)) {
    newChat();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const box = document.querySelector<HTMLTextAreaElement>(BOX);
  box?.focus();
  return box;
}

/** Takes anything that is pasted, wherever in the app the cursor is. */
export function onPaste(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (!data || event.defaultPrevented || document.querySelector("dialog[open]:not(.safe-area)")) return;
  const field = (event.target as Element).closest?.("input, textarea, [contenteditable]");
  if (field && !field.matches(BOX)) return;
  const text = data.getData("text/plain");
  const fail = (error: unknown) => useApp.setState({ problem: `Could not paste that. ${error}` });
  // Office copies a picture of the text along with it, and then the text is what was meant.
  if (data.types.includes("Files") && !text.trim()) {
    event.preventDefault();
    // The clipboard can only be read while this event lasts.
    const files = [...data.files];
    findBox().then(() => addCopied(files)).catch(fail);
  } else if (text.length > LONG && !useApp.getState().remote) {
    event.preventDefault();
    findBox().then(() => addFiles([new File([text], "Pasted text.txt", { type: "text/plain" })])).catch(fail);
  } else if (text && !field) {
    event.preventDefault();
    // Goes through the box itself, so it ends up at the cursor and can be undone.
    findBox().then((box) => {
      if (box) document.execCommand("insertText", false, text);
      else editDraft({ text: activeDraft(useApp.getState()).text + text });
    });
  }
}
