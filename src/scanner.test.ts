import { describe, it, expect, vi } from 'vitest';
import { makeDecodeHandler, classifyCameraError, cameraErrorMessage, CameraError, startScanner, scanVideoConstraints, readPhotoIsbn } from './scanner';

describe('makeDecodeHandler', () => {
  it('ignores non-ISBN barcodes and fires once for the first ISBN', () => {
    const on = vi.fn();
    const h = makeDecodeHandler(on);
    expect(h('036000291452')).toBe(false); // UPC-A grocery code
    expect(h('51299')).toBe(false); // price add-on
    expect(on).not.toHaveBeenCalled();
    expect(h('9780441172719')).toBe(true);
    expect(h('9780547928227')).toBe(false);
    expect(on).toHaveBeenCalledTimes(1);
    expect(on).toHaveBeenCalledWith('9780441172719');
  });
});

describe('camera errors', () => {
  it('classifies common getUserMedia failures', () => {
    expect(classifyCameraError({ name: 'NotAllowedError', message: 'Permission denied' }).code).toBe('denied');
    expect(classifyCameraError('Error getting userMedia, error = NotAllowedError: x').code).toBe('denied');
    expect(classifyCameraError({ name: 'NotFoundError' }).code).toBe('nocamera');
    expect(classifyCameraError({ name: 'NotReadableError' }).code).toBe('busy');
    expect(classifyCameraError(new CameraError('insecure')).code).toBe('insecure');
    expect(classifyCameraError(42).code).toBe('unknown');
  });

  it('always yields a friendly message', () => {
    for (const e of [null, undefined, 'x', { name: 'NotAllowedError' }, new CameraError('insecure')]) {
      expect(cameraErrorMessage(e)).toMatch(/type the book in/);
    }
  });

  it('startScanner rejects (not throws synchronously) when the camera API is missing', async () => {
    // jsdom has no navigator.mediaDevices
    await expect(startScanner(document.createElement('div'), () => {})).rejects.toBeInstanceOf(CameraError);
  });
});

describe('camera settings', () => {
  it('asks for the back camera at high resolution so small barcodes have enough pixels', () => {
    const v = scanVideoConstraints();
    expect(v.facingMode).toEqual({ ideal: 'environment' });
    expect(v.width).toEqual({ ideal: 1920 });
    expect(v.height).toEqual({ ideal: 1080 });
  });
});

describe('readPhotoIsbn', () => {
  const photo = new File(['x'], 'barcode.jpg', { type: 'image/jpeg' });

  it('returns the first ISBN found across decode passes', async () => {
    const decode = vi.fn()
      .mockResolvedValueOnce(null) // downscaled, upright: nothing
      .mockResolvedValueOnce('978-0-441-17271-9'); // rotated 90°
    expect(await readPhotoIsbn(photo, decode)).toBe('9780441172719');
    expect(decode).toHaveBeenCalledTimes(2);
    expect(decode.mock.calls[1][1]).toMatchObject({ rotate: 90 });
  });

  it('ignores price/UPC codes and gives null when no ISBN is readable', async () => {
    const decode = vi.fn().mockResolvedValue('036000291452');
    expect(await readPhotoIsbn(photo, decode)).toBeNull();
    expect(decode.mock.calls.length).toBeGreaterThanOrEqual(3); // tried every pass
  });

  it('never throws when decoding fails', async () => {
    const decode = vi.fn().mockRejectedValue(new Error('bad image'));
    expect(await readPhotoIsbn(photo, decode)).toBeNull();
  });
});
