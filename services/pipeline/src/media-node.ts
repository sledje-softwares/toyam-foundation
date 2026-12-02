// Node-only media for the container path (D38): sharp resizer and the pdf.js / @napi-rs/canvas loaders. The edge
// function (D76) never imports this file: Supabase Edge Functions have no native libraries.
import type { ImageResizer, PdfTools } from './media.ts';
import { createPdfTools } from './media.ts';

// Pixel cap: a 100 MP image is far above any phone camera; refuses decompression bombs.
const MAX_INPUT_PIXELS = 100_000_000;

export function createSharpResizer(): ImageResizer {
  let mod: Promise<any> | null = null;
  return {
    async toJpeg(bytes, longEdge) {
      mod ??= import('sharp').then((m) => m.default ?? m);
      const sharp = await mod;
      const { data, info } = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, sequentialRead: true })
        .rotate()                                               // apply EXIF orientation, then drop metadata
        .resize({ width: longEdge, height: longEdge, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer({ resolveWithObject: true });
      return { bytes: new Uint8Array(data), width: info.width, height: info.height };
    },
  };
}

/** pdf.js text layer and first-page render (@napi-rs/canvas; null when it is missing) for Node. */
export function createNodePdfTools(): PdfTools {
  return createPdfTools({
    loadPdfjs: () => import('pdfjs-dist/legacy/build/pdf.mjs'),
    loadCanvas: () => import('@napi-rs/canvas'),
  });
}
