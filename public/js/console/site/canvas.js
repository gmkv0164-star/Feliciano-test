// The preview canvas shared by the Website editor and the Time Machine: the /site/preview.html iframe
// at the true width of a device (a class), scaled down to fit its canvas. The scale is a CSS
// transform driven by custom properties set through CSSOM, never a style attribute. The styles live
// under .site-editor in editor.css, so the caller mounts the canvas inside a .site-editor element.

import { h } from '../../core/dom.js';

export const DEVICES = [['desktop', 'Desktop'], ['tablet', 'Tablet'], ['mobile', 'Mobile']];
const DEVICE_KEYS = DEVICES.map(([key]) => key);

/** { frame, canvas, fit(), setDevice(key), dispose() } */
export function previewCanvas({ title = 'Website preview', device = 'desktop' } = {}) {
  const frame = h('iframe', { class: `se-frame device-${device}`, src: '/site/preview.html', title });
  const stage = h('div', { class: 'se-stage' }, frame);
  const canvas = h('div', { class: 'se-canvas' }, stage);

  function fit() {
    if (!canvas.isConnected) return;
    const cs = getComputedStyle(canvas);
    const w = canvas.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const ht = canvas.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const fw = frame.offsetWidth;
    if (!(w > 0 && ht > 0 && fw > 0)) return;
    const scale = Math.min(1, w / fw);
    canvas.style.setProperty('--se-scale', String(scale));
    canvas.style.setProperty('--se-frame-h', `${Math.floor(ht / scale)}px`);
    canvas.style.setProperty('--se-stage-w', `${Math.floor(fw * scale)}px`);
    canvas.style.setProperty('--se-stage-h', `${Math.floor(ht)}px`);
  }
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
  if (resize) resize.observe(canvas);

  function setDevice(key) {
    if (!DEVICE_KEYS.includes(key)) return;
    frame.classList.remove(...DEVICE_KEYS.map((k) => `device-${k}`));
    frame.classList.add(`device-${key}`);
    fit();
  }

  return { frame, canvas, fit, setDevice, dispose: () => { if (resize) resize.disconnect(); } };
}
