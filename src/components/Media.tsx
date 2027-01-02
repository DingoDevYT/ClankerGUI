import { ChevronLeft, ChevronRight, Download, FolderOpen, Maximize2, MessageSquare, X } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import { api, mediaUrl, saveMedia } from "../lib/api";
import { plainName } from "../lib/media";
import { showFolder } from "../lib/platform";
import { useApp } from "../lib/store";
import type { Media } from "../lib/types";
import { inSafety } from "./StyleSlot";
import { Icon, IconButton } from "./ui";

export type File = Pick<Media, "path" | "kind" | "id">;

const known = new Map<string, Promise<string | null>>();

/** Where the page loads a file from that goes with a message. */
export function findMedia(path: string) {
  const looking = known.get(path) ?? api.mediaFile(path).catch(() => null);
  known.set(path, looking);
  // A phone may only see a picture once it has been sent, so a refusal can turn into a yes.
  looking.then((id) => id ?? known.delete(path));
  return looking;
}

/** As wide as its shape allows in that much height, so tall clips are not lost between black bars. */
function Video({ file, height, autoPlay }: { file: File; height: string; autoPlay?: boolean }) {
  const [ratio, setRatio] = useState(16 / 9);
  const name = plainName(file.path);
  return (
    <video
      src={mediaUrl(file.id)}
      controls
      autoPlay={autoPlay}
      preload="metadata"
      title={name}
      aria-label={name}
      data-file={file.path}
      onLoadedMetadata={({ currentTarget: { videoWidth, videoHeight } }) => videoWidth && videoHeight && setRatio(videoWidth / videoHeight)}
      style={{ width: `calc(${height} * ${ratio})`, aspectRatio: ratio }}
      className="max-w-full rounded-2xl bg-black"
    />
  );
}

const SAVE = "Save on this device";

function Sound({ file }: { file: File }) {
  const remote = useApp((s) => s.remote);
  const name = plainName(file.path);
  return (
    <div className="flex w-80 max-w-full flex-col gap-1.5 rounded-2xl bg-surface p-3">
      <span className="flex items-center gap-1">
        <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-muted">{name}</span>
        {remote && <IconButton icon={Download} label={SAVE} onClick={() => saveMedia(file.id)} />}
      </span>
      <audio src={mediaUrl(file.id)} controls preload="metadata" title={name} aria-label={name} data-file={file.path} className="h-9 w-full" />
    </div>
  );
}

const ARROW = "absolute top-1/2 grid size-12 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white transition-colors hover:bg-black/75";

interface ViewerProps<T extends File> {
  /** All that can be looked through, and which one comes first. */
  files: T[];
  start: number;
  onClose: () => void;
  /** Goes to where a file is in the chat. */
  onShow?: (file: T) => void;
}

/** Pictures and clips as large as the window allows, one at a time. */
export function Viewer<T extends File>({ files, start, onClose, onShow }: ViewerProps<T>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const remote = useApp((s) => s.remote);
  const [at, setAt] = useState(start);
  const file = files[at];
  const name = plainName(file.path);
  useEffect(() => {
    dialog.current!.showModal();
    // Not on a button, so that the arrow keys have nothing else to do.
    dialog.current!.focus();
  }, []);
  const move = (step: number) => setAt((old) => (old + step + files.length) % files.length);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    // In a clip that was clicked, the arrows wind it.
    if (!step || files.length < 2 || (event.target as Element).matches("video, audio")) return;
    event.preventDefault();
    move(step);
  };
  const onClick = (event: MouseEvent) => !(event.target as Element).closest("img, video, audio, button, [data-bar]") && dialog.current!.close();
  return inSafety(
    <dialog
      ref={dialog}
      tabIndex={-1}
      aria-label={name}
      onClose={onClose}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-transparent p-4 text-fg outline-none backdrop:bg-black/85"
    >
      <div className="flex h-full flex-col items-center gap-3">
        <div className="flex min-h-0 w-full flex-1 items-center justify-center sm:px-16">
          {file.kind === "image" && <img key={file.id} src={mediaUrl(file.id)} alt={name} className="max-h-full max-w-full rounded-xl object-contain" />}
          {file.kind === "video" && <Video key={file.id} file={file} height="(100dvh - 7rem)" autoPlay />}
          {file.kind === "audio" && <Sound key={file.id} file={file} />}
        </div>
        <div data-bar="" className="flex max-w-full shrink-0 items-center gap-1 rounded-2xl bg-surface py-1.5 pr-1.5 pl-4">
          <span title={file.path} className="min-w-0 truncate pr-2">{name}</span>
          {files.length > 1 && <span role="status" className="shrink-0 pr-2 text-muted tabular-nums">{at + 1} / {files.length}</span>}
          {onShow && <IconButton icon={MessageSquare} label="Show in the chat" onClick={() => onShow(file)} />}
          {remote ? (
            <IconButton icon={Download} label={SAVE} onClick={() => saveMedia(file.id)} />
          ) : (
            <IconButton icon={FolderOpen} label="Show in folder" onClick={() => showFolder(file.path)} />
          )}
          <IconButton icon={X} label="Close" onClick={() => dialog.current!.close()} />
        </div>
      </div>
      {files.length > 1 && (
        <>
          <button type="button" aria-label="Previous" title="Previous (left arrow)" onClick={() => move(-1)} className={`${ARROW} left-4`}>
            <Icon of={ChevronLeft} size={26} />
          </button>
          <button type="button" aria-label="Next" title="Next (right arrow)" onClick={() => move(1)} className={`${ARROW} right-4`}>
            <Icon of={ChevronRight} size={26} />
          </button>
        </>
      )}
    </dialog>,
  );
}

const ACTION = "touch-small relative grid size-8 place-items-center rounded-lg bg-black/55 text-white hover:bg-black/80";

interface GalleryProps {
  files: File[];
  /** Everything in the same message, to look through once one of them is open. */
  all?: File[];
  small?: boolean;
}

/** Pictures, video and sound right in the chat: one of them large, several side by side. */
export function Gallery({ files, all = files, small }: GalleryProps) {
  const remote = useApp((s) => s.remote);
  const [open, setOpen] = useState<File | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  const shown = files.filter((file) => !broken.includes(file.id));
  if (!shown.length) return null;
  const alone = shown.filter((file) => file.kind !== "audio").length === 1 && !small;
  const visible = all.filter((file) => file.kind !== "audio");
  const start = visible.findIndex((file) => file.path === open?.path);
  return (
    <div data-part="media" className="flex flex-wrap items-start gap-2">
      {shown.map((file) =>
        file.kind === "audio" ? (
          <Sound key={file.path} file={file} />
        ) : (
          <div key={file.path} className="group/file relative max-w-full">
            {file.kind === "image" ? (
              <button type="button" data-file={file.path} title={plainName(file.path)} onClick={() => setOpen(file)} className="block max-w-full overflow-hidden rounded-2xl bg-surface outline-offset-2 transition-[filter] hover:brightness-110">
                <img
                  src={mediaUrl(file.id)}
                  alt={plainName(file.path)}
                  loading="lazy"
                  decoding="async"
                  onError={() => setBroken((old) => [...old, file.id])}
                  className={alone ? "max-h-[34rem] max-w-full object-contain" : "h-44 max-w-80 object-cover"}
                />
              </button>
            ) : (
              <Video file={file} height={alone ? "min(38rem, 68dvh)" : small ? "16rem" : "24rem"} />
            )}
            <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity group-hover/file:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              {file.kind === "video" && (
                <button type="button" aria-label="Enlarge" title="Enlarge" onClick={() => setOpen(file)} className={ACTION}>
                  <Icon of={Maximize2} />
                </button>
              )}
              {remote ? (
                <button type="button" aria-label={SAVE} title={SAVE} onClick={() => saveMedia(file.id)} className={ACTION}>
                  <Icon of={Download} />
                </button>
              ) : (
                <button type="button" aria-label="Show in folder" title="Show in folder" onClick={() => showFolder(file.path)} className={ACTION}>
                  <Icon of={FolderOpen} />
                </button>
              )}
            </div>
          </div>
        ),
      )}
      {open && <Viewer files={start < 0 ? [open] : visible} start={Math.max(0, start)} onClose={() => setOpen(null)} />}
    </div>
  );
}
