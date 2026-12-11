import { die, fetchJson, sleep, writeState } from './runtime.mjs';

const NETWORK_HOOK_SCRIPT = `(() => {
  if (window.__bireelVerifyNetworkInstalled) return;
  window.__bireelVerifyNetworkInstalled = true;
  const entries = [];
  window.__bireelVerifyNetwork = entries;
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const req = input instanceof Request ? input : null;
    const rawUrl = req ? req.url : String(input);
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
    const res = await origFetch(input, init);
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      const ct = res.headers.get('content-type') ?? '';
      if (parsed.pathname.startsWith('/api/') && !ct.includes('text/event-stream')) {
        const entry = {
          method,
          url: parsed.pathname + parsed.search,
          status: res.status,
          body: null,
        };
        entries.push(entry);
        if (entries.length > 100) entries.shift();
        res.clone().text().then((text) => {
          try {
            entry.body = JSON.parse(text);
          } catch {
            entry.body = text;
          }
        }).catch(() => {});
      }
    } catch {}
    return res;
  };
})();`;

export async function withPage(state, fn) {
  const targets = (await fetchJson(`http://127.0.0.1:${state.cdpPort}/json/list`)).body;
  const isOurs = (t) => t.type === 'page' && !/^(edge|chrome|devtools):/.test(t.url);
  const target =
    targets.find((t) => t.id === state.targetId) ??
    targets.find((t) => isOurs(t) && state.url && t.url.startsWith(state.url)) ??
    targets.find(isOurs);
  if (!target) die('no app page target in browser');
  if (state.targetId !== target.id && state.runId) {
    state.targetId = target.id;
    writeState(state.runId, state);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP websocket failed')), { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`));
      else resolve(msg.result);
    } else if (msg.method) for (const l of listeners) l(msg);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const page = {
    send,
    on: (fn2) => listeners.push(fn2),
    async goto(url) {
      await send('Page.enable');
      await send('Page.addScriptToEvaluateOnNewDocument', { source: NETWORK_HOOK_SCRIPT });
      const loaded = new Promise((r) => listeners.push((m) => m.method === 'Page.loadEventFired' && r()));
      await send('Page.navigate', { url });
      await Promise.race([loaded, sleep(15000)]);
    },
  };
  try {
    await send('Accessibility.enable');
    await send('DOM.enable');
    await fn(page);
  } finally {
    ws.close();
  }
}

export function axValue(v) {
  return v && v.value !== undefined ? String(v.value) : '';
}
export async function axTree(page) {
  const { nodes } = await page.send('Accessibility.getFullAXTree');
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  return { nodes, byId };
}
export const SKIP_ROLES = new Set(['InlineTextBox', 'LineBreak']);
export const TRANSPARENT_ROLES = new Set([
  'generic',
  'none',
  'paragraph',
  'Section',
  'LayoutTable',
  'LayoutTableRow',
  'LayoutTableCell',
]);
export function renderTree({ nodes, byId }) {
  const root = nodes.find((n) => !n.parentId) ?? nodes[0];
  const lines = [];
  const walk = (node, depth) => {
    const role = axValue(node.role);
    const name = axValue(node.name);
    let d = depth;
    const show = !node.ignored && !SKIP_ROLES.has(role) && !(TRANSPARENT_ROLES.has(role) && !name);
    if (show && !(role === 'StaticText' && !name.trim())) {
      const props = (node.properties ?? [])
        .filter((pr) =>
          ['disabled', 'checked', 'expanded', 'selected', 'pressed', 'invalid', 'focused', 'required', 'busy'].includes(
            pr.name,
          ),
        )
        .filter((pr) => axValue(pr.value) !== 'false' && axValue(pr.value) !== '')
        .map((pr) => (axValue(pr.value) === 'true' ? pr.name : `${pr.name}=${axValue(pr.value)}`));
      const value = axValue(node.value);
      lines.push(
        `${'  '.repeat(depth)}${role}${name ? ` "${name.replace(/\s+/g, ' ').trim()}"` : ''}${value ? ` value="${value}"` : ''}${props.length ? ` [${props.join(', ')}]` : ''}`,
      );
      d = depth + 1;
    }
    for (const cid of node.childIds ?? []) {
      const c = byId.get(cid);
      if (c) walk(c, d);
    }
  };
  walk(root, 0);
  return lines.join('\n');
}
export function matches(node, q) {
  if (node.ignored) return false;
  if (q.role && axValue(node.role) !== q.role) return false;
  const name = axValue(node.name).replace(/\s+/g, ' ').trim();
  if (q.name !== undefined && name !== q.name) return false;
  if (q.nameContains !== undefined && !name.includes(q.nameContains)) return false;
  if (q.within !== undefined && !q.withinIds.has(node.nodeId)) return false;
  return true;
}
export function descendantIds(byId, rootNode) {
  const ids = new Set();
  const stack = [rootNode];
  while (stack.length) {
    const n = stack.pop();
    ids.add(n.nodeId);
    for (const cid of n.childIds ?? []) if (byId.has(cid)) stack.push(byId.get(cid));
  }
  return ids;
}
export async function findNodes(page, q) {
  const tree = await axTree(page);
  let query = q;
  if (q.within) {
    const [wRole, ...wName] = q.within.split(':');
    const scope = tree.nodes.find(
      (n) => !n.ignored && axValue(n.role) === wRole && axValue(n.name).trim() === wName.join(':'),
    );
    if (!scope) return [];
    query = { ...q, withinIds: descendantIds(tree.byId, scope) };
  }
  return tree.nodes.filter((n) => matches(n, query));
}
export function describe(q) {
  return `role=${q.role ?? '*'} name=${q.name !== undefined ? JSON.stringify(q.name) : q.nameContains !== undefined ? `~${JSON.stringify(q.nameContains)}` : '*'}${q.within ? ` within ${q.within}` : ''}`;
}
export async function findOne(page, q, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let found = [];
  while (Date.now() < deadline) {
    found = (await findNodes(page, q)).filter((n) => n.backendDOMNodeId);
    if (found.length === 1) return found[0];
    if (found.length > 1 && q.nth !== undefined) return found[Number(q.nth)];
    if (found.length > 1)
      die(`ambiguous: ${found.length} nodes match ${describe(q)}; narrow with --within role:name or --nth N`);
    await sleep(150);
  }
  die(`not found within ${timeoutMs}ms: ${describe(q)}`);
}
export async function waitFor(page, q, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await findNodes(page, q)).length > 0) return true;
    await sleep(200);
  }
  return false;
}
export async function waitGone(page, q, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await findNodes(page, q)).length === 0) return true;
    await sleep(200);
  }
  return false;
}
export async function centerOf(page, backendNodeId) {
  await page.send('DOM.scrollIntoViewIfNeeded', { backendNodeId });
  const { model } = await page.send('DOM.getBoxModel', { backendNodeId });
  const q = model.border;
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
}
export async function mouseClick(page, { x, y }) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
export const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
};
export async function pressKey(page, name, modifiers = 0) {
  const k = KEYS[name] ?? {
    key: name,
    code: `Key${name.toUpperCase()}`,
    windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0),
  };
  await page.send('Input.dispatchKeyEvent', {
    type: k.text && !modifiers ? 'keyDown' : 'rawKeyDown',
    modifiers,
    ...k,
    ...(modifiers ? { text: undefined } : {}),
  });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...k });
}
