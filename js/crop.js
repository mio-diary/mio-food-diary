export function normalizeCrop(crop) {
  const x = Number(crop && crop.x);
  const y = Number(crop && crop.y);
  const scale = Number(crop && crop.scale);
  return {
    x: Number.isFinite(x) ? Math.max(0, Math.min(100, x)) : 50,
    y: Number.isFinite(y) ? Math.max(0, Math.min(100, y)) : 50,
    scale: Number.isFinite(scale) ? Math.max(1, Math.min(3.5, scale)) : 1,
  };
}

export function applyCropPosition(img, crop) {
  const c = normalizeCrop(crop);
  img.style.objectPosition = `${c.x}% ${c.y}%`;
  return c;
}

export function applyZoom(el, crop) {
  const c = normalizeCrop(crop);
  el.style.transformOrigin = '50% 50%';
  el.style.transform = c.scale > 1.001 ? `scale(${c.scale})` : '';
  return c;
}

export function applyCrop(img, crop) {
  const c = applyCropPosition(img, crop);
  applyZoom(img, crop);
  return c;
}
