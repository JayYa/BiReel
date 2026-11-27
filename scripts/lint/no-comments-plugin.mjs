const noComments = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Bans code comments. Record decisions in docs/adr/ instead.' },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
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
