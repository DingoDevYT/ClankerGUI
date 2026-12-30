import { File, Folder, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { fileName, isImage } from "../lib/conversation";
import { Icon } from "./ui";

const thumbnails = new Map<string, Promise<string | null>>();
function thumbnail(path: string) {
  const loading = thumbnails.get(path) ?? api.imageData(path).catch(() => null);
  thumbnails.set(path, loading);
  // A phone may only read a picture once it has been sent, so a refusal can turn into a yes.
  loading.then((data) => data ?? thumbnails.delete(path));
  return loading;
}

/** Shows a picture from this device without asking the PC for it. */
export const rememberThumbnail = (path: string, data: string) => thumbnails.set(path, Promise.resolve(data));

export function Attachment({ path, onRemove }: { path: string; onRemove?: () => void }) {
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    if (isImage(path)) thumbnail(path).then((data) => current && setImage(data));
    return () => {
      current = false;
    };
  }, [path]);
  const name = fileName(path);
  const remove = onRemove && (
    <button
      type="button"
      aria-label={`Remove ${name}`}
      onClick={onRemove}
      className={`touch-small grid size-5 place-items-center rounded-md ${image ? "absolute -top-1.5 -right-1.5 border border-line bg-surface text-fg shadow-float" : "relative text-faint hover:text-fg"}`}
    >
      <Icon of={X} size={12} />
    </button>
  );
  if (image) {
    return (
      <span className="relative" title={path}>
        <img src={image} alt={name} className={`rounded-lg border border-line object-cover ${onRemove ? "size-14" : "max-h-56 max-w-64"}`} />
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
