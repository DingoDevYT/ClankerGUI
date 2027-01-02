import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { addonPage, canSeal, missing, readAsk, VERSION } from "./addon.ts";
import { contrast, hardToRead, MODES, readManifest } from "./check.ts";
import { fillIn, listNames } from "./lists.ts";
import { pack, unpack } from "./pack.ts";
import { ABILITIES, CALLS, DEFAULT, type Files, FONT_USES, FONTS, LAYOUT, PARTS, SLOTS, TOKENS } from "./spec.ts";
import { spellOut } from "./spell.ts";

const here = import.meta.dirname;
const read = (path: string) => readFileSync(`${here}/${path}`, "utf8").replaceAll("\r\n", "\n");
const guide = read("guide.md");
const brief = fillIn(guide);
const example = (language: string) => new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``).exec(guide)![1];

function preset(id: string): Files {
  const paths = readdirSync(`${here}/presets/${id}`, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  return Object.fromEntries(paths.map((f) => [`${f.parentPath}/${f.name}`.replaceAll("\\", "/").split(`/presets/${id}/`)[1], readFileSync(`${f.parentPath}/${f.name}`, "utf8")]));
}

const style = (more: object, files: Files = {}) => readManifest({ "style.json": JSON.stringify({ format: 1, name: "x", ...more }), ...files });

test("every built-in style is correct, and readable in dark and light", () => {
  const ids = readdirSync(`${here}/presets`);
  assert.ok(ids.length >= 9);
  for (const id of ids) assert.deepEqual(readManifest(preset(id)).problems, [], id);
});

test("the default colours are the ones in styles.css", () => {
  const css = read("../styles.css");
  const [light, dark] = [/:root \{([^}]+)\}/, /:root\[data-theme="dark"\] \{([^}]+)\}/].map((block) => Object.fromEntries([...block.exec(css)![1].matchAll(/--([\w-]+): ([^;]+);/g)].map(([, name, value]) => [name, value])));
  for (const [name, token] of Object.entries(TOKENS)) {
    if (name.startsWith("bubble")) continue;
    assert.equal(token.light, light[name], name);
    assert.equal(token.dark, dark[name] ?? light[name], name);
  }
});

test("what is wrong is named, with what it should be, and the rest still works", () => {
  const { manifest, problems } = style({
    tokens: { dark: { background: "#000", accent: "red", bg: "#101010" }, night: {} },
    layout: { sidebar: "flatt", corner: 2, corners: 9, conveyor: "no", question: "" },
    fonts: { text: "Comic Sans", body: "inter" },
    addons: [{ file: "../evil.html", name: "x", slot: "header" }, { file: "addons/a.html", name: "A", slot: "corner", height: 9999, wants: ["everything"] }],
    theme: "dark",
  });
  for (const part of ['"night"', '"background"', "accent is", "layout.sidebar", 'Did you mean "corners"?', "from 0 to 2", "true or false", "layout.question", "Comic Sans", '"body"', "addons[0].file", "addons[1].file", "addons[1].wants", 'no "theme"'])
    assert.ok(problems.some((p) => p.includes(part)), `${part}\n${problems.join("\n")}`);
  assert.equal(manifest!.tokens.dark.bg, "#101010");
  assert.equal(manifest!.layout.sidebar, "tinted");
  assert.deepEqual(manifest!.addons, []);
});

test("a style from when styles grouped the chats is still fine", () => {
  const { manifest, problems } = style({ layout: { chats: "recent", corners: 2 } });
  assert.deepEqual([problems, manifest!.layout.corners], [[], 2]);
});

test("a style that makes no sense gives no style at all", () => {
  for (const [text, reason] of [["", "no style.json"], ["{ nope", "not valid JSON"], ["[]", "one object"], ['{"format":2,"name":"x"}', "format 2"]]) {
    const { manifest, problems } = readManifest({ "style.json": text });
    assert.equal(manifest, null);
    assert.match(problems[0], new RegExp(reason));
  }
});

test("text that is hard to read is reported for the theme it is in", () => {
  assert.ok(Math.abs(contrast("#000", "#ffffff") - 21) < 0.01);
  const { manifest, problems } = style({ tokens: { light: { faint: "#c0c0c0" } } });
  assert.ok(problems.length && problems.every((p) => p.includes("in light: faint")));
  assert.deepEqual(problems, hardToRead(manifest!.tokens));
});

test("add-ons need a file that exists, and files need to be listed", () => {
  const addon = { file: "addons/a.html", name: "A", slot: "sidebar-top", height: 100 };
  assert.match(style({ addons: [addon] }).problems[0], /no such file yet/);
  assert.deepEqual(style({ addons: [addon] }, { "addons/a.html": "x" }).problems, []);
  assert.match(style({}, { "addons/a.html": "x" }).problems[0], /not listed/);
});

test("the brief knows everything the code does", () => {
  assert.deepEqual([...guide.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort(), [...listNames].sort());
  for (const list of [TOKENS, LAYOUT, FONTS, FONT_USES, PARTS, SLOTS, ABILITIES]) for (const name of Object.keys(list)) assert.ok(brief.includes(`| \`${name}\``) || brief.includes(`| \`"${name}"\``), name);
  for (const { use, needs } of Object.values(CALLS)) assert.ok(brief.includes(`\`${use}\``) && (!needs || needs in ABILITIES), use);
  for (const rule of Object.values(LAYOUT)) if ("choices" in rule) for (const choice of Object.keys(rule.choices)) assert.ok(brief.includes(`\`"${choice}"\``), choice);
  assert.throws(() => fillIn("{{nothing}}"));
});

test("the examples in the brief are correct themselves", () => {
  assert.deepEqual(readManifest({ "style.json": example("json"), "addons/lantern.html": "x" }).problems, []);
  const line = JSON.parse(/its line in `style.json`: `(\{.+\})`/.exec(guide)![1]);
  assert.deepEqual(style({ addons: [line] }, { "addons/checklist.html": example("html") }).problems, []);
  for (const [, part] of example("css").matchAll(/data-part="([\w-]+)"/g)) assert.ok(part in PARTS, part);
});

test("the parts in the brief are the parts in the app", () => {
  const components = readdirSync(`${here}/../components`).filter((f) => f.endsWith(".tsx"));
  const source = [...components.map((f) => `../components/${f}`), "../App.tsx"].map(read).join("\n");
  const used = [...source.matchAll(/data-part=(?:"([\w-]+)"|\{[^}]*"([\w-]+)"\})/g)].map((m) => m[1] ?? m[2]);
  assert.deepEqual([...new Set(used)].sort(), Object.keys(PARTS).sort());
  const slots = [...source.matchAll(/<StyleSlot name="([\w-]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set([...slots, "panel"])].sort(), Object.keys(SLOTS).sort());
});

test("only known calls of this version are read, and none approves anything", () => {
  const ask = (more: object) => readAsk({ clanker: VERSION, id: 1, call: "theme", ...more });
  assert.deepEqual(ask({}), { id: 1, call: "theme", value: undefined });
  for (const bad of [{ clanker: 99 }, { id: "1" }, { call: "constructor" }, { call: "__proto__" }, { call: "answerPermission" }, { call: 5 }]) assert.equal(ask(bad), null);
  for (const nothing of [null, undefined, 5, "x", []]) assert.equal(readAsk(nothing), null);
  assert.ok(!Object.keys(CALLS).some((call) => /approve|permission|allow|answer/i.test(call)));
  assert.equal(missing("theme", []), null);
  assert.equal(missing("send", ["chats"]), ABILITIES.send);
  assert.equal(missing("send", ["send"]), null);
  assert.ok(addonPage("<b>hi</b>").endsWith("<b>hi</b>"));
});

test("add-ons run only where a frame can be cut off from the network", () => {
  assert.ok(canSeal("Mozilla/5.0 (Windows NT 10.0) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0"));
  assert.ok(!canSeal("Mozilla/5.0 (Linux; Android 14) Chrome/151.0.0.0 Mobile"));
  assert.ok(!canSeal("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) Version/19.0 Safari/604.1"));
});

test("a style survives being packed, copied and spelled out", () => {
  const files = preset("terminal");
  assert.deepEqual(unpack(pack(files)), files);
  for (const bad of ["nope", "{}", '{"clankstyle":1,"files":{"style.json":5}}', "null"]) assert.throws(() => unpack(bad), /not a ClankerGUI style/);
  const { manifest } = readManifest(files);
  const copy = readManifest(spellOut(manifest!, files));
  assert.deepEqual(copy, { manifest, problems: [] });
  const scratch = JSON.parse(spellOut(readManifest(preset(DEFAULT)).manifest!, {})["style.json"]);
  for (const mode of MODES) assert.equal(Object.keys(scratch.tokens[mode]).length, Object.keys(TOKENS).length);
});
