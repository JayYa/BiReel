interface TimedPlate {
  startCentis: number;
  endCentis: number;
}

const STACK_GAP = 8;

function fitStack<T extends { height: number }>(layouts: readonly ((scale: number) => T)[], availableHeight: number) {
  function layoutAt(scale: number) {
    const plates = layouts.map((layout) => layout(scale));
    const height = plates.reduce((sum, item) => sum + item.height + STACK_GAP, -STACK_GAP);
    return { plates, height, scale };
  }
  const full = layoutAt(1);
  if (full.height <= availableHeight) return full;
  let high = 1;
  let low = 0;
  let best = full;
  for (let pass = 0; pass < 14; pass++) {
    const candidate = layoutAt((low + high) / 2);
    if (candidate.height > availableHeight) high = candidate.scale;
    else {
      best = candidate;
      low = candidate.scale;
    }
  }
  return low > 0 ? best : layoutAt(0.001);
}

export function positionBackplates<T extends { height: number }>(
  plates: readonly (TimedPlate & { layout: (scale: number) => T })[],
  availableHeight: number,
) {
  const transitions = plates
    .flatMap((plate) => [
      { time: plate.startCentis, plate, enter: true },
      { time: plate.endCentis, plate, enter: false },
    ])
    .sort((a, b) => a.time - b.time);
  type Cue = (typeof plates)[number];
  const active = new Set<Cue>();
  const placed: Array<{ plate: T & TimedPlate; offset: number; scale: number; drawingScale: number }> = [];
  const latest = new Map<Cue, (typeof placed)[number]>();
  let start = 0;
  for (const { time, plate, enter } of transitions) {
    if (time > start && active.size) {
      const stack = fitStack(
        Array.from(active, (cue) => cue.layout),
        availableHeight,
      );
      const drawingScale = Math.min(1, availableHeight / stack.height);
      const scale = stack.scale * drawingScale;
      let offset = 0;
      let index = 0;
      for (const cue of active) {
        const layout = stack.plates[index++];
        if (!layout) continue;
        const last = latest.get(cue);
        if (last && last.offset === offset && last.scale === scale && last.drawingScale === drawingScale) {
          last.plate.endCentis = time;
        } else {
          const item = { plate: { ...layout, startCentis: start, endCentis: time }, offset, scale, drawingScale };
          placed.push(item);
          latest.set(cue, item);
        }
        offset += layout.height + STACK_GAP;
      }
    }
    start = time;
    if (enter && plate.endCentis > time) active.add(plate);
    else {
      active.delete(plate);
      latest.delete(plate);
    }
  }
  return placed;
}
