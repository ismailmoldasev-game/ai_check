export function createMotionDetector(overlay) {
  const sample = document.createElement("canvas");
  const pixels = sample.getContext("2d", { willReadFrequently: true });
  const pen = overlay.getContext("2d");
  let previous = null;

  return function analyze(video) {
    // Для поиска движения достаточно маленькой копии кадра.
    const scale = 160 / Math.max(video.videoWidth, video.videoHeight);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));

    if (sample.width !== width || sample.height !== height) {
      sample.width = overlay.width = width;
      sample.height = overlay.height = height;
      previous = null;
    }

    pixels.drawImage(video, 0, 0, width, height);
    const current = pixels.getImageData(0, 0, width, height).data;
    const boxes = previous ? findMotion(current, previous, width, height) : [];
    previous = current;

    pen.clearRect(0, 0, width, height);
    pen.strokeStyle = "#3dff80";
    pen.lineWidth = 0.7;
    for (const [x, y, w, h] of boxes) pen.strokeRect(x, y, w, h);
    return boxes.length;
  };
}

function findMotion(current, previous, width, height) {
  const step = 4;
  const cols = Math.ceil(width / step);
  const rows = Math.ceil(height / step);
  const cells = new Uint8Array(cols * rows);

  // Считаем изменившиеся пиксели в каждом квадрате 4 × 4.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = (y * width + x) * 4;
      const change =
        Math.abs(current[pixel] - previous[pixel]) +
        Math.abs(current[pixel + 1] - previous[pixel + 1]) +
        Math.abs(current[pixel + 2] - previous[pixel + 2]);

      if (change > 90) {
        const cell = Math.floor(y / step) * cols + Math.floor(x / step);
        cells[cell]++;
      }
    }
  }

  // Соединяем соседние активные квадраты в отдельные области.
  const boxes = [];
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] < 3) continue;

    const queue = [start];
    cells[start] = 0;
    let left = cols, right = 0, top = rows, bottom = 0;

    for (const index of queue) {
      const x = index % cols;
      const y = Math.floor(index / cols);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);

      for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx++) {
          const neighbor = ny * cols + nx;
          if (cells[neighbor] < 3) continue;
          cells[neighbor] = 0;
          queue.push(neighbor);
        }
      }
    }

    if (queue.length >= 2) {
      boxes.push([
        left * step, top * step,
        (right - left + 1) * step, (bottom - top + 1) * step
      ]);
    }
  }
  return boxes;
}

