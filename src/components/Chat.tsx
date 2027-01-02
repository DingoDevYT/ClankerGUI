import { ArrowDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { activeChat, activeRun, goHome, inCloud, startEditing, startFresh, startSetUp, useApp } from "../lib/store";
import type { ChatOptions, Conversation, Draft } from "../lib/types";
import { useLayout } from "../styles/runtime";
import { ArchivedNotice } from "./Archive";
import { CloudAsks } from "./Cloud";
import { Composer } from "./Composer";
import { Home, NeedsYou, useGreeting } from "./Home";
import { Mascot } from "./Mascot";
import { MessageView } from "./MessageView";
import { Perch } from "./Perch";
import { RequestCard } from "./PermissionCard";
import { SetupNotice } from "./SetupNotice";
import { SetupScreen } from "./SetupScreen";
import { Shield, StyleSlot } from "./StyleSlot";
import { Icon } from "./ui";

const COLUMN = "mx-auto w-full max-w-[var(--column,44rem)]";

/** Fills in the time of day and the name; without a name, the comma before it goes too. */
function useQuestion() {
  const greeting = useGreeting();
  const name = useApp((s) => s.settings.name);
  return useLayout("question").replaceAll("{greeting}", greeting).replace(/(,?\s*)\{name\}/g, (_, before) => name && before + name);
}

/** A new chat. In styles without a workshop it is Home as well, and then also says who is waiting. */
function FreshChat({ home }: { home?: boolean }) {
  const clank = useLayout("clank");
  const question = useQuestion();
  const placeholder = useLayout("placeholder");
  /** The chat that the lane being started belongs to. */
  const main = useApp((s) => s.chats.find((c) => !home && c.id === s.fresh.parent)?.title);
  const asking = useApp(useShallow((s) => (home ? Object.keys(s.runs).filter((id) => s.runs[id].permissions.length) : [])));
  return (
    <div data-part="fresh" className="scroll-area flex flex-1 flex-col px-6 max-md:px-4">
      <div data-part="column" className={`${COLUMN} my-auto pt-4 pb-24`}>
        <div className="mb-6 flex flex-col items-center gap-3">
          {clank !== "off" && <Mascot form="robot" size={112} follow />}
          <h1 data-part="question" className="text-center text-[2rem] leading-tight font-bold tracking-[-0.02em] max-md:text-[1.75rem]">{main ? "What should this lane do?" : question}</h1>
          {main && <p className="max-w-md text-center text-muted">It works beside “{main}” at the same time, in the same folder and with the same choices. It knows nothing of what was said there.</p>}
        </div>
        <SetupNotice />
        {home && <StyleSlot name="home" />}
        <StyleSlot name="above-message-box" />
        <Composer placeholder={main ? "Describe the job" : placeholder} />
        {asking.length > 0 && (
          <div className="mt-4 flex flex-col gap-2">
            {asking.map((id) => (
              <NeedsYou key={id} id={id} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Thread({ chat }: { chat: Conversation }) {
  const run = useApp(activeRun);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const last = chat.messages.at(-1)!;
  const media = useApp((s) => s.media[chat.id]);
  const fixed = useApp((s) => !!chat.archivedAt || inCloud(s, chat));
  const edited = useApp((s) => chat.messages.findIndex((m) => m.id === s.editing[chat.id]?.message));
  const toBottom = () => {
    const box = scroller.current!;
    box.scrollTop = box.scrollHeight;
  };

  useEffect(() => {
    const observer = new ResizeObserver(() => following.current && toBottom());
    observer.observe(content.current!);
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    following.current = true;
    toBottom();
  }, [chat.messages.length]);

  const goTo = useApp((s) => s.goTo);
  useEffect(() => {
    if (!goTo) return;
    useApp.setState({ goTo: null });
    const message = content.current!.querySelector(`[data-message="${CSS.escape(goTo.message)}"]`);
    const file = message?.querySelector(`[data-file="${CSS.escape(goTo.path)}"]`);
    if (!message) return;
    following.current = false;
    (file ?? message).scrollIntoView({ block: file ? "center" : "start" });
  }, [goTo]);

  const onScroll = () => {
    const box = scroller.current!;
    // Only scrolling up stops following: resizing the window moves the position too.
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 48) following.current = true;
    else if (box.scrollTop < lastTop.current) following.current = false;
    lastTop.current = box.scrollTop;
    setAway(!following.current);
  };
  return (
    <>
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} data-part="messages" onScroll={onScroll} className="scroll-area h-full px-6 max-md:px-4">
          <div ref={content} data-part="column" className={`${COLUMN} flex flex-col gap-6 pt-5 pb-4`}>
            {chat.messages.map((message, i) => (
              // What goes once the changed message is sent is dimmed.
              <div key={message.id} className={edited >= 0 && i > edited ? "flex flex-col opacity-40" : "contents"}>
                <MessageView message={message} live={!!run && message === last} cwd={chat.cwd} media={media?.[message.id]} onEdit={fixed || message.id === chat.id ? undefined : startEditing} />
              </div>
            ))}
          </div>
        </div>
        {away && (
          <button
            type="button"
            aria-label="Jump to the latest message"
            title="Jump to the latest message"
            onClick={toBottom}
            className="absolute bottom-3 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full bg-surface shadow-float hover:bg-hover"
          >
            <Icon of={ArrowDown} />
          </button>
        )}
      </div>
      <div className="px-6 pb-4 max-md:px-3">
        <div className={COLUMN}>
          {chat.archivedAt ? (
            <ArchivedNotice chat={chat} />
          ) : (
            <>
              <SetupNotice />
              <StyleSlot name="above-message-box" />
              {run?.permissions[0] ? (
                <Shield>
                  <RequestCard key={run.permissions[0].id} chat={chat} request={run.permissions[0]} />
                </Shield>
              ) : (
                <Perch chat={chat} />
              )}
              <CloudAsks chat={chat} />
              <Composer placeholder="Reply" />
            </>
          )}
        </div>
      </div>
    </>
  );
}

const begin = (options: ChatOptions, draft: Draft) =>
  draft.text.trim() || draft.attachments.length ? startSetUp(options, draft) : startFresh(options);

export function Chat() {
  const chat = useApp(activeChat);
  const screen = useApp((s) => s.screen);
  const cwd = useApp((s) => s.fresh.cwd);
  const workshop = useLayout("home") === "workshop";
  if (chat) return <Thread key={chat.id} chat={chat} />;
  if (screen === "setup") {
    return (
      <Shield whole>
        <SetupScreen key={cwd} cwd={cwd} onStart={begin} onSkip={() => startFresh()} onBack={goHome} />
      </Shield>
    );
  }
  return screen === "home" && workshop ? <Home /> : <FreshChat home={screen === "home"} />;
}
