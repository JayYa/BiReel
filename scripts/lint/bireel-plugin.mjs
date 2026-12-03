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

const noDefiniteAssignment = {
  meta: {
    type: 'problem',
    docs: { description: 'Bans definite assignment assertions (`let x!: T`, `field!: T`).' },
  },
  create(context) {
    const report = (node) =>
      context.report({
        node,
        message:
          'A definite assignment `!` asserts without narrowing. Capture resolvers with Promise.withResolvers(), or initialise the value.',
      });
    return {
      VariableDeclarator(node) {
        if (node.definite) report(node);
      },
      PropertyDefinition(node) {
        if (node.definite) report(node);
      },
    };
  },
};

const YT_DLP_FLAGS = new Set([
  '--cookies',
  '--cookies-from-browser',
  '--js-runtimes',
  '--remote-components',
  '--ffmpeg-location',
  '--merge-output-format',
  '--no-playlist',
  '--dump-single-json',
  '--no-warnings',
  '--skip-download',
  '--print',
  '--newline',
  '--force-overwrites',
  '--write-subs',
  '--write-auto-subs',
  '--sub-langs',
  '--sub-format',
]);

function isYtDlpFlag(text) {
  return YT_DLP_FLAGS.has(text.split('=', 1)[0]);
}

const noYtDlpFlagsOutsideModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keeps yt-dlp argv inside the yt-dlp module.' },
  },
  create(context) {
    const report = (node, flag) =>
      context.report({
        node,
        message: `yt-dlp flag ${flag} belongs in the yt-dlp module (src/server/ytDlp/). Call it through src/server/ytDlp/index.ts.`,
      });
    return {
      Literal(node) {
        if (typeof node.value === 'string' && isYtDlpFlag(node.value)) report(node, node.value);
      },
      TemplateElement(node) {
        const text = node.value.cooked ?? node.value.raw;
        if (isYtDlpFlag(text)) report(node, text);
      },
    };
  },
};

export default {
  meta: { name: 'bireel' },
  rules: {
    'no-comments': noComments,
    'no-argless-date': noArglessDate,
    'no-definite-assignment': noDefiniteAssignment,
    'no-ytdlp-flags-outside-module': noYtDlpFlagsOutsideModule,
  },
};
