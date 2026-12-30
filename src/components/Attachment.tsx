import { File, Folder, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, mediaUrl } from "../lib/api";
import { fileName, mediaKind } from "../lib/conversation";
import { Gallery } from "./Media";
import { Icon } from "./ui";

const known = new Map<string, Promise<string | null>>();
function find(path: string) {
  const looking = known.get(path) ?? api.mediaFile(path).catch(() => null);
  known.set(path, looking);
  // A phone may only see a picture once it has been sent, so a refusal can turn into a yes.
  looking.then((id) => id ?? known.delete(path));
  return looking;
}

/** Pictures from this device, which can be shown without asking the PC for them. */
const own = new Map<string, string>();
export const rememberPicture = (path: string, picture: Blob) => own.set(path, URL.createObjectURL(picture));

/** A file that goes with a message. Pictures, video and sound show as what they are. */
export function Attachment({ path, onRemove }: { path: string; onRemove?: () => void }) {
  const kind = mediaKind(path);
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    if (kind) find(path).then((found) => current && setId(found));
    return () => {
      current = false;
    };
  }, [path, kind]);
  const name = fileName(path);
  if (id && kind && !onRemove) return <Gallery files={[{ path, kind, id }]} small />;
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
      <span className="max-w-52 truncate">{name.replace(/^\d{16,}-/, "")}</span>
      {remove}
    </span>
  );
}
