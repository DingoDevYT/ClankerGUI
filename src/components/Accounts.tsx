import { Camera, ChevronsUpDown, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { accountName, accountsOf, changeAccount, OWN } from "../lib/accounts";
import { squarePicture } from "../lib/pictures";
import { changeSettings, readUsage, useApp } from "../lib/store";
import type { Account, AccountStatus, UsageWindow } from "../lib/types";
import { Avatar } from "./Avatar";
import { Button, Icon, Menu, MenuItem, MenuLabel, Switch } from "./ui";
import { UsageBars } from "./Usage";

const MOVING = "Chats move over with their next message. Nothing stops: whatever is running finishes on the account it started with.";

const manage = () => useApp.setState({ settingsOpen: "Accounts" });

/** At the bottom of the sidebar: whether Claude is there, and whose account it works on. */
export function AccountMenu() {
  const { ready, message, version } = useApp((s) => s.status) ?? {};
  const settings = useApp((s) => s.settings);
  const provider = useApp((s) => s.providers.find((p) => p.id === s.settings.provider)?.name);
  const usage = useApp((s) => s.usage);
  const remote = useApp((s) => s.remote);
  const { accounts, account, ownAccount, ownPicture } = settings;
  const several = accounts.length > 0;
  const known = several || !!ownAccount || !!ownPicture;
  const light = `shrink-0 rounded-full ${ready ? "bg-ok" : ready === false ? "bg-danger" : "bg-faint"}`;
  const dot = known ? (
    <span className="relative shrink-0">
      <Avatar account={account} size={24} />
      <span className={`absolute -right-0.5 -bottom-0.5 size-2.5 border-2 border-sidebar ${light}`} />
    </span>
  ) : (
    <span className={`size-1.5 ${light}`} />
  );
  const name = <span className={`truncate ${known ? "font-semibold text-fg" : ""}`}>{known ? accountName(settings, account) : provider}</span>;
  // A phone can change accounts, but only the PC can add one.
  if (remote && !several) {
    return (
      <div title={message ?? version ?? undefined} className="flex h-9 min-w-0 flex-1 items-center gap-2 px-2.5 text-muted">
        {dot}
        {name}
      </div>
    );
  }
  return (
    <div data-part="account" className="flex min-w-0 flex-1">
      <Menu
        label={several ? "Change account" : (message ?? version ?? "Claude account")}
        triggerClass={`touch-small relative flex h-9 min-w-0 max-w-full items-center gap-2 rounded-lg pr-2.5 text-muted hover:bg-hover hover:text-fg ${known ? "pl-1.5" : "pl-2.5"}`}
        trigger={
          <>
            {dot}
            {name}
            <Icon of={ChevronsUpDown} size={13} className="text-faint" />
          </>
        }
      >
        <Choices usage={usage} />
        {!remote && <MenuItem icon={Plus} name={several ? "Add or change accounts" : "Add another account"} onSelect={manage} />}
      </Menu>
    </div>
  );
}

/** Which account one chat works on, for any menu. Null is the one in use. */
export function AccountItems({ account, onPick }: { account: string | null; onPick: (account: string | null) => void }) {
  const settings = useApp((s) => s.settings);
  return (
    <>
      <MenuItem name="The one in use" description={`Now ${accountName(settings, settings.account)}`} checked={account === null} onSelect={() => onPick(null)} />
      {accountsOf(settings).map(({ id, name }) => (
        <MenuItem key={id} icon={<Avatar account={id} size={20} />} name={`Always ${name}`} checked={account === id} onSelect={() => onPick(id)} />
      ))}
    </>
  );
}

/** Only drawn while the menu is open, which is when every account's usage is worth asking for. */
function Choices({ usage }: { usage: Record<string, UsageWindow[]> }) {
  const settings = useApp((s) => s.settings);
  const all = accountsOf(settings);
  useEffect(() => {
    // One after the other, because each one starts Claude Code for a moment.
    all.reduce((before, { id }) => before.then(() => readUsage(id)), Promise.resolve());
  }, []);
  if (all.length < 2) return null;
  return (
    <>
      <MenuLabel>Work as</MenuLabel>
      {all.map(({ id, name, onlyAssigned }) => (
        <MenuItem
          key={id}
          icon={<Avatar account={id} size={30} />}
          name={name}
          disabled={onlyAssigned}
          description={
            <>
              {onlyAssigned && "Only what you assign to it"}
              {!!usage[id]?.length && <UsageBars usage={usage[id]} brief />}
            </>
          }
          checked={id === settings.account}
          onSelect={() => changeSettings({ account: id })}
        />
      ))}
      <p className="px-2.5 pt-1 pb-2 text-xs text-faint">{MOVING}</p>
    </>
  );
}

const planText = (plan: string) => plan.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());

interface CardProps {
  account: Account;
  /** Undefined while Claude is still being asked. */
  status?: AccountStatus;
  busy: boolean;
  onSignIn: () => void;
  onRemove: () => void;
  onProblem: (problem: unknown) => void;
}

function Card({ account: { id, name, picture, onlyAssigned = false }, status, busy, onSignIn, onRemove, onProblem }: CardProps) {
  const settings = useApp((s) => s.settings);
  const usage = useApp((s) => s.usage[id]);
  const [removing, setRemoving] = useState(false);
  const change = (to: Partial<Omit<Account, "id">>) => changeSettings(changeAccount(useApp.getState().settings, id, to));
  const rename = (to: string) => to && to !== name && change({ name: to });
  const pick = (file?: File) => file && squarePicture(file).then((picture) => change({ picture }), onProblem);
  const who = status?.signedIn && [status.email, status.organization !== status.email && status.organization, status.plan && planText(status.plan)].filter(Boolean).join(" · ");
  return (
    <li className="rounded-2xl bg-surface p-3">
      <div className="flex items-center gap-3">
        <label title={`Choose a picture for ${name}`} className="group relative cursor-pointer rounded-full focus-within:ring-2 focus-within:ring-accent">
          <Avatar account={id} size={52} />
          <span className="absolute inset-0 grid place-items-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <Icon of={Camera} size={19} />
          </span>
          <input
            type="file"
            accept="image/*"
            aria-label={`Choose a picture for ${name}`}
            className="sr-only"
            onChange={(e) => {
              pick(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
        <div className="min-w-0 flex-1">
          <div className="flex items-center">
            <input
              key={name}
              defaultValue={name}
              aria-label="What you call this account"
              maxLength={40}
              onBlur={(e) => rename(e.target.value.trim())}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              className="h-9 min-w-0 flex-1 rounded-lg bg-transparent px-2 text-base font-semibold outline-none hover:bg-hover focus:bg-bg focus:ring-2 focus:ring-accent"
            />
            {settings.account === id && settings.accounts.length > 0 && <span className="shrink-0 pr-2 text-[0.8125rem] font-semibold text-accent-text">In use</span>}
          </div>
          <p className="px-2 text-[0.8125rem] wrap-anywhere text-muted">{busy ? "Finish signing in, in the window that opened and in your browser." : !status ? "Checking…" : status.signedIn ? who || "Signed in" : "Not signed in"}</p>
          {status?.signedIn && (
            <div className="px-2 pt-1">
              {usage?.length ? <UsageBars usage={usage} /> : <p className="text-xs text-faint">Asking how much is used…</p>}
            </div>
          )}
        </div>
      </div>
      {id !== OWN && (
        <div className="mt-2.5 flex items-start justify-between gap-4 pr-1 pl-[4.5rem]">
          <div>
            <div id={`only-${id}`} className="text-[0.8125rem] font-semibold">Keep my other chats off it</div>
            <p className="text-xs text-muted">Only its cloud sessions, and chats you assign to it, use this account.</p>
          </div>
          <Switch on={onlyAssigned} labelledBy={`only-${id}`} onChange={(on) => change({ onlyAssigned: on })} />
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2 pl-16 empty:hidden">
        {status && !status.signedIn && <Button kind="solid" disabled={busy} onClick={onSignIn}>{busy ? "Waiting…" : "Sign in"}</Button>}
        {status?.signedIn && settings.account !== id && !onlyAssigned && <Button onClick={() => changeSettings({ account: id })}>Use this one</Button>}
        {picture && <Button kind="quiet" onClick={() => change({ picture: null })}>Remove picture</Button>}
        {id !== OWN &&
          (removing ? (
            <>
              <Button className="text-danger" onClick={onRemove}>Sign out and remove</Button>
              <Button kind="quiet" onClick={() => setRemoving(false)}>Keep</Button>
            </>
          ) : (
            <Button kind="quiet" onClick={() => setRemoving(true)}>Remove</Button>
          ))}
      </div>
    </li>
  );
}

/** Every account on this PC, in Settings. */
export function Accounts() {
  const settings = useApp((s) => s.settings);
  const [known, setKnown] = useState<Record<string, AccountStatus>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const fail = (error: unknown) => setProblem(String(error));
  const look = () => api.accounts().then((all) => setKnown(Object.fromEntries(all.map((a) => [a.id, a]))), fail);
  useEffect(() => {
    // One after the other, because each of them starts Claude Code for a moment.
    accountsOf(settings).reduce((before, { id }) => before.then(() => readUsage(id)), look());
  }, []);

  const signIn = async (id: string) => {
    setProblem("");
    setBusy(id);
    await api.accountSignIn(id).then(() => readUsage(id), fail);
    await look();
    setBusy(null);
  };
  const add = async () => {
    const id = await api.accountAdd(`Account ${settings.accounts.length + 2}`).catch(fail);
    if (id) await signIn(id);
  };
  const remove = (id: string) => api.accountRemove(id).catch(fail);
  return (
    <>
      <p className="text-muted">
        Sign in to more than one Claude account and change between them with one click, at the bottom of the sidebar. Give each a name and a picture to tell them apart. {MOVING} To keep a chat on one account, pick that in its ⋯ menu.
      </p>
      <ul className="flex flex-col gap-2.5">
        {accountsOf(settings).map((account) => (
          <Card key={account.id} account={account} status={known[account.id]} busy={busy === account.id} onSignIn={() => signIn(account.id)} onRemove={() => remove(account.id)} onProblem={fail} />
        ))}
      </ul>
      {problem && <p role="alert" className="text-danger">{problem}</p>}
      <div>
        <Button kind="solid" disabled={busy !== null} onClick={add} className="flex h-11 items-center gap-2 rounded-xl">
          <Icon of={Plus} />
          Add an account
        </Button>
        <p className="mt-3 text-[0.8125rem] text-faint">
          Claude Code opens its own sign-in for this, and ClankerGUI never sees your password or key. Your browser signs in with the account it has open on claude.ai, so change over there first, or copy the address into a private window. All accounts share your chats, skills and settings on this PC.
        </p>
      </div>
    </>
  );
}
