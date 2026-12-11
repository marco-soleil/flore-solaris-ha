// Find the closest rectangle to an anchor, leaving room for visible instruments.
export function placeOverlay(width, height, size, anchor, occupied) {
  const gap = 6;
  const maxX = width - size.width - gap;
  const maxY = height - size.height - gap;
  if (maxX < gap || maxY < gap) return null;
  const [vertical, horizontal] = anchor.split("-");
  const x = horizontal === "left" ? gap : horizontal === "right" ? maxX : (gap + maxX) / 2;
  const y = vertical === "top" ? gap : vertical === "bottom" ? maxY : (gap + maxY) / 2;
  const fit = (value, limit) => Math.max(gap, Math.min(value, limit));
  const xs = new Set([x, gap, maxX, ...occupied.flatMap(box => [box.left - size.width - gap, box.right + gap])]
    .map(candidate => fit(candidate, maxX)));
  const ys = new Set([y, gap, maxY, ...occupied.flatMap(box => [box.top - size.height - gap, box.bottom + gap])]
    .map(candidate => fit(candidate, maxY)));
  let closest = null;
  let distance = Infinity;
  for (const left of xs) for (const top of ys) {
    const right = left + size.width, bottom = top + size.height;
    const cost = Math.abs(left - x) + Math.abs(top - y);
    if (cost >= distance || occupied.some(box => right + gap > box.left && left - gap < box.right
      && bottom + gap > box.top && top - gap < box.bottom)) continue;
    closest = { left, top, right, bottom };
    distance = cost;
  }
  return closest;
}
