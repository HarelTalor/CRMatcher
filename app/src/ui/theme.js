'use strict';
// Before the first paint, so the page does not flash in the wrong mode. The rest is in applyTheme().
{
  const theme = localStorage.getItem('crmatcher_theme_v1');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
}
