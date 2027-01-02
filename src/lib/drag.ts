/**
 * Moving rows of a list with the mouse, or with a finger after holding it still for a moment. Windows keeps the
 * browser's own dragging for files, so this goes by the pointer. What can be dropped on says so with `data-drop`.
 */

export type Where = "before" | "after" | "into";

interface Dragged {
  /** Shows at the pointer. */
  title: string;
  /** Where it would go on this element, or null if nowhere. Undefined asks what is around it. `low` is true in the lower half. */
  over: (onto: DOMStringMap, low: boolean) => Where | null | undefined;
  drop: (onto: DOMStringMap, where: Where) => void;
}

/** How far a mouse moves before a click becomes a drag, and how long a finger has to hold, in pixels and milliseconds. */
const FAR = 5;
const HOLD = 350;
/** How long a click can come after letting go. */
const CLICK = 50;
/** So close to the edge, the list scrolls. */
const EDGE = 48;

let dragging = false;

/** Keeps the page from scrolling under a finger that moves something. It has to be there before the finger comes down. */
export function holdStill(list: HTMLElement) {
  const still = (event: TouchEvent) => dragging && event.preventDefault();
  list.addEventListener("touchmove", still, { passive: false });
  return () => list.removeEventListener("touchmove", still);
}

export function startDrag(down: React.PointerEvent<HTMLElement>, { title, over, drop }: Dragged) {
  const row = down.currentTarget;
  if (dragging || down.button !== 0 || (down.target as Element).closest("input, [popover], [popovertarget]")) return;
  const touch = down.pointerType !== "mouse";
  const scroller = row.closest<HTMLElement>("[data-scrolls]");
  let [x, y] = [down.clientX, down.clientY];
  let ghost: HTMLElement | undefined;
  let marked: HTMLElement | undefined;
  let where: Where | null = null;
  let frame = 0;

  const unmark = () => {
    delete marked?.dataset.over;
    marked = undefined;
    where = null;
  };
  const look = () => {
    unmark();
    // The innermost place that takes it: a row in a folder first, and then the folder.
    for (let onto = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]"); onto; onto = onto.parentElement?.closest<HTMLElement>("[data-drop]")) {
      const { top, height } = onto.getBoundingClientRect();
      const here = over(onto.dataset, y > top + height / 2);
      if (here === undefined) continue;
      if (here) [marked, where, onto.dataset.over] = [onto, here, here];
      return;
    }
  };
  const scroll = () => {
    frame = requestAnimationFrame(scroll);
    if (!scroller) return;
    const { top, bottom } = scroller.getBoundingClientRect();
    const speed = y < top + EDGE ? y - top - EDGE : y > bottom - EDGE ? y - bottom + EDGE : 0;
    if (!speed) return;
    scroller.scrollTop += speed / 4;
    look();
  };
  const begin = () => {
    dragging = true;
    ghost = Object.assign(document.createElement("div"), { className: "dragged", textContent: title });
    // A dialog is drawn over everything that is not in it.
    (row.closest("dialog") ?? document.body).append(ghost);
    if (touch) navigator.vibrate?.(15);
    frame = requestAnimationFrame(scroll);
    follow();
  };
  const follow = () => {
    ghost!.style.translate = `${x}px ${y}px`;
    look();
  };
  const hold = touch ? setTimeout(begin, HOLD) : undefined;

  const end = (dropped: boolean) => {
    clearTimeout(hold);
    cancelAnimationFrame(frame);
    listeners.abort();
    const [onto, how] = [marked, where];
    unmark();
    ghost?.remove();
    if (!dragging) return;
    // A click that comes with letting go would open the chat. There is none when that is over something else.
    const swallow = (event: Event) => event.stopPropagation();
    addEventListener("click", swallow, { capture: true });
    setTimeout(() => {
      removeEventListener("click", swallow, { capture: true });
      dragging = false;
    }, CLICK);
    if (dropped && onto && how) drop(onto.dataset, how);
  };
  const listeners = new AbortController();
  const on = <K extends keyof WindowEventMap>(name: K, listener: (event: WindowEventMap[K]) => void) => addEventListener(name, listener, { signal: listeners.signal, capture: true });
  on("pointermove", (event) => {
    if (event.pointerId !== down.pointerId) return;
    const moved = Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > FAR;
    if (!dragging && touch && moved) return end(false);
    [x, y] = [event.clientX, event.clientY];
    if (dragging) follow();
    else if (moved) begin();
  });
  on("pointerup", (event) => event.pointerId === down.pointerId && end(true));
  on("pointercancel", () => end(false));
  on("keydown", (event) => {
    if (event.key !== "Escape" || !dragging) return;
    event.stopPropagation();
    end(false);
  });
  // Holding a finger still also asks for a menu.
  on("contextmenu", (event) => touch && event.preventDefault());
}
