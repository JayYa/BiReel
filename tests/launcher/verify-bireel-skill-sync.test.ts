import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function readFrontmatterDescription(relativePath: string): string {
  const fullPath = path.resolve(process.cwd(), relativePath);
  const content = readFileSync(fullPath, 'utf8');
  const match = /^---\r?\n[\s\S]*?\r?\ndescription:\s*(.+)\r?\n[\s\S]*?---/.exec(content);
  if (!match?.[1]) {
    throw new Error(`Missing frontmatter description in ${relativePath}`);
  }
  return match[1].trim();
}

describe('verify-bireel skill mirrors', () => {
  it('keeps the .agents verify-bireel skill description in sync with .claude', () => {
    const claudeDescription = readFrontmatterDescription('.claude/skills/verify-bireel/SKILL.md');
    const agentsDescription = readFrontmatterDescription('.agents/skills/verify-bireel/SKILL.md');

    expect(agentsDescription).toBe(claudeDescription);
  });
});
