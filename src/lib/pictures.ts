import { rememberThumbnail } from "../components/Attachment";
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

/** Saves pictures from this device on the PC, and returns where they went. */
export const savePictures = (files: Iterable<File>) =>
  Promise.all(
    [...files]
      .filter((file) => file.type.startsWith("image/"))
      .map(async (file) => {
        const small = await shrink(file);
        const path = await api.saveImage(await small.arrayBuffer());
        const reader = new FileReader();
        reader.onload = () => rememberThumbnail(path, reader.result as string);
        reader.readAsDataURL(small);
        return path;
      }),
  );
