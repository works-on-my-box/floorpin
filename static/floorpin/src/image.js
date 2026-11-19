// Подготовка картинки плана в браузере: до 2000 px по длинной стороне и не больше бюджета запроса (500 КБ у Forge).
import { canSendOriginal, encodingLadder, UPLOAD_BUDGET } from '../../../src/logic.js';

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

const toBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

const toBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

const baseName = (name) => (name || 'floor-plan').replace(/\.[^.]+$/, '').slice(0, 80) || 'floor-plan';

export async function readImage(file) {
  try {
    return await createImageBitmap(file);
  } catch (e) {
    throw new Error('This file is not an image Floorpin can read. Use a PNG, JPG or WebP file.');
  }
}

export async function preparePlan(file, bitmap) {
  const w = bitmap.width;
  const h = bitmap.height;
  if (canSendOriginal({ w, h, type: file.type, size: file.size })) {
    return { data: await toBase64(file), mime: file.type, w, h, bytes: file.size, fileName: `${baseName(file.name)}.${EXT[file.type]}` };
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  for (const step of encodingLadder(w, h)) {
    canvas.width = step.w;
    canvas.height = step.h;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, step.w, step.h);
    ctx.drawImage(bitmap, 0, 0, step.w, step.h);
    let blob = await toBlob(canvas, step.type, step.quality);
    if (blob && blob.type !== step.type) blob = await toBlob(canvas, 'image/jpeg', step.quality); // браузер без WebP
    if (blob && blob.size <= UPLOAD_BUDGET && EXT[blob.type]) {
      return { data: await toBase64(blob), mime: blob.type, w: step.w, h: step.h, bytes: blob.size, fileName: `${baseName(file.name)}.${EXT[blob.type]}` };
    }
  }
  throw new Error('This image is too detailed to upload. Try a simpler or smaller plan.');
}
