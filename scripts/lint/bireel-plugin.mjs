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

const noArglessDate = {
  meta: {
    type: 'problem',
    docs: { description: 'Bans reading the current time through `new Date()`.' },
  },
  create(context) {
    return {
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'Date' && node.arguments.length === 0) {
          context.report({
            node,
            message: 'Read the time from the Clock: isoNow(clock) or new Date(clock.now()) (src/server/clock.ts).',
          });
        }
      },
    };
  },
};

export default {
  meta: { name: 'bireel' },
  rules: { 'no-comments': noComments, 'no-argless-date': noArglessDate },
};
