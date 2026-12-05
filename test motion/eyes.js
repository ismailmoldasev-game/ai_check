const video = document.querySelector("#video");
const preview = document.querySelector("#preview");

const badge = document.createElement("div");
badge.hidden = true;
badge.style.cssText = `
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 2;
  padding: 8px 12px;
  background: rgba(18, 22, 19, 0.92);
  border: 1px solid #596159;
  border-left: 3px solid #e8b75d;
  border-radius: 4px;
  color: #edf0e9;
  font: 13px/1.4 ui-monospace, Menlo, monospace;
  pointer-events: none;
`;
preview.append(badge);

let model = null;
let loading = false;
let previousFrame = -1;
let lastFreshFrame = 0;

async function prepareEyes() {
  if (video.dataset.source !== "local") return;
  badge.hidden = false;
  if (model || loading) return;

  loading = true;
  badge.textContent = "Глаза · загрузка модели…";

  try {
    const { FilesetResolver, FaceLandmarker } =
      await import("../vendor/mediapipe/vision_bundle.mjs");
    const engine = await FilesetResolver.forVisionTasks("./vendor/mediapipe/wasm");

    model = await FaceLandmarker.createFromOptions(engine, {
      baseOptions: { modelAssetPath: "./vendor/face_landmarker.task" },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true
    });

    badge.textContent = "Глаза · поиск лица…";
  } catch (error) {
    badge.textContent = "Модель глаз не загрузилась · проверь папку vendor";
    console.error("Загрузка модели глаз:", error);
  } finally {
    loading = false;
  }
}

function describeEyes(scores) {
  const leftClosed = scores.eyeBlinkLeft >= 0.55;
  const rightClosed = scores.eyeBlinkRight >= 0.55;
  if (leftClosed && rightClosed) return "Глаза закрыты";
  if (leftClosed) return "Левый глаз закрыт";
  if (rightClosed) return "Правый глаз закрыт";

  const x = (
    scores.eyeLookOutRight + scores.eyeLookInLeft -
    scores.eyeLookOutLeft - scores.eyeLookInRight
  ) / 2;
  const y = (
    scores.eyeLookUpLeft + scores.eyeLookUpRight -
    scores.eyeLookDownLeft - scores.eyeLookDownRight
  ) / 2;

  let direction = "прямо";
  if (Math.max(Math.abs(x), Math.abs(y)) > 0.22) {
    if (Math.abs(x) > Math.abs(y)) {
      direction = x > 0 ? "вправо" : "влево";
    } else {
      direction = y > 0 ? "вверх" : "вниз";
    }
  }
  return `Глаза открыты · ${direction}`;
}

video.addEventListener("playing", () => {
  badge.hidden = video.dataset.source !== "local";
  if (!badge.hidden) prepareEyes();
});

video.addEventListener("emptied", () => {
  badge.hidden = true;
  previousFrame = -1;
});

setInterval(() => {
  if (video.dataset.source !== "local" || !model || !video.srcObject ||
      video.paused || document.hidden) return;

  const now = performance.now();
  if (video.readyState < 2 || video.currentTime === previousFrame) {
    if (now - lastFreshFrame > 1500) badge.textContent = "Глаза · ожидание кадра";
    return;
  }

  previousFrame = video.currentTime;
  lastFreshFrame = now;

  try {
    const result = model.detectForVideo(video, now);
    const categories = result.faceBlendshapes[0]?.categories;

    if (!categories?.length) {
      badge.textContent = "Лицо вне кадра";
      return;
    }

    const scores = Object.fromEntries(categories.map(item => [item.categoryName, item.score]));
    badge.textContent = describeEyes(scores);
  } catch (error) {
    model.close();
    model = null;
    badge.textContent = "Ошибка анализа глаз · переподключи камеру";
    console.error("Анализ глаз:", error);
  }
}, 100);
