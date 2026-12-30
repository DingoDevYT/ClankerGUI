import { ABILITIES, CALLS, FONT_USES, FONTS, LAYOUT, LIMITS, PARTS, SLOTS, TOKENS } from "./spec.ts";

const table = (head: string[], rows: string[][]) => [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
const code = (text: string) => `\`${text}\``;

interface Rule {
  about: string;
  start: string | number | boolean;
  choices?: Record<string, string>;
  min?: number;
  max?: number;
  unit?: string;
  letters?: number;
}

function values({ choices, min, max, unit, letters }: Rule) {
  if (choices) return Object.entries(choices).map(([id, about]) => (id === about ? code(`"${id}"`) : `${code(`"${id}"`)}: ${about}`)).join("; ");
  if (min !== undefined) return `number from ${min} to ${max}, in ${unit}`;
  return letters ? `text, up to ${letters} letters` : "`true` or `false`";
}

/** Every list in the guide, made from the same source as the checks. */
const LISTS: Record<string, string> = {
  limits: LIMITS,
  tokens: table(["Token", "Where it shows", "Dark, normally", "Light, normally"], Object.entries(TOKENS).map(([name, t]) => [code(name), t.about, code(t.dark), code(t.light)])),
  layout: table(["Name", "What it does", "Values", "Normally"], Object.entries(LAYOUT as Record<string, Rule>).map(([name, rule]) => [code(name), rule.about, values(rule), code(JSON.stringify(rule.start))])),
  fontUses: table(["Name", "Used for", "Normally"], Object.entries(FONT_USES).map(([name, { about, start }]) => [code(name), about, start in FONTS ? code(`"${start}"`) : start])),
  fonts: table(["Font", "Character"], Object.entries(FONTS).map(([name, { about }]) => [code(`"${name}"`), about])),
  parts: table(["Part", "What it is"], Object.entries(PARTS).map(([name, about]) => [code(name), about])),
  slots: table(["Slot", "Where", "Room"], Object.entries(SLOTS as Record<string, { about: string; height: number; width?: number }>).map(([name, { about, height, width }]) => [code(name), about, height ? `up to ${height} high${width ? ` and ${width} wide` : ", as wide as its place"}` : "all of it"])),
  calls: table(["Call", "What it does", "Needs"], Object.values(CALLS).map(({ use, about, needs }) => [code(use), about, needs ? code(needs) : "nothing"])),
  abilities: table(["Ability", "What the owner is asked"], Object.entries(ABILITIES).map(([name, about]) => [code(name), about])),
};

/** Puts the lists in place of their names. An unknown name is a mistake in the guide. */
export const fillIn = (guide: string) =>
  guide.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!LISTS[name]) throw new Error(`The guide asks for a list called ${name}, which does not exist.`);
    return LISTS[name];
  });

export const listNames = Object.keys(LISTS);
