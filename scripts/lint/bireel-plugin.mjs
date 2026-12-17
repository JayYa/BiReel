import path from 'node:path';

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

const noDirectErrorStatus = {
  meta: {
    type: 'problem',
    docs: { description: 'Bans writing 4xx/5xx HTTP status literals directly in server routes.' },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type !== 'MemberExpression' ||
          node.callee.computed ||
          node.callee.property.type !== 'Identifier' ||
          (node.callee.property.name !== 'status' && node.callee.property.name !== 'sendStatus')
        ) {
          return;
        }
        const firstArg = node.arguments[0];
        if (firstArg?.type === 'Literal' && typeof firstArg.value === 'number' && firstArg.value >= 400) {
          context.report({
            node,
            message: `Routes must throw a coded error instead of writing HTTP ${firstArg.value}. Map error statuses in src/server/errorResponse.ts.`,
          });
        }
      },
    };
  },
};

const DEEP_MODULES = [
  { dir: 'src/server/ytDlp', label: 'yt-dlp' },
  { dir: 'src/server/videoFolder', label: 'Video Folder' },
  { dir: 'src/server/jobs', label: 'Jobs' },
  { dir: 'src/server/jobs/stage', label: 'Stage' },
  { dir: 'src/server/environmentCheck', label: 'Environment Check' },
  { dir: 'src/server/settings', label: 'Settings' },
  { dir: 'src/server/subtitles', label: 'subtitles' },
  { dir: 'src/server/desktopShell', label: 'Desktop Shell' },
  { dir: 'src/client/appStore', label: 'appStore' },
  { dir: 'src/client/settingsDraft', label: 'Settings Draft' },
];

function toPosixRelative(cwd, filePath) {
  const rel = path.isAbsolute(filePath) ? path.relative(cwd, filePath) : filePath;
  return rel.replaceAll('\\', '/');
}

function stripExtension(modulePath) {
  return modulePath.replace(/\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/, '');
}

const moduleEntryOnly = {
  meta: {
    type: 'problem',
    docs: { description: 'Requires importing deep modules through their index.ts entry only.' },
  },
  create(context) {
    const importerRel = toPosixRelative(context.cwd, context.filename);
    const importerDir = path.posix.dirname(importerRel);

    const checkSource = (sourceNode) => {
      if (!sourceNode || sourceNode.type !== 'Literal' || typeof sourceNode.value !== 'string') return;
      const specifier = sourceNode.value;
      if (!specifier.startsWith('.')) return;

      const resolved = path.posix.normalize(path.posix.join(importerDir, specifier));
      const resolvedNoExt = stripExtension(resolved);

      for (const mod of DEEP_MODULES) {
        const prefix = `${mod.dir}/`;
        if (importerRel.startsWith(prefix)) continue;
        if (resolvedNoExt.startsWith(prefix) && resolvedNoExt !== `${prefix}index`) {
          context.report({
            node: sourceNode,
            message: `Import the ${mod.label} module only through its entry (${mod.dir}/index.ts).`,
          });
          return;
        }
      }
    };

    return {
      ImportDeclaration(node) {
        checkSource(node.source);
      },
      ExportNamedDeclaration(node) {
        checkSource(node.source);
      },
      ExportAllDeclaration(node) {
        checkSource(node.source);
      },
      ImportExpression(node) {
        checkSource(node.source);
      },
    };
  },
};

const noRawResponseJson = {
  meta: {
    type: 'problem',
    docs: { description: 'Requires tests to parse HTTP JSON bodies through readJson(res, guard).' },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type === 'MemberExpression' &&
          !node.callee.computed &&
          node.callee.property.type === 'Identifier' &&
          node.callee.property.name === 'json' &&
          node.arguments.length === 0
        ) {
          context.report({
            node,
            message:
              'Narrow response JSON with readJson(res, guard) from tests/helpers/narrow.ts instead of calling .json() directly.',
          });
        }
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
    'no-direct-error-status': noDirectErrorStatus,
    'module-entry-only': moduleEntryOnly,
    'no-raw-response-json': noRawResponseJson,
  },
};
