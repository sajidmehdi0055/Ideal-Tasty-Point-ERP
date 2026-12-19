import { crc32 } from 'node:zlib';

/**
 * Image fixtures built as bytes in the test (restored from git 3fc8ae6^ for Mahir 4.2 bill files; pur-1-contract.md 7.3 (h): no
 * binary files committed). The stripper reads container structure only, so
 * table and entropy bytes are arbitrary but well-formed for the structure.
 */
export const b = (...values: (number | number[] | Buffer | string)[]) => Buffer.concat(values.map(v => {
  if (Buffer.isBuffer(v)) return v;
  if (typeof v === 'string') return Buffer.from(v, 'latin1');
  return Buffer.from(Array.isArray(v) ? v : [v]);
}));

/* ---------- JPEG ---------- */
export const SOI = b(0xff, 0xd8);
export const EOI = b(0xff, 0xd9);
export function seg(code: number, payload: Buffer | string): Buffer {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'latin1') : payload;
  const header = Buffer.from([0xff, code, 0, 0]);
  header.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([header, data]);
}
export const sof = (width = 640, height = 480, code = 0xc0) =>
  seg(code, b(8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1));
export const dqt = () => seg(0xdb, b(0, Buffer.alloc(64, 1)));
export const dht = () => seg(0xc4, b(0x00, Buffer.alloc(16, 0), 0x01));
export const dri = () => seg(0xdd, b(0, 8));
export const sosHeader = () => seg(0xda, b(3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0));
/** Entropy data with a stuffed byte and a restart marker. */
export const SCAN = b(0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a);

export function jfif(thumbW = 0, thumbH = 0): Buffer {
  return seg(0xe0, b('JFIF\0', 1, 2, 1, 0, 72, 0, 72, thumbW, thumbH, Buffer.alloc(3 * thumbW * thumbH, 0x80)));
}
/** The re-written JFIF APP0 the stripper writes for jfif() (length 16, thumbnail 0 x 0). */
export const JFIF_OUT = b(0xff, 0xe0, 0x00, 0x10, 'JFIF\0', 1, 2, 1, 0, 72, 0, 72, 0, 0);

/** EXIF APP1 with IFD0 = [Orientation, GPS pointer] and a GPS IFD (latitude ref "N"). */
export function exif(orientation: number, little = true, options: { type?: number; count?: number; ifdOffset?: number } = {}): Buffer {
  const u16 = (v: number) => { const x = Buffer.alloc(2); if (little) x.writeUInt16LE(v); else x.writeUInt16BE(v); return x; };
  const u32 = (v: number) => { const x = Buffer.alloc(4); if (little) x.writeUInt32LE(v); else x.writeUInt32BE(v); return x; };
  const entries = options.count ?? 2;
  const ifd = options.ifdOffset ?? 8;
  const gpsOffset = 8 + 2 + 12 * 2 + 4;
  const type = options.type ?? 3;
  const orientationValue = type === 3 ? b(u16(orientation), 0, 0) : u32(orientation);
  const tiff = b(little ? 'II' : 'MM', u16(42), u32(ifd), u16(entries),
    u16(0x0112), u16(type), u32(1), orientationValue,
    u16(0x8825), u16(4), u32(1), u32(gpsOffset),
    u32(0),
    u16(1), u16(0x0001), u16(2), u32(2), b('N', 0, 0, 0), u32(0));
  return seg(0xe1, b('Exif\0\0', tiff));
}
export const xmp = () => seg(0xe1, b('http://ns.adobe.com/xap/1.0/\0', '<x:xmpmeta>GPS 24.86N 67.00E</x:xmpmeta>'));
export const iptc = () => seg(0xed, b('Photoshop 3.0\0', '8BIM', 4, 4, 0, 0, 0, 0, 0, 0));
export const comment = () => seg(0xfe, 'shot in the bazaar');
export const icc = () => seg(0xe2, b('ICC_PROFILE\0', 1, 1, Buffer.alloc(20, 7)));
export const otherApp2 = () => seg(0xe2, b('MPF\0', 1, 2, 3));
export const adobe = () => seg(0xee, b('Adobe', 0, 100, 0, 0, 0, 0, 1));
export const jfxx = () => seg(0xe0, b('JFXX\0', 0x10, Buffer.alloc(10, 1)));

/** A baseline JPEG: SOI, `head`, DQT, SOF, DHT, SOS, scan, EOI (+ `tail`). */
export function jpeg(head: Buffer[] = [], options: { width?: number; height?: number; sofCode?: number; tail?: Buffer; scan?: Buffer } = {}): Buffer {
  return b(SOI, ...head, dqt(), sof(options.width, options.height, options.sofCode), dht(), sosHeader(), options.scan ?? SCAN, EOI,
    options.tail ?? Buffer.alloc(0));
}
/** What the stripper keeps of jpeg(): DQT, SOF, DHT, SOS + scan, EOI (after SOI and the kept head). */
export function jpegBody(options: { width?: number; height?: number; sofCode?: number } = {}): Buffer {
  return b(dqt(), sof(options.width, options.height, options.sofCode), dht(), sosHeader(), SCAN, EOI);
}

/* ---------- PNG ---------- */
export const PNG_SIG = b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
export function chunk(type: string, data: Buffer | string = Buffer.alloc(0), badCrc = false): Buffer {
  const body = typeof data === 'string' ? Buffer.from(data, 'latin1') : data;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((crc32(typeAndData) ^ (badCrc ? 1 : 0)) >>> 0);
  return Buffer.concat([length, typeAndData, crc]);
}
export function ihdr(width = 300, height = 200): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; data[9] = 2;
  return chunk('IHDR', data);
}
export const idat = () => chunk('IDAT', b(0x78, 0x9c, 1, 2, 3, 4));
export const iend = () => chunk('IEND');
export const png = (middle: Buffer[] = [], tail: Buffer = Buffer.alloc(0)) => b(PNG_SIG, ihdr(), ...middle, idat(), iend(), tail);

/* ---------- WebP ---------- */
export function riffChunk(fourcc: string, data: Buffer, omitPad = false): Buffer {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, 'latin1');
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, data.length % 2 === 1 && !omitPad ? Buffer.from([0]) : Buffer.alloc(0)]);
}
export function vp8(width = 400, height = 300): Buffer {
  const frame = Buffer.concat([b(0x10, 0x02, 0x00), b(0x9d, 0x01, 0x2a), Buffer.alloc(4), Buffer.alloc(10, 0x22)]);
  frame.writeUInt16LE(width, 6);
  frame.writeUInt16LE(height, 8);
  return riffChunk('VP8 ', frame);
}
export function vp8l(width = 400, height = 300): Buffer {
  const data = Buffer.alloc(9, 0x33);
  data[0] = 0x2f;
  data.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  return riffChunk('VP8L', data);
}
export function vp8x(flags: number, width = 400, height = 300): Buffer {
  const data = Buffer.alloc(10);
  data[0] = flags;
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  return riffChunk('VP8X', data);
}
export function webp(chunks: Buffer[], options: { sizeDelta?: number; tail?: Buffer } = {}): Buffer {
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length + 4 + (options.sizeDelta ?? 0), 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body, options.tail ?? Buffer.alloc(0)]);
}
