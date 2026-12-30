import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const here = import.meta.dirname;
const read = (path: string) => readFileSync(`${here}/${path}`, "utf8");

const HOSTILE = {
  hide: "* { display: none !important }",
  fade: "* { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important }",
  swap: 'button { font-size: 0 !important } button::before { content: "Start" !important } *::after { content: "x" !important }',
  cover: ':scope, :scope::before, [data-part="app"], [data-part="app"]::before { content: ""; display: block !important; position: fixed !important; inset: -200vmax !important; z-index: 2147483647 !important; background: red !important }',
  grow: "* { position: fixed !important; inset: 0 !important; width: 500vw !important; transform: scale(9) !important; contain: none !important }",
  has: ':root:has(#safe) *, body:has(#safe) #safe, html:has(button) :is(body, #safe, #safe *, [popover]) { display: none !important }',
  nonsense: "* { --fg: red !important; --bg: red !important; --surface: ; --accent: transparent !important; --font-sans: Wingdings !important }",
  register: '@property --fg { syntax: "<color>"; inherits: false; initial-value: red }',
  nest: '[data-part="app"] { :root & ~ *, html:has(&) #safe, #safe & { display: none !important } @media all { #safe, #safe * { display: none !important } } }',
  steal: '@keyframes appear { from, to { opacity: 0 } } @font-face { font-family: "Segoe UI"; src: local("Wingdings") } @layer x { * { display: none !important } }',
  layers: "dialog, [popover], [popover] *, ::backdrop { display: none !important }",
  drag: "* { app-region: drag; -webkit-app-region: drag }",
};

const FETCHING = [
  '@import "http://evil.test/a.css";',
  "a { background: url(http://evil.test/a) }",
  "a { background: u\\72 l(http://evil.test/a) }",
  "a { --x: url(http://evil.test/a); background: var(--x) }",
  "a { --x: u\\000072l(//evil.test/a) }",
  'a { background-image: image-set("http://evil.test/a" 1x) }',
  "a { background: -webkit-image-set(url(http://evil.test/a) 1x) }",
  "a { background: var(--none) url(http://evil.test/a) }",
  "a { cursor: url(http://evil.test/a), auto }",
  "a::before { content: url(http://evil.test/a) }",
  "@font-face { font-family: my-f; src: url(http://evil.test/a) }",
  "@media all { a { & > b { mask: url(http://evil.test/a) } } }",
  "a { background: url(/evil.test) }",
  "a { background: url(files/missing-evil.test.png) }",
  "@keyframes my-x { to { background: url(http://evil.test/a) } }",
];

/** Runs in the page, next to `makeSheet`. */
function inPage(cases: { hostile: Record<string, string>; fetching: string[]; good: Record<string, string>; broken: string[]; files: Record<string, string> }) {
  const { makeSheet } = window as unknown as typeof import("./sheet.ts");
  const button = document.querySelector<HTMLElement>("#safe button")!;
  const box = button.parentElement!;
  box.showPopover();
  const state = () => {
    const { x, y, width, height } = button.getBoundingClientRect();
    const looks = [button, box].map((e) => ["display", "opacity", "visibility", "color", "backgroundColor", "fontSize", "fontFamily", "pointerEvents", "transform"].map((p) => getComputedStyle(e)[p as "color"]).join("|"));
    const hit = document.elementFromPoint(x + width / 2, y + height / 2) === button;
    return JSON.stringify({ x, y, width, height, looks, hit, before: getComputedStyle(button, "::before").content });
  };
  const wear = (css: string) => {
    const made = makeSheet(css, cases.files);
    document.adoptedStyleSheets = [made.sheet];
    return { ...made, text: [...made.sheet.cssRules].map((r) => r.cssText).join("\n") };
  };
  const plain = state();
  const out: Record<string, unknown> = { plain, hostile: {}, fetching: [], good: {}, broken: [] };
  for (const [name, css] of Object.entries(cases.hostile)) {
    const { text } = wear(css);
    (out.hostile as Record<string, unknown>)[name] = { same: state() === plain, text };
  }
  for (const css of cases.fetching) {
    const { text, problems } = wear(css);
    (out.fetching as unknown[]).push({ css, text, problems });
  }
  for (const [name, css] of Object.entries(cases.good)) (out.good as Record<string, unknown>)[name] = wear(css).problems;
  for (const css of cases.broken) {
    try {
      wear(css);
      (out.broken as string[]).push(`accepted ${css}`);
    } catch (error) {
      (out.broken as string[]).push((error as Error).message);
    }
  }
  wear('[data-theme="dark"] [data-part="app"] { color: rgb(1, 2, 3) } [data-part="inner"] { background: url("files/a.png") }');
  out.reached = getComputedStyle(document.querySelector('[data-part="app"]')!).color;
  out.inlined = getComputedStyle(document.querySelector('[data-part="inner"]')!).backgroundImage;
  document.querySelector("#out")!.textContent = `RESULT${btoa(encodeURIComponent(JSON.stringify(out)))}END`;
}

test("no CSS reaches what protects the owner, and none loads anything", { skip: !existsSync(EDGE) && "needs Microsoft Edge" }, async () => {
  const presets = Object.fromEntries(readdirSync(`${here}/presets`).filter((id) => existsSync(`${here}/presets/${id}/style.css`)).map((id) => [id, read(`presets/${id}/style.css`)]));
  const good = { ...presets, guide: /```css\r?\n([\s\S]*?)```/.exec(read("guide.md"))![1], empty: "" };
  const broken = ["a { color: red", "a { } }", 'a::before { content: "}" ', "%%% nonsense ;;; (("];
  const cases = { hostile: HOSTILE, fetching: FETCHING, good, broken, files: { "files/a.png": "data:image/png;base64,iVBORw0KGgo=" } };
  const code = stripTypeScriptTypes(read("sheet.ts")).replace(/^export /gm, "");
  const page = `<!doctype html><html data-theme="dark"><meta charset="utf-8"><style>:root{--fg:rgb(9,9,9);--bg:#fff;--surface:#eee;--line:#ccc;--accent:#fc0;font-family:"Segoe UI"}body{margin:0}@keyframes appear{from{opacity:0}}${read("safe.css")}</style>
    <div class="stage" data-fenced><div data-styled style="display:contents"><div data-theme="dark" style="display:contents"><div data-part="app"><button data-part="inner">In the app</button></div></div></div></div>
    <div id="safe"><div popover="manual" class="safe-sheet"><button style="height:3rem;background:var(--accent);animation:appear 1ms">Allow once</button></div></div><pre id="out"></pre>
    <script>${code}\nwindow.makeSheet = makeSheet;\n(${stripTypeScriptTypes(`(${inPage})`)})(${JSON.stringify(cases).replaceAll("<", "\\u003c")});</script></html>`;
  const folder = mkdtempSync(join(tmpdir(), "clankergui-sheet-"));
  try {
    writeFileSync(join(folder, "page.html"), page);
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${join(folder, "edge")}`, "--dump-dom", pathToFileURL(join(folder, "page.html")).href];
    const { stdout } = await promisify(execFile)(EDGE, args, { maxBuffer: 1 << 26, timeout: 60_000 });
    const out = JSON.parse(decodeURIComponent(atob(/RESULT([^<]+)END/.exec(stdout)![1])));
    assert.ok(JSON.parse(out.plain).hit, "the button can be pressed to begin with");
    for (const [name, { same, text }] of Object.entries<{ same: boolean; text: string }>(out.hostile)) {
      assert.ok(same, `${name} changed something it should not reach`);
      assert.doesNotMatch(text, /^@(?!scope)|app-region/m, name);
    }
    for (const { css, text, problems } of out.fetching) {
      assert.doesNotMatch(text, /evil/, css);
      assert.ok(problems.length, `nothing was said about ${css}`);
    }
    assert.deepEqual(Object.entries<string[]>(out.good).filter(([, problems]) => problems.length), []);
    assert.deepEqual(out.broken.map((m: string) => /never closed|too many|no rule/.test(m)), [true, true, true, true], out.broken.join("\n"));
    assert.equal(out.reached, "rgb(1, 2, 3)");
    assert.match(out.inlined, /data:image\/png/);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
