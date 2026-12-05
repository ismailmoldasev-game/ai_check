import { identity, prepareRegistration, register } from "./registration.js";

function quantile(histogram, count, fraction) {
  const target = Math.max(1, Math.ceil(count * fraction));
  let seen = 0;
  for (let i = 0; i < histogram.length; i++) {
    seen += histogram[i];
    if (seen >= target) return i;
  }
  return histogram.length - 1;
}

export function toGray(rgba, width, height) {
  const raw = new Uint8Array(width * height);
  for (let i = 0, k = 0; i < raw.length; i++, k += 4) {
    raw[i] = (77 * rgba[k] + 150 * rgba[k + 1] + 29 * rgba[k + 2]) >> 8;
  }

  const smooth = raw.slice();
  for (let y = 1; y < height - 1; y++) {
    for (let i = y * width + 1; i < (y + 1) * width - 1; i++) {
      smooth[i] = (4 * raw[i] + raw[i - 1] + raw[i + 1] +
                   raw[i - width] + raw[i + width] + 4) >> 3;
    }
  }
  return smooth;
}

// Переносим опорный фон в координаты текущего кадра.
// Значение -1 обозначает участок без данных в опорном кадре.
function warp(reference, transform) {
  const { data, width, height } = reference;
  const warped = new Int16Array(width * height).fill(-1);
  const model = transform.perspective;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const z = model ? 1 + model.g * x + model.h * y : 1;
      const u = model ? (model.a * x + model.b * y + model.x) / z : x;
      const v = model ? (model.c * x + model.d * y + model.y) / z : y;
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
  for (let i = 0; i < 256; i++) {
    lookup[i] = Math.max(0, Math.min(255, Math.round(i * light.gain) + light.offset));
  }

  const columns = Math.ceil(width / 3);
  const rows = Math.ceil(height / 3);
  const cells = new Uint8Array(columns * rows);
  const model = transform.perspective;
  const tilted = model &&
    Math.max(Math.abs(model.g), Math.abs(model.h)) * Math.max(width, height) > 0.016;
  const moving = frame.mode === "moving";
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
      const value = data[i];
      const center = lookup[old[i]];
      const limit = threshold + 0.08 * edge;
      if (Math.abs(value - center) <= limit) continue;

      // Допуск в один-два пикселя снижает ложные рамки у контуров.
      if (moving) {
        const left = old[i - 1] >= 0 ? lookup[old[i - 1]] : center;
        const right = old[i + 1] >= 0 ? lookup[old[i + 1]] : center;
        const up = old[i - width] >= 0 ? lookup[old[i - width]] : center;
        const down = old[i + width] >= 0 ? lookup[old[i + width]] : center;
        let min = Math.min(center, left, right, up, down);
        let max = Math.max(center, left, right, up, down);

        if (tilted && x >= 3 && x < width - 3 && y >= 3 && y < height - 3) {
          for (const j of [i - 2, i + 2, i - 2 * width, i + 2 * width]) {
            if (old[j] < 0) continue;
            min = Math.min(min, lookup[old[j]]);
            max = Math.max(max, lookup[old[j]]);
          }
        }
        if (value >= min - limit && value <= max + limit) continue;
      }

      cells[row + Math.floor(x / 3)]++;
      changed++;
    }
  }

  if (valid < width * height * 0.55 || changed > valid * 0.24) return null;

  const minPixels = { high: 7, normal: 11, low: 20 }[sensitivity] ?? 11;
  const boxes = regions(cells, columns, rows, width, height, minPixels);
  if (!moving) return boxes;

  // Слишком широкие или рассеянные изменения означают ненадёжное совмещение.
  if (boxes.length >= 24 && changed > valid * 0.025) return null;
  if (boxes.some(([, , w, h]) => w * h > 0.25 * width * height)) return null;

  if (boxes.length >= 8) {
    const xBins = new Set();
    const yBins = new Set();
    const tiles = new Set();
    for (const [x, y, w, h] of boxes) {
      const column = Math.min(3, Math.floor(4 * (x + w / 2) / width));
      const row = Math.min(3, Math.floor(4 * (y + h / 2) / height));
      xBins.add(column);
      yBins.add(row);
      tiles.add(row * 4 + column);
    }
    if (tiles.size >= 7 && xBins.size >= 3 && yBins.size >= 3) return null;
  }
  return boxes;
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
    const drift = transform.drift ?? 0;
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
