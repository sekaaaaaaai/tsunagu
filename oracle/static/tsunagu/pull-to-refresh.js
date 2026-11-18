(() => {
  if (navigator.standalone !== true && !window.matchMedia("(display-mode: standalone)").matches) return;

  const indicator = document.querySelector("#pull-to-refresh");
  const label = indicator?.querySelector("[data-refresh-label]");
  if (!label) return;

  const filter = document.querySelector("#card-filter");
  let hasUnsavedInput = false;
  if (filter) {
    const readFilters = () => new URLSearchParams(new FormData(filter)).toString();
    const initialFilters = readFilters();
    const checkFilters = () => { hasUnsavedInput = readFilters() !== initialFilters; };
    filter.addEventListener("input", checkFilters);
    filter.addEventListener("change", checkFilters);
  }

  const threshold = 76;
  let gesture = null;
  let refreshing = false;
  document.documentElement.classList.add("pull-refresh-enabled");

  function canRefresh() {
    return !hasUnsavedInput && document.scrollingElement?.scrollTop <= 0 &&
      !document.querySelector("dialog[open]");
  }

  function reset() {
    gesture = null;
    indicator.hidden = true;
    indicator.classList.remove("refreshing");
    indicator.style.removeProperty("--pull-offset");
  }

  function pullDistance(touch) {
    if (!touch || touch.identifier !== gesture.id) return null;
    const distance = touch.clientY - gesture.y;
    const sideways = Math.abs(touch.clientX - gesture.x);
    if (distance < -8 || (sideways > 12 && sideways >= distance)) return null;
    return distance;
  }

  window.addEventListener("touchstart", (event) => {
    if (refreshing || event.touches.length !== 1 || !canRefresh() ||
        event.target.closest?.("input, textarea, select, button, [contenteditable]")) {
      if (!refreshing) reset();
      return;
    }
    const touch = event.touches[0];
    gesture = { id: touch.identifier, x: touch.clientX, y: touch.clientY, distance: 0 };
  }, { passive: true });

  window.addEventListener("touchmove", (event) => {
    if (!gesture) return;
    const distance = pullDistance(event.touches[0]);
    if (event.touches.length !== 1 || distance === null || !canRefresh()) {
      reset();
      return;
    }
    gesture.distance = distance;
    if (distance <= 10) {
      indicator.hidden = true;
      return;
    }
    if (event.cancelable) event.preventDefault();
    indicator.hidden = false;
    indicator.style.setProperty("--pull-offset", Math.min(30, distance / 3) + "px");
    const message = distance >= threshold ? "指を離して更新" : "引っ張って更新";
    if (label.textContent !== message) label.textContent = message;
  }, { passive: false });

  window.addEventListener("touchend", (event) => {
    if (refreshing) return;
    if (!gesture || event.touches.length !== 0 || event.changedTouches.length !== 1 ||
        gesture.distance < threshold || (pullDistance(event.changedTouches[0]) ?? -1) < threshold ||
        !canRefresh()) {
      reset();
      return;
    }
    gesture = null;
    refreshing = true;
    indicator.classList.add("refreshing");
    label.textContent = "更新しています…";
    window.requestAnimationFrame(() => window.location.reload());
  }, { passive: true });

  window.addEventListener("touchcancel", () => { if (!refreshing) reset(); }, { passive: true });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      refreshing = false;
      reset();
    }
  });
})();
