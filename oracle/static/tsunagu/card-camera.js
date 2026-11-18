"use strict";

window.attachTsunaguCamera = function attachCamera(form, useCapturedPhoto, draftReady) {
  const panel = form.querySelector("[data-card-camera]");
  if (!panel?.showModal || !navigator.mediaDevices?.getUserMedia || typeof DataTransfer !== "function"
    || !window.tsunaguCardDetection) return;

  const offer = form.querySelector("[data-draft-offer]");
  const open = form.querySelector("[data-camera-open]");
  const close = panel.querySelector("[data-camera-close]");
  const manual = panel.querySelector("[data-camera-manual]");
  const retry = panel.querySelector("[data-camera-retry]");
  const shutter = panel.querySelector("[data-camera-capture]");
  const status = panel.querySelector("[data-camera-status]");
  const preview = panel.querySelector("[data-camera-preview]");
  const guide = panel.querySelector("[data-camera-guide]");
  const video = panel.querySelector("video");
  const sample = document.createElement("canvas");
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  if (!sampleContext) return;

  let stream;
  let timer;
  let attempt = 0;
  let capturing = false;

  function stop() {
    attempt++;
    clearInterval(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    capturing = false;
    preview.hidden = true;
    shutter.hidden = true;
    guide.removeAttribute("data-aligned");
  }

  function showEntry() {
    stop();
    panel.close();
  }

  function showRetry(message) {
    stop();
    status.textContent = message;
    retry.hidden = false;
  }

  function geometry() {
    const view = video.getBoundingClientRect();
    const frame = guide.getBoundingClientRect();
    if (!view.width || !view.height || !video.videoWidth || !video.videoHeight) return null;
    const scale = Math.max(view.width / video.videoWidth, view.height / video.videoHeight);
    const width = view.width / scale;
    const height = view.height / scale;
    return {
      source: {
        x: (video.videoWidth - width) / 2,
        y: (video.videoHeight - height) / 2,
        width,
        height,
      },
      frame: {
        x: (frame.left - view.left) / view.width,
        y: (frame.top - view.top) / view.height,
        width: frame.width / view.width,
        height: frame.height / view.height,
      },
    };
  }

  async function capture({ source }, box) {
    if (capturing || !stream) return;
    capturing = true;
    shutter.disabled = true;
    status.textContent = "写真を補正しています…";
    const current = attempt;
    const padding = box.corners ? 0.08 : 0.04;
    const x = Math.max(0, box.x - box.width * padding);
    const y = Math.max(0, box.y - box.height * padding);
    const width = (Math.min(1, box.x + box.width * (1 + padding)) - x) * source.width;
    const height = (Math.min(1, box.y + box.height * (1 + padding)) - y) * source.height;
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 2048 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext("2d").drawImage(video, source.x + x * source.width, source.y + y * source.height,
        width, height, 0, 0, canvas.width, canvas.height);
      const corners = box.corners?.map((point) => ({
        x: (point.x - x) * source.width / width * canvas.width,
        y: (point.y - y) * source.height / height * canvas.height,
      }));
      const corrected = window.tsunaguCardPhoto?.process(canvas, corners) ?? canvas;
      const image = await new Promise((resolve) => corrected.toBlob(resolve, "image/jpeg", 0.9));
      if (current !== attempt) return;
      if (!image) throw new Error("Camera snapshot unavailable");
      await useCapturedPhoto(new File([image], "card-camera.jpg", { type: "image/jpeg" }), canvas, corners);
      if (current === attempt) showEntry();
    } catch {
      if (current === attempt) showRetry("写真を撮影できませんでした。もう一度お試しください。");
    }
  }

  function scan({ source, frame }) {
    // Sample around the guide so a tall screen doesn't shrink the card in the detector.
    const sampleX = Math.max(0, frame.x - frame.width * 0.12);
    const sampleY = Math.max(0, frame.y - frame.height * 0.18);
    const sampleWidth = Math.min(1 - sampleX, frame.width * 1.24);
    const sampleHeight = Math.min(1 - sampleY, frame.height * 1.36);
    const sourceWidth = source.width * sampleWidth;
    const sourceHeight = source.height * sampleHeight;
    const scale = Math.min(1, 260 / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    if (sample.width !== width || sample.height !== height) {
      sample.width = width;
      sample.height = height;
    }
    sampleContext.drawImage(video, source.x + sampleX * source.width, source.y + sampleY * source.height,
      sourceWidth, sourceHeight, 0, 0, width, height);
    const data = sampleContext.getImageData(0, 0, width, height);
    const box = window.tsunaguCardDetection.detectCard(data, {
      x: (frame.x - sampleX) / sampleWidth * width,
      y: (frame.y - sampleY) / sampleHeight * height,
      width: frame.width / sampleWidth * width,
      height: frame.height / sampleHeight * height,
    });
    const project = (point) => ({
      x: sampleX + point.x / width * sampleWidth,
      y: sampleY + point.y / height * sampleHeight,
    });
    return {
      pixels: data.data,
      candidate: box && {
        ...project(box),
        width: box.width / width * sampleWidth,
        height: box.height / height * sampleHeight,
        corners: box.corners?.map(project),
      },
    };
  }

  function watch() {
    let latest;
    let previousPixels;
    let steadySince;
    let lastTime = -1;
    let lastSeen = 0;
    timer = setInterval(() => {
      if (capturing || document.hidden || video.readyState < 2 || video.currentTime === lastTime) return;
      lastTime = video.currentTime;
      const layout = geometry();
      if (!layout) return;
      try {
        const { pixels, candidate } = scan(layout);
        const now = performance.now();
        guide.toggleAttribute("data-aligned", Boolean(candidate));
        const message = candidate ? "そのまま動かさずにお待ちください。" : "名刺を枠に合わせてください。";
        if (status.textContent !== message) status.textContent = message;
        if (!candidate || !latest || now - lastSeen > 350 || imageMoved(previousPixels, pixels)
          || ["x", "y", "width", "height"].some((key) => Math.abs(candidate[key] - latest[key]) > 0.02)) {
          steadySince = now;
          latest = candidate;
        }
        previousPixels = pixels;
        lastSeen = now;
        if (candidate && now - steadySince >= 650) void capture(layout, candidate);
      } catch {
        showRetry("カメラの映像を読み取れませんでした。");
      }
    }, 145);
  }

  async function start() {
    if (!offer.hidden || document.hidden) return;
    stop();
    if (!panel.open) panel.showModal();
    retry.hidden = true;
    status.textContent = "カメラを起動しています…";
    const current = attempt;
    try {
      const camera = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
      });
      if (current !== attempt || document.hidden) {
        camera.getTracks().forEach((track) => track.stop());
        if (current === attempt) showRetry("カメラを再開できます。");
        return;
      }
      stream = camera;
      camera.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (current === attempt) showRetry("カメラが停止しました。");
      });
      preview.hidden = false;
      video.srcObject = camera;
      await video.play();
      if (current !== attempt) return;
      status.textContent = "名刺を枠に合わせてください。";
      shutter.disabled = false;
      shutter.hidden = false;
      watch();
    } catch {
      if (current === attempt) showRetry("カメラを起動できませんでした。ブラウザのカメラの許可を確認してください。");
    }
  }

  shutter.addEventListener("click", () => {
    const layout = geometry();
    if (!layout || video.readyState < 2) return;
    try {
      void capture(layout, scan(layout).candidate ?? layout.frame);
    } catch {
      void capture(layout, layout.frame);
    }
  });
  open.addEventListener("click", start);
  form.addEventListener("tsunagu:draft-discarded", start);
  close.addEventListener("click", showEntry);
  retry.addEventListener("click", start);
  manual.addEventListener("click", () => {
    showEntry();
    form.elements.namedItem("name").focus();
  });
  panel.addEventListener("cancel", (event) => {
    event.preventDefault();
    showEntry();
  });
  form.addEventListener("submit", stop);
  window.addEventListener("pagehide", () => {
    if (panel.open) showRetry("カメラを再開できます。");
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && stream) showRetry("カメラを再開できます。");
  });

  const initialAttempt = attempt;
  open.hidden = false;
  panel.showModal();
  status.textContent = "下書きを確認しています…";
  draftReady.then((ready) => {
    if (attempt !== initialAttempt) return;
    if (ready && !document.hidden) void start();
    else showEntry();
  });
};

function imageMoved(previous, current) {
  if (!previous || previous.length !== current.length) return true;
  let changed = 0;
  let compared = 0;
  for (let index = 0; index < current.length; index += 124) {
    if (Math.abs(current[index + 1] - previous[index + 1]) > 25) changed++;
    compared++;
  }
  return changed / compared > 0.12;
}
