import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(pluginDir, '../..');
const baselinePath = resolve(pluginDir, 'comment-baseline.json');

const DIRECTIVE_PATTERNS = [
  /^\s*(oxlint|eslint)-(disable|enable)(-next-line|-line)?(\s|$)/,
  /^\s*@vitest-environment\s/,
  /^\/\s*<reference\s/,
];

export function isDirective(comment) {
  return DIRECTIVE_PATTERNS.some((pattern) => pattern.test(comment.value));
}

let cachedBaseline;
function loadBaseline() {
  cachedBaseline ??= JSON.parse(readFileSync(baselinePath, 'utf8'));
  return cachedBaseline;
}

function repoRelative(filename) {
  return relative(rootDir, filename).split(sep).join('/');
}

const noComments = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Bans code comments. Record decisions in docs/adr/ instead.' },
  },
  create(context) {
    return {
      Program(node) {
        const file = repoRelative(context.filename);
        const comments = context.sourceCode.getAllComments().filter((comment) => !isDirective(comment));

        if (process.env.BIREEL_COMMENTS_INVENTORY === '1') {
          for (const comment of comments) {
            context.report({
              loc: comment.loc,
              message: JSON.stringify({ file, type: comment.type, range: comment.range, value: comment.value }),
            });
          }
          return;
        }

        const allowed = loadBaseline()[file] ?? 0;
        if (comments.length > allowed) {
          for (const comment of comments) {
            context.report({
              loc: comment.loc,
              message:
                `Comments are banned (${comments.length} in this file, ratchet baseline allows ${allowed}). ` +
                'Delete it, or record the decision in docs/adr/. See .claude/skills/delete-comment/SKILL.md.',
            });
          }
        } else if (comments.length < allowed) {
          context.report({
            node,
            message:
              `Comment ratchet baseline is stale: this file has ${comments.length} comments but the baseline allows ${allowed}. ` +
              'Run `pnpm comments ratchet` to lower it.',
          });
        }
      },
    };
  },
};

export default {
  meta: { name: 'bireel' },
  rules: { 'no-comments': noComments },
};
