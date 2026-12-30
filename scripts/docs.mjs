// Writes docs/styles.md from what Claude reads in the studio, so the two never differ. Run it with `npm run docs`.
import { readFileSync, writeFileSync } from "node:fs";
import { fillIn } from "../src/styles/lists.ts";

const page = new URL("../docs/styles.md", import.meta.url);
const read = (url) => readFileSync(url, "utf8").replaceAll("\r\n", "\n");

const INTRO = `# Making a style

A style decides how all of ClankerGUI looks: colours, layout, fonts, details, and small extra tools called add-ons. It is a folder of files, it works on phones too, and it survives updates of the app.

- **In the app**: **Settings → Styles**. Choose **Tweak this one** under a style you like, or **Start from scratch**, and tell Claude what you want. You see every change as it is saved.
- **By hand**: open a style that way, then edit its files with any editor. They are in \`%APPDATA%\\com.clankergui.desktop\\styles\`, in a folder with a \`style.json\` for each style. The app shows a change within a second while the studio is open, and says what is wrong with it.
- **Sharing**: **Save to a file** in a style's menu, and **Bring one in** for one from somebody else. Styles cannot run anything on the PC, and an add-on asks before it reads or sends messages.

The rest of this page is what Claude gets to read. \`npm run docs\` writes it from \`src/styles/guide.md\` and \`src/styles/spec.ts\`, so change those and not this file.

`;

/** The page as it should be. Leaves out how Claude is told to work. */
export function stylesPage() {
  const guide = fillIn(read(new URL("../src/styles/guide.md", import.meta.url)));
  return INTRO + guide.slice(guide.indexOf("## The files"));
}

export const isCurrent = () => read(page) === stylesPage();

if (process.argv[1]?.endsWith("docs.mjs")) {
  writeFileSync(page, stylesPage());
  console.log("Wrote docs/styles.md");
}
