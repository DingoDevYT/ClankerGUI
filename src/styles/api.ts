import { transport } from "../lib/transport.ts";
import type { Files } from "./spec.ts";

const run = <T>(action: { do: string } & Record<string, unknown>) => transport.call<T>("styles", { action });

/** The PC's side of styles; see src-tauri/src/styles.rs. */
export const styles = {
  list: () => run<{ id: string; folder: string; manifest: string }[]>({ do: "list" }),
  read: (id: string) => run<{ id: string; folder: string; files: Files }>({ do: "read", id }),
  create: (files: Files) => run<string>({ do: "create", files }),
  remove: (id: string) => run<void>({ do: "delete", id }),
  use: (id: string, folder: string | null) => run<void>({ do: "use", id, folder }),
  grant: (id: string, grants: Record<string, string[]>) => run<void>({ do: "grant", id, grants }),
  stamp: (id: string) => run<string>({ do: "stamp", id }),
  open: (id: string, guide: string) => run<number>({ do: "open", id, guide }),
  checked: (id: string, report: string, good: boolean) => run<void>({ do: "checked", id, report, good }),
  keep: (id: string) => run<number>({ do: "keep", id }),
  undo: (id: string) => run<number>({ do: "undo", id }),
  say: (id: string, chat: string, text: string) => run<void>({ do: "say", id, chat, text }),
  page: (html: string) => run<string>({ do: "page", html }),
  /** Resolves to where the file went. */
  export: (name: string, text: string) => run<string>({ do: "export", name, text }),
};
