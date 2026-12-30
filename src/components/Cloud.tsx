import { ChevronRight, Cloud, ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { accountName, OWN } from "../lib/accounts";
import { api } from "../lib/api";
import { modelName } from "../lib/models";
import { openLink } from "../lib/platform";
import { inCloud, useApp } from "../lib/store";
import type { ConversationMeta } from "../lib/types";
import { Avatar } from "./Avatar";
import { Button, Icon } from "./ui";

const SHOWN = 6;
/** How often to ask for news while a session is on screen. */
const LOOK_EVERY = 15_000;

interface GroupProps {
  account: string;
  chats: ConversationMeta[];
  /** Draws one chat; the sidebar's own row. */
  row: (chat: ConversationMeta) => React.ReactNode;
}

function Group({ account, chats, row }: GroupProps) {
  const settings = useApp((s) => s.settings);
  const inUse = settings.account === account;
  // Until someone decides, the account in use shows its sessions and the others only that they have some.
  const [chosen, setOpen] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const [looking, setLooking] = useState(false);
  const open = chosen ?? inUse;
  const look = () => {
    setLooking(true);
    api.lookInCloud().catch(() => {}).finally(() => setLooking(false));
  };
  return (
    <section data-part="project" className="project mb-2 rounded-[1.25rem] p-1.5">
      <div className="flex min-h-8 items-center">
        <button
          type="button"
          data-part="project-name"
          title="Sessions that run in Claude's cloud, not on this PC"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="project-name flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 text-left text-[0.8125rem]"
        >
          <Icon of={Cloud} size={14} />
          <span className="font-bold">Cloud</span>
          {settings.accounts.length > 0 && (
            <>
              <Avatar account={account} size={16} />
              <span className="truncate">{accountName(settings, account)}</span>
            </>
          )}
          {!open && <span className="text-faint tabular-nums">{chats.length}</span>}
          {!open && <Icon of={ChevronRight} size={13} />}
        </button>
        <button type="button" aria-label="Look for new cloud sessions" title="Look for new cloud sessions" disabled={looking} onClick={look} className="project-name grid size-8 place-items-center rounded-lg hover:bg-fg/10">
          <Icon of={RefreshCw} size={13} className={looking ? "animate-spin" : ""} />
        </button>
      </div>
      {open && (all ? chats : chats.slice(0, SHOWN)).map(row)}
      {open && chats.length > SHOWN && (
        <button type="button" onClick={() => setAll(!all)} className="h-7 rounded-lg px-2.5 text-xs text-faint hover:text-fg">
          {all ? "Show fewer" : `Show ${chats.length - SHOWN} more`}
        </button>
      )}
    </section>
  );
}

/** The cloud sessions of the account in use, or of all the others. */
export function CloudGroups({ chats, others, row }: { chats: ConversationMeta[]; others: boolean; row: GroupProps["row"] }) {
  const account = useApp((s) => s.settings.account);
  const groups = useMemo(() => Map.groupBy(chats, (chat) => chat.account ?? OWN), [chats]);
  return [...groups].filter(([id]) => (id !== account) === others).map(([id, group]) => <Group key={id} account={id} chats={group} row={row} />);
}

/** Below the message box of a cloud session, where other chats have their choices: those are made over there. */
export function CloudPlace({ chat }: { chat: ConversationMeta }) {
  const cloud = useApp((s) => s.cloud[chat.id]);
  const settings = useApp((s) => s.settings);
  const owner = settings.accounts.length > 0 && accountName(settings, chat.account ?? OWN);
  // It may go on from elsewhere, such as claude.ai.
  useEffect(() => {
    const timer = setInterval(() => document.hasFocus() && api.lookInCloud().catch(() => {}), LOOK_EVERY);
    return () => clearInterval(timer);
  }, []);
  const where = [cloud?.repository, cloud?.branch, chat.model !== "default" && modelName(undefined, chat.model)].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      disabled={!cloud}
      title={`This runs in Claude's cloud, not on this PC.${owner ? ` It always works on ${owner}, the account it belongs to.` : ""}${where ? `\n${where}` : ""}\nClick to open it on claude.ai`}
      onClick={() => openLink(cloud.link)}
      className="flex h-7 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] text-muted hover:bg-hover hover:text-fg"
    >
      <Icon of={Cloud} size={14} />
      {owner && <Avatar account={chat.account ?? OWN} size={16} />}
      {owner && <span className="max-w-32 shrink-0 truncate font-semibold">{owner}</span>}
      <span className="truncate">{where || "In the cloud"}</span>
      <Icon of={ExternalLink} size={12} className="text-faint" />
    </button>
  );
}

/** Stands above the message box while a cloud session waits for something only claude.ai can answer. */
export function CloudAsks({ chat }: { chat: ConversationMeta }) {
  const cloud = useApp((s) => s.cloud[chat.id]);
  const here = useApp((s) => inCloud(s, chat));
  if (!here || cloud?.status !== "asking") return null;
  return (
    <div role="status" className="mb-3 flex items-center gap-3 rounded-2xl bg-surface py-3 pr-3 pl-4">
      <p className="min-w-0 flex-1">
        <span className="block font-semibold">Claude is waiting for your answer</span>
        <span className="block text-[0.8125rem] text-muted">It asked in the cloud, so it can only be answered on claude.ai. Come back here and it goes on.</span>
      </p>
      <Button kind="solid" onClick={() => openLink(cloud.link)}>Answer</Button>
    </div>
  );
}
