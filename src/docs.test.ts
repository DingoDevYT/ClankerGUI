import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
const pages = ["README.md", "AGENTS.md", "CONTRIBUTING.md", ...readdirSync(join(root, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
const names = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]))].sort();

/** The addresses GitHub gives the headings of a page. */
const heads = (text: string) => [...text.matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\w\s-]/g, "").replaceAll(" ", "-"));

test("the page about styles is current; if not, run npm run docs", async () => {
  const { isCurrent } = (await import(new URL("../scripts/docs.mjs", import.meta.url).href)) as { isCurrent: () => boolean };
  assert.ok(isCurrent());
});

test("every file and page the docs name exists", () => {
  for (const page of pages) {
    const text = read(page);
    for (const path of names(text, /`((?:src|src-tauri|android|docs|scripts|fixtures)\/[\w./-]+)`/g)) {
      // Made by building or by hand, and never in the repo.
      if (/target\/|\.jks$|keystore\.properties$|updater\.key$/.test(path)) continue;
      assert.ok(existsSync(join(root, path)), `${page} names ${path}`);
    }
    for (const link of names(text, /\]\((?!https?:|#)([^)#]+)/g)) assert.ok(existsSync(join(root, dirname(page), link)), `${page} links to ${link}`);
    for (const link of names(text, /\]\(#([^)]+)\)/g)) assert.ok(heads(text).includes(link), `${page} links to #${link}`);
    for (const [, other, link] of text.matchAll(/\]\((?!https?:)([^)#]+)#([^)]+)\)/g)) assert.ok(heads(read(join(dirname(page), other))).includes(link), `${page} links to ${other}#${link}`);
  }
});

test("every command is in the docs, and phones may use the ones that say so", () => {
  const rows = [...read("docs/remote.md").matchAll(/^\| `(\w+)` \|.*\| ([^|]+) \|$/gm)].map(([, name, phone]) => ({ name, phone }));
  const commands = names(/generate_handler!\[([\s\S]*?)\]/.exec(read("src-tauri/src/main.rs"))![1], /(\w+),/g);
  assert.deepEqual(rows.map((r) => r.name).sort(), commands);
  const allowed = names(/async fn call\(&self, client[\s\S]*?\n    \}/.exec(read("src-tauri/src/remote.rs"))![0], /^            "(\w+)" =>/gm);
  assert.deepEqual(rows.filter((r) => !["no", "sent by the server after sign-in"].includes(r.phone)).map((r) => r.name).sort(), allowed);
});

test("the functions and lists the recipes name are there", () => {
  const files = (folder: string): string[] => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).filter((f) => /\.(ts|tsx|rs|css)$/.test(f)).map((f) => join(folder, f));
  const source = [...files("src"), ...files("src-tauri/src")].map(read).join("\n");
  const recipes = read("docs/customize.md");
  // Names in capitals, functions of the hub and others with a type, and component names.
  for (const name of names(recipes, /`([A-Z]{3,}(?:_[A-Z]+)*|\w+::\w+|[A-Z][a-z]+[A-Z]\w+)`/g)) {
    const last = name.split("::").at(-1)!;
    assert.ok(new RegExp(`\\b${last}\\b`).test(source), `docs/customize.md names ${name}`);
  }
});
