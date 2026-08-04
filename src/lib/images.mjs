/**
 * Real image validation.
 *
 * Every image rule up to now was a string check on the URL text: does it
 * start with https, are there at least two of them. A URL that 404s, that
 * redirects to a placeholder, or that serves a 200x200 thumbnail where the
 * retailer demands 1000px, sailed through clean. Those are among the most
 * common reasons a listing is rejected in practice.
 *
 * Checking properly means network I/O, which cannot happen inside a
 * synchronous rule engine on every page render. So it runs offline
 * (`npm run images:check`), caches per URL, and the rule engine reads the
 * cache. Unchecked images are reported as unchecked rather than assumed fine.
 *
 * Dimensions are parsed from the file header rather than by decoding the
 * image, so a few kilobytes are enough and no image library is needed.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const CACHE = path.join(ROOT, 'data', 'cache', 'images.json');

/** Enough bytes for any of the headers we parse. */
const HEADER_BYTES = 65536;

// ---------------------------------------------------------------------------
// Header parsing
// ---------------------------------------------------------------------------

/** PNG: an 8-byte signature, then IHDR carrying width and height as uint32BE. */
function pngSize(buf) {
  if (buf.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!sig.every((b, i) => buf[i] === b)) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), format: 'png' };
}

/** GIF: "GIF87a"/"GIF89a" then width and height as uint16LE. */
function gifSize(buf) {
  if (buf.length < 10) return null;
  const magic = buf.toString('ascii', 0, 6);
  if (magic !== 'GIF87a' && magic !== 'GIF89a') return null;
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), format: 'gif' };
}

/**
 * JPEG: walk the segment chain to a Start-Of-Frame marker, which is the only
 * place the real dimensions live. Thumbnails embedded in EXIF appear earlier
 * and would give the wrong answer, so the chain has to be walked properly.
 */
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;

  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) { offset++; continue; } // resync on padding
    const marker = buf[offset + 1];
    offset += 2;

    // Standalone markers carry no length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break; // end of image / start of scan

    const length = buf.readUInt16BE(offset);
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);

    if (isSof) {
      return {
        height: buf.readUInt16BE(offset + 3),
        width: buf.readUInt16BE(offset + 5),
        format: 'jpeg',
      };
    }
    offset += length;
  }
  return null;
}

/** WebP: RIFF container with VP8 (lossy), VP8L (lossless) or VP8X (extended). */
function webpSize(buf) {
  if (buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (buf.toString('ascii', 8, 12) !== 'WEBP') return null;

  const chunk = buf.toString('ascii', 12, 16);

  if (chunk === 'VP8 ') {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, format: 'webp' };
  }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, format: 'webp' };
  }
  if (chunk === 'VP8X') {
    const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width: w, height: h, format: 'webp' };
  }
  return null;
}

export function readImageSize(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  return pngSize(buf) ?? jpegSize(buf) ?? gifSize(buf) ?? webpSize(buf) ?? null;
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

/**
 * Inspect one image URL.
 * Never throws - a failure IS the result we want to record.
 */
export async function inspectImage(url, { timeoutMs = 15000 } = {}) {
  const started = Date.now();
  const base = { url, checkedAt: new Date().toISOString() };

  try {
    const res = await fetch(url, {
      // Range keeps this to a few KB per image instead of downloading
      // hundreds of full-size photographs.
      headers: { Range: `bytes=0-${HEADER_BYTES - 1}`, 'User-Agent': 'CatalogGate/0.1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = res.headers.get('content-type') ?? '';

    if (!res.ok && res.status !== 206) {
      return { ...base, ok: false, status: res.status, reason: `HTTP ${res.status}`, contentType };
    }
    if (!/^image\//i.test(contentType)) {
      return {
        ...base, ok: false, status: res.status, contentType,
        reason: `Content-Type is "${contentType || 'unknown'}", not an image`,
      };
    }

    const buf = Buffer.from(await res.arrayBuffer());
    const size = readImageSize(buf);

    return {
      ...base,
      ok: true,
      status: res.status,
      contentType,
      // A redirect is not itself an error, but a feed full of them usually
      // means the brand exported URLs from the wrong system.
      redirected: res.redirected || res.url !== url,
      finalUrl: res.url !== url ? res.url : undefined,
      width: size?.width ?? null,
      height: size?.height ?? null,
      format: size?.format ?? null,
      ms: Date.now() - started,
    };
  } catch (err) {
    const reason = err?.name === 'TimeoutError' || err?.name === 'AbortError'
      ? `Timed out after ${Math.round(timeoutMs / 1000)}s`
      : (err?.message ?? 'Request failed');
    return { ...base, ok: false, status: null, reason };
  }
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

export async function readImageCache() {
  if (!existsSync(CACHE)) return {};
  try {
    const parsed = JSON.parse(await readFile(CACHE, 'utf8'));
    return parsed?.images && typeof parsed.images === 'object' ? parsed.images : {};
  } catch {
    return {};
  }
}

export async function writeImageCache(images) {
  await mkdir(path.dirname(CACHE), { recursive: true });
  await writeFile(CACHE, JSON.stringify({
    updatedAt: new Date().toISOString(),
    count: Object.keys(images).length,
    images,
  }, null, 2));
}

/** Check many URLs with bounded concurrency, skipping ones already cached. */
export async function inspectAll(urls, {
  concurrency = 8,
  cache = {},
  force = false,
  onProgress = null,
} = {}) {
  const todo = [...new Set(urls)].filter((u) => force || !cache[u]);
  const results = { ...cache };
  let cursor = 0;
  let done = 0;

  async function worker() {
    while (cursor < todo.length) {
      const url = todo[cursor++];
      results[url] = await inspectImage(url);
      onProgress?.(++done, todo.length);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, todo.length) }, worker),
  );

  return { results, checked: todo.length, skipped: [...new Set(urls)].length - todo.length };
}

export { CACHE as IMAGE_CACHE_PATH };
