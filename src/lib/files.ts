import { isImage } from "./conversation.ts";
import type { SentFile } from "./types.ts";

/** Claude Code passes no larger file on. The same as in src-tauri/src/providers/claude_cloud.rs. */
const LARGEST = 36_700_160;
/** A picture up to this size is worth showing without being asked. */
const PICTURE = 10 << 20;
/** How many pictures of a chat are brought in by themselves, the latest ones. */
const MOST = 24;

export const canFetch = ({ id, size }: SentFile) => !!id && size <= LARGEST;

export function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  const [amount, unit] = bytes < 1 << 20 ? [bytes / 1024, "KB"] : bytes < 2 ** 30 ? [bytes / (1 << 20), "MB"] : [bytes / 2 ** 30, "GB"];
  return `${amount < 10 ? amount.toFixed(1).replace(/\.0$/, "") : Math.round(amount)} ${unit}`;
}

/** The pictures among these that are not on the PC yet and may come by themselves. */
export const picturesToFetch = (files: SentFile[], places: Record<string, string>) =>
  files.filter((file) => canFetch(file) && isImage(file.name) && file.size <= PICTURE && !places[file.id!]).slice(-MOST);
