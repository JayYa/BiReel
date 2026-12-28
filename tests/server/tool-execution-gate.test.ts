import { expect, it } from 'vitest';
import { ToolExecutionGate } from '../../src/server/toolExecutionGate.js';

it('blocks updates from the first pending submission through the last active tool stage', async () => {
  const gate = new ToolExecutionGate();
  let active = false;
  gate.registerStages(async () => active);
  const first = gate.trySubmit();
  const second = gate.trySubmit();
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  first?.();
  expect(await gate.tryUpdate()).toBe('stage');
  active = true;
  second?.();
  expect(await gate.tryUpdate()).toBe('stage');
  active = false;
  expect(await gate.tryUpdate()).toBeTypeOf('function');
});

it('reserves exclusive access before reading the ledger and releases it on failure or completion', async () => {
  const gate = new ToolExecutionGate();
  const pending = Promise.withResolvers<boolean>();
  let reading = pending.promise;
  gate.registerStages(() => reading);
  const update = gate.tryUpdate();
  expect(gate.trySubmit()).toBeUndefined();
  expect(await gate.tryUpdate()).toBe('update');
  pending.reject(new Error('ledger'));
  await expect(update).rejects.toThrow('ledger');
  reading = Promise.resolve(false);
  const release = await gate.tryUpdate();
  expect(gate.trySubmit()).toBeUndefined();
  if (typeof release !== 'function') throw new Error('expected update permit');
  release();
  expect(gate.trySubmit()).toBeTypeOf('function');
});
