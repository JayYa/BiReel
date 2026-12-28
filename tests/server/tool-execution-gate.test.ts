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
  expect((await gate.tryUpdate()).kind).toBe('stage');
  active = true;
  second?.();
  expect((await gate.tryUpdate()).kind).toBe('stage');
  active = false;
  expect((await gate.tryUpdate()).kind).toBe('granted');
});

it('reserves exclusive access before reading the ledger and releases it on failure or completion', async () => {
  const gate = new ToolExecutionGate();
  const pending = Promise.withResolvers<boolean>();
  let reading = pending.promise;
  gate.registerStages(() => reading);
  const update = gate.tryUpdate();
  expect(gate.trySubmit()).toBeUndefined();
  expect((await gate.tryUpdate()).kind).toBe('update');
  pending.reject(new Error('ledger'));
  await expect(update).rejects.toThrow('ledger');
  reading = Promise.resolve(false);
  const permit = await gate.tryUpdate();
  expect(gate.trySubmit()).toBeUndefined();
  if (permit.kind !== 'granted') throw new Error('expected update permit');
  permit.release();
  const next = await gate.tryUpdate();
  if (next.kind !== 'granted') throw new Error('expected second permit');
  permit.release();
  expect(gate.trySubmit()).toBeUndefined();
  next.release();
  expect(gate.trySubmit()).toBeTypeOf('function');
});
