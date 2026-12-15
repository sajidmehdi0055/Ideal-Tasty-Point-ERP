import { describe, expect, it } from 'vitest';
import { checkUrduName } from './urdu';

describe('checkUrduName (server urduText rules)', () => {
  it('keeps ZWNJ / RLM inside Urdu, trims, and maps empty to null', () => {
    expect(checkUrduName('چاول\u200cدانہ')).toEqual({ value: 'چاول\u200cدانہ' });
    expect(checkUrduName('\u200fچاول')).toEqual({ value: '\u200fچاول' });
    expect(checkUrduName('   ')).toEqual({ value: null });
  });

  it('refuses control, separator, bidi and hidden characters and too-long names', () => {
    for (const bad of ['a\u202eb', 'a\u2066b', 'a\u0000b', 'a\u001fb', 'a\u2028b', 'a\u200bb', 'a\ufff9b', 'a\u061cb', 'line\nbreak']) {
      expect(checkUrduName(bad)).toEqual({ error: 'Urdu name has a hidden or special character; please retype it.' });
    }
    expect(checkUrduName('ا'.repeat(121))).toEqual({ error: 'Urdu name: at most 120 characters.' });
  });
});
