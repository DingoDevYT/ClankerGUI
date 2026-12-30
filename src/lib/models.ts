import type { Model } from "./types.ts";

const EFFORTS: Record<string, string> = { default: "Default", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const effortName = (id: string) => EFFORTS[id] ?? id;

/** A chat can hold a model's full name where the list has a short one, such as "opus". */
export const findModel = (models: Model[] | undefined, id: string) =>
  models?.find((m) => m.id === id) ?? models?.find((m) => m.full === id && m.id !== "default");

/** Until the list arrives, or for a model it does not have, the name is made from the id: claude-opus-5-6 is Opus 5.6. */
export function modelName(models: Model[] | undefined, id: string) {
  const listed = findModel(models, id)?.name;
  if (listed) return listed.replace(/ \(recommended\)$/, "");
  if (id === "default") return "Default";
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id) ?? [];
  return family ? `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}` : id;
}
