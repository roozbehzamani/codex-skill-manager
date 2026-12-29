'use strict';

const themes = ['system', 'light', 'dark'];
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const params = new URLSearchParams(location.search);
let themePreference = params.get('theme') || localStorage.getItem('skill-manager-theme');
if (!themes.includes(themePreference)) themePreference = 'system';

function applyTheme() {
  const dark = themePreference === 'dark' || (themePreference === 'system' && systemTheme.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#151b18' : '#f5f7f2');
}

applyTheme();
systemTheme.addEventListener('change', applyTheme);

document.addEventListener('DOMContentLoaded', () => {
  const selector = document.getElementById('theme');
  selector.value = themePreference;
  selector.onchange = async () => {
    const previous = themePreference;
    const next = selector.value;
    selector.disabled = true;
    try {
      if (window.skillDesktop) await window.skillDesktop.setTheme(next);
      else localStorage.setItem('skill-manager-theme', next);
      themePreference = next;
      const url = new URL(location.href);
      url.searchParams.set('theme', next);
      history.replaceState(null, '', url);
      document.querySelector('.brand').href = url;
      applyTheme();
    } catch {
      selector.value = previous;
    } finally {
      selector.disabled = false;
    }
  };
});
