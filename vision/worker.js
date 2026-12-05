import { MotionDetector, toGray } from "./detector.js";

const detector = new MotionDetector();

self.onmessage = ({ data }) => {
  const { rgba, width, height, time, mode, sensitivity, id } = data;
  const started = performance.now();

  try {
    const gray = toGray(new Uint8ClampedArray(rgba), width, height);
    const result = detector.analyze(gray, width, height, time, mode, sensitivity);
    self.postMessage({
      ...result,
      id,
      time,
      width,
      height,
      ms: performance.now() - started
    });
  } catch (error) {
    self.postMessage({ id, error: String(error.message ?? error) });
  }
};
