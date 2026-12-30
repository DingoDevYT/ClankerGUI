import { rememberPicture } from "../components/Attachment";
import { api } from "./api";

const MAX_SIDE = 2000;
/** The largest picture Claude accepts. */
const MAX_BYTES = 3_750_000;

/** Shrinks big screenshots, since the model sees them at a limited size anyway. */
async function shrink(file: Blob) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= MAX_BYTES) return file;
  const canvas = new OffscreenCanvas(bitmap.width * scale, bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const sharp = await canvas.convertToBlob({ type: "image/png" });
  return sharp.size <= MAX_BYTES ? sharp : canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 });
}

const FACE = 128;

/** The middle of a picture as a small square, in an address of its own. */
export async function squarePicture(file: Blob) {
  const bitmap = await createImageBitmap(file).catch(() => Promise.reject("That is not a picture this app can read."));
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = FACE;
  const brush = canvas.getContext("2d")!;
  brush.imageSmoothingQuality = "high";
  brush.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, FACE, FACE);
  return canvas.toDataURL("image/webp", 0.9);
}

/** Saves pictures from this device on the PC, and returns where they went. */
export const savePictures = (files: Iterable<File>) =>
  Promise.all(
    [...files]
      .filter((file) => file.type.startsWith("image/"))
      .map(async (file) => {
        const small = await shrink(file);
        const path = await api.saveImage(await small.arrayBuffer());
        rememberPicture(path, small);
        return path;
      }),
  );
