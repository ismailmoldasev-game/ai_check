// Преобразование переводит координаты нового кадра в координаты опорного.
export const identity = Object.freeze({ a: 1, b: 0, tx: 0, ty: 0 });

function halfImage(gray, width, height) {
  const halfWidth = width >> 1;
  const halfHeight = height >> 1;
  const data = new Uint8Array(halfWidth * halfHeight);

  for (let y = 0; y < halfHeight; y++) {
    for (let x = 0; x < halfWidth; x++) {
      const i = 2 * (y * width + x);
      data[y * halfWidth + x] =
        (gray[i] + gray[i + 1] + gray[i + width] + gray[i + width + 1] + 2) >> 2;
    }
  }

  return { data, width: halfWidth, height: halfHeight };
}

// Выбираем контрастные точки по всей сцене, максимум одну на ячейку.
function corners({ data, width, height }) {
  const points = [];
  const step = Math.max(12, Math.round(Math.max(width, height) / 9));

  for (let top = 5; top < height - 5; top += step) {
    for (let left = 5; left < width - 5; left += step) {
      let best = 70;
      let point;

      for (let y = top; y < Math.min(top + step, height - 5); y += 3) {
        for (let x = left; x < Math.min(left + step, width - 5); x += 3) {
          let xx = 0;
          let xy = 0;
          let yy = 0;

          for (let v = -2; v <= 2; v += 2) {
            for (let u = -2; u <= 2; u += 2) {
              const i = (y + v) * width + x + u;
              const gx = data[i + 1] - data[i - 1];
              const gy = data[i + width] - data[i - width];
              xx += gx * gx;
              xy += gx * gy;
              yy += gy * gy;
            }
          }

          const score = (xx * yy - xy * xy) / (xx + yy + 1);
          if (score > best) {
            best = score;
            point = { x, y };
          }
        }
      }
      if (point) points.push(point);
    }
  }
  return points;
}

// Шаблон 7×7 с вычтенной средней яркостью.
function patch(image, width, x, y) {
  const values = new Float32Array(49);
  let sum = 0;
  let k = 0;
  let energy = 0;

  for (let v = -3; v <= 3; v++) {
    for (let u = -3; u <= 3; u++) {
      const value = image[(y + v) * width + x + u];
      values[k++] = value;
      sum += value;
    }
  }

  for (let i = 0; i < values.length; i++) {
    values[i] -= sum / 49;
    energy += values[i] ** 2;
  }
  return { values, energy };
}

function correlation(template, image, width, x, y) {
  let dot = 0;
  let sum = 0;
  let squares = 0;
  let k = 0;

  for (let v = -3; v <= 3; v++) {
    let i = (y + v) * width + x - 3;
    for (let u = 0; u < 7; u++) {
      const value = image[i++];
      dot += template.values[k++] * value;
      sum += value;
      squares += value * value;
    }
  }

  const norm = template.energy * (squares - sum * sum / 49);
  return norm > 1 ? dot / Math.sqrt(norm) : -1;
}

function locate(template, target, x, y, radius) {
  const { data, width, height } = target;
  let best = { x, y, score: -1 };

  for (let v = Math.max(4, y - radius); v <= Math.min(height - 5, y + radius); v++) {
    for (let u = Math.max(4, x - radius); u <= Math.min(width - 5, x + radius); u++) {
      const score = correlation(template, data, width, u, v);
      if (score > best.score) best = { x: u, y: v, score };
    }
  }
  return best;
}

function subpixel(left, middle, right) {
  const curvature = left - 2 * middle + right;
  if (curvature >= -0.001) return 0;
  return Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curvature)));
}

function matches(current, reference) {
  const pairs = [];
  const { width, data } = reference;

  for (const { x, y } of current.hints) {
    const coarse = patch(current.half.data, current.half.width, x, y);
    const rough = locate(coarse, reference.half, x, y, 12);
    if (rough.score < 0.72) continue;

    const fullX = 2 * x;
    const fullY = 2 * y;
    const fine = patch(current.data, width, fullX, fullY);
    const best = locate(fine, reference, 2 * rough.x, 2 * rough.y, 3);
    if (best.score < 0.8) continue;

    const at = (dx, dy) => correlation(fine, data, width, best.x + dx, best.y + dy);
    pairs.push({
      x: fullX,
      y: fullY,
      u: best.x + subpixel(at(-1, 0), best.score, at(1, 0)),
      v: best.y + subpixel(at(0, -1), best.score, at(0, 1))
    });
  }
  return pairs;
}

function fit(points) {
  let x = 0;
  let y = 0;
  let u = 0;
  let v = 0;

  for (const point of points) {
    x += point.x;
    y += point.y;
    u += point.u;
    v += point.v;
  }

  x /= points.length;
  y /= points.length;
  u /= points.length;
  v /= points.length;

  let dot = 0;
  let cross = 0;
  let norm = 0;
  for (const point of points) {
    const dx = point.x - x;
    const dy = point.y - y;
    const du = point.u - u;
    const dv = point.v - v;
    dot += dx * du + dy * dv;
    cross += dx * dv - dy * du;
    norm += dx * dx + dy * dy;
  }

  if (norm < 1) return null;
  const a = dot / norm;
  const b = cross / norm;
  return { a, b, tx: u - a * x + b * y, ty: v - b * x - a * y };
}

function squaredError(model, point) {
  const dx = model.a * point.x - model.b * point.y + model.tx - point.u;
  const dy = model.b * point.x + model.a * point.y + model.ty - point.v;
  return dx * dx + dy * dy;
}

export function prepareRegistration(frame) {
  frame.half = halfImage(frame.data, frame.width, frame.height);
  frame.hints = corners(frame.half);
}

export function register(current, reference) {
  const pairs = matches(current, reference);
  if (pairs.length < 7) return null;

  let best = [];
  let bestError = Infinity;
  const separation = 0.18 * Math.min(current.width, current.height);

  // Проверяем модели по парам точек, затем уточняем модель по всей группе.
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j += 2) {
      const first = pairs[i];
      const second = pairs[j];
      if (Math.hypot(second.x - first.x, second.y - first.y) < separation) continue;

      const model = fit([first, second]);
      if (!model || Math.abs(model.b) > 0.22 || Math.abs(model.a - 1) > 0.15) continue;

      const group = pairs.filter(point => squaredError(model, point) < 2.25);
      if (group.length < best.length) continue;

      const error = group.reduce((sum, point) => sum + squaredError(model, point), 0);
      if (group.length > best.length || error < bestError) {
        best = group;
        bestError = error;
      }
    }
  }

  if (best.length < Math.max(7, pairs.length * 0.5, current.hints.length * 0.24)) return null;

  const xs = best.map(point => point.x);
  const ys = best.map(point => point.y);
  if (Math.max(...xs) - Math.min(...xs) < current.width * 0.33 ||
      Math.max(...ys) - Math.min(...ys) < current.height * 0.33) return null;

  const quadrants = new Set(best.map(point => {
    const right = point.x >= current.width / 2 ? 1 : 0;
    const bottom = point.y >= current.height / 2 ? 2 : 0;
    return right + bottom;
  }));
  if (quadrants.size < 3) return null;

  return { ...fit(best), inliers: best.length };
}
