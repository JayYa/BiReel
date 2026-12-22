interface TimedPlate {
  startMs: number;
  endMs: number;
  height: number;
}

const STACK_GAP = 8;

export function positionBackplates<T extends TimedPlate>(plates: readonly T[], bottom: number) {
  const transitions = plates
    .flatMap((plate) => [
      { time: plate.startMs, plate, enter: true },
      { time: plate.endMs, plate, enter: false },
    ])
    .sort((a, b) => a.time - b.time);
  const active = new Set<T>();
  const placed: Array<{ plate: T; offset: number; scale: number }> = [];
  const latest = new Map<T, { plate: T; offset: number; scale: number }>();
  let start = 0;
  for (const { time, plate, enter } of transitions) {
    if (time > start && active.size) {
      let height = -STACK_GAP;
      for (const cue of active) height += cue.height + STACK_GAP;
      const scale = Math.min(1, bottom / height);
      let offset = 0;
      for (const cue of active) {
        const last = latest.get(cue);
        if (last && last.offset === offset && last.scale === scale) {
          last.plate.endMs = time;
        } else {
          const item = { plate: { ...cue, startMs: start, endMs: time }, offset, scale };
          placed.push(item);
          latest.set(cue, item);
        }
        offset += cue.height + STACK_GAP;
      }
    }
    start = time;
    if (enter && plate.endMs > time) active.add(plate);
    else {
      active.delete(plate);
      latest.delete(plate);
    }
  }
  return placed;
}
