import { networkEndpoint, openNetwork } from "./network.js";
import { startAnalysis } from "./vision/analysis.js";

const byId = id => document.getElementById(id);
const video = byId("video");
const overlay = byId("overlay");
const preview = byId("preview");
const kind = byId("kind");
const device = byId("source");
const endpoint = byId("endpoint");
const mode = byId("mode");
const sensitivity = byId("sensitivity");
const size = byId("size");
const button = byId("connect");
const status = byId("status");
const controls = [kind, device, endpoint, mode, sensitivity, size];

let session = null;

function setStatus(message) {
  status.textContent = message;
}

async function cameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return;

  const all = await navigator.mediaDevices.enumerateDevices();
  const inputs = all.filter(input => input.kind === "videoinput" && input.deviceId);
  const selected = device.value;

  device.replaceChildren(new Option("Камера по умолчанию", ""));
  for (const [index, input] of inputs.entries()) {
    device.add(new Option(input.label || `Камера ${index + 1}`, input.deviceId));
  }
  if (inputs.some(input => input.deviceId === selected)) device.value = selected;
}

function showFields() {
  byId("local-field").hidden = kind.value !== "local";
  byId("network-field").hidden = kind.value !== "network";
  mode.value = kind.value.startsWith("drone") ? "moving" : "fixed";
  if (kind.value === "local") cameras().catch(() => {});
}

function readSource() {
  if (kind.value === "local") {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Для камеры устройства открой localhost на Mac или страницу по HTTPS.");
    }
    return { type: "local", device: device.value };
  }

  if (kind.value === "network") return networkEndpoint(endpoint.value);

  const hls = kind.value === "drone-hls";
  const url = new URL(location.origin);
  url.port = hls ? "8888" : "8889";
  url.pathname = hls ? "/live/drone/index.m3u8" : "/live/drone/whep";
  return networkEndpoint(url.href);
}

function releaseVideo() {
  video.pause();
  video.srcObject = null;
  video.removeAttribute("src");
  video.removeAttribute("crossorigin");
  video.load();
  video.dataset.source = "";
  preview.classList.remove("has-video");
}

function stop(message = "Источник выключен") {
  const previous = session;
  session = null;
  if (previous) {
    clearTimeout(previous.retry);
    previous.attempt?.abort();
  }

  releaseVideo();
  for (const element of controls) element.disabled = false;
  button.textContent = "Подключить";
  setStatus(message);
}

const localErrors = {
  NotAllowedError: "Доступ к камере запрещён. Проверь разрешение браузера и настройки macOS.",
  NotFoundError: "Камера не найдена.",
  NotReadableError: "Камера занята или отключена.",
  OverconstrainedError: "Выбранная камера недоступна."
};

const analysisStates = {
  warmup: "Первый кадр",
  unregistered: "Мало совпадений фона",
  scene: "Резкая смена изображения"
};

function attempt(current) {
  if (session !== current) return;

  const controller = new AbortController();
  const { signal } = controller;
  current.attempt = controller;

  const spec = current.spec;
  const local = spec.type === "local";
  const label = { whep: "WebRTC", hls: "HLS", local: "Камера" }[spec.type];
  video.dataset.source = local ? "local" : "network";
  setStatus(local ? "Ожидаю разрешение камеры…" : `${label} · подключение…`);

  let callback = null;
  let analysis = null;
  let timer = null;
  let lastFrame = performance.now();
  let first = true;
  let frameCount = 0;
  let intervalStart = lastFrame;
  let fps = 0;
  let lastShown = -Infinity;

  signal.addEventListener("abort", () => {
    clearInterval(timer);
    if (callback !== null) video.cancelVideoFrameCallback(callback);
    analysis?.close();
  }, { once: true });

  function failed(error, fatal = false) {
    if (signal.aborted || session !== current) return;
    const detail = localErrors[error.name] || error.message || String(error);

    if (local || fatal || error.permanent) {
      stop(detail);
      return;
    }

    controller.abort();
    releaseVideo();

    const seconds = Math.min(12, 2 ** Math.min(++current.failures, 4));
    setStatus(`${label} · ${detail} · повтор через ${seconds} с`);
    current.retry = setTimeout(() => attempt(current), seconds * 1000);
  }

  function showResult(result) {
    frameCount++;
    const now = performance.now();
    if (now - intervalStart >= 1000) {
      fps = frameCount * 1000 / (now - intervalStart);
      frameCount = 0;
      intervalStart = now;
    }

    if (now - lastShown < 350) return;
    lastShown = now;

    const detection = result.state === "ok"
      ? `Зон движения: ${result.boxes.length}`
      : analysisStates[result.state];

    const support = current.settings.mode === "moving" && result.inliers
      ? ` · опор: ${result.inliers}`
      : "";

    setStatus(
      `${label} · ${video.videoWidth}×${video.videoHeight} · ${detection}${support}` +
      ` · анализ ${fps.toFixed(1)} кадр/с · ${Math.round(result.ms)} мс`
    );
  }

  try {
    analysis = startAnalysis(video, overlay, current.settings, showResult, error => failed(error, true));
  } catch (error) {
    failed(error, true);
    return;
  }

  function onFrame(now, metadata) {
    if (signal.aborted) return;

    if (!first && now - lastFrame > 1000) analysis.invalidate();
    first = false;
    lastFrame = now;
    current.failures = 0;
    preview.classList.add("has-video");

    try {
      if (!document.hidden) analysis.frame(now, metadata.mediaTime);
    } catch (error) {
      const detail = error.name === "SecurityError"
        ? new Error("Нет доступа к пикселям. Разреши адрес AI_CHECK в настройках CORS HLS-сервера.")
        : error;
      failed(detail, true);
    }

    if (!signal.aborted) callback = video.requestVideoFrameCallback(onFrame);
  }

  callback = video.requestVideoFrameCallback(onFrame);

  document.addEventListener("visibilitychange", () => {
    lastFrame = performance.now();
    analysis.invalidate();
  }, { signal });

  timer = setInterval(() => {
    if (document.hidden) return;
    const age = performance.now() - lastFrame;

    if (age > 1500 && !first) {
      analysis.invalidate();
      setStatus(`${label} · новые кадры не поступают`);
    }
    if (first && !local && age > 4000) {
      setStatus(`${label} · ожидаю первый декодированный кадр…`);
    }
    if (!local && age > (first ? 22000 : 9500)) {
      failed(new Error("Истекло время ожидания кадров"));
    }
  }, 500);

  async function connect() {
    if (!local) {
      await openNetwork(spec, video, signal, failed);
      return;
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: spec.device ? { deviceId: { exact: spec.device } } : true
    });
    const closeTracks = () => stream.getTracks().forEach(track => track.stop());

    if (signal.aborted) {
      closeTracks();
      return;
    }

    signal.addEventListener("abort", closeTracks, { once: true });
    stream.getVideoTracks()[0].addEventListener("ended", () => {
      failed(new Error("Камера отключена"));
    }, { signal });

    video.srcObject = stream;
    await video.play();
    if (!signal.aborted) cameras().catch(() => {});
  }

  connect().catch(error => failed(error));
}

button.onclick = () => {
  if (session) {
    stop();
    return;
  }

  try {
    if (typeof video.requestVideoFrameCallback !== "function" || typeof Worker === "undefined") {
      throw new Error("Для покадрового анализа открой современный Safari или Chrome.");
    }

    session = {
      spec: readSource(),
      settings: {
        mode: mode.value,
        sensitivity: sensitivity.value,
        size: Number(size.value)
      },
      failures: 0
    };

    for (const element of controls) element.disabled = true;
    button.textContent = "Остановить";
    attempt(session);
  } catch (error) {
    stop(error.message);
  }
};

kind.addEventListener("change", showFields);
navigator.mediaDevices?.addEventListener?.("devicechange", () => {
  if (kind.value === "local") cameras().catch(() => {});
});
window.addEventListener("pagehide", () => stop());
showFields();
