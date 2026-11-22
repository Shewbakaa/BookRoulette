import { normalizeIsbn } from './isbn';

/** Error thrown/rejected by startScanner; `code` drives the friendly message. */
export class CameraError extends Error {
  constructor(public code: 'denied' | 'insecure' | 'nocamera' | 'busy' | 'unknown', message?: string) {
    super(message ?? code);
    this.name = 'CameraError';
  }
}

/** Maps anything thrown while starting the camera to a CameraError code. */
export function classifyCameraError(err: unknown): CameraError {
  if (err instanceof CameraError) return err;
  const name = (err as { name?: string } | null)?.name ?? '';
  const text = `${name} ${String((err as { message?: string } | null)?.message ?? err)}`.toLowerCase();
  if (/notallowed|permission|denied|security/.test(text)) return new CameraError('denied', text);
  if (/notfound|overconstrained|devicesnotfound|no camera|requested device not found/.test(text)) return new CameraError('nocamera', text);
  if (/notreadable|trackstart|could not start|in use/.test(text)) return new CameraError('busy', text);
  if (/secure|https|not supported|getusermedia|mediadevices/.test(text)) return new CameraError('insecure', text);
  return new CameraError('unknown', text);
}

/** Friendly, non-technical copy for each camera problem. */
export function cameraErrorMessage(err: unknown): string {
  switch (classifyCameraError(err).code) {
    case 'denied': return 'Camera access is off. You can allow it in Settings › Safari › Camera, or just type the book in.';
    case 'insecure': return 'The camera only works over a secure (https) connection. You can type the book in instead.';
    case 'nocamera': return 'No camera found on this device. You can type the book in instead.';
    case 'busy': return 'The camera is busy in another app. Close it and try again, or type the book in.';
    default: return 'Couldn’t start the camera. You can type the book in instead.';
  }
}

/**
 * Turns raw decodes into at most one ISBN callback. Non-ISBN codes (price add-ons, UPCs)
 * return false and are ignored, so scanning carries on.
 */
export function makeDecodeHandler(onIsbn: (isbn: string) => void): (text: string) => boolean {
  let done = false;
  return (text: string): boolean => {
    if (done) return false;
    const isbn = normalizeIsbn(text);
    if (!isbn) return false;
    done = true;
    onIsbn(isbn);
    return true;
  };
}

let seq = 0;

/**
 * Back camera at high resolution. iPhone lenses can't focus on a barcode held close, so the
 * book is held further back; the extra pixels keep a small barcode readable from there.
 */
export function scanVideoConstraints(): MediaTrackConstraints {
  return { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };
}

/** Book barcodes only (ISBNs are EAN-13; some books carry UPC-A/EAN-8 as well). */
async function barcodeReader(hostId: string) {
  const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
  return new Html5Qrcode(hostId, {
    verbose: false,
    formatsToSupport: [
      Html5QrcodeSupportedFormats.EAN_13,
      Html5QrcodeSupportedFormats.EAN_8,
      Html5QrcodeSupportedFormats.UPC_A,
    ],
    useBarCodeDetectorIfSupported: false, // ZXing everywhere (no native BarcodeDetector).
  });
}

/**
 * Starts the back camera inside `el` and calls `onIsbn` once with a normalized ISBN-13.
 * The camera is released automatically after a valid ISBN; the returned stop fn is idempotent
 * and always releases it. Rejects with a CameraError when the camera can't be used.
 */
export async function startScanner(el: HTMLElement, onIsbn: (isbn: string) => void): Promise<() => Promise<void>> {
  if (typeof window !== 'undefined' && window.isSecureContext === false) throw new CameraError('insecure');
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraError('insecure', 'mediaDevices unavailable');

  if (!el.id) el.id = `scan-${++seq}`;
  const qr = await barcodeReader(el.id);

  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      try { if (qr.isScanning) await qr.stop(); } catch { /* already stopped */ }
      try { qr.clear(); } catch { /* ignore */ }
    })();
    return stopping;
  };

  const handle = makeDecodeHandler((isbn) => {
    void stop();
    onIsbn(isbn);
  });

  try {
    await qr.start(
      { facingMode: 'environment' },
      {
        fps: 10,
        videoConstraints: scanVideoConstraints(), // overrides the facingMode argument above
        // Wide, short box: barcodes are horizontal strips.
        qrbox: (w: number, h: number) => ({
          width: Math.max(50, Math.floor(w * 0.86)),
          height: Math.max(50, Math.floor(Math.min(h * 0.5, w * 0.45))),
        }),
      },
      (text) => { handle(text); },
      () => { /* per-frame "not found" noise */ },
    );
  } catch (err) {
    await stop();
    throw classifyCameraError(err);
  }
  return stop;
}

/** One attempt at reading a photo: downscale to `maxW` (Infinity = as taken) and/or turn it. */
export interface DecodePass { maxW: number; rotate: 0 | 90 }

/** Fast first, then a sideways barcode, then full resolution for tiny barcodes. */
const PHOTO_PASSES: DecodePass[] = [
  { maxW: 2000, rotate: 0 },
  { maxW: 2000, rotate: 90 },
  { maxW: Infinity, rotate: 0 },
];

/**
 * Reads an ISBN barcode from a photo taken with the iPhone Camera (which can focus close up).
 * Tries each pass until one yields an ISBN; price/UPC codes are skipped. Never throws.
 */
export async function readPhotoIsbn(
  file: File,
  decode: (file: File, pass: DecodePass) => Promise<string | null> = decodePhoto,
): Promise<string | null> {
  for (const pass of PHOTO_PASSES) {
    try {
      const isbn = normalizeIsbn((await decode(file, pass)) ?? '');
      if (isbn) return isbn;
    } catch { /* try the next pass */ }
  }
  return null;
}

/** Redraws the photo smaller and/or rotated; returns it untouched for a full-size upright pass. */
async function preparePhoto(file: File, { maxW, rotate }: DecodePass): Promise<File> {
  if (maxW === Infinity && rotate === 0) return file;
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxW / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = rotate ? h : w;
  canvas.height = rotate ? w : h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return file;
  if (rotate) {
    ctx.translate(h, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
  return blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file;
}

async function decodePhoto(file: File, pass: DecodePass): Promise<string | null> {
  const img = await preparePhoto(file, pass);
  const host = document.createElement('div');
  host.id = `scan-photo-${++seq}`;
  host.hidden = true;
  document.body.append(host);
  try {
    const qr = await barcodeReader(host.id);
    try { return await qr.scanFile(img, false); } catch { return null; } finally { try { qr.clear(); } catch { /* ignore */ } }
  } finally {
    host.remove();
  }
}
