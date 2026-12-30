import { type Color, type Form, type Mood, PLATES } from "./forms.ts";

/** Plates plus the visor. The two eyes ride on the visor rather than moving alone. */
const PIECES = PLATES + 1;
const VISOR = PLATES;
/** Per piece: eight corner coordinates, a corner radius, then red, green and blue. */
const STRIDE = 12;
const STIFFNESS = 210;
const DAMPING = 17;
const STAGGER = 0.022;

type Palette = Record<Color, [number, number, number]>;
const DARK: Palette = {
  main: [246, 196, 69],
  deep: [201, 138, 36],
  pale: [246, 236, 214],
  ink: [35, 32, 29],
  hot: [232, 111, 69],
};
/** Body colours: a name, the light plate, then the dark plate. Saved by position, so add new ones at the end. */
const TINTS: [string, Palette["main"], Palette["deep"]][] = [
  ["Yellow", DARK.main, DARK.deep],
  ["Sky", [120, 188, 242], [68, 130, 196]],
  ["Green", [126, 211, 162], [66, 156, 110]],
  ["Pink", [244, 152, 178], [194, 96, 128]],
  ["Purple", [184, 158, 244], [130, 102, 196]],
  ["Orange", [240, 138, 98], [188, 88, 54]],
  ["Teal", [98, 206, 208], [44, 148, 154]],
  ["Lime", [190, 212, 96], [138, 160, 52]],
  ["Silver", [206, 210, 218], [140, 146, 160]],
  ["Caramel", [214, 162, 116], [160, 108, 68]],
  ["Red", [228, 90, 90], [172, 50, 56]],
  ["Blue", [94, 130, 236], [58, 86, 180]],
  ["Forest", [78, 158, 98], [44, 108, 64]],
  ["Magenta", [214, 92, 196], [154, 54, 142]],
  ["Brown", [156, 112, 86], [108, 74, 54]],
  ["Graphite", [116, 121, 133], [74, 78, 90]],
];
/** How many of them are given out by themselves; the others have to be picked. */
export const TINT_COUNT = 10;
export const TINT_NAMES = TINTS.map(([name]) => name);
export const tintColor = (tint: number) => `rgb(${TINTS[tint % TINTS.length][1].join(" ")})`;

function paletteFor(light: boolean, tint: number): Palette {
  const [, main, deep] = TINTS[tint % TINTS.length];
  // Cream plates would vanish on a light page.
  return { ...DARK, main, deep, pale: light ? [205, 189, 158] : DARK.pale };
}

const EYE = "rgb(150 240 214)";

/** Eye width and height as a share of the visor, and an outward lean in degrees. */
const EYES: Record<Mood, [number, number, number]> = {
  calm: [0.15, 0.5, 0],
  happy: [0.25, 0.2, -28],
  focused: [0.25, 0.27, 16],
  worried: [0.16, 0.38, -20],
  asleep: [0.22, 0.13, 0],
  wide: [0.19, 0.62, 0],
};

const CURVE = 0.5523;

/** A closed four-cornered path with rounded corners; a square with radius = half its side is a circle. */
export function roundedPath(p: ArrayLike<number>, radius: number, start = 0): string {
  let path = "";
  for (let i = 0; i < 4; i++) {
    const [x, y] = [p[start + i * 2], p[start + i * 2 + 1]];
    const side = (j: number) => {
      const k = start + (j % 4) * 2;
      const [dx, dy] = [p[k] - x, p[k + 1] - y];
      const length = Math.hypot(dx, dy) || 1e-6;
      return { dx: dx / length, dy: dy / length, length };
    };
    const [before, after] = [side(i + 3), side(i + 1)];
    const r = Math.max(0, Math.min(radius, before.length / 2, after.length / 2));
    const at = (s: { dx: number; dy: number }, d: number) =>
      `${(x + s.dx * d).toFixed(2)} ${(y + s.dy * d).toFixed(2)}`;
    const c = r * (1 - CURVE);
    path += `${i ? "L" : "M"}${at(before, r)}C${at(before, c)} ${at(after, c)} ${at(after, r)}`;
  }
  return `${path}Z`;
}

type Eyes = [width: number, height: number, lean: number, lookX: number, lookY: number];

/** Eyes are placed on wherever the visor is right now, so they never slip off it. */
function eyePoints(v: ArrayLike<number>, side: -1 | 1, eyes: Eyes, blink: number): number[] {
  const [cx, cy] = [(v[0] + v[4]) / 2, (v[1] + v[5]) / 2];
  const [wx, wy] = [v[2] - v[0], v[3] - v[1]];
  const reach = Math.min(Math.hypot(wx, wy), 50);
  const tall = Math.min(Math.hypot(v[6] - v[0], v[7] - v[1]), 30);
  const turn = Math.atan2(wy, wx);
  const [ew, eh, lean, lookX, lookY] = eyes;
  const [w, h] = [(ew * reach) / 2, Math.max(1.6, eh * tall * blink) / 2];
  const ox = side * reach * 0.23 + lookX * reach * 0.07;
  const oy = lookY * tall * 0.12;
  const x = cx + ox * Math.cos(turn) - oy * Math.sin(turn);
  const y = cy + ox * Math.sin(turn) + oy * Math.cos(turn);
  const a = turn - (side * lean * Math.PI) / 180;
  const corner = (dx: number, dy: number) => [
    x + dx * Math.cos(a) - dy * Math.sin(a),
    y + dx * Math.sin(a) + dy * Math.cos(a),
  ];
  return [corner(-w, -h), corner(w, -h), corner(w, h), corner(-w, h)].flat();
}

function pose(form: Form, palette: Palette): Float64Array {
  const out = new Float64Array(PIECES * STRIDE);
  [...form.plates, form.visor].forEach((p, i) =>
    out.set([...p.points, p.radius, ...(i === VISOR ? DARK.ink : palette[p.color])], i * STRIDE),
  );
  return out;
}

export interface Frame {
  paths: string[];
  fills: string[];
  eyes: [string, string];
  rim: string;
  /** Degrees to turn the plates around the middle. */
  spin: number;
  /** Degrees to lean the whole character. */
  tilt: number;
}

/** Moves the pieces from form to form with springs. Drawing is left to the caller. */
export class MascotEngine {
  private at: Float64Array;
  private speed: Float64Array;
  private goal: Float64Array;
  private since = 10;
  private clock = 0;
  private spin = 0;
  private tilt = 0;
  private blinkAt = 2;
  private look: [number, number] = [0, 0];
  private eyes: Eyes;
  private form: Form;
  private palette: Palette;

  constructor(form: Form, light = false, tint = 0) {
    this.form = form;
    this.palette = paletteFor(light, tint);
    this.eyes = [...EYES[form.mood], 0, 0];
    this.goal = pose(form, this.palette);
    this.at = this.goal.slice();
    this.speed = new Float64Array(this.at.length);
    this.tilt = form.tilt ?? 0;
  }

  become(form: Form) {
    if (form === this.form) return;
    this.form = form;
    this.since = 0;
    // A small inward kick, so the pieces snap together before they fold out.
    for (let i = 0; i < VISOR * STRIDE; i++) if (i % STRIDE < 8) this.speed[i] -= this.at[i] * 5;
  }

  recolor(light: boolean, tint = 0) {
    this.palette = paletteFor(light, tint);
  }

  /** Where to look, each from -1 to 1. */
  lookAt(x: number, y: number) {
    this.look = [x, y];
  }

  step(seconds: number): Frame {
    let left = Math.min(seconds, 0.1);
    while (left > 0) {
      const dt = Math.min(left, 1 / 120);
      this.advance(dt);
      left -= dt;
    }
    return this.frame();
  }

  private advance(dt: number) {
    const { form } = this;
    this.clock += dt;
    this.since += dt;
    if (this.clock > this.blinkAt + 0.13) this.blinkAt = this.clock + 1.8 + Math.random() * 3.5;
    this.goal = pose(form, this.palette);
    const eyes = [...EYES[form.mood], ...this.look];
    for (let i = 0; i < 5; i++) this.eyes[i] += (eyes[i] - this.eyes[i]) * Math.min(1, dt * 14);
    for (const i of form.flicker ?? []) {
      const amount = 0.5 + 0.5 * Math.sin(this.clock * 13 + i * 2.1);
      const o = i * STRIDE;
      for (const [near, far] of [[1, 7], [3, 5]]) {
        this.goal[o + far] += (this.goal[o + far] - this.goal[o + near]) * 0.35 * (amount - 0.5);
      }
    }
    for (let piece = 0; piece < PIECES; piece++) {
      if (this.since < piece * STAGGER) continue;
      for (let i = piece * STRIDE; i < (piece + 1) * STRIDE; i++) {
        this.speed[i] += (STIFFNESS * (this.goal[i] - this.at[i]) - DAMPING * this.speed[i]) * dt;
        this.at[i] += this.speed[i] * dt;
      }
    }
    if (form.spin) this.spin += form.spin * dt;
    else this.spin += (Math.round(this.spin / 360) * 360 - this.spin) * Math.min(1, dt * 9);
    const tilt = (form.tilt ?? 0) + (form.swing ?? 0) * Math.sin(this.clock * 3.2);
    this.tilt += (tilt - this.tilt) * Math.min(1, dt * 10);
  }

  private frame(): Frame {
    const paths: string[] = [];
    const fills: string[] = [];
    for (let i = 0; i < this.at.length; i += STRIDE) {
      paths.push(roundedPath(this.at, this.at[i + 8], i));
      const channel = (c: number) => Math.round(Math.max(0, Math.min(255, this.at[i + c])));
      fills.push(`rgb(${channel(9)} ${channel(10)} ${channel(11)})`);
    }
    const blinking = this.clock > this.blinkAt && this.form.mood !== "asleep";
    const visor = this.at.subarray(VISOR * STRIDE);
    const eye = (side: -1 | 1) => roundedPath(eyePoints(visor, side, this.eyes, blinking ? 0.08 : 1), 5);
    return { paths, fills, eyes: [eye(-1), eye(1)], rim: `rgb(${this.palette.main.join(" ")})`, spin: this.spin, tilt: this.tilt };
  }
}

/** Builds the SVG once and returns a function that draws frames into it. */
export function mount(svg: SVGSVGElement): (frame: Frame) => void {
  svg.setAttribute("viewBox", "-54 -54 108 108");
  const make = (tag: string, parent: Element) =>
    parent.appendChild(document.createElementNS("http://www.w3.org/2000/svg", tag));
  svg.replaceChildren();
  const body = make("g", svg);
  const plates = make("g", body);
  const paths = Array.from({ length: PIECES }, (_, i) => make("path", i < VISOR ? plates : body));
  const eyes = [make("path", body), make("path", body)];
  for (const eye of eyes) eye.setAttribute("fill", EYE);
  paths[VISOR].setAttribute("stroke-width", "3.5");
  return (frame) => {
    body.setAttribute("transform", `rotate(${frame.tilt.toFixed(2)})`);
    plates.setAttribute("transform", `rotate(${frame.spin.toFixed(2)})`);
    paths.forEach((path, i) => {
      path.setAttribute("d", frame.paths[i]);
      path.setAttribute("fill", frame.fills[i]);
    });
    paths[VISOR].setAttribute("stroke", frame.rim);
    eyes.forEach((eye, i) => eye.setAttribute("d", frame.eyes[i]));
  };
}
