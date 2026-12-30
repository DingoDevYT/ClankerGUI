import { Ellipsis, FileDown, FileUp, Folder, FolderOpen, Palette, Plus, Trash2 } from "lucide-react";
import { type MouseEvent, type RefObject, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { fileName, recentFolders } from "../lib/conversation";
import { openLink, showFolder } from "../lib/platform";
import { useApp } from "../lib/store";
import { styles } from "../styles/api";
import { fromFolder, pack, unpack } from "../styles/pack";
import { builtIns, ORDER } from "../styles/presets";
import { builtInLook, copyStyle, folderKey, listOwn, makeLook, readStyle, useLight, useStyle, useStyles } from "../styles/runtime";
import { DEFAULT, FONTS, type Manifest } from "../styles/spec";
import { Button, Icon, Menu, MenuItem, MenuLabel } from "./ui";

interface Entry {
  id: string;
  own: boolean;
  name: string;
  manifest: Manifest | null;
  problem?: string;
}

const READY: Entry[] = ORDER.filter((id) => builtIns[id]).map((id) => ({ id, own: false, name: builtInLook(id)!.manifest.name, manifest: builtInLook(id)!.manifest }));
const GUIDE = "https://github.com/DingoDevYT/ClankerGUI/blob/main/docs/styles.md";
const fail = (error: unknown) => useApp.setState({ problem: error instanceof Error ? error.message : String(error) });

/** Every style there is: the owner's own first. */
function useEntries(): Entry[] {
  const own = useStyles((s) => s.own);
  useEffect(() => {
    listOwn().catch(() => {});
  }, []);
  return [...own.map(({ id, manifest, problems }) => ({ id, own: true, name: manifest?.name ?? "Broken style", manifest, problem: manifest ? undefined : problems[0] })), ...READY];
}

/** A small drawing of the app, from the same values the style itself uses. */
function Miniature({ manifest: { tokens, layout, fonts } }: { manifest: Manifest }) {
  const c = tokens[useLight() ? "light" : "dark"];
  const round = (size: number) => `${size * layout.corners}cqw`;
  const bar = (width: string, background: string, extra = {}) => <i style={{ width, background, ...extra }} />;
  const strip = layout.sidebar === "rail";
  const row = (i: number) => (
    <span key={i} style={{ display: "flex", alignItems: "center", gap: "1.6cqw", padding: "1.3cqw 1cqw", borderRadius: round(1.6), background: i === 1 ? c.hover : undefined }}>
      {layout.chatIcons === "clank" && <i style={{ width: "3cqw", height: "3cqw", borderRadius: round(1), background: ["#f49ab3", "#7cc0f4", "#bfd45f", "#b89cf2"][i % 4] }} />}
      {!strip && bar(["72%", "54%", "64%", "46%"][i % 4], i === 1 ? c.fg : c.faint)}
    </span>
  );
  const group = (rows: number[], tint: string) => (
    <div style={{ marginTop: "2cqw", padding: layout.sidebar === "tinted" ? "1cqw" : 0, borderRadius: round(2.4), background: layout.sidebar === "tinted" ? `color-mix(in oklab, ${tint} 13%, ${c.sidebar})` : undefined }}>{rows.map(row)}</div>
  );
  const box = (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", height: layout.box === "card" ? "12cqw" : "8cqw", padding: "0 1.6cqw 0 3cqw", border: `1px solid ${c.line}`, borderWidth: layout.box === "line" ? "1px 0 0" : 1, borderRadius: layout.box === "line" ? 0 : layout.box === "pill" ? "4cqw" : round(3.4), background: layout.box === "line" ? undefined : c.surface }}>
      {bar("30%", c.faint)}
      <i style={{ width: "5cqw", height: "5cqw", borderRadius: layout.box === "pill" ? "50%" : round(1.8), background: c.accent }} />
    </div>
  );
  return (
    <div aria-hidden="true" className="miniature" style={{ flexDirection: layout.sidebarSide === "right" ? "row-reverse" : "row", background: c.bg, color: c.fg, fontFamily: FONTS[fonts.headings].family }}>
      <div className={`side ${strip ? "strip" : ""}`} style={{ background: c.sidebar }}>
        <i style={{ width: "100%", height: "5cqw", borderRadius: round(2), background: layout.newChat === "button" ? c.accent : c.hover }} />
        {group([0, 1], "#f6c445")}
        {group([2, 3], "#7dd6a0")}
      </div>
      <div className="main">
        <div style={{ alignSelf: layout.bubbles === "none" ? "flex-start" : "flex-end", padding: layout.bubbles === "none" ? 0 : "1.8cqw 3cqw", borderRadius: round(3), background: layout.bubbles === "none" ? undefined : c.bubble, fontSize: "4.4cqw", lineHeight: 1.2 }}>Hello</div>
        <div style={{ display: "grid", gap: "1.8cqw", margin: "3cqw 0 auto", ...(layout.bubbles === "both" && { width: "80%", padding: "2.4cqw 3cqw", borderRadius: round(3), background: c.surface }) }}>
          {bar("92%", c.fg, { opacity: 0.85 })}
          {bar("78%", c.fg, { opacity: 0.85 })}
          {bar("38%", c["accent-text"])}
        </div>
        {box}
      </div>
    </div>
  );
}

function openStudio(id: string) {
  useStyles.setState({ studio: id });
  useApp.setState({ settingsOpen: false });
}

/** A copy to work on; the original stays as it is. Your own are changed in place. */
async function tweak({ id, own, name }: Entry) {
  openStudio(own ? id : await copyStyle(id, `My ${name}`.slice(0, 40)));
}

function Card({ entry }: { entry: Entry }) {
  const { id, own, name, manifest, problem } = entry;
  const main = useApp((s) => s.settings.style === id);
  const projectStyles = useApp((s) => s.settings.projectStyles);
  const remote = useApp((s) => s.remote);
  const folders = useApp(useShallow((s) => recentFolders(s.chats)));
  const [deleting, setDeleting] = useState(false);
  const projects = folders.filter((cwd) => projectStyles[folderKey(cwd)] === id);
  const where = [main && "Used everywhere", projects.length > 0 && `${main ? "and in" : "Used in"} ${projects.map(fileName).join(", ")}`].filter(Boolean).join(" ");
  const save = async () => {
    const files = builtIns[id] ?? (await readStyle(id));
    showFolder(await styles.export(name, pack(files)));
  };
  return (
    <article aria-label={name} className="min-w-0">
      <button
        type="button"
        disabled={!manifest}
        aria-pressed={main}
        aria-label={`Use ${name} everywhere`}
        title="Use everywhere"
        onClick={() => useStyle(id).catch(fail)}
        className={`block w-full overflow-hidden rounded-2xl outline-offset-3 ${main ? "outline-3 outline-accent" : "outline-1 -outline-offset-1 outline-line hover:brightness-110"}`}
      >
        {manifest ? <Miniature manifest={manifest} /> : <span className="grid aspect-16/10 place-items-center bg-surface p-4 text-xs text-muted">{problem}</span>}
      </button>
      <div className="mt-2.5 flex items-baseline gap-2">
        <h3 className="truncate text-base font-bold">{name}</h3>
        <span className="truncate text-xs text-accent-text">{where}</span>
      </div>
      <p className="line-clamp-2 min-h-[2.6em] text-[0.8125rem] leading-[1.3] text-muted">{manifest?.description}</p>
      {deleting ? (
        <div className="mt-2 flex items-center gap-2">
          <span className="flex-1 truncate">Delete it for good?</span>
          <Button className="text-danger" onClick={() => styles.remove(id).then(listOwn).catch(fail)}>Delete</Button>
          <Button onClick={() => setDeleting(false)}>Keep</Button>
        </div>
      ) : (
        <div className="mt-2 flex gap-1.5">
          <Button className="flex-1 !px-2" onClick={() => tweak(entry).catch(fail)}>Tweak this one</Button>
          <Menu label={`More for ${name}`} place="bottom span-left" width="w-64" triggerClass="grid size-8 place-items-center rounded-lg bg-hover hover:brightness-110" trigger={<Icon of={Ellipsis} />}>
            <MenuItem name="Use everywhere" checked={main} disabled={!manifest} onSelect={() => useStyle(id).catch(fail)} />
            {folders.length > 0 && <MenuLabel>Use only for</MenuLabel>}
            {folders.map((cwd) => {
              const on = projectStyles[folderKey(cwd)] === id;
              return <MenuItem key={cwd} icon={Folder} name={fileName(cwd)} checked={on} disabled={!manifest} onSelect={() => useStyle(on ? "" : id, folderKey(cwd)).catch(fail)} />;
            })}
            {!remote && <MenuItem icon={FileDown} name="Save to a file" onSelect={() => save().catch(fail)} />}
            {own && <MenuItem icon={Trash2} name="Delete" danger onSelect={() => setDeleting(true)} />}
          </Menu>
        </div>
      )}
    </article>
  );
}

/** Brings in a style from elsewhere. It is only added to the list; using it comes after. */
async function bringIn(input: HTMLInputElement, setProblem: (problem: string) => void) {
  const list = [...(input.files ?? [])];
  input.value = "";
  if (!list.length) return;
  try {
    if (!list[0].webkitRelativePath && list[0].size > 6 << 20) throw new Error("That file is too large to be a style.");
    const files = list[0].webkitRelativePath ? await fromFolder(list) : unpack(await list[0].text());
    makeLook("new", files);
    await styles.create(files);
    await listOwn();
    setProblem("");
  } catch (error) {
    setProblem(error instanceof Error ? error.message : String(error));
  }
}

export function StylePicker() {
  const entries = useEntries();
  const remote = useApp((s) => s.remote);
  const file = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const input = (ref: RefObject<HTMLInputElement | null>, extra: object) => <input ref={ref} type="file" hidden onChange={(e) => bringIn(e.currentTarget, setProblem)} {...extra} />;
  return (
    <>
      <div>
        <p className="text-muted">Pick how ClankerGUI looks, or make your own and tell Claude what you want.{!remote && " Ctrl+Alt+0 always brings the ClankerGUI style back."} <button type="button" onClick={() => openLink(GUIDE)} className="font-semibold text-accent-text hover:underline">Everything a style can do</button></p>
        <div className="mt-3 flex gap-2">
          <Button kind="solid" className="flex h-10 flex-1 items-center justify-center gap-2 rounded-xl" onClick={() => copyStyle(DEFAULT, "My style").then(openStudio, fail)}>
            <Icon of={Plus} />
            Start from scratch
          </Button>
          <Menu label="Bring in a style" place="bottom span-left" width="w-52" triggerClass="flex h-10 items-center gap-2 rounded-xl bg-hover px-3.5 font-semibold hover:brightness-110" trigger={<><Icon of={FileUp} />Bring one in</>}>
            <MenuItem icon={FileUp} name="From a file" onSelect={() => file.current!.click()} />
            <MenuItem icon={FolderOpen} name="From a folder" onSelect={() => folder.current!.click()} />
          </Menu>
          {input(file, { accept: ".clankstyle,.json" })}
          {input(folder, { webkitdirectory: "" })}
        </div>
        {problem && <p role="alert" className="mt-2 text-danger">{problem}</p>}
      </div>
      <div className="grid gap-x-5 gap-y-6 sm:grid-cols-2">
        {entries.map((entry) => (
          <Card key={entry.id} entry={entry} />
        ))}
      </div>
    </>
  );
}

/** Opens a project's menu with a right click, or by holding a finger on its name. */
export function openProjectMenu(event: MouseEvent<HTMLElement>) {
  const menu = event.currentTarget.querySelector<HTMLElement>("[popover]");
  if (!menu) return;
  event.preventDefault();
  menu.showPopover();
}

/** In the sidebar, beside a project's name: which style its chats open in. */
export function ProjectStyleMenu({ cwd, name }: { cwd: string; name: string }) {
  return (
    <Menu
      label={`Style for ${name}`}
      place="bottom span-right"
      width="w-60"
      triggerClass="project-name absolute right-9 grid size-8 place-items-center rounded-lg opacity-0 hover:bg-fg/10 focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100 pointer-coarse:hidden"
      trigger={<Icon of={Palette} size={15} />}
    >
      <ProjectStyles cwd={cwd} name={name} />
    </Menu>
  );
}

function ProjectStyles({ cwd, name }: { cwd: string; name: string }) {
  const entries = useEntries();
  const key = folderKey(cwd);
  const chosen = useApp((s) => s.settings.projectStyles[key]);
  return (
    <>
      <MenuLabel>Style for {name}</MenuLabel>
      <MenuItem name="Same as everywhere" checked={!chosen} onSelect={() => useStyle("", key).catch(fail)} />
      {entries.filter((e) => e.manifest).map((e) => (
        <MenuItem key={e.id} name={e.name} checked={chosen === e.id} onSelect={() => useStyle(e.id, key).catch(fail)} />
      ))}
    </>
  );
}
