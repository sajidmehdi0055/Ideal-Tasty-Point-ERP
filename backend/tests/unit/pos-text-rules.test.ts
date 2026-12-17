import { describe, expect, it } from 'vitest';
import { addLinesSchema, createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import { KEY_IGNORED, KEY_SPACES, nameKey, nameText, REFUSED_MESSAGE, urduText } from '../../src/pos/domain/schemas.js';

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

  it('the key classes are exactly Default_Ignorable_Code_Point + Cf (ignored) and Zs other than U+0020 + U+2800 (a space) of this Node (C-a, C-b)', () => {
    const differences: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      KEY_IGNORED.lastIndex = 0;
      KEY_SPACES.lastIndex = 0;
      if (KEY_IGNORED.test(c) !== /[\p{Default_Ignorable_Code_Point}\p{Cf}]/u.test(c)) differences.push(`ignored ${cp.toString(16)}`);
      if (KEY_SPACES.test(c) !== (/\p{Zs}/u.test(c) && cp !== 0x20 || cp === 0x2800)) differences.push(`space ${cp.toString(16)}`);
    }
    expect(differences).toEqual([]);
  });

  it('C-a: every other format character is refused in a name; the message names the field with one full stop (C-d)', () => {
    for (const value of ['Gri\u0600ll', 'Grill\u06dd', 'Gri\ufff9ll', 'Gri\u{110bd}ll', 'Gri\u{e0001}ll']) {
      const result = name.safeParse(value);
      expect(result.success, JSON.stringify(value)).toBe(false);
      expect(JSON.stringify(result.error?.issues)).toContain('Name has a hidden or special character; please retype it.');
    }
    expect(REFUSED_MESSAGE).toBe('Name has a hidden or special character; please retype it.');
    expect(JSON.stringify(urduText(80).safeParse('پیزا\u0600').error?.issues)).toContain('Urdu name has a hidden or special character; please retype it.');
  });

  it('C-a: space characters become one plain space in a stored name, runs are collapsed; the key does the same', () => {
    expect(name.parse('Grill\u00a0\u00a0Pizza')).toBe('Grill Pizza');
    expect(name.parse('Grill  \u3000 Pizza')).toBe('Grill Pizza');
    expect(name.parse('\u2003Grill\u202fPizza\u205f')).toBe('Grill Pizza');
    for (const value of ['Grill\u00a0Pizza', 'Grill  Pizza', ' grill pizza ', 'GRILL\u3000PIZZA', 'Grill\u2800Pizza', 'Grill \u200c Pizza', 'Grill\u0600 Pizza']) {
      expect(nameKey(value), JSON.stringify(value)).toBe('grill pizza');
    }
  });
});

describe('order free text (S-MINOR-2)', () => {
  const item = (instruction: string) => ({ kind: 'ITEM', size_id: ID, quantity: 1, instruction, expected_line_total: '100' });
  const takeaway = (extra: Record<string, unknown>, instruction = 'less spicy') => ({
    pos_counter_id: ID, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100', lines: [item(instruction)], ...extra,
  });
  const delivery = (extra: Record<string, unknown>) => ({
    pos_counter_id: ID, order_type: 'DELIVERY', menu_version: '1', expected_total: '100', lines: [item('x')],
    customer_name: 'Ali', customer_phone: '0300 1234567', delivery_address: 'House 1, Street 2',
    delivery_area_id: ID, expected_delivery_charge: '0', ...extra,
  });

  it('refuses hidden characters in instruction, customer name and delivery address', () => {
    for (const bad of ['less­spicy', 'no⁠onion', 'x⠀', 'a‮b', 'line\nbreak', 'tab\there', 'x\u{e0041}', 'a\u0600b']) {
      expect(createOrderSchema.safeParse(takeaway({}, bad)).success, `instruction ${JSON.stringify(bad)}`).toBe(false);
      expect(createOrderSchema.safeParse(takeaway({ customer_name: bad })).success, `name ${JSON.stringify(bad)}`).toBe(false);
      expect(createOrderSchema.safeParse(delivery({ delivery_address: bad })).success, `address ${JSON.stringify(bad)}`).toBe(false);
      expect(addLinesSchema.safeParse({ menu_version: '1', expected_batch_total: '100', lines: [item(bad)] }).success).toBe(false);
    }
  });

  it('C-c: the emoji / text variation selectors U+FE0E / U+FE0F are removed, not refused; C-d: the message names the field', () => {
    const parsed = createOrderSchema.parse(delivery({ customer_name: 'Ali\ufe0f', delivery_address: 'House 1 \u2764\ufe0f' }));
    expect(parsed.customer_name).toBe('Ali');
    expect(parsed.delivery_address).toBe('House 1 \u2764');
    expect(createOrderSchema.parse(takeaway({}, 'extra \u{1f336}\ufe0f')).lines[0]).toMatchObject({ instruction: 'extra \u{1f336}' });
    const refused = createOrderSchema.safeParse(takeaway({}, 'less\u00adspicy'));
    expect(JSON.stringify(refused.error?.issues)).toContain('Instruction has a hidden or special character; please retype it.');
    expect(JSON.stringify(createOrderSchema.safeParse(takeaway({ customer_name: 'A\u2060li' })).error?.issues))
      .toContain('Customer name has a hidden or special character; please retype it.');
  });

  it('text with no visible character becomes null (optional) or is refused (required for delivery)', () => {
    const parsed = createOrderSchema.parse(takeaway({ customer_name: ' ‌‏ ' }, '‎ '));
    expect(parsed.customer_name).toBeNull();
    expect(parsed.lines[0]!.kind === 'ITEM' && parsed.lines[0]!.instruction).toBeNull();
    const result = createOrderSchema.safeParse(delivery({ delivery_address: '‏ ‌' }));
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('needs the delivery address');
    // Mahir parity 1.2 (contract 3 A9): the name of a delivery order comes from its customer record (customer_id, else 422).
    expect(createOrderSchema.parse(delivery({ customer_name: '‏ ‌' })).customer_name).toBeNull();
  });

  it('keeps real Urdu text and ordinary punctuation', () => {
    const urdu = 'مرچ کم، پیاز نہیں۔ کران‌چی';
    const parsed = createOrderSchema.parse(delivery({ delivery_address: urdu, customer_name: 'علی' }));
    expect(parsed.delivery_address).toBe(urdu);
    expect(parsed.customer_name).toBe('علی');
    expect(createOrderSchema.parse(takeaway({}, 'No onion, extra sauce (2)!')).lines[0]).toMatchObject({ instruction: 'No onion, extra sauce (2)!' });
  });
});
