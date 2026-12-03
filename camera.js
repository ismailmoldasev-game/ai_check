import { createMotionDetector } from "./test motion/motion.js";

const video = document.querySelector("#video");
const overlay = document.querySelector("#overlay");
const source = document.querySelector("#source");
const button = document.querySelector("#connect");
const status = document.querySelector("#status");

let stream = null;
let frameCallback = null;
let watchdog = null;

async function refreshCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cameras = devices.filter(device => device.kind === "videoinput");
  const selected = stream?.getVideoTracks()[0]?.getSettings().deviceId
    || source.value;

  source.replaceChildren(new Option("Камера по умолчанию", ""));
  for (const [index, camera] of cameras.entries()) {
    if (camera.deviceId) {
      source.add(new Option(camera.label || `Камера ${index + 1}`, camera.deviceId));
    }
  }
  if ([...source.options].some(option => option.value === selected)) {
    source.value = selected;
  }
}

function stopCamera(message = "Камера выключена") {
  clearInterval(watchdog);
  if (frameCallback !== null) video.cancelVideoFrameCallback(frameCallback);
  frameCallback = null;

  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);

  source.disabled = false;
  button.textContent = "Подключить камеру";
  status.textContent = message;
}

async function startCamera() {
  button.disabled = true;
  source.disabled = true;
  status.textContent = "Ожидаю доступ к камере…";

  try {
    const selected = source.value;
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: selected ? { deviceId: { exact: selected } } : true
    });

    const track = stream.getVideoTracks()[0];
    track.onended = () => stopCamera("Камера отключена");
    video.srcObject = stream;
    await video.play();

    const analyze = createMotionDetector(overlay);
    let lastFrame = performance.now();
    let lastAnalysis = -Infinity;

    function onFrame(now) {
      lastFrame = now;
      if (now - lastAnalysis >= 80) {
        const regions = analyze(video);
        status.textContent =
          `Кадры поступают · ${video.videoWidth} × ${video.videoHeight} · Зон движения: ${regions}`;
        lastAnalysis = now;
      }
      frameCallback = video.requestVideoFrameCallback(onFrame);
    }

    status.textContent = "Камера подключена. Ожидаю первый кадр…";
    frameCallback = video.requestVideoFrameCallback(onFrame);
    watchdog = setInterval(() => {
      if (!document.hidden && performance.now() - lastFrame > 2000) {
        status.textContent = "Новые кадры не поступают";
        overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);
      }
    }, 500);

    button.textContent = "Остановить";
    refreshCameras().catch(() => {});
  } catch (error) {
    const messages = {
      NotAllowedError: "Доступ запрещён. Разреши камеру для этой страницы в браузере.",
      NotFoundError: "Mac не видит доступную камеру.",
      NotReadableError: "Не удалось открыть камеру. Проверь подключение.",
      OverconstrainedError: "Выбранная камера недоступна. Выбери другую."
    };
    stopCamera(messages[error.name] || `Ошибка камеры: ${error.message}`);
    refreshCameras().catch(() => {});
  } finally {
    button.disabled = false;
  }
}

button.onclick = () => stream ? stopCamera() : startCamera();

if (navigator.mediaDevices && typeof video.requestVideoFrameCallback === "function") {
  refreshCameras().catch(() => {});
  navigator.mediaDevices.addEventListener("devicechange", () => {
    refreshCameras().catch(() => {});
  });
} else {
  button.disabled = true;
  status.textContent = window.isSecureContext
    ? "Этот браузер не поддерживает захват кадров."
    : "Интерфейс открыт. Для включения камеры на этом устройстве нужен HTTPS.";
}
