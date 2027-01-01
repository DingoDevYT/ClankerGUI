import { Copy, Pencil, Trash2 } from "lucide-react";
import { type MouseEvent, useRef, useState } from "react";
import { type Choices, chatChoices, isLoadout } from "../lib/setup";
import { folderName } from "../lib/conversation";
import { changeSettings, useApp } from "../lib/store";
import type { Loadout } from "../lib/types";
import { SetupPicker } from "./SetupPicker";
import { Icon, MenuItem } from "./ui";

const CHIP = "flex h-10 shrink-0 items-center gap-2 rounded-[0.875rem] px-3.5 text-[0.9375rem] font-semibold whitespace-nowrap transition-colors";

function LoadoutChip({ loadout, on, onApply }: { loadout: Loadout; on: boolean; onApply: () => void }) {
  const loadouts = useApp((s) => s.settings.loadouts);
  const menu = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(false);
  const { id, name } = loadout;
  // Android reports a long press as a right click.
  const openMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    menu.current!.showPopover({ source: event.currentTarget });
  };
  const rename = (to: string) => {
    setRenaming(false);
    if (to.trim() && to.trim() !== name) changeSettings({ loadouts: loadouts.map((l) => (l.id === id ? { ...l, name: to.trim() } : l)) });
  };
  if (renaming) {
    return (
      <input
        autoFocus
        defaultValue={name}
        aria-label={`New name for ${name}`}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => rename(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") rename(e.currentTarget.value);
          if (e.key === "Escape") setRenaming(false);
        }}
        className={`${CHIP} field-sizing-content min-w-24 bg-sidebar outline-2 outline-accent`}
      />
    );
  }
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        aria-haspopup="menu"
        title={`${name}\nRight-click or hold to rename or delete`}
        onClick={onApply}
        onContextMenu={openMenu}
        className={`${CHIP} touch-manipulation select-none ${on ? "bg-accent text-accent-ink" : "bg-sidebar text-muted hover:bg-hover hover:text-fg"}`}
      >
        {name}
      </button>
      <div
        ref={menu}
        popover="auto"
        role="menu"
        aria-label={name}
        style={{ positionArea: "bottom span-right", positionTryFallbacks: "flip-inline" } as object}
        className="my-1.5 w-52 rounded-2xl bg-surface p-1.5 text-fg shadow-float"
      >
        <MenuItem icon={Pencil} name="Rename" onSelect={() => setRenaming(true)} />
        <MenuItem icon={Trash2} name="Delete" danger onSelect={() => changeSettings({ loadouts: loadouts.filter((l) => l.id !== id) })} />
      </div>
    </>
  );
}

/** Ways to fill in the whole screen at once: your loadouts, or what another chat uses. */
export function LoadoutBar({ choices, onTake }: { choices: Choices; onTake: (from: Choices) => void }) {
  const loadouts = useApp((s) => s.settings.loadouts);
  const all = useApp((s) => s.chats);
  const chats = all.filter((chat) => !chat.archivedAt);
  const [copying, setCopying] = useState(false);
  if (!loadouts.length && !chats.length) return null;
  const find = (query: string) => {
    const words = query.toLowerCase().split(/\s+/);
    const rows = chats.map(({ id, title, cwd }) => ({ id, name: title, detail: folderName(cwd) }));
    return rows.filter((r) => words.every((w) => `${r.name} ${r.detail}`.toLowerCase().includes(w)));
  };
  return (
    <div role="group" aria-label="Loadouts" className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none]">
      {loadouts.map((loadout) => (
        <LoadoutChip key={loadout.id} loadout={loadout} on={isLoadout(choices, loadout)} onApply={() => onTake(loadout)} />
      ))}
      {chats.length > 0 && (
        <button type="button" onClick={() => setCopying(true)} className={`${CHIP} bg-sidebar text-muted hover:bg-hover hover:text-fg`}>
          <Icon of={Copy} />
          Copy from another chat
        </button>
      )}
      {copying && (
        <SetupPicker
          title="Copy from another chat"
          placeholder="Search your chats"
          onClose={() => setCopying(false)}
          groups={(query) => [
            {
              name: "",
              rows: find(query),
              pick: (id) => {
                onTake(chatChoices(chats.find((c) => c.id === id)!));
                setCopying(false);
              },
            },
          ]}
        />
      )}
    </div>
  );
}
