import { type Files, FORMAT, type Manifest } from "./spec.ts";

/** A style.json with everything written out, one thing to a line, so there is always a value to change. */
export function spellOut({ name, author, description, from, tokens, layout, fonts, addons }: Manifest, files: Files): Files {
  const manifest = { format: FORMAT, name, author, description, from, tokens, layout, fonts, addons: addons.map(({ wants, width, height, ...rest }) => ({ ...rest, ...(height && { height }), ...(width && { width }), ...(wants.length && { wants }) })) };
  return { "style.css": "", ...files, "style.json": `${JSON.stringify(manifest, null, 2)}\n` };
}
