import { FolderOpen, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { mediaUrl } from "../lib/api";
import { fileName } from "../lib/conversation";
import { showFolder } from "../lib/platform";
import { useApp } from "../lib/store";
import type { Media } from "../lib/types";
import { inSafety } from "./StyleSlot";
import { IconButton } from "./ui";

type File = Pick<Media, "path" | "kind" | "id">;

/** One picture as large as the window allows. */
function Viewer({ file, onClose }: { file: File; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const remote = useApp((s) => s.remote);
  useEffect(() => dialog.current!.showModal(), []);
  return inSafety(
    <dialog
      ref={dialog}
      aria-label={fileName(file.path)}
      onClose={onClose}
      onClick={() => dialog.current!.close()}
      className="m-auto max-h-none max-w-none bg-transparent text-fg outline-none backdrop:bg-black/80"
    >
      <img src={mediaUrl(file.id)} alt={fileName(file.path)} className="max-h-[calc(100dvh-7rem)] max-w-[calc(100vw-3rem)] rounded-2xl object-contain" />
      <div onClick={(e) => e.stopPropagation()} className="mt-3 flex items-center gap-1 rounded-2xl bg-surface py-1.5 pr-1.5 pl-4">
        <span title={file.path} className="min-w-0 flex-1 truncate">{fileName(file.path)}</span>
        {!remote && <IconButton icon={FolderOpen} label="Show in folder" onClick={() => showFolder(file.path)} />}
        <IconButton icon={X} label="Close" onClick={() => dialog.current!.close()} />
      </div>
    </dialog>,
  );
}

function Player({ file, small }: { file: File; small?: boolean }) {
  const name = fileName(file.path);
  const props = { src: mediaUrl(file.id), controls: true, preload: "metadata", title: name } as const;
  if (file.kind === "video") return <video {...props} aria-label={name} className={`rounded-2xl bg-black ${small ? "max-h-56 max-w-72" : "max-h-[26rem] max-w-full"}`} />;
  return (
    <div className="flex w-80 max-w-full flex-col gap-1.5 rounded-2xl bg-surface p-3">
      <span className="truncate text-[0.8125rem] text-muted">{name}</span>
      <audio {...props} aria-label={name} className="h-9 w-full" />
    </div>
  );
}

/** Pictures, video and sound right in the chat: one of them large, several side by side. */
export function Gallery({ files, small }: { files: File[]; small?: boolean }) {
  const [open, setOpen] = useState<File | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  const shown = files.filter((file) => !broken.includes(file.id));
  if (!shown.length) return null;
  const alone = shown.length === 1 && !small;
  return (
    <div data-part="media" className="flex flex-wrap items-start gap-2">
      {shown.map((file) =>
        file.kind === "image" ? (
          <button key={file.path} type="button" title={fileName(file.path)} onClick={() => setOpen(file)} className="overflow-hidden rounded-2xl bg-surface outline-offset-2 transition-[filter] hover:brightness-110">
            <img
              src={mediaUrl(file.id)}
              alt={fileName(file.path)}
              loading="lazy"
              decoding="async"
              onError={() => setBroken((old) => [...old, file.id])}
              className={alone ? "max-h-[26rem] max-w-full object-contain" : "h-40 max-w-72 object-cover"}
            />
          </button>
        ) : (
          <Player key={file.path} file={file} small={small || shown.length > 1} />
        ),
      )}
      {open && <Viewer file={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
