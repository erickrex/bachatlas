// Read and write vault notes: YAML frontmatter between `---` lines, then a
// markdown body (plan §6.1). The frontmatter is the record; the body is
// context for the reviewer and is never compiled.
//
// Formatting is fixed so that the same record always renders to the same
// bytes: LF line endings, no line folding, keys in the order given.
import { parse, stringify } from 'yaml';

const FENCE = '---';

/** Render one note. Key order follows the object; the body ends with one newline. */
export function renderNote(frontmatter: Record<string, unknown>, body: string): string {
  const yaml = stringify(frontmatter, { lineWidth: 0, minContentWidth: 0 });
  return `${FENCE}\n${yaml}${FENCE}\n\n${body.trimEnd()}\n`;
}

export interface ParsedNote {
  frontmatter: unknown;
  body: string;
}

/**
 * Split a note into frontmatter and body. Throws when the frontmatter fence is
 * missing or the YAML is invalid, including duplicate keys.
 */
export function parseNote(text: string): ParsedNote {
  const source = text.replace(/\r\n/g, '\n');
  if (!source.startsWith(`${FENCE}\n`)) {
    throw new Error('A vault note must start with a --- frontmatter line');
  }
  const end = source.indexOf(`\n${FENCE}\n`, FENCE.length);
  if (end === -1) throw new Error('A vault note needs a closing --- frontmatter line');
  const yaml = source.slice(FENCE.length + 1, end + 1);
  const frontmatter: unknown = parse(yaml, { schema: 'core', strict: true, uniqueKeys: true });
  return { frontmatter, body: source.slice(end + FENCE.length + 2).replace(/^\n/, '') };
}
