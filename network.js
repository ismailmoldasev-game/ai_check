export function networkEndpoint(value) {
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Вставь полный адрес WHEP или HLS, начиная с http:// или https://.");
  }

  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Вставь HTTP(S)-адрес потока без логина и пароля.");
  }

  const path = url.pathname.replace(/\/+$/, "");
  if (!path) throw new Error("В адресе нужен путь камеры, например /live/drone/whep.");

  url.hash = "";
  if (/\.m3u8$/i.test(path)) {
    url.pathname = path;
    return { type: "hls", url: url.href };
  }

  if (url.port === "8888" && !path.endsWith("/whep")) {
    url.pathname = path + "/index.m3u8";
    return { type: "hls", url: url.href };
  }

  url.pathname = path.endsWith("/whep") ? path : path + "/whep";
  return { type: "whep", url: url.href };
}

function waitForIce(peer, signal) {
  return new Promise((resolve, reject) => {
    let timer;

    function finish(error) {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", check);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    }

    function check() {
      if (peer.iceGatheringState === "complete") finish();
    }

    function abort() {
      finish(signal.reason);
    }

    peer.addEventListener("icegatheringstatechange", check);
    signal.addEventListener("abort", abort, { once: true });
    timer = setTimeout(finish, 2500);
    if (signal.aborted) abort();
    else check();
  });
}

async function readWebRTC(url, video, signal, fail) {
  const peer = new RTCPeerConnection({ iceServers: [] });
  let sessionUrl;

  function releaseSession() {
    if (!sessionUrl) return;
    fetch(sessionUrl, { method: "DELETE", keepalive: true }).catch(() => {});
    sessionUrl = undefined;
  }

  signal.addEventListener("abort", () => {
    peer.close();
    releaseSession();
  }, { once: true });

  peer.addEventListener("connectionstatechange", () => {
    if (peer.connectionState === "failed") {
      fail(new Error("Соединение WebRTC прервано"));
    }
  }, { signal });

  peer.addEventListener("track", ({ track }) => {
    if (track.kind !== "video" || signal.aborted) return;
    video.srcObject = new MediaStream([track]);
    track.addEventListener("ended", () => {
      fail(new Error("Видеотрек остановился"));
    }, { once: true, signal });
    video.play().catch(fail);
  }, { signal });

  // Собираем локальные адреса ICE и отправляем их вместе с предложением SDP.
  peer.addTransceiver("video", { direction: "recvonly" });
  await peer.setLocalDescription(await peer.createOffer());
  await waitForIce(peer, signal);
  if (signal.aborted) return;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/sdp" },
    body: peer.localDescription.sdp,
    signal
  });

  if (response.status === 404) throw new Error("MediaMTX не нашёл активный поток");
  if (response.status !== 201) throw new Error("WHEP · HTTP " + response.status);

  const location = response.headers.get("Location");
  if (!location) throw new Error("В ответе WHEP нет Location. Проверь доступ к потоку и CORS.");

  const target = new URL(location, response.url || url);
  if (target.origin !== new URL(url).origin) {
    throw new Error("Адрес WHEP-сеанса ведёт на другой сервер.");
  }

  sessionUrl = target.href;
  if (signal.aborted) {
    releaseSession();
    return;
  }

  const sdp = await response.text();
  if (!signal.aborted) await peer.setRemoteDescription({ type: "answer", sdp });
}

let hlsLibrary;

function loadLocalHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLibrary) return hlsLibrary;

  const script = document.createElement("script");
  script.src = new URL("./vendor/network/hls.min.js", import.meta.url);
  hlsLibrary = new Promise((resolve, reject) => {
    script.onload = () => window.Hls
      ? resolve(window.Hls)
      : reject(new Error("В файле hls.min.js отсутствует библиотека Hls."));
    script.onerror = () => {
      reject(new Error("Для HLS открой Safari или добавь vendor/network/hls.min.js."));
    };
    document.head.append(script);
  }).catch(error => {
    hlsLibrary = undefined;
    script.remove();
    error.permanent = true;
    throw error;
  });

  return hlsLibrary;
}

export async function openNetwork(spec, video, signal, onError) {
  const fail = error => {
    if (!signal.aborted) onError(error);
  };

  if (spec.type === "whep") {
    if (!window.RTCPeerConnection) {
      throw new Error("Для WebRTC открой AI_CHECK в современном браузере.");
    }
    await readWebRTC(spec.url, video, signal, fail);
    return;
  }

  const play = () => {
    if (!signal.aborted) video.play().catch(fail);
  };

  // Разрешение CORS нужно поставить до адреса видео, чтобы читать пиксели.
  video.crossOrigin = "anonymous";
  video.addEventListener("error", () => {
    fail(new Error(video.error?.message || "Ошибка чтения HLS"));
  }, { signal });

  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = spec.url;
    play();
    return;
  }

  const Hls = await loadLocalHls();
  if (signal.aborted) return;

  if (!Hls.isSupported()) {
    onError(new Error("HLS недоступен в этом браузере. Выбери WebRTC."), true);
    return;
  }

  const player = new Hls({
    lowLatencyMode: true,
    backBufferLength: 8,
    maxLiveSyncPlaybackRate: 1.1
  });

  signal.addEventListener("abort", () => player.destroy(), { once: true });
  player.on(Hls.Events.ERROR, (_event, data) => {
    if (data.fatal) fail(new Error("HLS · " + data.details));
  });
  player.on(Hls.Events.MEDIA_ATTACHED, () => {
    if (!signal.aborted) player.loadSource(spec.url);
  });
  player.on(Hls.Events.MANIFEST_PARSED, play);
  player.attachMedia(video);
}
