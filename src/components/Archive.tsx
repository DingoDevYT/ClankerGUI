import { Archive, ChevronRight, Search } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { sortLanes } from "../lib/lanes";
import { archiveChat } from "../lib/store";
import type { ConversationMeta } from "../lib/types";
import { Lanes } from "./Lanes";
import { Button, Icon } from "./ui";

const PAGE = 20;
/** With fewer than this, looking is quicker than typing. */
const WORTH_SEARCHING = 8;

/** Chats that were put away, below all others and folded until someone looks for one. */
export function ArchivedChats({ chats, row }: { chats: ConversationMeta[]; row: (chat: ConversationMeta) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [most, setMost] = useState(PAGE);
  const { mains, lanes } = useMemo(() => {
    const words = query.toLowerCase().split(" ");
    const { mains, lanes } = sortLanes(chats.filter(({ title, cwd }) => words.every((word) => `${title} ${cwd ?? ""}`.toLowerCase().includes(word))));
    return { mains: mains.sort((a, b) => b.archivedAt! - a.archivedAt!), lanes };
  }, [chats, query]);
  if (!chats.length) return null;
  return (
    <section data-part="project" className="project mb-2 rounded-[1.25rem] p-1.5">
      <button
        type="button"
        data-part="project-name"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="project-name flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg px-2 text-left text-[0.8125rem]"
      >
        <Icon of={Archive} size={13} />
        <span className="truncate font-bold">Archived</span>
        {!open && <span className="text-faint tabular-nums">{chats.length}</span>}
        {!open && <Icon of={ChevronRight} size={13} />}
      </button>
      {open && chats.length >= WORTH_SEARCHING && (
        <label className="mb-1 flex h-9 items-center gap-2 rounded-xl bg-bg/60 px-2.5 text-faint focus-within:ring-2 focus-within:ring-accent">
          <Icon of={Search} size={14} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or folder"
            aria-label="Search archived chats"
            className="min-w-0 flex-1 bg-transparent text-fg outline-none"
          />
        </label>
      )}
      {open && <Lanes value={lanes}>{mains.slice(0, most).map(row)}</Lanes>}
      {open && !mains.length && <p role="status" className="px-2.5 py-1.5 text-[0.8125rem] text-faint">Nothing here matches “{query}”.</p>}
      {open && mains.length > most && (
        <button type="button" onClick={() => setMost(most + PAGE)} className="h-7 rounded-lg px-2.5 text-xs text-faint hover:text-fg">
          Show {Math.min(PAGE, mains.length - most)} more
        </button>
      )}
    </section>
  );
}

/** In place of the message box: an archived chat can be read, and goes on once it is brought back. */
export function ArchivedNotice({ chat }: { chat: ConversationMeta }) {
  return (
    <div data-part="archived" className="flex items-center gap-3 rounded-3xl bg-surface py-3 pr-3 pl-5 shadow-float">
      <Icon of={Archive} size={17} className="text-muted" />
      <p className="min-w-0 flex-1 font-semibold">This chat is archived</p>
      <Button kind="solid" onClick={() => archiveChat(chat.id, false)}>Unarchive</Button>
    </div>
  );
}
