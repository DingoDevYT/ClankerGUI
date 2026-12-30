import { File, Folder, X } from "lucide-react";
import { useEffect, useState } from "react";
import { mediaUrl } from "../lib/api";
import { mediaKind } from "../lib/conversation";
import { plainName } from "../lib/media";
import { type File as MediaFile, findMedia, Gallery } from "./Media";
import { Icon } from "./ui";

/** Those of these files that the page can show. */
async function findAll(paths: string[]): Promise<MediaFile[]> {
  const found = await Promise.all(paths.map(async (path) => ({ path, kind: mediaKind(path), id: await findMedia(path) })));
  return found.filter((file): file is MediaFile => !!file.kind && !!file.id);
}

/** Pictures from this device, which can be shown without asking the PC for them. */
const own = new Map<string, string>();
export const rememberPicture = (path: string, picture: Blob) => own.set(path, URL.createObjectURL(picture));

interface Props {
  path: string;
  /** Everything sent along with it, to look through once it is open. */
  among?: string[];
  onRemove?: () => void;
}

/** A file that goes with a message. Pictures, video and sound show as what they are. */
export function Attachment({ path, among = [path], onRemove }: Props) {
  const kind = mediaKind(path);
  const [files, setFiles] = useState<MediaFile[]>([]);
  useEffect(() => {
    let current = true;
    if (kind) findAll(among).then((found) => current && setFiles(found));
    return () => {
      current = false;
    };
  }, [among.join("|"), kind]);
  const name = plainName(path);
  const file = files.find((f) => f.path === path);
  if (file && !onRemove) return <Gallery files={[file]} all={files} small />;
  const id = file?.id;
  const picture = kind === "image" ? (id ? mediaUrl(id) : own.get(path)) : undefined;
  const remove = onRemove && (
    <button
      type="button"
      aria-label={`Remove ${name}`}
      onClick={onRemove}
      className={`touch-small grid size-5 place-items-center rounded-md ${picture ? "absolute -top-1.5 -right-1.5 border border-line bg-surface text-fg shadow-float" : "relative text-faint hover:text-fg"}`}
    >
      <Icon of={X} size={12} />
    </button>
  );
  if (picture) {
    return (
      <span className="relative" title={path}>
        <img src={picture} alt={name} className={`rounded-lg border border-line object-cover ${onRemove ? "size-14" : "max-h-56 max-w-64"}`} />
        {remove}
      </span>
    );
  }
  return (
    <span title={path} className="flex h-7 items-center gap-1.5 rounded-lg bg-hover pr-1.5 pl-2 text-[0.8125rem]">
      <Icon of={/\.[^\\/.]+$/.test(path) ? File : Folder} size={14} className="text-muted" />
      <span className="max-w-52 truncate">{name}</span>
      {remove}
    </span>
  );
}
