import { identity, prepareRegistration, register } from "./registration.js";

function quantile(hist, count, fraction) {
  const target = Math.max(1, Math.ceil(count * fraction));
  let seen = 0;

  for (let i = 0; i < hist.length; i++) {
    seen += hist[i];
    if (seen >= target) return i;
  }
  return hist.length - 1;
}

export function toGray(rgba, width, height) {
  const raw = new Uint8Array(width * height);

  for (let i = 0, k = 0; i < raw.length; i++, k += 4) {
    raw[i] = (77 * rgba[k] + 150 * rgba[k + 1] + 29 * rgba[k + 2]) >> 8;
  }

  // Усредняем соседние пиксели, чтобы ослабить мелкий шум.
  const smooth = raw.slice();
  for (let y = 1; y < height - 1; y++) {
    for (let i = y * width + 1; i < (y + 1) * width - 1; i++) {
      smooth[i] = (4 * raw[i] + raw[i - 1] + raw[i + 1] +
                   raw[i - width] + raw[i + width] + 4) >> 3;
    }
  }
  return smooth;
}

// Подставляем опорный фон под новый кадр. Значение -1 означает открывшийся край.
function warp(reference, model) {
  const { data, width, height } = reference;
  const warped = new Int16Array(width * height).fill(-1);

  for (let y = 1; y < height - 1; y++) {
    let u = model.a - model.b * y + model.tx;
    let v = model.b + model.a * y + model.ty;

    for (let x = 1; x < width - 1; x++, u += model.a, v += model.b) {
      if (u < 1 || v < 1 || u >= width - 2 || v >= height - 2) continue;

      const left = Math.floor(u);
      const top = Math.floor(v);
      const i = top * width + left;
      const fx = u - left;
      const fy = v - top;
      const upper = data[i] + fx * (data[i + 1] - data[i]);
      const lower = data[i + width] + fx * (data[i + width + 1] - data[i + width]);
      warped[y * width + x] = Math.round(upper + fy * (lower - upper));
    }
  }
  return warped;
}

function photometry(current, old, width, height) {
  const before = new Uint32Array(256);
  const after = new Uint32Array(256);
  const offsets = new Uint32Array(766);
  const noise = new Uint32Array(256);
  let count = 0;

  for (let y = 2; y < height - 2; y += 4) {
    for (let x = 2; x < width - 2; x += 4) {
      const i = y * width + x;
      if (old[i] < 0) continue;
      before[old[i]]++;
      after[current[i]]++;
      count++;
    }
  }

  if (count < 20) return null;
  const spread = hist => quantile(hist, count, 0.8) - quantile(hist, count, 0.2);
  const range = spread(before);
  const gain = range >= 12 ? Math.min(1.8, Math.max(0.55, spread(after) / range)) : 1;

  for (let y = 2; y < height - 2; y += 4) {
    for (let x = 2; x < width - 2; x += 4) {
      const i = y * width + x;
      if (old[i] >= 0) offsets[510 + current[i] - Math.round(gain * old[i])]++;
    }
  }

  const offset = quantile(offsets, count, 0.5) - 510;
  for (let i = 0; i < offsets.length; i++) {
    noise[Math.min(255, Math.abs(i - 510 - offset))] += offsets[i];
  }
  return { gain, offset, mad: quantile(noise, count, 0.5) };
}

// Собираем соседние активные ячейки 3×3 в отдельные области.
function regions(cells, columns, rows, width, height, minPixels) {
  const boxes = [];
  const stack = new Int32Array(cells.length);

  for (let start = 0; start < cells.length; start++) {
    if (cells[start] < 3) continue;

    let size = 1;
    let active = cells[start];
    let blocks = 0;
    let left = columns;
    let top = rows;
    let right = 0;
    let bottom = 0;
    stack[0] = start;
    cells[start] = 0;

    while (size) {
      const i = stack[--size];
      const x = i % columns;
      const y = Math.floor(i / columns);
      blocks++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);

      for (let v = Math.max(0, y - 1); v <= Math.min(rows - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(columns - 1, x + 1); u++) {
          const neighbor = v * columns + u;
          if (cells[neighbor] < 3) continue;
          active += cells[neighbor];
          cells[neighbor] = 0;
          stack[size++] = neighbor;
        }
      }
    }

    if (blocks >= 2 && active >= minPixels) {
      const x = Math.max(0, left * 3 - 2);
      const y = Math.max(0, top * 3 - 2);
      boxes.push([
        x,
        y,
        Math.min(width, (right + 1) * 3 + 2) - x,
        Math.min(height, (bottom + 1) * 3 + 2) - y
      ]);
    }
  }
  return boxes;
}

function differences(frame, reference, transform, sensitivity) {
  const { data, width, height } = frame;
  const old = warp(reference, transform);
  const light = photometry(data, old, width, height);
  if (!light || light.mad > 15) return null;

  const base = { low: 24, normal: 16, high: 10 }[sensitivity] ?? 16;
  const threshold = Math.max(base, 5 * light.mad + 4);
  const lookup = new Int16Array(256);

  for (let n = 0; n < 256; n++) {
    lookup[n] = Math.max(0, Math.min(255, Math.round(n * light.gain) + light.offset));
  }

  const columns = Math.ceil(width / 3);
  const rows = Math.ceil(height / 3);
  const cells = new Uint8Array(columns * rows);
  let valid = 0;
  let changed = 0;

  for (let y = 1; y < height - 1; y++) {
    const row = Math.floor(y / 3) * columns;
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (old[i] < 0) continue;

      valid++;
      const edge = Math.abs(data[i - 1] - data[i + 1]) +
                   Math.abs(data[i - width] - data[i + width]);

      if (Math.abs(data[i] - lookup[old[i]]) > threshold + 0.08 * edge) {
        cells[row + Math.floor(x / 3)]++;
        changed++;
      }
    }
  }

  if (valid < width * height * 0.55 || changed > valid * 0.24) return null;
  const minPixels = { high: 7, normal: 11, low: 20 }[sensitivity] ?? 11;
  return regions(cells, columns, rows, width, height, minPixels);
}

export class MotionDetector {
  reset() {
    this.reference = null;
    this.previous = null;
  }

  analyze(data, width, height, time, mode = "moving", sensitivity = "normal") {
    const frame = { data, width, height, time, mode };
    const last = this.previous;
    if (mode === "moving") prepareRegistration(frame);
    this.previous = frame;

    if (!last || width !== last.width || height !== last.height ||
        mode !== last.mode || time <= last.time || time - last.time > 650) {
      this.reference = frame;
      return { state: "warmup", boxes: [] };
    }

    let reference = this.reference;
    let transform = identity;

    if (mode === "moving") {
      transform = register(frame, reference);

      if (!transform && reference !== last) {
        reference = last;
        transform = register(frame, reference);
      }

      if (!transform) {
        this.reference = frame;
        return { state: "unregistered", boxes: [] };
      }
    }

    const boxes = differences(frame, reference, transform, sensitivity);
    const drift = Math.hypot(transform.tx, transform.ty) +
      Math.hypot(transform.a - 1, transform.b) * Math.max(width, height) / 2;

    // Короткий интервал помогает видеть медленное движение на фоне.
    if (!boxes || time - reference.time >= 220 || drift > 7 || reference !== this.reference) {
      this.reference = frame;
    }

    return {
      state: boxes ? "ok" : "scene",
      boxes: boxes ?? [],
      inliers: transform.inliers ?? 0
    };
  }
}
