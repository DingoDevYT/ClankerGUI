import type { Account, Settings } from "./types.ts";

/** The account Claude Code is signed in to by itself, with or without this app. */
export const OWN = "";

/** Every account there is, Claude Code's own first. */
export const accountsOf = ({ accounts, ownAccount }: Pick<Settings, "accounts" | "ownAccount">): Account[] => [{ id: OWN, name: ownAccount || "Account 1" }, ...accounts];

export const accountName = (settings: Pick<Settings, "accounts" | "ownAccount">, id: string) => {
  const all = accountsOf(settings);
  return (all.find((account) => account.id === id) ?? all[0]).name;
};

/** The account a chat works as: its own, or else the one in use. */
export const accountOf = (settings: Pick<Settings, "account">, chat: { account: string | null }) => chat.account ?? settings.account;
