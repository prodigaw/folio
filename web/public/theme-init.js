(function () {
  try {
    var saved = localStorage.getItem('folio.theme') || 'dark';
    var isDark =
      saved === 'system'
        ? !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
        : saved !== 'light';
    var resolved = isDark ? 'dark' : 'light';
    var color = isDark ? '#07080b' : '#f4f5f7';
    document.documentElement.setAttribute('data-theme', resolved);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.removeAttribute('media');
      meta.setAttribute('content', color);
    }
    if (window.FolioApp && typeof window.FolioApp.setSystemBars === 'function') {
      window.FolioApp.setSystemBars(color, !isDark);
    }
  } catch (e) {
    // Ignore storage/bridge restrictions
  }
})();
