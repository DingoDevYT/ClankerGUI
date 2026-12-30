import { accountsOf } from "../lib/accounts";
import { tintFor } from "../lib/crew";
import { useApp } from "../lib/store";
import { tintColor } from "../mascot/engine";

/** The picture an account was given, or the first letter of its name in a colour of its own. */
export function Avatar({ account, size }: { account: string; size: number }) {
  const settings = useApp((s) => s.settings);
  const { name, picture } = accountsOf(settings).find((a) => a.id === account) ?? accountsOf(settings)[0];
  return (
    <span
      aria-hidden
      data-part="account-picture"
      style={{ width: size, height: size, fontSize: size * 0.5, "--c": tintColor(tintFor(account)) } as object}
      className="grid shrink-0 place-items-center overflow-hidden rounded-full bg-[color-mix(in_oklab,var(--c)_35%,var(--surface))] leading-none font-bold text-fg select-none"
    >
      {picture ? <img src={picture} alt="" draggable={false} className="size-full object-cover" /> : [...name][0]?.toUpperCase()}
    </span>
  );
}
