/**
 * The Codex AGENTS.md block (arc-0008 §8.7 / §8.8): the skill body between our markers, replaced as a whole when
 * present, appended at the end otherwise; everything outside it is left alone. `sepAdded` is the separator put in
 * front of an appended block, kept in the install manifest so uninstall restores the file byte for byte.
 */

export const AGENTS_BEGIN = '<!-- good7ob:task-sync:begin v1 -->';
export const AGENTS_END = '<!-- good7ob:task-sync:end -->';
export const AGENTS_INTRO = '本仓库 / 本机的 AI 在 Good7ob 任务上工作时请遵守：';

/** Matches any version of our block plus its trailing newline. */
const BLOCK = /<!-- good7ob:task-sync:begin v\d+ -->[\s\S]*?<!-- good7ob:task-sync:end -->\n?/;

/** Block text from the skill body (its first `# …` heading dropped); ends with '\n'. */
export function renderAgentsBlock(body: string, version: number): string {
  const text = String(body ?? '')
    .replace(/^#[^\n]*\n+/, '')
    .replace(/\s+$/, '');
  return `${AGENTS_BEGIN}\n${AGENTS_INTRO}\n\n${text}\n\n规则版本：${version}\n${AGENTS_END}\n`;
}

export function upsertAgentsBlock(content: string, block: string): { content: string; sepAdded: string; changed: boolean } {
  const cur = content ?? '';
  if (BLOCK.test(cur)) {
    const next = cur.replace(BLOCK, block);
    return { content: next, sepAdded: '', changed: next !== cur };
  }
  const sepAdded = cur === '' ? '' : cur.endsWith('\n') ? '\n' : '\n\n';
  return { content: `${cur}${sepAdded}${block}`, sepAdded, changed: true };
}

/** Removes our block and the separator the install put in front of it (default '\n'). */
export function removeAgentsBlock(content: string, sepAdded: string = '\n'): { content: string; changed: boolean } {
  const cur = content ?? '';
  const m = BLOCK.exec(cur);
  if (!m) return { content: cur, changed: false };
  let before = cur.slice(0, m.index);
  const after = cur.slice(m.index + m[0].length);
  if (!after && sepAdded && before.endsWith(sepAdded)) before = before.slice(0, before.length - sepAdded.length);
  return { content: before + after, changed: true };
}
