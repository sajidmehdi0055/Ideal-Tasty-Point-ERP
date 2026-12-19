import { describe, expect, it } from 'vitest';
import { exifOrientation, ImageInvalid, orientationApp1, sniffImageType, stripImage, type StripCounters } from '../../../src/platform/files/image-meta.js';
import {
  adobe, b, chunk, comment, dht, dqt, EOI, exif, icc, idat, iend, ihdr, iptc, jfif, JFIF_OUT, jfxx, jpeg, jpegBody, otherApp2, png, PNG_SIG,
  riffChunk, SCAN, seg, sof, SOI, sosHeader, vp8, vp8l, vp8x, webp, xmp,
} from '../../helpers/image-fixtures.js';

/**
 * The image metadata stripper (platform/files, restored from git 3fc8ae6^ for Mahir 4.2 bill files) against its fixtures (pur-1-contract.md
 * 7.3 (a) – (i); re-check N-5). Each case expects the exact output bytes (or
 * the refusal) and the counters.
 */
const removed = (over: Partial<StripCounters['removed']> = {}) => ({
  exif: 0, xmp: 0, iptc: 0, comment: 0, other_app: 0, png_text: 0, png_other: 0, webp_exif: 0, webp_xmp: 0, webp_other: 0, ...over,
});
const refused = (bytes: Buffer, type: 'image/jpeg' | 'image/png' | 'image/webp' = 'image/jpeg') => {
  expect(() => stripImage(bytes, type)).toThrow(ImageInvalid);
};

describe('image type from the bytes (7.3 step 2)', () => {
  it('JPEG, PNG and WebP by their signatures; anything else null', () => {
    expect(sniffImageType(jpeg())).toBe('image/jpeg');
    expect(sniffImageType(png())).toBe('image/png');
    expect(sniffImageType(webp([vp8()]))).toBe('image/webp');
    expect(sniffImageType(b('GIF89a', Buffer.alloc(10)))).toBeNull();
    expect(sniffImageType(b('this is text, named .jpg'))).toBeNull();
  });
});

describe('JPEG (7.3 (a) – (g))', () => {
  it('EXIF with GPS and Orientation 6 (little- and big-endian): only the 36-byte orientation APP1 right after SOI is kept', () => {
    for (const little of [true, false]) {
      const out = stripImage(jpeg([exif(6, little)]), 'image/jpeg');
      expect(out.bytes).toEqual(b(SOI, orientationApp1(6), jpegBody()));
      expect(orientationApp1(6)).toHaveLength(36);
      expect(out.bytes.includes(Buffer.from('N\0\0\0', 'latin1'))).toBe(false);
      expect(out.counters).toEqual({ segments: 7, removed: removed({ exif: 1 }), trailing_bytes: 0, orientation: 6 });
      expect([out.width, out.height]).toEqual([640, 480]);
    }
  });

  it('orientation APP1 goes after a leading JFIF APP0, whose thumbnail is removed (length 16)', () => {
    const out = stripImage(jpeg([jfif(2, 2), exif(8)]), 'image/jpeg');
    expect(out.bytes).toEqual(b(SOI, JFIF_OUT, orientationApp1(8), jpegBody()));
    expect(out.counters.removed).toEqual(removed({ exif: 1 }));
  });

  it('starting SOI DQT: the orientation APP1 goes right after SOI; a later JFIF stays in its place', () => {
    const input = b(SOI, dqt(), jfif(), exif(3), sof(), dht(), sosHeader(), SCAN, EOI);
    expect(stripImage(input, 'image/jpeg').bytes).toEqual(b(SOI, orientationApp1(3), dqt(), JFIF_OUT, sof(), dht(), sosHeader(), SCAN, EOI));
  });

  it('drops XMP, IPTC, COM, a non-ICC APP2 and JFXX; keeps APP2 ICC_PROFILE and APP14 Adobe', () => {
    const out = stripImage(jpeg([xmp(), iptc(), comment(), icc(), otherApp2(), adobe(), jfxx()]), 'image/jpeg');
    expect(out.bytes).toEqual(b(SOI, icc(), adobe(), jpegBody()));
    expect(out.counters.removed).toEqual(removed({ xmp: 1, iptc: 1, comment: 1, other_app: 2 }));
    expect(out.counters.orientation).toBe(1);
  });

  it('keeps APP14 Adobe only with its exact 12-byte payload; a shorter or longer one is dropped, not refused (21)', () => {
    const long = seg(0xee, b('Adobe', 0, 100, 0, 0, 0, 0, 1, 'GPS 24.86N 67.00E'));
    const short = seg(0xee, b('Adobe', 0, 100, 0, 0, 0));
    const out = stripImage(jpeg([long, short, adobe()]), 'image/jpeg');
    expect(out.bytes).toEqual(b(SOI, adobe(), jpegBody()));
    expect(out.counters.removed).toEqual(removed({ other_app: 2 }));
    expect(out.bytes.includes(Buffer.from('GPS', 'latin1'))).toBe(false);
  });

  it('progressive (SOF2) with three scans and DHT between them; SOF1 is allowed too', () => {
    const scans = b(sosHeader(), SCAN, dht(), sosHeader(), SCAN, dht(), sosHeader(), SCAN);
    const input = b(SOI, dqt(), sof(800, 600, 0xc2), dht(), scans, EOI);
    const out = stripImage(input, 'image/jpeg');
    expect(out.bytes).toEqual(input);
    expect([out.width, out.height]).toEqual([800, 600]);
    expect(stripImage(jpeg([], { sofCode: 0xc1 }), 'image/jpeg').bytes).toEqual(b(SOI, jpegBody({ sofCode: 0xc1 })));
  });

  it('restart markers and stuffed bytes in the scan, a DRI segment and fill bytes before a marker are read', () => {
    const scan = b(0x01, 0xff, 0x00, 0xff, 0xd3, 0x02, 0xff, 0xff, 0xff);
    const input = b(SOI, seg(0xdd, b(0, 4)), dqt(), sof(), dht(), sosHeader(), scan, 0xd9);
    const out = stripImage(input, 'image/jpeg');
    expect(out.bytes).toEqual(b(SOI, seg(0xdd, b(0, 4)), dqt(), sof(), dht(), sosHeader(), 0x01, 0xff, 0x00, 0xff, 0xd3, 0x02, EOI));
    expect(stripImage(b(SOI, 0xff, 0xff, dqt(), sof(), dht(), sosHeader(), SCAN, EOI), 'image/jpeg').bytes).toEqual(b(SOI, jpegBody()));
  });

  it('(a) stops at the first EOI: trailing garbage and a second JPEG are dropped and counted', () => {
    const garbage = b('PK\x03\x04 appended archive');
    const out = stripImage(jpeg([], { tail: garbage }), 'image/jpeg');
    expect(out.bytes).toEqual(b(SOI, jpegBody()));
    expect(out.counters.trailing_bytes).toBe(garbage.length);
    const second = jpeg([exif(6)]);
    expect(stripImage(jpeg([], { tail: second }), 'image/jpeg').counters.trailing_bytes).toBe(second.length);
  });

  it.each([
    ['FF FF 00 inside a scan', jpeg([], { scan: b(0x01, 0xff, 0xff, 0x00) })],
    ['FF FF D0 inside a scan', jpeg([], { scan: b(0x01, 0xff, 0xff, 0xd0) })],
    ['segment length 0', b(SOI, 0xff, 0xe1, 0x00, 0x00, jpegBody())],
    ['segment length 1', b(SOI, 0xff, 0xe1, 0x00, 0x01, jpegBody())],
    ['segment past the end', b(SOI, 0xff, 0xe1, 0x7f, 0xff, 0x00)],
    ['marker 01 (TEM)', b(SOI, 0xff, 0x01, jpegBody())],
    ['marker 02', b(SOI, seg(0x02, 'x'), jpegBody())],
    ['DNL', b(SOI, seg(0xdc, b(0, 1)), jpegBody())],
    ['DHP', b(SOI, seg(0xde, 'x'), jpegBody())],
    ['F0', b(SOI, seg(0xf0, 'x'), jpegBody())],
    ['DAC', b(SOI, seg(0xcc, 'x'), jpegBody())],
    ['SOF3', jpeg([], { sofCode: 0xc3 })],
    ['SOF9', jpeg([], { sofCode: 0xc9 })],
    ['a second SOI', b(SOI, SOI, jpegBody())],
    ['RST outside a scan', b(SOI, 0xff, 0xd0, jpegBody())],
    ['two SOF', b(SOI, sof(), jpegBody())],
    ['no SOF', b(SOI, dqt(), dht(), sosHeader(), SCAN, EOI)],
    ['no SOS', b(SOI, dqt(), sof(), dht(), EOI)],
    ['no EOI', b(SOI, dqt(), sof(), dht(), sosHeader(), SCAN)],
    ['SOF height 0', jpeg([], { height: 0 })],
    ['too many pixels', jpeg([], { width: 10_000, height: 10_000 })],
  ])('refuses %s', (_name, bytes) => refused(bytes));

  it('(g) 1 000 segments are read, 1 001 refused', () => {
    // SOI + DQT + SOF + DHT + SOS + EOI = 6 segments; COMs fill the rest.
    const withComments = (n: number) => jpeg(Array.from({ length: n }, () => comment()));
    expect(stripImage(withComments(994), 'image/jpeg').counters).toMatchObject({ segments: 1000, removed: removed({ comment: 994 }) });
    refused(withComments(995));
  });

  it('(e) orientation only from IFD0, bounded; anything else is orientation 1 (never a refusal)', () => {
    const payload = (s: Buffer) => s.subarray(4);
    expect(exifOrientation(payload(exif(6)))).toBe(6);
    expect(exifOrientation(payload(exif(6, true, { ifdOffset: 4000 })))).toBe(1);
    expect(exifOrientation(payload(exif(6, true, { count: 65 })))).toBe(1);
    expect(exifOrientation(payload(exif(0)))).toBe(1);
    expect(exifOrientation(payload(exif(9)))).toBe(1);
    expect(exifOrientation(payload(exif(6, true, { type: 4 })))).toBe(1);
    // A next-IFD pointer into a loop is never followed: IFD0 alone decides.
    const loop = Buffer.from(payload(exif(5)));
    loop.writeUInt32LE(8, 6 + 8 + 2 + 24);
    expect(exifOrientation(loop)).toBe(5);
    const out = stripImage(jpeg([exif(6, true, { count: 65 })]), 'image/jpeg');
    expect(out.bytes).toEqual(b(SOI, jpegBody()));
    expect(out.counters.orientation).toBe(1);
  });
});

describe('PNG (7.3 (c), (d), (g))', () => {
  it('drops tEXt, zTXt, iTXt, eXIf and tIME; keeps the image chunks with valid CRCs', () => {
    const input = png([chunk('tEXt', 'Comment\0bazaar'), chunk('zTXt', 'x\0\0abc'), chunk('iTXt', 'k\0\0\0\0\0v'), chunk('eXIf', 'MM\0*'),
      chunk('tIME', Buffer.alloc(7)), chunk('pHYs', Buffer.alloc(9)), chunk('gAMA', Buffer.alloc(4))]);
    const out = stripImage(input, 'image/png');
    expect(out.bytes).toEqual(b(PNG_SIG, ihdr(), chunk('pHYs', Buffer.alloc(9)), chunk('gAMA', Buffer.alloc(4)), idat(), iend()));
    expect(out.counters).toEqual({ segments: 10, removed: removed({ png_text: 3, png_other: 2 }), trailing_bytes: 0, orientation: 1 });
    expect([out.width, out.height]).toEqual([300, 200]);
  });

  it('data after IEND is dropped and counted', () => {
    const out = stripImage(png([], b('trailing')), 'image/png');
    expect(out.bytes).toEqual(b(PNG_SIG, ihdr(), idat(), iend()));
    expect(out.counters.trailing_bytes).toBe(8);
  });

  it.each([
    ['a bad CRC', b(PNG_SIG, ihdr(), chunk('IDAT', 'xx', true), iend())],
    ['an unknown critical chunk', png([chunk('ABCD', 'x')])],
    ['acTL (animation)', png([chunk('acTL', Buffer.alloc(8))])],
    ['IHDR not first', b(PNG_SIG, chunk('gAMA', Buffer.alloc(4)), ihdr(), idat(), iend())],
    ['no IEND', b(PNG_SIG, ihdr(), idat())],
    ['no IDAT', b(PNG_SIG, ihdr(), iend())],
  ])('refuses %s', (_name, bytes) => refused(bytes, 'image/png'));

  it('(g) 1 000 chunks are read, 1 001 refused', () => {
    const withText = (n: number) => png(Array.from({ length: n }, () => chunk('tEXt', 'a\0b')));
    expect(stripImage(withText(997), 'image/png').counters.segments).toBe(1000);
    refused(withText(998), 'image/png');
  });
});

describe('WebP (7.3 (a), (c), (d))', () => {
  it('lossy and lossless read their sizes from VP8 / VP8L', () => {
    expect(stripImage(webp([vp8(400, 300)]), 'image/webp')).toMatchObject({ width: 400, height: 300 });
    expect(stripImage(webp([vp8l(123, 45)]), 'image/webp')).toMatchObject({ width: 123, height: 45 });
  });

  it('extended with EXIF and XMP: both dropped, their flags cleared, the RIFF size rewritten', () => {
    const input = webp([vp8x(0x20 | 0x08 | 0x04, 640, 480), riffChunk('ICCP', Buffer.alloc(6, 3)), vp8(640, 480),
      riffChunk('EXIF', b('MM\0*', Buffer.alloc(11))), riffChunk('XMP ', b('<x:xmpmeta/>'))]);
    const out = stripImage(input, 'image/webp');
    expect(out.bytes).toEqual(webp([vp8x(0x20, 640, 480), riffChunk('ICCP', Buffer.alloc(6, 3)), vp8(640, 480)]));
    expect(out.counters).toEqual({ segments: 5, removed: removed({ webp_exif: 1, webp_xmp: 1 }), trailing_bytes: 0, orientation: 1 });
  });

  it('extended VP8 with ALPH before it is kept; bytes after the RIFF end are dropped and counted', () => {
    const chunks = [vp8x(0x10), riffChunk('ALPH', Buffer.alloc(3, 9)), vp8()];
    const out = stripImage(webp(chunks, { tail: b('junk') }), 'image/webp');
    expect(out.bytes).toEqual(webp(chunks));
    expect(out.counters.trailing_bytes).toBe(4);
  });

  it.each([
    ['ALPH with VP8L', webp([vp8x(0x10), riffChunk('ALPH', Buffer.alloc(2)), vp8l()])],
    ['ALPH without VP8X', webp([riffChunk('ALPH', Buffer.alloc(2)), vp8()])],
    ['two VP8 chunks', webp([vp8(), vp8()])],
    ['VP8 + VP8L', webp([vp8x(0), vp8(), vp8l()])],
    ['a RIFF size larger than the body', webp([vp8()], { sizeDelta: 10 })],
    ['a missing pad byte', webp([vp8x(0), riffChunk('ICCP', Buffer.alloc(5), true)])],
    ['ANIM', webp([vp8x(0), riffChunk('ANIM', Buffer.alloc(6)), vp8()])],
    ['the animation flag', webp([vp8x(0x02), vp8()])],
  ])('refuses %s', (_name, bytes) => refused(bytes, 'image/webp'));
});
