/**
 * Turns a style's CSS into a sheet that cannot reach further than the look of the app.
 *
 * The browser's own parser reads it, so there is no second opinion to trick. Every rule is
 * then put inside one @scope rule through the CSS object model, where no text can close the
 * scope early. The scope covers [data-styled] and stops at dialogs, menus and [data-safe],
 * so nothing that asks for permission, and no way out, is ever matched.
 */

export const SCOPE = "@scope ([data-styled]) to (dialog, [popover], [data-safe])";

/** Rules that stay inside the scope. All others apply to the whole page, or load things. */
const INSIDE = new Set(["CSSStyleRule", "CSSNestedDeclarations", "CSSMediaRule", "CSSSupportsRule", "CSSContainerRule", "CSSStartingStyleRule"]);
/** These have page-wide names, so they must not be able to take one of the app's. */
const NAMED = new Set(["CSSKeyframesRule", "CSSFontFaceRule"]);
/** Ways to name an address other than url(). */
const FETCHING = /(?:^|[^\w-])((?:-webkit-)?(?:image-set|cross-fade)|image|src|element|paint)\(/i;

const decode = (text: string) =>
  text.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gis, (_, hex, char) => (hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16) || 0xfffd, 0x10ffff)) : char));
const short = (text: string) => (text.length > 70 ? `${text.slice(0, 70)}…` : text);

/** Comments and strings blanked out, with everything else still in its place. */
const bare = (css: string) => css.replace(/\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?/g, (found) => found.replace(/[^\n]/g, " "));

/** What the browser would drop without a word: brackets that do not match, and unknown declarations. */
function slips(css: string) {
  const problems: string[] = [];
  const text = bare(css);
  const line = (at: number) => text.slice(0, at).split("\n").length;
  const open: number[] = [];
  for (const { 0: bracket, index } of text.matchAll(/[{}]/g)) {
    if (bracket === "{") open.push(index);
    else if (open.pop() === undefined) return [`style.css, line ${line(index)}: there is a } too many.`];
  }
  if (open.length) return [`style.css, line ${line(open.at(-1)!)}: this { is never closed.`];
  // A selector such as a:hover looks the same up to its {, which is why that may not follow.
  for (const { 1: before, 2: name, 3: colon, 4: value, index } of text.matchAll(/([;{}]\s*)([a-z-]+)(\s*:\s*)([^;{}]+)(?=[;}])/gi)) {
    const start = index + before.length;
    const real = css.substr(start + name.length + colon.length, value.length).replace(/\/\*[\s\S]*?\*\//g, "").replace(/!\s*important\s*$/i, "").trim();
    // Only inside @font-face, where there is nothing to ask the browser with.
    const descriptor = /^(src|font-display|unicode-range)$/i.test(name);
    if (name.startsWith("--") || descriptor || /var\(|env\(|attr\(/i.test(real) || CSS.supports(name, real)) continue;
    problems.push(`style.css, line ${line(start)}: the browser does not know “${short(`${name}: ${real}`)}”.`);
  }
  return problems;
}

/** Swaps addresses of the style's own files for their contents, and says what else is in there. */
function inline(value: string, files: Record<string, string>) {
  return value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi, (all, a, b, c) => {
    const path = decode(a ?? b ?? c).trim().replace(/^\.\//, "");
    return Object.hasOwn(files, path) && path.startsWith("files/") ? `url("${files[path]}")` : all;
  });
}

function fetches(cssText: string) {
  const text = decode(cssText);
  if (FETCHING.test(text)) return true;
  return [...text.matchAll(/url\(\s*["']?\s*([^)]{0,30})/gi)].some(([, address]) => !/^(data:(image|font)\/|#)/i.test(address));
}

export interface Sheet {
  sheet: CSSStyleSheet;
  problems: string[];
}

/** Throws, with the reason, if there is no making sense of the CSS at all. */
export function makeSheet(css: string, files: Record<string, string> = {}): Sheet {
  const problems = slips(css);
  if (problems[0]?.match(/too many|never closed/)) throw new Error(problems[0]);
  for (const [, word] of bare(css).matchAll(/@(import|property|layer|namespace|page|counter-style|position-try|view-transition|scope|function)\b/gi)) problems.push(`style.css: @${word} cannot be used in a style, so it was left out.`);
  const source = new CSSStyleSheet();
  source.replaceSync(css.replace(/^\uFEFF/, ""));

  /** False if the rule has to go. */
  const clean = (rule: CSSRule): boolean => {
    const kind = rule.constructor.name;
    if (!INSIDE.has(kind) && !NAMED.has(kind) && kind !== "CSSKeyframeRule") return false;
    const { style, cssRules } = rule as CSSStyleRule;
    if (style) {
      for (const name of [...style]) {
        const value = style.getPropertyValue(name);
        const fixed = inline(value, files);
        if (fixed !== value) style.setProperty(name, fixed, style.getPropertyPriority(name));
        // It would make the window drag wherever the app is, even where something safe lies on top.
        if (/app-region$/i.test(name)) style.removeProperty(name);
      }
      if (fetches(style.cssText)) {
        problems.push(`style.css: “${short(style.cssText)}” loads something. A style can only use its own files, like url("files/paper.png"), and data: addresses, so that rule was left out.`);
        return false;
      }
    }
    if (cssRules) {
      const parent = rule as CSSGroupingRule | CSSKeyframesRule;
      for (let i = cssRules.length - 1; i >= 0; i--) {
        if (clean(cssRules[i])) continue;
        if ("deleteRule" in parent && kind !== "CSSKeyframesRule") (parent as CSSGroupingRule).deleteRule(i);
        else return false;
      }
    }
    return true;
  };

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`${SCOPE} {}`);
  const scope = sheet.cssRules[0] as CSSGroupingRule;
  for (const rule of [...source.cssRules]) {
    const kind = rule.constructor.name;
    if (!clean(rule)) {
      if (!INSIDE.has(kind) && !NAMED.has(kind) && !/@(import|property|layer|namespace|page|counter-style|position-try|view-transition|scope|function)/i.test(rule.cssText)) problems.push(`style.css: “${short(rule.cssText)}” cannot be used in a style, so it was left out.`);
      continue;
    }
    // What a rule holds as text is what counts: this is the last look before it is used.
    if (fetches(rule.cssText)) {
      problems.push(`style.css: “${short(rule.cssText)}” loads something, so it was left out.`);
    } else if (NAMED.has(kind)) {
      const name = kind === "CSSKeyframesRule" ? (rule as CSSKeyframesRule).name : (rule as CSSFontFaceRule).style.getPropertyValue("font-family").replace(/["']/g, "");
      if (/^my-/.test(name)) sheet.insertRule(rule.cssText, sheet.cssRules.length);
      else problems.push(`style.css: names of @keyframes and @font-face must begin with my-, such as my-${name.replace(/\W+/g, "-") || "glow"}, so “${name}” was left out.`);
    } else {
      scope.insertRule(rule.cssText, scope.cssRules.length);
    }
  }
  if (css.trim() && !bare(css).trim().startsWith("@") && !source.cssRules.length && bare(css).trim()) throw new Error("style.css holds no rule the browser understands.");
  return { sheet, problems };
}
