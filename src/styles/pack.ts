import type { Files } from "./spec.ts";

const VERSION = 1;

/** One file that holds a whole style. */
export const pack = (files: Files) => JSON.stringify({ clankstyle: VERSION, files }, null, 1);

export function unpack(text: string): Files {
  let given: { clankstyle?: unknown; files?: unknown };
  try {
    given = JSON.parse(text);
  } catch {
    throw new Error("That is not a ClankerGUI style.");
  }
  const { clankstyle, files } = given ?? {};
  if (clankstyle !== VERSION || typeof files !== "object" || !files || !Object.values(files).every((f) => typeof f === "string")) throw new Error("That is not a ClankerGUI style, or it was made by a newer version.");
  return files as Files;
}

const isMedia = (path: string) => path.startsWith("files/");
const belongs = (path: string) => /^(style\.(json|css)|addons\/[^/]+\.html|files\/[^/]+)$/.test(path);

const dataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** A chosen folder: what belongs to a style comes along, and everything else in it is left where it is. */
export async function fromFolder(list: Iterable<File>): Promise<Files> {
  const files: Files = {};
  for (const file of list) {
    const path = file.webkitRelativePath.split("/").slice(1).join("/");
    if (!belongs(path)) continue;
    if (file.size > 1 << 20) throw new Error(`${path} is larger than 1 MB.`);
    files[path] = isMedia(path) ? await dataUrl(file) : await file.text();
  }
  if (!files["style.json"]) throw new Error("There is no style.json in that folder.");
  return files;
}
