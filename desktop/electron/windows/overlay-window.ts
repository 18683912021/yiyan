import { BrowserWindow, app, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { DEFAULT_SUBTITLE_PREFERENCES, type SubtitlePreferences, type SubtitleFitResult } from '../translation/contracts.js';
import { loadRenderer, protectWindowNavigation } from './main-window.js';
import { fitSubtitleBounds } from './subtitle-bounds.js';

let overlayWindow: BrowserWindow | null = null;
let preferences: SubtitlePreferences | null = null;
const preferencesPath = () => path.join(app.getPath('userData'), 'subtitle-preferences.json');
const boundsPath = () => path.join(app.getPath('userData'), 'subtitle-bounds.json');

export function getSubtitlePreferences(): SubtitlePreferences {
  if (!preferences) {
    try { preferences = sanitize(JSON.parse(fs.readFileSync(preferencesPath(), 'utf8'))); }
    catch { preferences = { ...DEFAULT_SUBTITLE_PREFERENCES }; }
  }
  return { ...preferences };
}

function sanitize(value: Partial<SubtitlePreferences> | null): SubtitlePreferences {
  const current = preferences ?? DEFAULT_SUBTITLE_PREFERENCES;
  return {
    fontSize: typeof value?.fontSize === 'number' && Number.isFinite(value.fontSize) ? Math.min(42, Math.max(16, value.fontSize)) : current.fontSize,
    opacity: typeof value?.opacity === 'number' && Number.isFinite(value.opacity) ? Math.min(1, Math.max(0.3, value.opacity)) : current.opacity,
    translationOnly: typeof value?.translationOnly === 'boolean' ? value.translationOnly : current.translationOnly,
    locked: typeof value?.locked === 'boolean' ? value.locked : current.locked,
    layout: ['strip', 'bilingual', 'conversation'].includes(value?.layout || '') ? value!.layout : current.layout || 'bilingual',
    maxLines: typeof value?.maxLines === 'number' && Number.isFinite(value.maxLines) ? Math.min(10, Math.max(2, Math.round(value.maxLines))) : current.maxLines || 4,
    holdSeconds: typeof value?.holdSeconds === 'number' && Number.isFinite(value.holdSeconds) ? Math.min(60, Math.max(0, Math.round(value.holdSeconds))) : current.holdSeconds || 0,
    sourceOnly: typeof value?.sourceOnly === 'boolean' ? value.sourceOnly : !!current.sourceOnly,
  };
}

export function setSubtitlePreferences(value: Partial<SubtitlePreferences>): SubtitlePreferences {
  preferences = sanitize(value);
  fs.writeFileSync(preferencesPath(), JSON.stringify(preferences), 'utf8');
  overlayWindow?.setIgnoreMouseEvents(preferences.locked, { forward: true });
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send('subtitle:preferences', preferences);
  return { ...preferences };
}

export function fitSubtitleContent(requestedHeight: number): SubtitleFitResult {
  if (!Number.isFinite(requestedHeight) || requestedHeight <= 0) throw new Error('字幕内容高度无效');
  const window = getOverlayWindow();
  if (!window) return { height: 0, constrained: false };
  const current = window.getBounds();
  const area = screen.getDisplayMatching(current).workArea;
  const next = fitSubtitleBounds(current, area, requestedHeight);
  if (Math.abs(next.height - current.height) > 1 || next.y !== current.y) window.setBounds(next);
  return { height: next.height, constrained: requestedHeight > next.height + 2 };
}

export function createOverlayWindow(): BrowserWindow {
  if (overlayWindow && !overlayWindow.isDestroyed()) { overlayWindow.showInactive(); return overlayWindow; }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  let bounds = { width: Math.min(840, area.width - 32), height: 200, x: area.x + Math.round((area.width - Math.min(840, area.width - 32)) / 2), y: area.y + area.height - 240 };
  try {
    const saved = JSON.parse(fs.readFileSync(boundsPath(), 'utf8'));
    if (['x', 'y', 'width', 'height'].every(k => typeof saved[k] === 'number' && Number.isFinite(saved[k]))) {
      const work = screen.getDisplayMatching(saved).workArea;
      const width = Math.max(320, Math.min(saved.width, work.width - 16));
      const height = Math.max(120, Math.min(saved.height, work.height - 16));
      bounds = { width, height, x: Math.max(work.x, Math.min(saved.x, work.x + work.width - width)), y: Math.max(work.y, Math.min(saved.y, work.y + work.height - height)) };
    }
  } catch { /* First launch uses the active display. */ }
  overlayWindow = new BrowserWindow({
    ...bounds, minWidth: Math.min(480, area.width - 16), minHeight: 120,
    title: '实时翻译字幕', transparent: true, frame: false, alwaysOnTop: true,
    skipTaskbar: true, resizable: true, backgroundColor: '#00000000', show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  const window = overlayWindow;
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  window.setIgnoreMouseEvents(getSubtitlePreferences().locked, { forward: true });
  protectWindowNavigation(window);
  window.once('ready-to-show', () => window.showInactive());
  const remember = () => { if (!window.isDestroyed()) { try { fs.writeFileSync(boundsPath(), JSON.stringify(window.getBounds()), 'utf8'); } catch { /* Position persistence must not interrupt a session. */ } } };
  window.on('moved', remember); window.on('resized', remember);
  const restoreToDisplay = () => { if (window.isDestroyed()) return; const current = window.getBounds(); const area = screen.getDisplayMatching(current).workArea; const width = Math.min(current.width, area.width); const height = Math.min(current.height, area.height); window.setBounds({ width, height, x: Math.max(area.x, Math.min(current.x, area.x + area.width - width)), y: Math.max(area.y, Math.min(current.y, area.y + area.height - height)) }); };
  screen.on('display-removed', restoreToDisplay); screen.on('display-metrics-changed', restoreToDisplay);
  window.on('closed', () => { screen.off('display-removed', restoreToDisplay); screen.off('display-metrics-changed', restoreToDisplay); if (overlayWindow === window) overlayWindow = null; });
  loadRenderer(window, '/overlay');
  return window;
}

export function destroyOverlayWindow(): void { const window = overlayWindow; overlayWindow = null; if (window && !window.isDestroyed()) window.close(); }
export function getOverlayWindow(): BrowserWindow | null { return overlayWindow && !overlayWindow.isDestroyed() ? overlayWindow : null; }
