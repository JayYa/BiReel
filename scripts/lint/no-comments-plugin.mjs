const DIRECTIVE_PATTERNS = [
  /^\s*(oxlint|eslint)-(disable|enable)(-next-line|-line)?(\s|$)/,
  /^\s*@vitest-environment\s/,
  /^\/\s*<reference\s/,
];

function isDirective(comment) {
  return DIRECTIVE_PATTERNS.some((pattern) => pattern.test(comment.value));
}

const noComments = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Bans code comments. Record decisions in docs/adr/ instead.' },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (isDirective(comment)) continue;
          context.report({
            loc: comment.loc,
            message: 'Comments are banned. Delete it, or record the decision in docs/adr/.',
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
