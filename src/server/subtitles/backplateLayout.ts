interface TimedPlate {
  startMs: number;
  endMs: number;
  height: number;
}

export function positionBackplates<T extends TimedPlate>(plates: readonly T[], bottom: number) {
  const ordered = plates.toSorted((a, b) => a.startMs - b.startMs);
  const placed: Array<{ plate: T; offset: number; scale: number }> = [];
  let active: typeof placed = [];
  let groupStart = 0;
  let extent = 0;
  function finishGroup() {
    if (extent > bottom) {
      for (const item of placed.slice(groupStart)) item.scale = bottom / extent;
    }
    groupStart = placed.length;
    extent = 0;
  }
  for (const plate of ordered) {
    active = active.filter((item) => item.plate.endMs > plate.startMs);
    if (!active.length) finishGroup();
    let offset = 0;
    for (const item of active) {
      if (offset + plate.height + 8 <= item.offset) break;
      offset = item.offset + item.plate.height + 8;
    }
    const item = { plate, offset, scale: 1 };
    active.push(item);
    active.sort((a, b) => a.offset - b.offset);
    placed.push(item);
    extent = Math.max(extent, offset + plate.height);
  }
  finishGroup();
  return placed;
}
