import { Check, Copy, type LucideIcon } from "lucide-react";
import { type ButtonHTMLAttributes, isValidElement, type KeyboardEvent, type ReactElement, type ReactNode, useId, useState } from "react";
import { copyText } from "../lib/platform";

const ICON = { strokeWidth: 1.75, "aria-hidden": true } as const;

export function Icon({ of: Of, size = 16, className = "" }: { of: LucideIcon; size?: number; className?: string }) {
  return <Of {...ICON} size={size} className={`shrink-0 ${className}`} />;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export function IconButton({ icon, label, className = "", ...rest }: ButtonProps & { icon: LucideIcon; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-40 ${className}`}
      {...rest}
    >
      <Icon of={icon} />
    </button>
  );
}

const KINDS = {
  solid: "bg-accent font-bold text-accent-ink hover:brightness-105",
  outline: "bg-hover font-semibold hover:brightness-110",
  quiet: "text-muted hover:bg-hover hover:text-fg",
};

export function Button({ kind = "outline", className = "", ...rest }: ButtonProps & { kind?: keyof typeof KINDS }) {
  return (
    <button
      type="button"
      className={`h-8 shrink-0 rounded-lg px-3.5 transition-colors disabled:opacity-40 ${KINDS[kind]} ${className}`}
      {...rest}
    />
  );
}

export function CopyButton({ text, label = "Copy" }: { text: () => string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await copyText(text());
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="flex h-6 items-center gap-1.5 rounded-md px-2 font-sans text-xs text-faint transition-colors hover:bg-hover hover:text-fg"
    >
      <Icon of={copied ? Check : Copy} size={13} />
      {copied ? "Copied" : label}
    </button>
  );
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
  const index = items.indexOf(document.activeElement as HTMLElement);
  items[(index + step + items.length) % items.length]?.focus();
}

interface MenuProps {
  trigger: ReactNode;
  label: string;
  triggerClass?: string;
  /** Which side of the trigger, and which way it grows from there. */
  place?: "top span-right" | "top span-left" | "bottom span-right" | "bottom span-left";
  width?: string;
  disabled?: boolean;
  children: ReactNode;
}

export function Menu({ trigger, label, triggerClass = "", place = "top span-right", width = "w-72", disabled, children }: MenuProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-label={label}
        title={label}
        aria-expanded={open}
        disabled={disabled}
        className={`transition-colors ${triggerClass}`}
      >
        {trigger}
      </button>
      <div
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        onKeyDown={moveFocus}
        onToggle={(e) => {
          const isOpen = e.newState === "open";
          setOpen(isOpen);
          const items = e.currentTarget;
          if (isOpen) (items.querySelector<HTMLElement>('[aria-checked="true"]') ?? items.querySelector("button"))?.focus();
        }}
        style={{ positionArea: place, positionTryFallbacks: "flip-block, flip-inline, flip-block flip-inline" } as object}
        className={`my-1.5 max-h-[min(34rem,70dvh)] overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 text-fg shadow-float ${width}`}
      >
        {open && children}
      </div>
    </>
  );
}

interface MenuItemProps {
  /** An icon, or a picture that is drawn already. */
  icon?: LucideIcon | ReactElement;
  name: string;
  description?: ReactNode;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export function MenuItem({ icon, name, description, checked, danger, disabled, onSelect }: MenuItemProps) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      disabled={disabled}
      onClick={(e) => {
        e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
        onSelect();
      }}
      className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:bg-hover disabled:opacity-50 ${danger ? "text-danger" : ""}`}
    >
      {isValidElement(icon) ? icon : icon && <Icon of={icon as LucideIcon} size={15} className={`mt-0.5 ${danger ? "" : "text-muted"}`} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        {description && <span className="block text-xs text-faint">{description}</span>}
      </span>
      {checked && <Icon of={Check} size={15} className="mt-0.5 text-accent-text" />}
    </button>
  );
}

export const MenuLabel = ({ children }: { children: ReactNode }) => (
  <div className="px-2.5 pt-1.5 pb-1 text-xs text-faint">{children}</div>
);

interface SwitchProps {
  on: boolean;
  onChange: (on: boolean) => void;
  labelledBy: string;
  disabled?: boolean;
}

export function Switch({ on, onChange, labelledBy, disabled }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`touch-small relative mt-0.5 flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? "bg-accent" : "bg-hover"}`}
    >
      <span className={`size-5 rounded-full bg-white shadow-sm transition-transform ${on ? "translate-x-4" : ""}`} />
    </button>
  );
}

interface SegmentsProps<T extends string> {
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
  label?: string;
  labelledBy?: string;
}

/** A row of choices where exactly one is on. */
export function Segments<T extends string>({ options, value, onChange, label, labelledBy }: SegmentsProps<T>) {
  return (
    <div role="radiogroup" aria-label={label} aria-labelledby={labelledBy} className="mt-2 flex rounded-2xl bg-sidebar p-1">
      {options.map(([id, name]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          onClick={() => onChange(id)}
          className={`h-9 flex-1 rounded-xl font-semibold transition-colors ${value === id ? "bg-hover text-fg" : "text-muted hover:text-fg"}`}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
