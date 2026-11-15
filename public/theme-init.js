(function () {
  'use strict';
  var key = 'tsunagu.appearance';
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var preference = 'system';
  function valid(value) { return value === 'light' || value === 'dark' || value === 'system'; }
  try { var stored = window.localStorage.getItem(key); if (valid(stored)) preference = stored; } catch (_) { /* Storage can be disabled; the current tab still works. */ }
  function apply() {
    var resolved = preference === 'system' ? (media && media.matches ? 'dark' : 'light') : preference;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    var color = document.querySelector('meta[name="theme-color"]');
    if (color) color.setAttribute('content', resolved === 'dark' ? '#121a16' : '#245b43');
    window.dispatchEvent(new CustomEvent('tsunagu:appearance', { detail: { preference: preference, resolved: resolved } }));
  }
  window.tsunaguAppearance = {
    getPreference: function () { return preference; },
    setPreference: function (value) {
      if (!valid(value)) return;
      preference = value;
      try { window.localStorage.setItem(key, value); } catch (_) { /* Keep the selected mode in this tab. */ }
      apply();
    }
  };
  if (media) {
    if (media.addEventListener) media.addEventListener('change', apply);
    else if (media.addListener) media.addListener(apply);
  }
  window.addEventListener('storage', function (event) {
    if (event.key !== key && event.key !== null) return;
    preference = valid(event.newValue) ? event.newValue : 'system';
    apply();
  });
  apply();
})();
