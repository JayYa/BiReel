import { expect, it } from 'vitest';
import { runStreamed } from '../../src/server/hostPlatform.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { required } from '../helpers/narrow.js';

it('decodes each stream independently, reports chunks immediately and flushes final lines', async () => {
  const host = createFakeHostPlatform('linux');
  const chunks: string[] = [];
  const lines: string[] = [];
  const result = runStreamed(host, 'tool', [], {
    signal: new AbortController().signal,
    maxOutputChars: 5,
    onChunk: (text, stream) => chunks.push(stream + ':' + text),
    onLine: (line, stream) => lines.push(stream + ':' + line),
  });
  const child = required(host.commands.children[0]);
  const bytes = Buffer.from('中文');
  required(child.stdout).push(bytes.subarray(0, 2));
  child.writeStderr('错误');
  expect(chunks).toEqual(['stderr:错误']);
  required(child.stdout).push(bytes.subarray(2));
  child.writeStdout('\r');
  expect(lines).toEqual(['stdout:中文']);
  child.writeStdout('\nA\rB\nC');
  child.finish(2);
  expect(await result).toEqual({ kind: 'exited', exitCode: 2, output: 'A\rB\nC', stderr: '错误' });
  expect(lines).toEqual(['stdout:中文', 'stdout:A', 'stdout:B', 'stdout:C', 'stderr:错误']);
});

it('skips startup when already cancelled', async () => {
  const host = createFakeHostPlatform('linux');
  const result = runStreamed(host, 'tool', [], { signal: AbortSignal.abort() });
  expect(host.commands.commands).toHaveLength(0);
  expect(await result).toMatchObject({ kind: 'cancelled' });
});

it.each(['cancelled', 'timed_out'])('terminates the Windows tree once and preserves %s until close', async (kind) => {
  const clock = createFakeClock();
  const host = createFakeHostPlatform('win32', { clock });
  const controller = new AbortController();
  const result = runStreamed(host, 'tool', [], { signal: controller.signal, timeoutMs: 10 });
  const child = required(host.commands.children[0]);
  if (kind === 'cancelled') controller.abort();
  await clock.advance(10);
  controller.abort();
  expect(host.commands.commands.slice(1)).toMatchObject([
    { command: 'taskkill.exe', args: ['/pid', '4242', '/T', '/F'] },
  ]);
  required(host.commands.children[1]).finish(0);
  child.writeStderr('closing');
  child.finish(1);
  expect(await result).toMatchObject({ kind, stderr: 'closing' });
});

it('reports startup errors without waiting for close and ignores late output and cancellation', async () => {
  const clock = createFakeClock();
  const host = createFakeHostPlatform('linux', { clock });
  const controller = new AbortController();
  const chunks: string[] = [];
  const result = runStreamed(host, 'missing', [], {
    signal: controller.signal,
    timeoutMs: 10,
    onChunk: (text) => chunks.push(text),
  });
  const child = required(host.commands.children[0]);
  const error = new Error('ENOENT');
  child.emit('error', error);
  expect(await result).toMatchObject({ kind: 'spawn_error', error });
  child.writeStdout('late');
  controller.abort();
  await clock.advance(10);
  child.finish(1);
  expect(chunks).toEqual([]);
  expect(child.killSignals).toEqual([]);
});

it('returns a startup failure even when spawn throws synchronously', async () => {
  const host = createFakeHostPlatform('linux');
  const error = new Error('invalid executable');
  host.commands.spawn = () => {
    throw error;
  };
  expect(await runStreamed(host, 'tool', [], { signal: new AbortController().signal })).toMatchObject({
    kind: 'spawn_error',
    error,
  });
});
