"use strict";

const settingsMenu = document.querySelector(".app-settings");
if (settingsMenu) {
  document.addEventListener("pointerdown", (event) => {
    if (settingsMenu.open && !settingsMenu.contains(event.target)) settingsMenu.open = false;
  });
  settingsMenu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !settingsMenu.open) return;
    settingsMenu.open = false;
    settingsMenu.querySelector("summary").focus();
  });
}

const appearance = document.querySelector("#appearance");
if (appearance && window.tsunaguAppearance) {
  appearance.value = window.tsunaguAppearance.getPreference();
  appearance.closest(".appearance-bar").hidden = false;
  appearance.addEventListener("change", () => window.tsunaguAppearance.setPreference(appearance.value));
  window.addEventListener("tsunagu:appearance", (event) => {
    appearance.value = event.detail.preference;
  });
}

document.querySelectorAll("[data-card-photo]").forEach((image) => {
  const showError = () => {
    image.hidden = true;
    image.nextElementSibling.hidden = false;
  };
  image.addEventListener("error", showError);
  if (image.complete && !image.naturalWidth) showError();
});

const cardForm = document.querySelector("#card-form");
if (cardForm) {
  const note = cardForm.elements.namedItem("note");
  const noteTemplate = cardForm.querySelector("[data-note-template]");
  const noteCount = cardForm.querySelector("[data-note-count]");
  function updateNote() {
    noteTemplate.hidden = Boolean(note.value);
    noteCount.hidden = false;
    noteCount.textContent = new Intl.NumberFormat("ja").format(note.value.length) + " / 2,000";
  }
  note.addEventListener("input", updateNote);
  noteTemplate.addEventListener("click", () => {
    if (note.value) return;
    note.value = "出会った場所：\n話したこと：\n次に連絡すること：";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    note.focus();
  });
  updateNote();
  cardForm.addEventListener("invalid", (event) => {
    const details = event.target.closest("details");
    if (details) details.open = true;
  }, true);
  const useCapturedPhoto = attachPhotoPicker(cardForm);
  const draftReady = attachDraft(cardForm, updateNote);
  window.attachTsunaguCamera?.(cardForm, useCapturedPhoto, draftReady);
}

function attachPhotoPicker(form) {
  const input = form.elements.namedItem("image");
  const preview = form.querySelector("[data-photo-preview]");
  const existing = form.querySelector("[data-photo-existing]");
  const clear = form.querySelector("[data-photo-clear]");
  const status = form.querySelector("[data-photo-status]");
  const enhance = form.querySelector("[data-photo-enhance]");
  const buttons = [...form.querySelectorAll("button[type=submit]")];
  const setAnalysisPhoto = attachPhotoAnalysis(form);
  const canReplaceFile = typeof DataTransfer === "function";
  let generation = 0;
  let url;
  let prepared;
  let enhancement;
  let enhanced = false;
  function clearPreview() {
    enhancement?.abort();
    enhancement = null;
    prepared = null;
    enhanced = false;
    if (enhance) {
      enhance.hidden = true;
      enhance.disabled = false;
      enhance.textContent = "AIで画像を補正";
    }
    if (url) URL.revokeObjectURL(url);
    url = null;
    preview.hidden = true;
    preview.removeAttribute("src");
    clear.hidden = true;
    if (existing) existing.hidden = false;
    setAnalysisPhoto?.(null);
  }
  function showStatus(text) {
    status.textContent = text;
    status.hidden = !text;
  }
  function setBusy(busy) {
    buttons.forEach((button) => { button.disabled = busy; });
  }
  function showPhoto(photo, analyze = false) {
    if (canReplaceFile && photo !== input.files[0]) {
      const files = new DataTransfer();
      files.items.add(photo);
      input.files = files.files;
    }
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(photo);
    preview.src = url;
    preview.hidden = false;
    clear.hidden = false;
    if (existing) existing.hidden = true;
    setAnalysisPhoto?.(photo, analyze);
  }
  clear.addEventListener("click", () => {
    generation++;
    input.value = "";
    clearPreview();
    showStatus("");
    setBusy(false);
    input.focus();
  });
  async function preparePhoto(capture) {
    const current = ++generation;
    clearPreview();
    showStatus("");
    setBusy(false);
    const source = capture?.photo ?? input.files[0];
    if (!source) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(source.type) || source.size > 20 * 1024 * 1024) {
      showStatus("JPEG・PNG・WebPの20MB以下の写真を選んでください。");
      input.value = "";
      return;
    }

    setBusy(true);
    showStatus("写真を補正しています…");
    try {
      const result = capture ?? (canReplaceFile ? await prepareSelectedPhoto(source) : { photo: source });
      if (current !== generation) return;
      if (result.photo.size > maxPhotoBytes) {
        input.value = "";
        showStatus("写真を3MB以下に縮小してから選んでください。");
        return;
      }
      showPhoto(result.photo, Boolean(capture));
      if (enhance && result.sourceCanvas && window.tsunaguCardPhoto) {
        prepared = result;
        enhance.hidden = false;
      }
      showStatus("");
    } catch {
      if (current !== generation) return;
      input.value = "";
      showStatus("写真を読み込めませんでした。別の画像を選んでください。");
    } finally {
      if (current === generation) setBusy(false);
    }
  }

  enhance?.addEventListener("click", async () => {
    if (!prepared || enhancement) return;
    if (enhanced) {
      showPhoto(prepared.photo);
      enhanced = false;
      enhance.textContent = "AIで画像を補正";
      showStatus("自動補正に戻しました。");
      return;
    }

    const { sourceCanvas, corners } = prepared;
    const request = new AbortController();
    enhancement = request;
    enhance.disabled = true;
    setBusy(true);
    showStatus("AIで写真を補正しています…");
    try {
      const body = new FormData();
      body.set("image", await encodeCardPhoto(sourceCanvas));
      if (enhancement !== request) return;
      const response = await fetch(enhance.dataset.photoEnhance, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-CSRFToken": form.elements.namedItem("csrfmiddlewaretoken").value },
        body,
        signal: request.signal,
      });
      const adjustments = await response.json().catch(() => null);
      if (enhancement !== request) return;
      if (!response.ok || !adjustments) {
        showStatus(adjustments?.error || "AIで写真を補正できませんでした。");
        return;
      }
      if (!adjustments.corners && !adjustments.brightness && !adjustments.contrast && !adjustments.sharpness) {
        showStatus("AIで追加できる補正はありませんでした。");
        return;
      }
      const refinedCorners = adjustments.corners?.map(({ x, y }) => ({
        x: x * sourceCanvas.width,
        y: y * sourceCanvas.height,
      }));
      const corrected = window.tsunaguCardPhoto.process(sourceCanvas, refinedCorners ?? corners, adjustments);
      const photo = await encodeCardPhoto(corrected);
      if (enhancement !== request) return;
      showPhoto(photo);
      enhanced = true;
      enhance.textContent = "自動補正に戻す";
      showStatus("AI補正を適用しました。");
    } catch {
      if (enhancement === request) showStatus("AIで写真を補正できませんでした。");
    } finally {
      if (enhancement === request) {
        enhancement = null;
        enhance.disabled = false;
        setBusy(false);
      }
    }
  });
  window.addEventListener("pagehide", () => enhancement?.abort());
  input.addEventListener("change", () => { void preparePhoto(); });
  return (photo, sourceCanvas, corners) => preparePhoto({ photo, sourceCanvas, corners });
}

function attachPhotoAnalysis(form) {
  const controls = form.querySelector("[data-photo-analysis]");
  if (!controls) return;

  const button = controls.querySelector("[data-photo-read]");
  const status = controls.querySelector("[data-photo-analysis-status]");
  const offer = form.querySelector("[data-draft-offer]");
  const fields = ["name", "company", "department", "role", "email", "phone"]
    .map((name) => form.elements.namedItem(name));
  const edited = new Set();
  const failure = "写真を読み取れませんでした。もう一度試すか、手入力してください。";
  const handleDraft = "下書きを再開するか、破棄してから読み取ってください。";
  let photo;
  let active;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle("photo-analysis-error", error);
  }

  function cancel() {
    active?.abort();
    active = null;
    button.disabled = false;
    showStatus("");
  }

  form.addEventListener("input", (event) => {
    if (active) edited.add(event.target);
  });
  form.addEventListener("submit", cancel);
  window.addEventListener("pagehide", cancel);
  form.querySelector("[data-draft-restore]").addEventListener("click", cancel);
  form.querySelector("[data-draft-discard]").addEventListener("click", cancel);

  async function analyzePhoto() {
    if (!photo || active) return;
    if (!offer.hidden) {
      showStatus(handleDraft, true);
      return;
    }

    const emptyFields = fields.filter((field) => !field.value.trim());
    if (!emptyFields.length) {
      showStatus("すでにすべての読み取り対象項目が入力されています。");
      return;
    }

    edited.clear();
    const request = new AbortController();
    active = request;
    button.disabled = true;
    showStatus("写真を読み取っています…");
    const body = new FormData();
    body.set("image", photo);
    try {
      const response = await fetch(controls.dataset.photoAnalysis, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-CSRFToken": form.elements.namedItem("csrfmiddlewaretoken").value },
        body,
        signal: request.signal,
      });
      const data = await response.json().catch(() => null);
      if (active !== request) return;
      if (!response.ok || !data?.fields) {
        showStatus(data?.error || failure, true);
        return;
      }
      if (!offer.hidden) {
        showStatus(handleDraft, true);
        return;
      }

      let filled = false;
      for (const field of emptyFields) {
        const value = data.fields[field.name];
        if (edited.has(field) || field.value.trim() || typeof value !== "string" || !value.trim()) continue;
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        const details = field.closest("details");
        if (details) details.open = true;
        filled = true;
      }
      showStatus(filled ? "空欄に候補を入力しました。内容を確認してから保存してください。"
        : "入力できる候補がありませんでした。写真を選び直すか、手入力してください。");
    } catch {
      if (active === request) showStatus(failure, true);
    } finally {
      if (active === request) {
        active = null;
        button.disabled = false;
      }
    }
  }
  button.addEventListener("click", analyzePhoto);

  return (file, analyze = false) => {
    cancel();
    photo = file;
    controls.hidden = !file;
    if (file && analyze) void analyzePhoto();
  };
}

const maxPhotoBytes = 3 * 1024 * 1024;

async function encodeCardPhoto(canvas) {
  for (const quality of [0.9, 0.8, 0.64]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= maxPhotoBytes) {
      return new File([blob], "card.jpg", { type: "image/jpeg" });
    }
  }
  throw new Error("Card photo could not be encoded");
}

async function prepareSelectedPhoto(source) {
  const sourceUrl = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = sourceUrl;
    await image.decode();
    const largest = Math.max(image.naturalWidth, image.naturalHeight);

    const scale = Math.min(1, 2048 / largest);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const corners = findPhotoCorners(canvas);
    const corrected = window.tsunaguCardPhoto?.process(canvas, corners) ?? canvas;
    return { photo: await encodeCardPhoto(corrected), sourceCanvas: canvas, corners };
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

function findPhotoCorners(canvas) {
  try {
    const scale = Math.min(1, 360 / Math.max(canvas.width, canvas.height));
    const sample = document.createElement("canvas");
    sample.width = Math.max(1, Math.round(canvas.width * scale));
    sample.height = Math.max(1, Math.round(canvas.height * scale));
    const context = sample.getContext("2d", { willReadFrequently: true });
    context.drawImage(canvas, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height);
    const card = window.tsunaguCardDetection?.detectPhoto(pixels);
    return card?.corners.map(({ x, y }) => ({
      x: x * canvas.width / sample.width,
      y: y * canvas.height / sample.height,
    }));
  } catch {
    return undefined;
  }
}

function attachDraft(form, updateNote) {
  const keys = ["name", "company", "department", "role", "email", "phone", "met_on", "tag", "note"];
  const snapshot = () => Object.fromEntries(keys.map((key) => [key, form.elements.namedItem(key).value]));
  const initial = snapshot();
  const url = form.dataset.draftUrl;
  const versionInput = form.elements.namedItem("draft_version");
  const status = form.querySelector("[data-draft-status]");
  const offer = form.querySelector("[data-draft-offer]");
  const summary = form.querySelector("[data-draft-summary]");
  const restore = form.querySelector("[data-draft-restore]");
  const discard = form.querySelector("[data-draft-discard]");
  let saved = initial;
  let version = 0;
  let candidate = null;
  let ready = false;
  let submitting = false;
  let timer;
  let writing;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.hidden = false;
    status.classList.toggle("draft-save-error", error);
  }

  function setVersion(value) {
    version = value;
    versionInput.value = value || "";
  }

  function propose(draft, conflict = false) {
    candidate = draft;
    ready = false;
    clearTimeout(timer);
    setVersion(0);
    offer.hidden = !draft;
    if (conflict) {
      showStatus(draft ? "別の画面で下書きが更新されました。" : "別の画面で更新されています。入力内容を控えて、画面を開き直してください。", true);
    }
    if (!draft) return;
    summary.textContent = [draft.fields.name || "氏名未入力", draft.fields.company].filter(Boolean).join(" / ");
  }

  async function request(method, body, keepalive = false) {
    const response = await fetch(url, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-CSRFToken": form.elements.namedItem("csrfmiddlewaretoken").value,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
    });
    if (!response.ok && response.status !== 409) throw new Error("Draft request failed");
    return { ...await response.json(), conflict: response.status === 409 };
  }

  function changed(fields) {
    return keys.some((key) => fields[key] !== (saved[key] || ""));
  }

  function queue() {
    clearTimeout(timer);
    if (ready && changed(snapshot())) {
      timer = setTimeout(() => { void flush(); }, 500);
    }
  }

  async function flush(keepalive = false) {
    clearTimeout(timer);
    if (writing) {
      await writing;
    }
    const fields = snapshot();
    if (!ready || !changed(fields)) return;
    showStatus("下書きを保存しています…");
    writing = (async () => {
      try {
        const result = await request("PATCH", { version, fields }, keepalive);
        if (result.conflict) {
          propose(result.draft, true);
          return;
        }
        setVersion(result.draft.version);
        saved = fields;
        showStatus("文字の下書きを保存しました。");
      } catch {
        showStatus("下書きを保存できませんでした。", true);
      } finally {
        writing = null;
      }
    })();
    await writing;
  }

  restore.addEventListener("click", () => {
    if (!candidate || discard.disabled) return;
    for (const key of keys) {
      form.elements.namedItem(key).value = candidate.fields[key] || "";
    }
    saved = snapshot();
    setVersion(candidate.version);
    candidate = null;
    offer.hidden = true;
    ready = true;
    form.querySelector("details").open = keys.slice(2).some((key) => saved[key]);
    updateNote();
    showStatus("下書きを再開しました。");
  });
  discard.addEventListener("click", async () => {
    if (!candidate || !window.confirm("保存済みの下書きを破棄しますか？")) return;
    discard.disabled = true;
    try {
      const result = await request("DELETE", { version: candidate.version });
      if (result.conflict) {
        propose(result.draft, true);
        if (!result.draft) {
          offer.hidden = true;
          ready = true;
          queue();
        }
        return;
      }
      candidate = null;
      setVersion(0);
      offer.hidden = true;
      ready = true;
      showStatus("下書きを破棄しました。");
      queue();
      if (!submitting) form.dispatchEvent(new Event("tsunagu:draft-discarded"));
    } catch {
      showStatus("下書きを破棄できませんでした。", true);
    } finally {
      discard.disabled = false;
    }
  });
  form.addEventListener("input", (event) => {
    if (keys.includes(event.target.name)) queue();
  });
  document.querySelectorAll("[data-save-draft]").forEach((link) => {
    link.addEventListener("click", async (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if (!ready || (!writing && !changed(snapshot()))) return;
      event.preventDefault();
      await flush();
      if (status.classList.contains("draft-save-error")) {
        if (!window.confirm("下書きを保存できませんでした。一覧へ戻りますか？")) return;
      }
      window.location.assign(link.href);
    });
  });
  form.addEventListener("submit", (event) => {
    if (submitting) return;
    if (!writing) {
      submitting = true;
      clearTimeout(timer);
      return;
    }
    event.preventDefault();
    clearTimeout(timer);
    const button = event.submitter;
    writing.then(() => {
      if (submitting) return;
      form.requestSubmit(button || undefined);
    });
  });
  window.addEventListener("pagehide", () => {
    if (!submitting && ready && !writing) void flush(true);
  });

  return request("GET").then(({ draft }) => {
    if (draft && (form.dataset.bound !== "true" || String(draft.version) !== versionInput.value)) {
      propose(draft);
      return false;
    }
    setVersion(draft ? draft.version : 0);
    ready = true;
    showStatus("入力した文字を自動で下書きに保存します。");
    queue();
    return true;
  }).catch(() => {
    showStatus("下書きを読み込めませんでした。", true);
    return false;
  });
}
