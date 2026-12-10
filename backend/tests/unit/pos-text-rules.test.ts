import { describe, expect, it } from 'vitest';
import { addLinesSchema, createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import { KEY_IGNORED, nameKey, nameText, REFUSED_MESSAGE, urduText } from '../../src/pos/domain/schemas.js';

/** Review fixes S-MINOR-1 and S-MINOR-2 (pos-2-contract.md 20): names and order free text. */
const name = nameText(80);
const ID = '00000000-0000-4000-8000-000000000001';

describe('names (S-MINOR-1)', () => {
  it.each([
    ['soft hyphen', 'Gri­ll'], ['combining grapheme joiner', 'Gri͏ll'], ['Arabic letter mark', 'Gri؜ll'],
    ['Mongolian vowel separator', 'Gri᠎ll'], ['inhibit symmetric swapping', 'Gri⁪ll'], ['Khmer vowel inherent', 'Gri឴ll'],
    ['variation selector 16', 'Grill️'], ['tag letter A', 'Grill\u{e0041}'], ['Braille blank', 'Grill⠀'],
    ['only a Braille blank', '⠀'], ['Braille blank between spaces', ' ⠀ '], ['zero width space', 'Gri​ll'],
    ['BOM inside', 'Gri﻿ll'], ['Hangul filler', 'Griㅤll'], ['line separator', 'Gri ll'], ['C1 control', 'Gri\u0085ll'],
  ])('refuses %s', (_label, value) => {
    const result = name.safeParse(value);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain(REFUSED_MESSAGE);
  });

  it('a name of only white space, ZWNJ, ZWJ, LRM or RLM is refused as not visible', () => {
    for (const value of ['   ', '‌', '‎ ‏', '　']) expect(name.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });

  it('is stored in NFC: "Cafe" + combining acute equals "Café" (same text, same key)', () => {
    expect(name.parse('Café')).toBe('Café');
    expect(name.parse(' Café ')).toBe('Café');
    expect(nameKey('CAFÉ')).toBe(nameKey('café'));
  });

  it('accepts real Urdu: ZWNJ inside, diacritics, Arabic comma and full stop', () => {
    for (const value of ['کران‌چی', 'پِیزا', 'برگر، ٹکا۔',
      'مرغّی', 'Zinger برگر']) {
      expect(name.parse(value)).toBe(value.normalize('NFC'));
      expect(urduText(80).parse(value)).toBe(value);
    }
  });

  it('ZWNJ / ZWJ / LRM / RLM at the edges are removed, inside they stay but the key ignores them', () => {
    expect(name.parse('‌ Grill‏ ')).toBe('Grill');
    expect(name.parse('Gr‍ill')).toBe('Gr‍ill');
    expect(nameKey('Gr‍ill')).toBe('grill');
  });

  it('the key class is exactly Default_Ignorable_Code_Point of this Node (so it equals the database class)', () => {
    const differences: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      KEY_IGNORED.lastIndex = 0;
      if (KEY_IGNORED.test(c) !== /\p{Default_Ignorable_Code_Point}/u.test(c)) differences.push(cp.toString(16));
    }
    expect(differences).toEqual([]);
  });
});

describe('order free text (S-MINOR-2)', () => {
  const item = (instruction: string) => ({ kind: 'ITEM', size_id: ID, quantity: 1, instruction, expected_line_total: '100' });
  const takeaway = (extra: Record<string, unknown>, instruction = 'less spicy') => ({
    pos_counter_id: ID, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100', lines: [item(instruction)], ...extra,
  });
  const delivery = (extra: Record<string, unknown>) => ({
    pos_counter_id: ID, order_type: 'DELIVERY', menu_version: '1', expected_total: '100', lines: [item('x')],
    customer_name: 'Ali', customer_phone: '0300 1234567', delivery_address: 'House 1, Street 2', ...extra,
  });

  it('refuses hidden characters in instruction, customer name and delivery address', () => {
    for (const bad of ['less­spicy', 'no⁠onion', 'Ali️', 'x⠀', 'a‮b', 'line\nbreak', 'tab\there', 'x\u{e0041}']) {
      expect(createOrderSchema.safeParse(takeaway({}, bad)).success, `instruction ${JSON.stringify(bad)}`).toBe(false);
      expect(createOrderSchema.safeParse(takeaway({ customer_name: bad })).success, `name ${JSON.stringify(bad)}`).toBe(false);
      expect(createOrderSchema.safeParse(delivery({ delivery_address: bad })).success, `address ${JSON.stringify(bad)}`).toBe(false);
      expect(addLinesSchema.safeParse({ menu_version: '1', expected_batch_total: '100', lines: [item(bad)] }).success).toBe(false);
    }
  });

  it('text with no visible character becomes null (optional) or is refused (required for delivery)', () => {
    const parsed = createOrderSchema.parse(takeaway({ customer_name: ' ‌‏ ' }, '‎ '));
    expect(parsed.customer_name).toBeNull();
    expect(parsed.lines[0]!.kind === 'ITEM' && parsed.lines[0]!.instruction).toBeNull();
    for (const field of ['customer_name', 'delivery_address']) {
      const result = createOrderSchema.safeParse(delivery({ [field]: '‏ ‌' }));
      expect(result.success, field).toBe(false);
      expect(JSON.stringify(result.error?.issues)).toContain('needs the customer name, phone and address');
    }
  });

  it('keeps real Urdu text and ordinary punctuation', () => {
    const urdu = 'مرچ کم، پیاز نہیں۔ کران‌چی';
    const parsed = createOrderSchema.parse(delivery({ delivery_address: urdu, customer_name: 'علی' }));
    expect(parsed.delivery_address).toBe(urdu);
    expect(parsed.customer_name).toBe('علی');
    expect(createOrderSchema.parse(takeaway({}, 'No onion, extra sauce (2)!')).lines[0]).toMatchObject({ instruction: 'No onion, extra sauce (2)!' });
  });
});
