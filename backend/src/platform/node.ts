/**
 * The home node of records created by this process (ADR-0020 D-02; P1
 * notifications design section 7). `NODE_ID` setting, default `main` until P4.
 */
const NODE_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

export function nodeId(env: Record<string, string | undefined> = process.env): string {
  const value = env.NODE_ID === undefined || env.NODE_ID === '' ? 'main' : env.NODE_ID;
  if (!NODE_ID_PATTERN.test(value)) throw new Error('NODE_ID must be 1 to 40 letters, digits, "_" or "-"');
  return value;
}
