import { Download, ExternalLink, File, FileArchive, FileCode, FileText, Film, FolderOpen, Image, LoaderCircle, type LucideIcon, Music } from "lucide-react";
import { useEffect } from "react";
import { mediaKind } from "../lib/conversation";
import { canFetch, sizeText } from "../lib/files";
import { openLink, showFolder } from "../lib/platform";
import { activeChat, editDraft, fetchFiles, findPlaces, inCloud, keepOnPhone, useApp } from "../lib/store";
import type { SentFile } from "../lib/types";
import { Button, Icon, IconButton } from "./ui";

const MEDIA = { image: Image, video: Film, audio: Music };

function iconFor(name: string): LucideIcon {
  const media = mediaKind(name);
  if (media) return MEDIA[media];
  if (/\.(zip|7z|rar|gz|tar|xz)(\.\d+)?$/i.test(name)) return FileArchive;
  if (/\.(js|ts|tsx|jsx|py|rs|lua|luau|cs|cpp|c|h|java|kt|go|html|css|json|ya?ml|toml|xml|sh|ps1|bat|cmd|sql)$/i.test(name)) return FileCode;
  return /\.(md|txt|pdf|docx?|rtf|csv|xlsx?|log)$/i.test(name) ? FileText : File;
}

/** Files Claude handed over. Those from the cloud can be downloaded, up to the size Claude Code passes on. */
export function Files({ files }: { files: SentFile[] }) {
  const chat = useApp(activeChat);
  const cloud = useApp((s) => inCloud(s, chat));
  const link = useApp((s) => (chat ? s.cloud[chat.id]?.link : undefined));
  const places = useApp((s) => s.places);
  const fetching = useApp((s) => s.fetching);
  const remote = useApp((s) => s.remote);
  const placeOf = ({ id, path }: SentFile) => (cloud ? id && places[id] : path);
  const names = files.map((file) => file.id).join();
  useEffect(() => {
    if (cloud && chat) findPlaces(chat.id, files);
  }, [cloud, names]);
  if (!chat) return null;

  // A picture that is here shows as itself, right below.
  const listed = files.filter((file) => !(placeOf(file) && mediaKind(file.name)));
  const ready = listed.filter((file) => cloud && canFetch(file) && !placeOf(file));
  const large = listed.filter((file) => cloud && !canFetch(file) && !placeOf(file));
  if (!listed.length) return null;
  const get = (some: SentFile[]) => fetchFiles(chat.id, some, "downloads");
  const askSmaller = () => editDraft({ text: `Please send me these again, split into parts of at most 30 MB each: ${large.map((file) => file.name).join(", ")}` });

  return (
    <div data-part="files" className="flex flex-col gap-1 rounded-2xl bg-surface p-1.5">
      {listed.map((file) => {
        const { id, name, size, path } = file;
        const place = placeOf(file);
        const busy = !!id && fetching[id];
        return (
          <div key={id ?? path} title={place ?? undefined} className="flex min-h-11 items-center gap-3 rounded-xl py-1 pr-1.5 pl-3">
            <Icon of={iconFor(name)} size={18} className="text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{name}</span>
              <span className="block text-xs text-faint tabular-nums">{[sizeText(size), cloud && place && !remote && "in Downloads"].filter(Boolean).join(", ")}</span>
            </span>
            {busy ? (
              <span role="status" className="flex items-center gap-1.5 pr-2 text-[0.8125rem] text-muted">
                <Icon of={LoaderCircle} size={15} className="animate-spin" />
                Downloading…
              </span>
            ) : remote && (place || canFetch(file)) ? (
              <IconButton icon={Download} label={`Save ${name} on this device`} onClick={() => keepOnPhone(chat.id, file, place)} />
            ) : place ? (
              <IconButton icon={FolderOpen} label={`Show ${name} in its folder`} onClick={() => showFolder(place)} />
            ) : canFetch(file) ? (
              <IconButton icon={Download} label={`Download ${name}`} onClick={() => get([file])} />
            ) : (
              <IconButton icon={ExternalLink} label={`Get ${name} on claude.ai`} disabled={!link} onClick={() => openLink(link!)} />
            )}
          </div>
        );
      })}
      {large.length > 0 && (
        <p className="px-3 pt-1 pb-1.5 text-[0.8125rem] text-muted">
          {large.length === listed.length ? "These are" : "Some are"} over 35 MB, which is more than Claude Code passes on. Get them on the session's page on claude.ai, or have Claude split them.
        </p>
      )}
      {(ready.length > 1 || large.length > 0) && (
        <div className="flex flex-wrap gap-2 px-1.5 pb-1">
          {ready.length > 1 && !remote && <Button kind="solid" disabled={ready.every(({ id }) => fetching[id!])} onClick={() => get(ready)}>Download all</Button>}
          {large.length > 0 && <Button onClick={askSmaller}>Ask for smaller parts</Button>}
          {large.length > 0 && link && <Button onClick={() => openLink(link)}>Open on claude.ai</Button>}
        </div>
      )}
    </div>
  );
}
