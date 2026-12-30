import type { Account, Background, Settings } from "./types.ts";

/** The account Claude Code is signed in to by itself, with or without this app. */
export const OWN = "";

type Known = Pick<Settings, "accounts" | "ownAccount" | "ownPicture">;

/** Every account there is, Claude Code's own first. */
export const accountsOf = ({ accounts, ownAccount, ownPicture }: Known): Account[] => [{ id: OWN, name: ownAccount || "Account 1", picture: ownPicture }, ...accounts];

export const accountName = (settings: Known, id: string) => {
  const all = accountsOf(settings);
  return (all.find((account) => account.id === id) ?? all[0]).name;
};

/** The account a chat works as: the one its jobs in the background run on, or else its own, or the one in use. */
export const accountOf = (settings: Pick<Settings, "account">, chat: { account: string | null }, background?: Background) =>
  background?.jobs.length ? background.account : (chat.account ?? settings.account);

/** What to save so that an account has another name or picture. */
export const changeAccount = (settings: Pick<Settings, "accounts">, id: string, change: Partial<Omit<Account, "id">>): Partial<Settings> => {
  if (id !== OWN) return { accounts: settings.accounts.map((account) => (account.id === id ? { ...account, ...change } : account)) };
  return { ...(change.name !== undefined && { ownAccount: change.name }), ...(change.picture !== undefined && { ownPicture: change.picture }) };
};
