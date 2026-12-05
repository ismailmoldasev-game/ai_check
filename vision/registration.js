// Совмещение переводит координаты нового кадра в координаты опорного.
export const identity = Object.freeze({});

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
  let score = -1;
  let bestX = x;
  let bestY = y;
  for (let v = Math.max(4, y - radius); v <= Math.min(height - 5, y + radius); v++) {
    for (let u = Math.max(4, x - radius); u <= Math.min(width - 5, x + radius); u++) {
      const candidate = correlation(template, data, width, u, v);
      if (candidate > score) {
        score = candidate;
        bestX = u;
        bestY = v;
      }
    }
  }
  return { x: bestX, y: bestY, score };
}

function subpixel(left, middle, right) {
  const curvature = left - 2 * middle + right;
  return curvature < -0.001
    ? Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curvature)))
    : 0;
}

function matches(current, reference, radius) {
  const pairs = [];
  const { width, data } = reference;

  for (const { x, y } of current.hints) {
    const coarse = patch(current.half.data, current.half.width, x, y);
    const rough = locate(coarse, reference.half, x, y, radius);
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

export function prepareRegistration(frame) {
  frame.half = halfImage(frame.data, frame.width, frame.height);
  frame.hints = corners(frame.half);
}

function similarity(points) {
  let x = 0;
  let y = 0;
  let u = 0;
  let v = 0;

  for (const p of points) {
    x += p.x;
    y += p.y;
    u += p.u;
    v += p.v;
  }

  x /= points.length;
  y /= points.length;
  u /= points.length;
  v /= points.length;

  let dot = 0;
  let cross = 0;
  let norm = 0;
  for (const p of points) {
    const dx = p.x - x;
    const dy = p.y - y;
    const du = p.u - u;
    const dv = p.v - v;
    dot += dx * du + dy * dv;
    cross += dx * dv - dy * du;
    norm += dx * dx + dy * dy;
  }

  if (norm < 1) return null;
  const a = dot / norm;
  const c = cross / norm;
  return { a, b: -c, c, d: a, x: u - a * x + c * y, y: v - c * x - a * y, g: 0, h: 0 };
}

function supported(points, { width, height }) {
  if (points.length < 7) return false;

  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  if (Math.max(...xs) - Math.min(...xs) < width * 0.45 ||
      Math.max(...ys) - Math.min(...ys) < height * 0.45) return false;

  const quadrants = new Set(points.map(point =>
    (point.x >= width / 2 ? 1 : 0) + (point.y >= height / 2 ? 2 : 0)
  ));
  return quadrants.size >= 3;
}

// Проективная модель учитывает, что разные части кадра
// при наклоне могут смещаться на разные расстояния.
function fitPerspective(points, scale) {
  const n = 8;
  const matrix = Array.from({ length: n }, () => new Float64Array(n + 1));

  function add(row, value) {
    for (let i = 0; i < n; i++) {
      if (row[i] === 0) continue;
      for (let j = 0; j < n; j++) matrix[i][j] += row[i] * row[j];
      matrix[i][n] += row[i] * value;
    }
  }

  for (const p of points) {
    const x = p.x / scale;
    const y = p.y / scale;
    const u = p.u / scale;
    const v = p.v / scale;
    add([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
    add([0, 0, 0, x, y, 1, -v * x, -v * y], v);
  }

  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(matrix[j][i]) > Math.abs(matrix[pivot][i])) pivot = j;
    }
    if (Math.abs(matrix[pivot][i]) < 1e-9) return null;
    [matrix[i], matrix[pivot]] = [matrix[pivot], matrix[i]];

    const divisor = matrix[i][i];
    for (let k = i; k <= n; k++) matrix[i][k] /= divisor;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const factor = matrix[j][i];
      for (let k = i; k <= n; k++) matrix[j][k] -= factor * matrix[i][k];
    }
  }

  const [a, b, x, c, d, y, g, h] = matrix.map(row => row[n]);
  return { a, b, c, d, x: x * scale, y: y * scale, g: g / scale, h: h / scale };
}

function plausible(model, { width, height }) {
  if (!model) return false;

  for (const x of [0, width]) {
    for (const y of [0, height]) {
      const z = 1 + model.g * x + model.h * y;
      if (z < 0.78 || z > 1.23) return false;

      const u = (model.a * x + model.b * y + model.x) / z;
      const v = (model.c * x + model.d * y + model.y) / z;
      if (!Number.isFinite(u) || !Number.isFinite(v) ||
          Math.abs(u - x) > 0.22 * width || Math.abs(v - y) > 0.28 * height) return false;
    }
  }
  return true;
}

function measure(model, pairs) {
  const good = [];
  let cost = 0;
  for (const p of pairs) {
    const z = 1 + model.g * p.x + model.h * p.y;
    const u = (model.a * p.x + model.b * p.y + model.x) / z;
    const v = (model.c * p.x + model.d * p.y + model.y) / z;
    const error = (u - p.u) ** 2 + (v - p.v) ** 2;
    if (error < 2.25) good.push(p);
    cost += Math.min(2.25, error);
  }
  return { model, good, cost };
}

function estimate(pairs, frame) {
  if (pairs.length < 7) return null;

  const { width, height } = frame;
  const scale = Math.max(width, height);
  const minSupport = Math.max(7, pairs.length * 0.5, frame.hints.length * 0.22);
  let simple;

  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j += 2) {
      const p = pairs[i];
      const q = pairs[j];
      if (Math.hypot(q.x - p.x, q.y - p.y) < 0.2 * Math.min(width, height)) continue;

      const model = similarity([p, q]);
      if (!model || Math.abs(model.c) > 0.22 || Math.abs(model.a - 1) > 0.15) continue;
      const measured = measure(model, pairs);
      if (!simple || measured.cost < simple.cost) simple = measured;
    }
  }

  function refine(candidate, fitter, minPoints) {
    const required = Math.max(minSupport, minPoints);
    if (!candidate || candidate.good.length < required || !supported(candidate.good, frame)) return null;
    const model = fitter(candidate.good);
    if (!plausible(model, frame)) return null;
    const refined = measure(model, pairs);
    return refined.good.length >= required && supported(refined.good, frame) ? refined : null;
  }

  simple = refine(simple, similarity, 7);
  if (simple && simple.cost < pairs.length * 0.23) return simple;

  const groups = [[], [], [], []];
  for (const p of pairs) {
    const column = p.x >= width / 2 ? 1 : 0;
    const row = p.y >= height / 2 ? 2 : 0;
    groups[column + row].push(p);
  }
  if (groups.some(group => group.length === 0)) return simple;

  let seed = 73;
  function pick(group) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return group[Math.floor(seed / 4294967296 * group.length)];
  }

  let perspective;
  for (let attempt = 0; attempt < 96; attempt++) {
    const model = fitPerspective(groups.map(pick), scale);
    if (!plausible(model, frame)) continue;
    const measured = measure(model, pairs);
    if (!perspective || measured.cost < perspective.cost) perspective = measured;
  }
  perspective = refine(perspective, points => fitPerspective(points, scale), 10);

  return perspective && (!simple || perspective.cost < simple.cost * 0.75)
    ? perspective
    : simple;
}

export function register(current, reference) {
  let result = estimate(matches(current, reference, 12), current);
  if (!result) result = estimate(matches(current, reference, 21), current);
  if (!result) return null;

  const m = result.model;
  let drift = 0;
  for (const x of [0, current.width]) {
    for (const y of [0, current.height]) {
      const z = 1 + m.g * x + m.h * y;
      const u = (m.a * x + m.b * y + m.x) / z;
      const v = (m.c * x + m.d * y + m.y) / z;
      drift = Math.max(drift, Math.hypot(u - x, v - y));
    }
  }

  return { perspective: m, drift, inliers: result.good.length };
}
