import { open } from "@tauri-apps/plugin-dialog";
import { ArrowUp, File, Folder, Plus, Square, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { addFiles } from "../lib/paste";
import {
  activeCatalog,
  activeChat,
  activeDraft,
  activeQueue,
  activeRun,
  attach,
  editDraft,
  inCloud,
  removeQueued,
  sendNow,
  stop,
  submitDraft,
  useApp,
} from "../lib/store";
import type { Choice } from "../lib/types";
import { useLayout } from "../styles/runtime";
import { Attachment } from "./Attachment";
import { CloudPlace } from "./Cloud";
import { FolderPicker, ModelPicker, ModePicker, PacePicker } from "./Pickers";
import { StyleSlot } from "./StyleSlot";
import { Icon, IconButton, Menu, MenuItem } from "./ui";

const pick = async (directory: boolean) => {
  const paths = await open({ directory, multiple: true });
  if (paths) attach(paths);
};

function matchCommands(commands: Choice[], text: string) {
  const query = text.match(/^\/(\S*)$/)?.[1].toLowerCase();
  if (query === undefined) return [];
  const rank = (name: string) => (name.startsWith(query) ? 0 : name.includes(`:${query}`) ? 1 : name.includes(query) ? 2 : 3);
  return commands
    .map((command) => ({ command, rank: rank(command.id.toLowerCase()) }))
    .filter((c) => c.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((c) => c.command);
}

const NO_COMMANDS: Choice[] = [];

export function Composer({ placeholder }: { placeholder: string }) {
  const draft = useApp(activeDraft);
  const queue = useApp(activeQueue);
  const running = useApp((s) => !!activeRun(s));
  const remote = useApp((s) => s.remote);
  const activeId = useApp((s) => s.activeId);
  const chat = useApp(activeChat);
  const cloud = useApp((s) => inCloud(s, activeChat(s)));
  const commands = useApp((s) => activeCatalog(s)?.commands ?? NO_COMMANDS);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const matches = useMemo(() => matchCommands(commands, draft.text), [commands, draft.text]);
  const suggesting = matches.length > 0 && dismissed !== draft.text;
  const index = Math.min(selected, matches.length - 1);

  useEffect(() => {
    // On a phone this would throw the keyboard up every time a chat opens.
    if (!remote) input.current?.focus();
  }, [activeId, remote]);
  useEffect(() => setSelected(0), [draft.text]);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const useCommand = (command: Choice) => {
    editDraft({ text: `/${command.id} ` });
    input.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (suggesting) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) {
        event.preventDefault();
        setSelected((index + step + matches.length) % matches.length);
        return;
      }
      if (event.key === "Escape") {
        setDismissed(draft.text);
        return;
      }
      const typedInFull = matches[index].id === draft.text.slice(1);
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !typedInFull)) {
        event.preventDefault();
        useCommand(matches[index]);
        return;
      }
    }
    // On a phone, Enter makes a new line and the button sends.
    if (event.key === "Enter" && !event.shiftKey && !remote) {
      event.preventDefault();
      submitDraft();
    }
  };

  const hasContent = !!draft.text.trim() || draft.attachments.length > 0;
  const pill = useLayout("box") === "pill";
  const modelHere = useLayout("modelPicker") === "box" && !cloud;
  const choices = cloud ? <CloudPlace chat={chat!} /> : (
    <>
      <FolderPicker />
      <ModePicker />
      <PacePicker />
    </>
  );
  return (
    <div data-part="composer" className="@container relative">
      {suggesting && (
        <div
          ref={list}
          role="listbox"
          aria-label="Commands and skills"
          className="absolute inset-x-0 bottom-full z-10 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-float"
        >
          {matches.map((command, i) => (
            <button
              key={command.id}
              type="button"
              role="option"
              aria-selected={i === index}
              onClick={() => useCommand(command)}
              className={`flex w-full items-baseline gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-hover ${i === index ? "bg-hover" : ""}`}
            >
              <span className="shrink-0 font-medium">/{command.id}</span>
              <span className="truncate text-xs text-faint">{command.description}</span>
            </button>
          ))}
        </div>
      )}
      {queue.length > 0 && (
        <ul className="mb-2 flex flex-col gap-1">
          {queue.map((item, i) => (
            <li key={item.id} className="flex min-h-9 items-center gap-2 rounded-2xl bg-sidebar pr-1 pl-4 text-muted">
              <span className="text-xs text-faint">{item.sending ? "Now" : i ? "Then" : "Next"}</span>
              <span className="min-w-0 flex-1 truncate">{item.text || `${item.attachments.length} attached`}</span>
              {item.sending ? (
                <span className="pr-3 text-xs text-faint">Sending…</span>
              ) : (
                <>
                  {!item.text.startsWith("/") && (
                    <button
                      type="button"
                      title="Claude stops the step it is on and reads this at once"
                      onClick={() => sendNow(item.id)}
                      className="h-7 shrink-0 rounded-lg px-2.5 text-[0.8125rem] font-semibold text-accent-text hover:bg-hover"
                    >
                      Send now
                    </button>
                  )}
                  <IconButton icon={X} label="Take it back to the message box" onClick={() => removeQueued(item.id).then(() => input.current?.focus())} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div data-part="message-box" className="rounded-3xl bg-surface shadow-float">
        {draft.attachments.length > 0 && (
          <div className="flex flex-wrap items-end gap-2 px-3 pt-3">
            {draft.attachments.map((path) => (
              <Attachment key={path} path={path} onRemove={() => editDraft({ attachments: draft.attachments.filter((p) => p !== path) })} />
            ))}
          </div>
        )}
        <textarea
          ref={input}
          rows={1}
          value={draft.text}
          placeholder={running ? "Queue another message" : placeholder}
          data-part="message-input"
          aria-label="Message"
          spellCheck
          onChange={(e) => editDraft({ text: e.target.value })}
          onKeyDown={onKeyDown}
          data-takes-files
          className="block field-sizing-content max-h-[40vh] w-full resize-none bg-transparent px-5 pt-4 pb-2 text-base leading-6 outline-none"
        />
        <div data-part="message-tools" className="flex items-center gap-0.5 px-2.5 pb-2.5">
          {cloud ? null : remote ? (
            <label title="Add photos" className="grid size-8 shrink-0 place-items-center rounded-lg text-muted">
              <Icon of={Plus} />
              <input
                type="file"
                accept="image/*"
                multiple
                aria-label="Add photos"
                className="sr-only"
                onChange={(e) => {
                  if (e.target.files) addFiles([...e.target.files]).catch((error) => useApp.setState({ problem: String(error) }));
                  e.target.value = "";
                }}
              />
            </label>
          ) : (
            <Menu label="Attach" width="w-48" triggerClass="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg" trigger={<Icon of={Plus} />}>
              <MenuItem icon={File} name="Files" onSelect={() => pick(false)} />
              <MenuItem icon={Folder} name="Folder" onSelect={() => pick(true)} />
            </Menu>
          )}
          {!pill && choices}
          <span className="flex-1" />
          <StyleSlot name="message-buttons" />
          {modelHere && !pill && <ModelPicker />}
          {running && (
            <button
              type="button"
              data-part="stop"
              aria-label={cloud ? "Stop following" : "Stop"}
              title={cloud ? "Stop following. Claude goes on in the cloud." : "Stop"}
              onClick={stop}
              className="ml-1 grid size-10 shrink-0 place-items-center rounded-[0.875rem] bg-fg text-bg transition-opacity hover:opacity-90"
            >
              <Square size={11} fill="currentColor" aria-hidden />
            </button>
          )}
          {(!running || hasContent) && (
            <button
              type="button"
              data-part="send"
              aria-label={running ? "Add to queue" : "Send"}
              title={running ? "Add to queue" : "Send"}
              disabled={!hasContent}
              onClick={submitDraft}
              className="ml-1 grid size-10 shrink-0 place-items-center rounded-[0.875rem] bg-accent text-accent-ink transition-colors disabled:bg-hover disabled:text-faint"
            >
              <Icon of={ArrowUp} size={17} />
            </button>
          )}
        </div>
      </div>
      {pill && (
        <div data-part="message-options" className="flex items-center justify-center gap-0.5 pt-1.5">
          {choices}
          {modelHere && <ModelPicker />}
        </div>
      )}
    </div>
  );
}
