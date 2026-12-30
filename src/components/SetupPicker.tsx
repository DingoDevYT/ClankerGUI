import { Check, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useApp } from "../lib/store";
import { Icon, IconButton } from "./ui";

export interface Row {
  id: string;
  name: string;
  detail?: string;
  on?: boolean;
}

interface Props {
  title: string;
  placeholder: string;
  /** Lists what matches the search, under one heading each; an empty heading is left out. */
  groups: (query: string) => { name: string; rows: Row[]; pick: (id: string) => void }[];
  onClose: () => void;
}

/** A searchable list over the setup screen: a sheet on phones, a dialog on the PC. */
export function SetupPicker({ title, placeholder, groups, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const remote = useApp((s) => s.remote);
  useEffect(() => {
    dialog.current!.showModal();
    // On a phone the keyboard would cover half the list before it was seen.
    if (!remote) search.current!.focus();
  }, [remote]);
  const found = groups(query).filter((g) => g.rows.length);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="m-auto h-[min(40rem,85dvh)] w-[min(34rem,100%)] max-w-none overflow-hidden rounded-[1.75rem] bg-sidebar text-fg shadow-float max-md:mx-0 max-md:mb-0 max-md:w-full max-md:rounded-b-none"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-2 pt-3 pr-3 pl-5">
          <h2 className="flex-1 text-lg font-bold tracking-[-0.01em]">{title}</h2>
          <IconButton icon={X} label="Close" className="size-11" onClick={onClose} />
        </header>
        <label className="mx-4 mt-1 mb-2 flex h-12 shrink-0 items-center gap-2.5 rounded-2xl bg-bg px-4 text-faint focus-within:ring-2 focus-within:ring-accent">
          <Icon of={Search} size={18} />
          <input
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            aria-label={placeholder}
            className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none"
          />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {found.map(({ name, rows, pick }) => (
            <section key={name} aria-label={name || title}>
              {name && <h3 className="px-3 pt-3 pb-1 font-semibold text-muted">{name}</h3>}
              {rows.map(({ id, name, detail, on }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => pick(id)}
                  className="flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-left hover:bg-hover"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.9375rem] font-semibold">{name}</span>
                    {detail && <span className="line-clamp-2 text-[0.8125rem] text-faint">{detail}</span>}
                  </span>
                  {on !== undefined && (
                    <span className={`grid size-6 shrink-0 place-items-center rounded-lg ${on ? "bg-accent text-accent-ink" : "bg-line"}`}>
                      {on && <Icon of={Check} size={15} />}
                    </span>
                  )}
                </button>
              ))}
            </section>
          ))}
          {!found.length && <p className="px-3 py-6 text-center text-muted">Nothing matches “{query}”.</p>}
        </div>
      </div>
    </dialog>
  );
}
