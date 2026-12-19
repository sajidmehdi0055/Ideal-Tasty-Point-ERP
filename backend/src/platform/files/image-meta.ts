import { crc32 } from 'node:zlib';

/**
 * Image metadata stripper, restored from the removed Purchaser module (git 3fc8ae6^,
 * purchaser/domain/image-meta.ts; Mahir 4.2 bill files, mahir-4.2-purchase-bill-contract.md 3, 5.4)
 * (first written for docs/engineering/pur-1-contract.md 7.3 step 3,
 * items (a) – (i); review MAJOR-3, re-check N-5). Pure TypeScript over Buffer:
 * no decoder, no dependency. It reads the container structure only (JPEG
 * markers, PNG chunks, WebP RIFF chunks), keeps what a browser needs to draw
 * the image and drops every metadata block (EXIF / GPS, XMP, IPTC, comments,
 * text chunks), keeping only the EXIF orientation in a minimal APP1 of its
 * own. Anything it does not understand is refused (ImageInvalid -> the
 * caller's 400 "file invalid" error); nothing after the end of the image is ever parsed or kept.
 */
export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface RemovedCounts {
  exif: number; xmp: number; iptc: number; comment: number; other_app: number;
  png_text: number; png_other: number; webp_exif: number; webp_xmp: number; webp_other: number;
}

/** (i) Separate counters: `segments` is the only figure the 1 000 limit (g) uses. */
export interface StripCounters {
  segments: number;
  removed: RemovedCounts;
  trailing_bytes: number;
  orientation: number;
}

export interface StrippedImage {
  bytes: Buffer;
  width: number;
  height: number;
  counters: StripCounters;
}

export class ImageInvalid extends Error {
  constructor(readonly reason: string) {
    super(`IMAGE_INVALID: ${reason}`);
  }
}

/** (g) */
export const MAX_SEGMENTS = 1000;
export const MAX_SIDE = 12_000;
export const MAX_PIXELS = 40_000_000;

const fail = (reason: string): never => { throw new ImageInvalid(reason); };

const emptyRemoved = (): RemovedCounts => ({
  exif: 0, xmp: 0, iptc: 0, comment: 0, other_app: 0, png_text: 0, png_other: 0, webp_exif: 0, webp_xmp: 0, webp_other: 0,
});

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 7.3 step 2: the type from the bytes (null when none of the three). */
export function sniffImageType(bytes: Buffer): ImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function checkDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) {
    fail('dimensions out of range');
  }
  if (width * height > MAX_PIXELS) fail('too many pixels');
}

/** Strips the metadata of an image whose type was already sniffed. */
export function stripImage(bytes: Buffer, type: ImageType): StrippedImage {
  const result = type === 'image/jpeg' ? stripJpeg(bytes) : type === 'image/png' ? stripPng(bytes) : stripWebp(bytes);
  checkDimensions(result.width, result.height);
  if (result.bytes.length > bytes.length) fail('stripped image larger than the original');
  return result;
}

/* ---------------------------------------------------------------- JPEG */

const startsWith = (payload: Buffer, text: string) =>
  payload.length >= text.length && payload.toString('latin1', 0, text.length) === text;

const segment = (code: number, payload: Buffer) => {
  const header = Buffer.from([0xff, code, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
};

/** (f) The minimal 36-byte orientation APP1 (big-endian TIFF, IFD0 at 8, one entry, no next IFD). */
export function orientationApp1(orientation: number): Buffer {
  return Buffer.from([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
}

/** (e) Orientation from IFD0 of an `Exif\0\0` APP1 payload; 1 when anything is out of bounds (never a refusal). */
export function exifOrientation(payload: Buffer): number {
  if (!startsWith(payload, 'Exif\0\0')) return 1;
  const tiff = payload.subarray(6);
  if (tiff.length < 8) return 1;
  let little: boolean;
  if (tiff[0] === 0x49 && tiff[1] === 0x49 && tiff[2] === 0x2a && tiff[3] === 0x00) little = true;
  else if (tiff[0] === 0x4d && tiff[1] === 0x4d && tiff[2] === 0x00 && tiff[3] === 0x2a) little = false;
  else return 1;
  const u16 = (offset: number) => (little ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset));
  const u32 = (offset: number) => (little ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return 1;
  const count = u16(ifd);
  if (count > 64 || ifd + 2 + 12 * count > tiff.length) return 1;
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + 12 * i;
    if (u16(entry) !== 0x0112) continue;
    if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return 1;
    const value = u16(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

const isAllowedJpegMarker = (code: number) =>
  code === 0xc0 || code === 0xc1 || code === 0xc2 || code === 0xc4 || code === 0xdb || code === 0xdd || code === 0xda
  || (code >= 0xe0 && code <= 0xef) || code === 0xfe;

function stripJpeg(bytes: Buffer): StrippedImage {
  const end = bytes.length;
  if (end < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) fail('no SOI');
  const removed = emptyRemoved();
  let segments = 1;
  let pos = 2;
  let sof: { width: number; height: number } | null = null;
  let scanned = false;
  let jfif: Buffer | null = null;
  let jfifFirst = false;
  let first = true;
  let orientation = 1;
  let exifRead = false;
  const kept: (Buffer | 'JFIF')[] = [];

  for (;;) {
    // (b) one marker: FF, any number of FF fill bytes, then a code that is not 00 / FF.
    if (pos >= end) fail('no EOI');
    if (bytes[pos] !== 0xff) fail('data between segments');
    while (pos < end && bytes[pos] === 0xff) pos += 1;
    if (pos >= end) fail('no EOI');
    const code = bytes[pos]!;
    pos += 1;
    if (code === 0x00) fail('stuffed byte outside a scan');
    segments += 1;
    if (segments > MAX_SEGMENTS) fail('too many segments');
    if (code === 0xd9) {
      if (!sof) fail('no SOF');
      if (!scanned) fail('no SOS');
      break;
    }
    if (code === 0xd8) fail('second SOI');
    if (code >= 0xd0 && code <= 0xd7) fail('restart marker outside a scan');
    if (!isAllowedJpegMarker(code)) fail(`marker ${code.toString(16)} not allowed`);
    // (c) segment length.
    if (pos + 2 > end) fail('segment runs past the end');
    const length = bytes.readUInt16BE(pos);
    if (length < 2) fail('segment length below 2');
    if (pos + length > end) fail('segment runs past the end');
    const payload = bytes.subarray(pos + 2, pos + length);
    const whole = bytes.subarray(pos - 2, pos + length);
    pos += length;
    const isFirst = first;
    first = false;

    if (code === 0xc0 || code === 0xc1 || code === 0xc2) {
      if (sof) fail('two SOF');
      if (scanned) fail('SOF after SOS');
      if (payload.length < 6) fail('short SOF');
      const height = payload.readUInt16BE(1);
      const width = payload.readUInt16BE(3);
      if (height === 0) fail('SOF height 0');
      sof = { width, height };
      kept.push(whole);
    } else if (code === 0xc4 || code === 0xdb || code === 0xdd) {
      kept.push(whole);
    } else if (code === 0xda) {
      if (!sof) fail('SOS before SOF');
      // Entropy-coded data, byte by byte: FF 00 and FF D0 … D7 are data; a run of FFs is fill before a marker.
      let i = pos;
      for (;;) {
        if (i >= end) fail('no EOI');
        if (bytes[i] !== 0xff) { i += 1; continue; }
        let j = i;
        while (j < end && bytes[j] === 0xff) j += 1;
        if (j >= end) fail('no EOI');
        const next = bytes[j]!;
        const dataCode = next === 0x00 || (next >= 0xd0 && next <= 0xd7);
        if (dataCode) {
          if (j - i >= 2) fail('fill bytes before a data code');
          i = j + 1;
          continue;
        }
        break;
      }
      kept.push(Buffer.concat([whole, bytes.subarray(pos, i)]));
      pos = i;
      scanned = true;
    } else if (code === 0xe0) {
      if (!jfif && startsWith(payload, 'JFIF\0') && payload.length >= 12) {
        // (d) re-written with the thumbnail removed: length 16, thumbnail 0 x 0.
        jfif = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), payload.subarray(0, 12), Buffer.from([0x00, 0x00])]);
        jfifFirst = isFirst;
        kept.push('JFIF');
      } else {
        removed.other_app += 1;
      }
    } else if (code === 0xe1) {
      if (startsWith(payload, 'Exif\0\0')) {
        if (!exifRead) {
          orientation = exifOrientation(payload);
          exifRead = true;
        }
        removed.exif += 1;
      } else if (startsWith(payload, 'http://ns.adobe.com/xap/1.0/\0') || startsWith(payload, 'http://ns.adobe.com/xmp/extension/\0')) {
        removed.xmp += 1;
      } else {
        removed.other_app += 1;
      }
    } else if (code === 0xe2 && startsWith(payload, 'ICC_PROFILE\0')) {
      kept.push(whole);
    } else if (code === 0xee && startsWith(payload, 'Adobe') && payload.length === 12) {
      // 21 (build review nit): only the standard 12-byte Adobe payload (version, flags0, flags1, transform) is kept;
      // any other length is dropped like an unknown APP segment (not refused), so nothing can ride along in it.
      kept.push(whole);
    } else if (code === 0xed) {
      removed.iptc += 1;
    } else if (code === 0xfe) {
      removed.comment += 1;
    } else {
      removed.other_app += 1;
    }
  }
  // (a) stop at the first EOI after the first SOS: everything after it is dropped and counted.
  const trailing = end - pos;
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  const orientationSegment = orientation >= 2 && orientation <= 8 ? orientationApp1(orientation) : null;
  // (f) JFIF stays first: the orientation APP1 goes after it when the original began with it, else right after SOI.
  if (jfif && jfifFirst) parts.push(jfif);
  if (orientationSegment) parts.push(orientationSegment);
  for (const part of kept) {
    if (part === 'JFIF') {
      if (!jfifFirst && jfif) parts.push(jfif);
      continue;
    }
    parts.push(part);
  }
  parts.push(Buffer.from([0xff, 0xd9]));
  return {
    bytes: Buffer.concat(parts), width: sof!.width, height: sof!.height,
    counters: { segments, removed, trailing_bytes: trailing, orientation },
  };
}

/* ----------------------------------------------------------------- PNG */

const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs']);
const PNG_TEXT = new Set(['tEXt', 'zTXt', 'iTXt']);
const PNG_ANIMATION = new Set(['acTL', 'fcTL', 'fdAT']);

function stripPng(bytes: Buffer): StrippedImage {
  const end = bytes.length;
  if (end < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) fail('no PNG signature');
  const removed = emptyRemoved();
  let segments = 0;
  let pos = 8;
  let size: { width: number; height: number } | null = null;
  let idat = false;
  let ended = false;
  const kept: Buffer[] = [PNG_SIGNATURE];
  while (!ended) {
    if (pos + 12 > end) fail('no IEND');
    const length = bytes.readUInt32BE(pos);
    if (length > 0x7fffffff) fail('chunk length above 2^31 - 1');
    if (pos + 12 + length > end) fail('chunk runs past the end');
    const type = bytes.toString('latin1', pos + 4, pos + 8);
    const typeAndData = bytes.subarray(pos + 4, pos + 8 + length);
    const crc = bytes.readUInt32BE(pos + 8 + length);
    const whole = bytes.subarray(pos, pos + 12 + length);
    pos += 12 + length;
    segments += 1;
    if (segments > MAX_SEGMENTS) fail('too many chunks');
    if (!/^[A-Za-z]{4}$/.test(type)) fail('bad chunk type');
    if (crc32(typeAndData) !== crc) fail(`bad CRC in ${type}`);
    if (segments === 1) {
      if (type !== 'IHDR' || length !== 13) fail('IHDR not first');
      size = { width: bytes.readUInt32BE(pos - 12 - length + 8), height: bytes.readUInt32BE(pos - 12 - length + 12) };
      kept.push(whole);
      continue;
    }
    if (type === 'IHDR') fail('second IHDR');
    if (PNG_ANIMATION.has(type)) fail('animated PNG');
    if (type === 'IEND') {
      if (length !== 0) fail('IEND with data');
      if (!idat) fail('no IDAT');
      kept.push(whole);
      ended = true;
    } else if (PNG_KEPT.has(type)) {
      if (type === 'IDAT') idat = true;
      kept.push(whole);
    } else if (/^[A-Z]/.test(type)) {
      fail(`unknown critical chunk ${type}`);
    } else if (PNG_TEXT.has(type)) {
      removed.png_text += 1;
    } else {
      removed.png_other += 1;
    }
  }
  return {
    bytes: Buffer.concat(kept), width: size!.width, height: size!.height,
    counters: { segments, removed, trailing_bytes: end - pos, orientation: 1 },
  };
}

/* ---------------------------------------------------------------- WebP */

function stripWebp(bytes: Buffer): StrippedImage {
  if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') fail('no RIFF WEBP header');
  const riffSize = bytes.readUInt32LE(4);
  if (riffSize < 4 || riffSize + 8 > bytes.length) fail('RIFF size larger than the body');
  const end = riffSize + 8;
  const removed = emptyRemoved();
  let segments = 0;
  let pos = 12;
  let extended = false;
  let vp8x: Buffer | null = null;
  let image: 'VP8 ' | 'VP8L' | null = null;
  let alpha = false;
  let size: { width: number; height: number } | null = null;
  const kept: Buffer[] = [];
  while (pos < end) {
    if (pos + 8 > end) fail('chunk header past the RIFF end');
    const fourcc = bytes.toString('latin1', pos, pos + 4);
    const length = bytes.readUInt32LE(pos + 4);
    const padded = length + (length % 2);
    if (pos + 8 + length > end) fail('chunk runs past the RIFF end');
    if (pos + 8 + padded > end) fail('missing pad byte');
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    const whole = bytes.subarray(pos, pos + 8 + padded);
    pos += 8 + padded;
    segments += 1;
    if (segments > MAX_SEGMENTS) fail('too many chunks');
    if (segments === 1 && fourcc !== 'VP8 ' && fourcc !== 'VP8L' && fourcc !== 'VP8X') fail('first chunk is not VP8, VP8L or VP8X');
    if (fourcc === 'VP8X') {
      if (segments !== 1) fail('VP8X not first');
      if (length < 10) fail('short VP8X');
      if ((data[0]! & 0x02) !== 0) fail('animated WebP');
      extended = true;
      size = { width: 1 + data.readUIntLE(4, 3), height: 1 + data.readUIntLE(7, 3) };
      vp8x = Buffer.from(whole);
      // EXIF (0x08) and XMP (0x04) flags cleared: those chunks are dropped.
      vp8x[8] = vp8x[8]! & ~0x0c;
      kept.push(vp8x);
    } else if (fourcc === 'VP8 ' || fourcc === 'VP8L') {
      if (image) fail('second image chunk');
      image = fourcc;
      if (alpha && fourcc === 'VP8L') fail('ALPH with VP8L');
      if (!extended) size = fourcc === 'VP8 ' ? vp8Size(data) : vp8lSize(data);
      kept.push(whole);
    } else if (fourcc === 'ALPH') {
      if (!extended) fail('ALPH without VP8X');
      if (image) fail('ALPH after the image chunk');
      alpha = true;
      kept.push(whole);
    } else if (fourcc === 'ICCP') {
      if (!extended) fail('ICCP without VP8X');
      kept.push(whole);
    } else if (fourcc === 'ANIM' || fourcc === 'ANMF') {
      fail('animated WebP');
    } else if (fourcc === 'EXIF') {
      removed.webp_exif += 1;
    } else if (fourcc === 'XMP ') {
      removed.webp_xmp += 1;
    } else {
      removed.webp_other += 1;
    }
  }
  if (!image) fail('no image chunk');
  const body = Buffer.concat(kept);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'latin1');
  return {
    bytes: Buffer.concat([header, body]), width: size!.width, height: size!.height,
    counters: { segments, removed, trailing_bytes: bytes.length - end, orientation: 1 },
  };
}

/** VP8 key frame header: 3 bytes frame tag, start code 9D 01 2A, then 14-bit width and height. */
function vp8Size(data: Buffer): { width: number; height: number } {
  if (data.length < 10 || data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) fail('bad VP8 header');
  return { width: data.readUInt16LE(6) & 0x3fff, height: data.readUInt16LE(8) & 0x3fff };
}

/** VP8L: signature 0x2F, then 14 bits width - 1 and 14 bits height - 1 (little-endian bit order). */
function vp8lSize(data: Buffer): { width: number; height: number } {
  if (data.length < 5 || data[0] !== 0x2f) fail('bad VP8L header');
  const bits = data.readUInt32LE(1);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

export { segment as jpegSegment };
