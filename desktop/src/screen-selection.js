'use strict';

function circleBounds(points) {
  if (!Array.isArray(points) || points.length < 6) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let sumArea = 0;

  for (let i = 0; i < points.length; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];

    if (!Number.isFinite(p1?.x) || !Number.isFinite(p1?.y) ||
        p1.x < 0 || p1.x > 100 || p1.y < 0 || p1.y > 100 || !p2) return null;

    minX = Math.min(minX, p1.x);
    minY = Math.min(minY, p1.y);
    maxX = Math.max(maxX, p1.x);
    maxY = Math.max(maxY, p1.y);

    sumArea += (p1.x * p2.y) - (p2.x * p1.y);
  }

  const area = Math.abs(sumArea) / 2;
  const width = maxX - minX;
  const height = maxY - minY;
  const bboxArea = width * height;

  if (width < 4 || height < 4) return null;
  if (bboxArea === 0 || area < (bboxArea * 0.3)) return null;

  const maxDim = Math.max(width, height);
  const first = points[0];
  const last = points[points.length - 1];
  const gap = Math.hypot(first.x - last.x, first.y - last.y);

  if (gap > (maxDim * 0.45)) return null;

  return {
    left: minX,
    top: minY,
    right: maxX,
    bottom: maxY
  };
}

function cropPixels(bounds, width, height) {
  if (!bounds || ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 960) ||
      ![bounds.left, bounds.top, bounds.right, bounds.bottom].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) return null;
  const x = Math.ceil(bounds.left * width / 100);
  const y = Math.ceil(bounds.top * height / 100);
  const cropWidth = Math.floor(bounds.right * width / 100) - x;
  const cropHeight = Math.floor(bounds.bottom * height / 100) - y;
  if (cropWidth < 16 || cropHeight < 16 || (cropWidth === width && cropHeight === height)) return null;
  return { x, y, width: cropWidth, height: cropHeight };
}

function moveCrop(bounds, key, shift) {
  const axis = ['ArrowLeft', 'ArrowRight'].includes(key) ? ['left', 'right'] : ['top', 'bottom'];
  const [start, end] = axis;
  const delta = ['ArrowLeft', 'ArrowUp'].includes(key) ? -2 : 2;
  if (shift) return { ...bounds, [end]: Math.min(100, Math.max(bounds[start] + 5, bounds[end] + delta)) };
  const step = Math.max(-bounds[start], Math.min(delta, 100 - bounds[end]));
  return { ...bounds, [start]: bounds[start] + step, [end]: bounds[end] + step };
}

function cropCorner(bounds, point, rect) {
  if (!bounds) return null;
  const corners = [
    ['nw', bounds.left, bounds.top],
    ['ne', bounds.right, bounds.top],
    ['sw', bounds.left, bounds.bottom],
    ['se', bounds.right, bounds.bottom]
  ];

  let nearest = null;
  let minDistance = 10;

  for (const [label, x, y] of corners) {
    const dist = Math.hypot(
      (point.x - x) * rect.width / 100,
      (point.y - y) * rect.height / 100
    );
    if (dist <= minDistance) {
      minDistance = dist;
      nearest = label;
    }
  }

  return nearest;
}

function cropHandle(bounds, point, rect) {
  if (!bounds || !point || !rect) return null;
  const corner = cropCorner(bounds, point, rect);
  if (corner) return corner;
  const { left, top, right, bottom } = bounds;
  if (left === 0 && top === 0 && right === 100 && bottom === 100) return null;
  return point.x > left && point.x < right && point.y > top && point.y < bottom ? 'move' : null;
}

function cropCursor(handle) {
  if (handle === 'move') return 'move';
  return handle ? handle + '-resize' : 'crosshair';
}

function dragCrop(bounds, handle, start, current) {
  if (handle !== 'move') return dragCorner(bounds, handle, start, current);
  const { left, top, right, bottom } = bounds;
  const dx = Math.max(-left, Math.min(100 - right, current.x - start.x));
  const dy = Math.max(-top, Math.min(100 - bottom, current.y - start.y));
  return { left: left + dx, top: top + dy, right: right + dx, bottom: bottom + dy };
}

function dragCorner(bounds, corner, start, current) {
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  let { left, top, right, bottom } = bounds;

  const minW = Math.min(4, right - left);
  const minH = Math.min(4, bottom - top);

  if (corner === 'nw') {
    left = Math.max(0, Math.min(100, left + dx));
    top = Math.max(0, Math.min(100, top + dy));
  } else if (corner === 'ne') {
    right = Math.max(0, Math.min(100, right + dx));
    top = Math.max(0, Math.min(100, top + dy));
  } else if (corner === 'sw') {
    left = Math.max(0, Math.min(100, left + dx));
    bottom = Math.max(0, Math.min(100, bottom + dy));
  } else if (corner === 'se') {
    right = Math.max(0, Math.min(100, right + dx));
    bottom = Math.max(0, Math.min(100, bottom + dy));
  }

  // Constraints: No crossing opposite edges and min dimensions
  if (right - left < minW) {
    if (corner === 'nw' || corner === 'sw') left = Math.max(0, right - minW);
    else right = Math.min(100, left + minW);
  }
  if (bottom - top < minH) {
    if (corner === 'nw' || corner === 'ne') top = Math.max(0, bottom - minH);
    else bottom = Math.min(100, top + minH);
  }

  return { left, top, right, bottom };
}

function paintSelection(canvas, source, bounds, points) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0);

  if (bounds) {
    const { left, top, right, bottom } = bounds;
    const x = left * canvas.width / 100;
    const y = top * canvas.height / 100;
    const w = (right - left) * canvas.width / 100;
    const h = (bottom - top) * canvas.height / 100;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, canvas.width, canvas.height);
    ctx.rect(x, y, w, h);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fill('evenodd');
    ctx.strokeStyle = '#79f5d4';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
    const radius = 5 * canvas.width / (canvas.clientWidth || canvas.width);
    ctx.fillStyle = '#79f5d4';
    ctx.strokeStyle = '#112e29';
    ctx.lineWidth = radius / 4;
    for (const cx of [x, x + w]) {
      for (const cy of [y, y + h]) {
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  if (points.length > 1) {
    ctx.beginPath();
    ctx.moveTo(points[0].x * canvas.width / 100, points[0].y * canvas.height / 100);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x * canvas.width / 100, points[i].y * canvas.height / 100);
    }
    ctx.strokeStyle = '#79f5d4';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

if (typeof module === 'object') module.exports = { cropPixels, moveCrop, circleBounds, cropCorner, dragCorner, cropHandle, dragCrop };
