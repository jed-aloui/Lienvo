(() => {
  const root = document.documentElement;
  const button = document.getElementById('theme');
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  const apply = value => {
    root.dataset.theme = value ? 'dark' : 'light';
    if (button) {
      button.textContent = value ? 'Mode clair' : 'Mode sombre';
      button.setAttribute('aria-pressed', String(value));
    }
  };
  apply(Boolean(dark));
  button?.addEventListener('click', () => {
    apply(root.dataset.theme !== 'dark');
  });
})();
