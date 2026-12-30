import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { openChat, useApp } from "../lib/store";
import { addonPage, canSeal, readAsk, VERSION } from "../styles/addon";
import { styles } from "../styles/api";
import { answerAddon, goHomeStyle, layoutMarks, type Look, unasked, useLight, useStyles } from "../styles/runtime";
import { ABILITIES, type Ability, type Addon, type Slot, SLOTS } from "../styles/spec";
import "../styles/safe.css";
import { StyleStudio } from "./StyleStudio";
import { Button } from "./ui";

/** A place outside everything a style can touch: what is drawn here always has the ClankerGUI look. */
const safety = document.createElement("div");
safety.id = "safe";
document.body.append(safety);
export const inSafety = (children: ReactNode) => createPortal(children, safety);

/** Lies over the app in the browser's top layer, which no z-index, overlay or transform gets above. */
function OnTop({ className, children }: { className: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => box.current!.showPopover(), []);
  return (
    <div ref={box} popover="manual" className={className}>
      {children}
    </div>
  );
}

/**
 * For anything that asks what may be done. Under a style from elsewhere it moves out of the
 * app and on top of it; under the styles that come with the app it stays where it is.
 */
export function Shield({ whole, children }: { whole?: boolean; children: ReactNode }) {
  const trusted = useStyles((s) => s.look.builtIn);
  if (trusted) return children;
  return inSafety(<OnTop className={whole ? "safe-screen" : "safe-sheet"}>{children}</OnTop>);
}

/** What a style can reach: everything inside, up to the next dialog or menu. It sees the theme as an ancestor of all parts. */
export function StyleScope({ children }: { children: ReactNode }) {
  return (
    <div data-styled="" className="contents">
      <div data-theme={useLight() ? "light" : "dark"} className="contents">
        {children}
      </div>
    </div>
  );
}

/** The whole window in the chosen style, with what must stay out of its reach beside it. */
export function StyledApp({ children }: { children: ReactNode }) {
  const look = useStyles((s) => s.look);
  const studio = useStyles((s) => s.studio);
  return (
    <>
      <div className="stage" data-fenced={!look.builtIn || undefined} data-studio={studio ? "" : undefined}>
        <StyleScope>
          <div data-part="app" {...layoutMarks(look.manifest)} className="safe-area relative flex h-full overflow-hidden">
            {children}
          </div>
        </StyleScope>
      </div>
      {inSafety(
        <>
          {studio && <StyleStudio key={studio} id={studio} />}
          {!look.builtIn && !studio && <WayOut look={look} />}
          <Suggesting />
          <Abilities look={look} />
        </>,
      )}
    </>
  );
}

/** Always there under a style from elsewhere, so none can hide a waiting chat or the way back. */
function WayOut({ look }: { look: Look }) {
  const [open, setOpen] = useState(false);
  const settings = useApp((s) => s.settingsOpen);
  const waiting = useApp((s) => Object.keys(s.runs).find((id) => id !== s.activeId && s.runs[id].permissions.length));
  if (settings) return null;
  const label = waiting ? "A chat needs you" : "Style menu";
  return (
    // Drawn again when a chat starts to wait, which puts it back on top of whatever opened since.
    <OnTop key={waiting} className="way-out">
      <button type="button" aria-label={label} title={`${label}\nCtrl+Alt+0 goes back to the ClankerGUI style`} aria-expanded={open} data-waiting={waiting && ""} onClick={() => setOpen(!open)} className="handle touch-small" />
      {open && (
        <div className="flex flex-col gap-1.5 p-2 pt-0">
          {waiting && <Button kind="solid" onClick={() => { setOpen(false); openChat(waiting); }}>Open the chat that needs you</Button>}
          <p className="px-2 pb-1 text-center text-muted">Style: {look.manifest.name}</p>
          <Button onClick={goHomeStyle}>Back to the ClankerGUI style</Button>
          <Button onClick={() => { setOpen(false); useApp.setState({ settingsOpen: true }); }}>Settings</Button>
        </div>
      )}
    </OnTop>
  );
}

/** An add-on's idea, in the app's own words and look, so it cannot pretend to be something else. */
function Suggesting() {
  const suggestion = useStyles((s) => s.suggestion);
  if (!suggestion) return null;
  const { addon, text, action, answer } = suggestion;
  const does = "send" in action ? `Sends “${action.send}”` : "open" in action ? "Opens another chat" : "Starts a new chat";
  return (
    <OnTop key={text} className="safe-sheet">
      <div role="alertdialog" aria-label={`${addon} suggests something`} className="rounded-3xl bg-surface p-4 shadow-float">
        <p className="text-xs text-faint">The add-on “{addon}” suggests</p>
        {text && <p className="mt-1 text-base font-semibold wrap-anywhere">{text}</p>}
        <p className="mt-0.5 line-clamp-4 text-muted wrap-anywhere">{does}</p>
        <div className="mt-3 flex gap-2">
          <Button kind="solid" className="h-10 flex-1" onClick={() => answer(true)}>Do it</Button>
          <Button className="h-10 flex-1" onClick={() => answer(false)}>No</Button>
        </div>
      </div>
    </OnTop>
  );
}

/** Asked once, when a style with such add-ons is first shown. */
function Abilities({ look }: { look: Look }) {
  const grants = useApp((s) => s.settings.styleGrants);
  const ready = useApp((s) => s.ready);
  const asking = ready ? unasked(look, grants) : [];
  if (!asking.length) return null;
  return <AbilityQuestion key={`${look.id}${asking.map((a) => a.file + a.wants)}`} look={look} asking={asking} grants={grants[look.id]} />;
}

function AbilityQuestion({ look, asking, grants = {} }: { look: Look; asking: Addon[]; grants?: Record<string, string[]> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  useEffect(() => dialog.current!.showModal(), []);
  const flip = (key: string) => setOff((old) => new Set(old.has(key) ? [...old].filter((k) => k !== key) : [...old, key]));
  const finish = (allow: boolean) => {
    const answers = asking.map(({ file, wants }) => [file, wants.map((want) => (allow && !off.has(file + want) ? want : `-${want}`))]);
    styles.grant(look.id, { ...grants, ...Object.fromEntries(answers) }).catch((error) => useApp.setState({ problem: String(error) }));
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby="abilities-title"
      onCancel={(e) => {
        e.preventDefault();
        finish(false);
      }}
      className="m-auto w-[26rem] max-w-[calc(100vw-1.5rem)] rounded-[1.75rem] bg-bg p-6 text-fg shadow-float"
    >
      <h2 id="abilities-title" className="text-xl font-bold tracking-[-0.015em] text-balance">{look.manifest.name} wants to do more than look good</h2>
      {asking.map(({ file, name, wants }) => (
        <fieldset key={file} className="mt-4">
          <legend className="font-semibold">The add-on “{name}” asks to</legend>
          {wants.map((want: Ability) => (
            <label key={want} className="mt-2 flex items-start gap-3 rounded-2xl bg-surface px-4 py-3">
              <input type="checkbox" checked={!off.has(file + want)} onChange={() => flip(file + want)} className="mt-1 size-4 shrink-0 accent-accent" />
              {ABILITIES[want]}
            </label>
          ))}
        </fieldset>
      ))}
      <p className="mt-4 text-muted">Add-ons cannot go online, and can never answer a permission request.</p>
      <div className="mt-4 flex gap-2">
        <Button kind="solid" className="h-11 flex-1 rounded-xl" onClick={() => finish(true)}>Allow</Button>
        <Button className="h-11 flex-1 rounded-xl" onClick={() => finish(false)}>Allow nothing</Button>
      </div>
    </dialog>
  );
}

const PER_SECOND = 20;
/** What an add-on hears about by itself, after it has asked once. */
type Live = "theme" | "chats" | "messages";

export function AddonFrame({ look, addon }: { look: Look; addon: Addon }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState("");
  const room: { height: number; width?: number } = SLOTS[addon.slot];
  const [height, setHeight] = useState(addon.height);
  const html = look.files[addon.file];

  useEffect(() => {
    let current = true;
    styles.page(addonPage(html)).then((url) => current && setSrc(url), (error) => console.warn("Could not open an add-on", error));
    return () => {
      current = false;
    };
  }, [html]);

  useEffect(() => {
    const live = new Set<Live>();
    let calls = 0;
    const calm = setInterval(() => (calls = 0), 1000);
    const post = (message: object) => frame.current?.contentWindow?.postMessage({ clanker: VERSION, ...message }, "*");
    const resize = (to: number) => setHeight(Math.max(16, Math.min(room.height, to)));
    const onMessage = async ({ source, data }: MessageEvent) => {
      // Any window can send a message that looks right; only this frame's own is listened to.
      if (!source || source !== frame.current?.contentWindow || ++calls > PER_SECOND) return;
      const ask = readAsk(data);
      if (!ask) return;
      try {
        const value = await answerAddon(look, addon, ask, resize);
        if (ask.call === "theme" || ask.call === "chats" || ask.call === "messages") live.add(ask.call);
        post({ id: ask.id, value: value ?? null });
      } catch (error) {
        post({ id: ask.id, error: error instanceof Error ? error.message : String(error) });
      }
    };
    const tell = (event: Live) => {
      if (live.has(event)) answerAddon(look, addon, { id: 0, call: event, value: null }, resize).then((value) => post({ event, value }), () => {});
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = useApp.subscribe((s, old) => {
      if (timer || (s.chats === old.chats && s.runs === old.runs && s.activeId === old.activeId && s.open === old.open)) return;
      // Replies arrive in many small pieces, and an add-on needs only the outcome.
      timer = setTimeout(() => {
        timer = undefined;
        tell("chats");
        tell("messages");
      }, 1000);
    });
    const onTheme = () => tell("theme");
    addEventListener("message", onMessage);
    addEventListener("themechange", onTheme);
    return () => {
      clearInterval(calm);
      clearTimeout(timer);
      stop();
      removeEventListener("message", onMessage);
      removeEventListener("themechange", onTheme);
    };
  }, [look, addon]);

  if (!src) return null;
  const size = addon.slot === "panel" ? undefined : { height, width: room.width && addon.width };
  return <iframe ref={frame} data-part="addon" title={addon.name} sandbox="allow-scripts" src={src} style={size} className={addon.slot === "panel" ? "min-h-0 w-full flex-1" : `block shrink-0 ${room.width ? "" : "w-full"}`} />;
}

const sealed = canSeal(navigator.userAgent);

/** Where a style's add-ons appear. Those with a question still open wait for the answer. */
export function StyleSlot({ name }: { name: Slot }) {
  const look = useStyles((s) => s.look);
  const grants = useApp((s) => s.settings.styleGrants);
  const waiting = unasked(look, grants);
  const addons = look.manifest.addons.filter((a) => a.slot === name && !waiting.includes(a));
  if (!addons.length || !sealed) return null;
  return (
    <div className="addon-slot" data-slot={name}>
      {addons.map((addon) => (
        <AddonFrame key={`${look.id}/${addon.file}`} look={look} addon={addon} />
      ))}
    </div>
  );
}
