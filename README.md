# Видеоконтроль

Скачай проект через **Code → Download ZIP**, распакуй его и в Терминале из папки с `server.py` выполни

```sh
python3 server.py
```

Открой на Mac адрес, который напечатает Терминал. Оставь сервер запущенным, пока пользуешься программой. Для остановки нажми **Control + C**.

- **Подключить камеру** включает доступную камеру на Mac и запускает анализ движения и глаз.
- **Подключить устройство** показывает QR и ссылку. Открой ссылку на телефоне в той же локальной сети. На этом этапе телефон открывает интерфейс. Передача видео с телефона — отдельный этап.

Сервер подбирает свободный порт начиная с 8000. QR, модель и обработка кадров работают локально.

Для анализа глаз используются [MediaPipe Tasks Vision 0.10.14](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/0.10.14) и [Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker). Лицензия включена в [vendor/mediapipe/LICENSE](vendor/mediapipe/LICENSE). Генератор QR — [Project Nayuki](https://www.nayuki.io/page/qr-code-generator-library), лицензия MIT приведена в `vendor/qrcodegen.py`.
