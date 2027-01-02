import type { Arrangement, Folder } from "./types.ts";

/** Parts of the list that are always there. Any other is a folder, by its id. */
export type Part = "pinned" | "chats" | "cloud" | (string & {});

export const UNARRANGED: Arrangement = { folders: [], order: [], places: {} };

/** As the owner put them. What has no place yet is new, and comes first, the way it came. */
export function inOrder<T extends { id: string }>(chats: T[], order: string[]): T[] {
  const place = new Map(order.map((id, i) => [id, i]));
  return chats.toSorted((a, b) => (place.get(a.id) ?? -1) - (place.get(b.id) ?? -1));
}

/** Which part of the list a chat is in. */
export function partOf({ id, pinned }: { id: string; pinned: boolean }, { folders, places }: Arrangement, cloud: boolean): Part {
  if (pinned) return "pinned";
  if (folders.some((folder) => folder.id === places[id])) return places[id];
  return cloud ? "cloud" : "chats";
}

/** Puts one thing before or after another, or first when there is no other. */
function put<T>(list: T[], item: T, beside?: T, after = false): T[] {
  const rest = list.filter((other) => other !== item);
  const at = beside === undefined ? 0 : rest.indexOf(beside) + Number(after);
  return rest.toSpliced(Math.max(0, at), 0, item);
}

/**
 * Moves a chat to a part of the list: beside another chat there, or to its top. `shown` are the chats as they
 * stand now, all of which keep their place from here on.
 */
export function placeChat(arrangement: Arrangement, shown: string[], id: string, part: Part, beside?: string, after = false): Arrangement {
  const { [id]: old, ...places } = arrangement.places;
  // A pinned chat goes back to its folder once it is not pinned any more.
  const folder = part === "pinned" ? old : arrangement.folders.some((f) => f.id === part) ? part : undefined;
  const known = new Set(shown);
  // Archived chats are not shown, and keep theirs at the end.
  const all = [...shown, ...arrangement.order.filter((other) => !known.has(other))];
  return { ...arrangement, order: put(all, id, beside, after), places: folder ? { ...places, [id]: folder } : places };
}

export function placeFolder(arrangement: Arrangement, id: string, beside: string, after: boolean): Arrangement {
  const find = (wanted: string) => arrangement.folders.find((folder) => folder.id === wanted);
  const [folder, other] = [find(id), find(beside)];
  return folder && other && folder !== other ? { ...arrangement, folders: put(arrangement.folders, folder, other, after) } : arrangement;
}

/** At the top, where it is seen. */
export const withFolder = (arrangement: Arrangement, folder: Folder): Arrangement => ({ ...arrangement, folders: [folder, ...arrangement.folders] });

/** Its chats go back to the list. */
export const withoutFolder = ({ folders, order, places }: Arrangement, id: string): Arrangement => ({
  folders: folders.filter((folder) => folder.id !== id),
  order,
  places: Object.fromEntries(Object.entries(places).filter(([, folder]) => folder !== id)),
});
