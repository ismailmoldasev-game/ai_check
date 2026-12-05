export function startAnalysis(video, overlay, settings, onResult, onError) {
  const sample = document.createElement("canvas");
  const pixels = sample.getContext("2d", { willReadFrequently: true });
  const pen = overlay.getContext("2d");
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

  let closed = false;
  let busySince = null;
  let currentId = 0;
  let lastSent = -Infinity;
  let lastTime = -Infinity;
  let generation = 0;
  let jobGeneration = 0;
  let lastSourceWidth = 0;
  let lastSourceHeight = 0;

  function clear() {
    pen.clearRect(0, 0, overlay.width, overlay.height);
  }

  function invalidate() {
    generation++;
    clear();
  }

  function close() {
    closed = true;
    worker.terminate();
    clear();
  }

  worker.onerror = event => {
    if (!closed) onError(new Error(event.message || "Не загрузился vision/worker.js"));
  };

  worker.onmessage = ({ data }) => {
    if (closed || currentId !== data.id) return;

    const age = performance.now() - busySince;
    busySince = null;
    if (data.error) {
      onError(new Error(data.error));
      return;
    }

    if (jobGeneration !== generation || age > 450) {
      clear();
      return;
    }

    if (overlay.width !== data.width || overlay.height !== data.height) {
      overlay.width = data.width;
      overlay.height = data.height;
    }

    clear();
    pen.strokeStyle = "#3dff80";
    pen.lineWidth = Math.max(1, Math.max(data.width, data.height) / 350);
    for (const [x, y, width, height] of data.boxes) {
      pen.strokeRect(x, y, width, height);
    }
    onResult(data);
  };

  function frame(now, mediaTime) {
    if (closed) return;

    if (video.videoWidth !== lastSourceWidth || video.videoHeight !== lastSourceHeight) {
      invalidate();
      lastSourceWidth = video.videoWidth;
      lastSourceHeight = video.videoHeight;
    }

    if (busySince !== null) {
      if (now - busySince > 4000) {
        onError(new Error("Анализ кадра не завершился. Переподключи источник."));
      }
      return;
    }

    if (now - lastSent < 79 || !lastSourceWidth || !lastSourceHeight || mediaTime === lastTime) return;

    const scale = Math.min(1, settings.size / Math.max(lastSourceWidth, lastSourceHeight));
    const width = Math.max(1, Math.round(lastSourceWidth * scale));
    const height = Math.max(1, Math.round(lastSourceHeight * scale));

    if (sample.width !== width || sample.height !== height) {
      sample.width = width;
      sample.height = height;
    }

    pixels.drawImage(video, 0, 0, width, height);
    const rgba = pixels.getImageData(0, 0, width, height).data.buffer;

    busySince = now;
    lastSent = now;
    lastTime = mediaTime;
    jobGeneration = generation;

    worker.postMessage({
      id: ++currentId,
      rgba,
      width,
      height,
      time: mediaTime * 1000,
      mode: settings.mode,
      sensitivity: settings.sensitivity
    }, [rgba]);
  }

  return { frame, invalidate, close };
}
