/**
 * Every form is the same twelve pieces: nine plates, a visor and two eyes.
 * Coordinates are in a 100 × 100 box centred on 0,0 with y pointing down. Plates are
 * drawn in order, then the visor and eyes on top, so the face survives every change.
 */
export type Color = "main" | "deep" | "pale" | "ink" | "hot";
export type Mood = "calm" | "happy" | "focused" | "worried" | "asleep" | "wide";

export interface Plate {
  /** Four corners, clockwise from top left. Repeating a corner makes a triangle. */
  points: number[];
  radius: number;
  color: Color;
}

export interface Form {
  plates: Plate[];
  visor: Plate;
  mood: Mood;
  /** Leans the whole character, in degrees. */
  tilt?: number;
  /** Turns the plates around the visor, in degrees per second. */
  spin?: number;
  /** Rocks the whole character, in degrees either way. */
  swing?: number;
  /** Plates that flicker, such as flames and steam. */
  flicker?: number[];
}

export const PLATES = 9;

const box = (x: number, y: number, w: number, h: number, radius = 3, color: Color = "main", turn = 0): Plate => {
  const a = (turn * Math.PI) / 180;
  const corner = (dx: number, dy: number) => [
    x + dx * Math.cos(a) - dy * Math.sin(a),
    y + dx * Math.sin(a) + dy * Math.cos(a),
  ];
  const [l, t] = [w / 2, h / 2];
  return { points: [corner(-l, -t), corner(l, -t), corner(l, t), corner(-l, t)].flat(), radius, color };
};

const shape = (points: number[], radius = 3, color: Color = "main"): Plate => ({ points, radius, color });

const form = (visor: Plate, plates: Plate[], mood: Mood = "calm", extra: Partial<Form> = {}): Form => {
  const [x, y] = [0, 1].map((i) => (visor.points[i] + visor.points[i + 4]) / 2);
  const spare = Array.from({ length: PLATES - plates.length }, () => box(x, y, 8, 8, 4));
  return { visor, plates: [...spare, ...plates], mood, ...extra };
};

const around = <T>(count: number, make: (angle: number, index: number) => T) =>
  Array.from({ length: count }, (_, i) => make((i * 2 * Math.PI) / count - Math.PI / 2, i));

const starPoint = (a: number) => {
  const at = (angle: number, r: number) => [Math.cos(angle) * r, Math.sin(angle) * r];
  return shape([...at(a - 0.63, 22), ...at(a - 0.05, 44), ...at(a + 0.05, 44), ...at(a + 0.63, 22)], 2);
};

export const forms = {
  robot: form(box(0, -13, 38, 22, 9), [
    box(0, -36, 3, 12, 1.5, "deep"),
    box(0, -43, 8, 8, 4, "hot"),
    box(-9, 37, 11, 14, 4, "deep"),
    box(9, 37, 11, 14, 4, "deep"),
    box(-23, 15, 8, 22, 4, "deep", 14),
    box(23, 15, 8, 22, 4, "deep", -14),
    box(0, 18, 34, 28, 9),
    box(0, -13, 52, 36, 13),
    box(0, 21, 12, 5, 2.5, "pale"),
  ]),
  gear: form(
    box(0, 0, 38, 22, 9),
    [
      ...around(8, (a) => box(Math.cos(a) * 32, Math.sin(a) * 32, 15, 18, 4, "deep", (a * 180) / Math.PI + 90)),
      box(0, 0, 60, 60, 30),
    ],
    "focused",
    { spin: 70 },
  ),
  magnifier: form(
    box(-8, -8, 44, 44, 22),
    [box(27, 27, 12, 34, 6, "deep", -45), box(18, 18, 13, 7, 2, "pale", -45), box(-8, -8, 60, 60, 30)],
    "wide",
    { swing: 7 },
  ),
  book: form(
    box(0, -9, 38, 20, 9),
    [
      shape([-46, -24, 0, -16, 0, 36, -46, 28], 4),
      shape([0, -16, 46, -24, 46, 28, 0, 36], 4),
      shape([-41, -27, -1, -19, -1, 30, -41, 22], 3, "pale"),
      shape([1, -19, 41, -27, 41, 22, 1, 30], 3, "pale"),
      shape([-34, 6, -8, 11, -8, 14, -34, 9], 1.5, "deep"),
      shape([-34, 14, -16, 17.5, -16, 20.5, -34, 17], 1.5, "deep"),
      shape([8, 11, 34, 6, 34, 9, 8, 14], 1.5, "deep"),
      shape([8, 19, 26, 15.5, 26, 18.5, 8, 22], 1.5, "deep"),
      box(0, 6, 3, 50, 1.5, "deep"),
    ],
    "focused",
  ),
  pencil: form(
    box(0, -10, 38, 21, 9),
    [
      box(0, -41, 25, 12, 5, "hot"),
      box(0, -33, 27, 7, 1.5, "pale"),
      box(0, -7, 27, 46, 1.5),
      box(9, -7, 9, 46, 1, "deep"),
      shape([-13.5, 16, 13.5, 16, 4, 35, -4, 35], 1, "pale"),
      shape([-4, 35, 4, 35, 1, 43, -1, 43], 0.5, "hot"),
    ],
    "focused",
    { tilt: 24, swing: 5 },
  ),
  terminal: form(
    box(0, -9, 66, 42, 8),
    [
      box(0, 22, 14, 14, 2, "deep"),
      box(0, 31, 40, 7, 3.5, "deep"),
      box(0, -9, 80, 56, 11),
      box(-32, 14, 6, 3, 1.5, "hot"),
      box(-22, 41, 12, 6, 2, "pale"),
      box(-7.5, 41, 12, 6, 2, "pale"),
      box(7.5, 41, 12, 6, 2, "pale"),
      box(22, 41, 12, 6, 2, "pale"),
    ],
    "focused",
  ),
  rocket: form(
    box(0, -6, 34, 21, 9),
    [
      shape([-9, 31, 9, 31, 2, 50, -2, 50], 2, "hot"),
      shape([-5, 31, 5, 31, 1, 42, -1, 42], 1, "pale"),
      shape([-13, 4, -13, 27, -30, 36, -28, 18], 3, "deep"),
      shape([13, 4, 28, 18, 30, 36, 13, 27], 3, "deep"),
      box(0, 28, 19, 8, 2, "pale"),
      shape([-4, -48, 4, -48, 14.5, -22, -14.5, -22], 4, "deep"),
      box(0, 1, 32, 50, 11),
      box(0, 17, 12, 5, 2.5, "deep"),
    ],
    "happy",
    { tilt: 18, flicker: [1, 2] },
  ),
  submarine: form(
    box(8, 7, 36, 22, 9),
    [
      box(4, -30, 4, 20, 2, "pale"),
      box(9, -40, 15, 7, 3.5, "pale"),
      box(-2, -17, 26, 18, 5, "deep"),
      box(-43, 7, 6, 28, 3, "pale"),
      box(-37, 7, 10, 8, 2, "deep"),
      box(2, 7, 76, 38, 19),
      box(-23, 7, 9, 9, 4.5, "pale"),
      box(37, -22, 7, 7, 3.5, "pale"),
      box(42, -34, 5, 5, 2.5, "pale"),
    ],
    "wide",
    { swing: 4, flicker: [7, 8] },
  ),
  padlock: form(
    box(0, 7, 38, 22, 9),
    [
      box(-15, -20, 9, 28, 3, "pale"),
      box(15, -20, 9, 28, 3, "pale"),
      box(0, -34, 39, 11, 5.5, "pale"),
      box(0, 14, 60, 50, 12),
      box(0, 28, 7, 10, 3.5, "ink"),
      box(-23, 32, 5, 5, 2.5, "deep"),
      box(23, 32, 5, 5, 2.5, "deep"),
    ],
    "wide",
  ),
  star: form(
    box(0, 1, 36, 21, 9),
    [
      ...around(5, starPoint),
      box(0, 0, 40, 40, 20),
      box(-37, -30, 7, 7, 1, "pale", 45),
      box(38, -27, 5, 5, 1, "hot", 45),
      box(34, 36, 6, 6, 1, "pale", 45),
    ],
    "happy",
    { swing: 8, flicker: [6, 7, 8] },
  ),
  heap: form(
    box(-3, 4, 38, 22, 9, "ink", -13),
    [
      box(34, 12, 3, 16, 1.5, "deep", 38),
      box(41, 3, 8, 8, 4, "hot"),
      box(-4, 5, 52, 34, 13, "main", -13),
      box(-30, 38, 11, 20, 4, "deep", 80),
      box(31, 39, 11, 22, 4, "deep", 97),
      box(-15, 29, 8, 26, 4, "deep", 66),
      box(17, 28, 8, 24, 4, "deep", -58),
      box(2, 36, 38, 18, 7, "main", 5),
      box(8, 36, 12, 5, 2.5, "pale", 5),
    ],
    "worried",
  ),
  crate: form(
    box(0, 10, 38, 16, 8),
    [
      box(0, 10, 62, 50, 7),
      box(0, -13, 70, 10, 3, "deep"),
      box(0, 34, 70, 10, 3, "deep"),
      box(-30, -13, 4, 4, 2, "pale"),
      box(30, -13, 4, 4, 2, "pale"),
      box(-30, 34, 4, 4, 2, "pale"),
      box(30, 34, 4, 4, 2, "pale"),
      box(26, -30, 6, 6, 1, "pale", 12),
      box(36, -43, 8, 8, 1.5, "pale", -10),
    ],
    "asleep",
    { flicker: [7, 8] },
  ),
  gamepad: form(
    box(0, -3, 32, 21, 9),
    [
      box(-24, -18, 22, 12, 5, "deep"),
      box(24, -18, 22, 12, 5, "deep"),
      box(-31, 16, 22, 36, 11, "main", 16),
      box(31, 16, 22, 36, 11, "main", -16),
      box(0, 1, 80, 38, 17),
      box(-28, 2, 14, 5, 1.5, "ink"),
      box(-28, 2, 5, 14, 1.5, "ink"),
      box(24, 6, 7, 7, 3.5, "hot"),
      box(32, -2, 7, 7, 3.5, "pale"),
    ],
    "happy",
    { swing: 6 },
  ),
  camera: form(
    box(0, 6, 32, 32, 16),
    [
      box(-25, -22, 14, 9, 3, "hot"),
      shape([-13, -31, 13, -31, 18, -16, -18, -16], 4, "deep"),
      box(0, 6, 80, 52, 11),
      box(0, 6, 80, 16, 1, "deep"),
      box(0, 6, 46, 46, 23, "pale"),
      box(29, -12, 12, 7, 2, "pale"),
    ],
    "wide",
  ),
  bell: form(
    box(0, -3, 36, 21, 9),
    [
      box(0, 35, 14, 13, 6.5, "hot"),
      box(0, -35, 11, 11, 5.5, "deep"),
      box(0, -8, 48, 48, 24),
      shape([-24, -8, 24, -8, 31, 25, -31, 25], 3),
      box(0, 26, 72, 9, 4.5, "deep"),
      box(-41, -16, 4, 14, 2, "pale", 18),
      box(41, -16, 4, 14, 2, "pale", -18),
    ],
    "wide",
    { swing: 13, flicker: [7, 8] },
  ),
  mug: form(
    box(-5, 10, 36, 21, 9),
    [
      box(-15, -33, 4, 13, 2, "pale", 12),
      box(-4, -36, 4, 15, 2, "pale", -10),
      box(7, -33, 4, 13, 2, "pale", 12),
      box(27, -1, 18, 7, 3.5, "deep"),
      box(27, 20, 18, 7, 3.5, "deep"),
      box(34, 9.5, 7, 28, 3.5, "deep"),
      shape([-31, -16, 21, -16, 17, 35, -27, 35], 9),
      box(-5, -15, 44, 6, 3, "deep"),
      box(-5, 39, 66, 6, 3, "pale"),
    ],
    "happy",
    { flicker: [0, 1, 2] },
  ),
  hourglass: form(
    box(0, 0, 36, 20, 9),
    [
      shape([-25, -36, 25, -36, 5, 2, -5, 2], 4, "pale"),
      shape([-5, -2, 5, -2, 25, 36, -25, 36], 4, "pale"),
      shape([-17, -25, 17, -25, 5, -3, -5, -3], 2, "hot"),
      shape([-5, 20, 5, 20, 20, 34, -20, 34], 2, "hot"),
      box(-27, 0, 5, 72, 2.5, "deep"),
      box(27, 0, 5, 72, 2.5, "deep"),
      box(0, -39, 66, 10, 5),
      box(0, 39, 66, 10, 5),
    ],
    "calm",
  ),
  cat: form(
    box(-6, -8, 38, 21, 9),
    [
      box(31, 14, 8, 36, 4, "deep", 24),
      box(39, -4, 8, 14, 4, "pale", -8),
      shape([-30, -42, -25, -42, -9, -22, -31, -18], 3, "deep"),
      shape([13, -42, 18, -42, 19, -18, -3, -22], 3, "deep"),
      box(2, 24, 44, 34, 15),
      box(-6, -8, 54, 37, 16),
      box(-14, 39, 13, 9, 4.5, "pale"),
      box(4, 39, 13, 9, 4.5, "pale"),
      box(-6, 9, 6, 4, 2, "hot"),
    ],
    "calm",
    { swing: 3 },
  ),
} satisfies Record<string, Form>;

export type FormName = keyof typeof forms;
