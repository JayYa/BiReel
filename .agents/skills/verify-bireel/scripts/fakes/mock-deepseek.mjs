import { appendFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';

const [portFile, logFile] = process.argv.slice(2);
const log = (entry) =>
  logFile && appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
const completion = (content) => ({
  id: 'mock-completion',
  object: 'chat.completion',
  model: 'deepseek-chat',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

function answer(messages) {
  const user = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  if (user.includes('SUBTITLE_TEXT:'))
    return { kind: 'preAnalysis', content: JSON.stringify({ summary: '（模拟）这是一个用于本地验证的视频。' }) };
  const marker = user.indexOf('TARGET_CUES_JSON:');
  if (marker !== -1) {
    const cues = JSON.parse(user.slice(marker + 'TARGET_CUES_JSON:'.length).trim());
    return {
      kind: 'translation',
      cues: cues.length,
      content: JSON.stringify({
        translations: cues.map((c) => ({ index: c.index, text: `（模拟译文 ${c.index}）${c.text}` })),
      }),
    };
  }
  return { kind: 'test', content: 'OK' };
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return reply(res, 200, { app: 'bireel-verify-mock-deepseek' });
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const key = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (req.method !== 'POST' || !req.url.replace(/\/+$/, '').endsWith('/chat/completions')) {
    log({ path: req.url, status: 404 });
    return reply(res, 404, {
      error: { message: `mock has no route ${req.method} ${req.url}`, type: 'invalid_request_error' },
    });
  }
  if (key.includes('401')) {
    log({ path: req.url, status: 401 });
    return reply(res, 401, {
      error: {
        message: 'Authentication Fails, Your api key is invalid',
        type: 'authentication_error',
        code: 'invalid_request_error',
      },
    });
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    log({ path: req.url, status: 400 });
    return reply(res, 400, { error: { message: 'invalid JSON body', type: 'invalid_request_error' } });
  }
  const a = answer(body.messages ?? []);
  if (key.includes('slow')) await sleep(2000);
  log({ path: req.url, status: 200, kind: a.kind, cues: a.cues, model: body.model });
  reply(res, 200, completion(a.content));
});

server.listen(0, '127.0.0.1', () => {
  writeFileSync(portFile, String(server.address().port));
});
