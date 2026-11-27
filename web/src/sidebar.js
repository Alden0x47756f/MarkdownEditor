// The WebView and its vertical scrollbar occupy the full workspace throughout.
// Reflow the manuscript once, then move its painted layer from the previous
// visual position to the new one. This also works when a transition reverses.
const root = document.documentElement;
let insetPixels = 0, lastRatio = window.devicePixelRatio, motion;

export function setSidebarInset(pixels, duration = 0) {
  const paper = document.getElementById('paper');
  const before = paper.getBoundingClientRect().left;
  motion?.cancel();
  motion = null;
  insetPixels = pixels;
  lastRatio = window.devicePixelRatio;
  root.style.setProperty('--sidebar-duration', duration + 'ms');
  root.style.setProperty('--sidebar-inset', (pixels / lastRatio) + 'px');
  const delta = before - paper.getBoundingClientRect().left;
  if (duration > 0 && Math.abs(delta) > .1 && !paper.hidden) {
    motion = paper.animate([{ transform: 'translateX(' + delta + 'px)' }, { transform: 'none' }],
      { duration, easing: 'cubic-bezier(.333,0,.667,1)' });
  }
}

window.addEventListener('resize', () => {
  if (lastRatio !== window.devicePixelRatio) setSidebarInset(insetPixels);
});
