import { contrast } from "./check";
import type { Part } from "./spec";

/** Parts nobody can do without. The sidebar's last row is where Settings is. */
const NEEDED: Part[] = ["new-chat", "chats", "sidebar-bottom", "messages", "message-input", "send", "stop", "start"];
const READ: Part[] = ["title", "chat-title", "project-name", "new-chat", "bubble", "answer", "step", "status", "summary", "question", "message-input", "code"];

const brush = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;

/** Any CSS colour as #rrggbb and how solid it is, by painting it. */
function paint(colour: string): [hex: string, alpha: number] {
  brush.clearRect(0, 0, 1, 1);
  brush.fillStyle = colour;
  brush.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = brush.getImageData(0, 0, 1, 1).data;
  return [`#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`, a / 255];
}

/** The plain colour behind an element, or null if a picture or gradient makes that a matter of place. */
function behind(element: Element): string | null {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { backgroundColor, backgroundImage } = getComputedStyle(at);
    if (backgroundImage !== "none") return null;
    const [hex, alpha] = paint(backgroundColor);
    if (alpha > 0.98) return hex;
    if (alpha > 0.02) return null;
  }
  return null;
}

/** Looks at the app as it is drawn, for what no reading of the files can tell. */
export function lookOver(app: Element): string[] {
  const problems: string[] = [];
  const screen = app.getBoundingClientRect();
  const find = (part: Part) => [...app.querySelectorAll<HTMLElement>(`[data-part="${part}"]`)].find((e) => !e.closest("dialog:not([open])"));
  for (const part of NEEDED) {
    const element = find(part);
    if (!element) continue;
    const { width, height, left, right, top, bottom } = element.getBoundingClientRect();
    const inside = right > screen.left + 8 && left < screen.right - 8 && bottom > screen.top + 4 && top < screen.bottom - 4;
    const seen = element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && getComputedStyle(element).pointerEvents !== "none";
    if (!seen || !inside || width < 12 || height < 12) problems.push(`The part “${part}” cannot be seen or used any more. The owner needs it, so bring it back.`);
  }
  for (const part of READ) {
    const element = find(part);
    if (!element?.checkVisibility() || !element.getClientRects().length) continue;
    const back = behind(element);
    const [text, alpha] = paint(getComputedStyle(element).color);
    if (!back || (alpha > 0.98 && contrast(text, back) >= 4.4)) continue;
    problems.push(`Hard to read right now, in ${document.documentElement.dataset.theme}: the text of “${part}” is ${text} on ${back}, a contrast of ${Math.floor(contrast(text, back) * 10) / 10}. It needs 4.5.`);
  }
  if (app.scrollWidth > app.clientWidth + 1) problems.push("Something is wider than the window. Check fixed widths, also for a phone 360 pixels wide.");
  return problems;
}
