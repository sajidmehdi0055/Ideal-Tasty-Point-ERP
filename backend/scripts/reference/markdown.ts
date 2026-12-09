/** Small helpers shared by the reference generators (docs/reference/*.md). */

/** One line of text: every run of whitespace (newlines included) becomes one space. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Inline code safe inside a Markdown table cell: one line, `|` escaped, backticks fenced. */
export function code(text: string): string {
  const value = oneLine(text).replaceAll('|', '\\|');
  if (!value.includes('`')) return `\`${value}\``;
  return `\`\` ${value} \`\``;
}

/** Plain text safe inside a Markdown table cell. */
export function cell(text: string): string {
  return oneLine(text).replaceAll('|', '\\|');
}

/** A Markdown table: header row, separator, rows. */
export function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (values: readonly string[]) => `| ${values.join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}

/** Joins sections with one blank line and ends the file with exactly one newline. */
export function document(sections: readonly string[]): string {
  return `${sections.filter(section => section.length > 0).join('\n\n').trimEnd()}\n`;
}
