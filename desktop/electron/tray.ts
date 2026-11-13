import { Tray, Menu, nativeImage, app } from 'electron';
import { translationSession } from './translation/session-manager.js';
import { setSubtitlePreferences } from './windows/overlay-window.js';
import type { TranslationSnapshot } from './translation/contracts.js';

let tray: Tray | null = null;
let listener: ((snapshot: TranslationSnapshot) => void) | null = null;

export function createTray(actions: { show: () => void; toggleSubtitle: () => void; togglePause: () => void }): Tray {
  if (tray) return tray;
  // A compact translation mark with matching strokes; macOS uses a template image.
  const pixels = Buffer.alloc(24 * 24 * 4);
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(x1 + (x2 - x1) * i / Math.max(1, steps)); const y = Math.round(y1 + (y2 - y1) * i / Math.max(1, steps));
      for (let dx = 0; dx < 2; dx++) { const index = (y * 24 + x + dx) * 4; pixels[index] = process.platform === 'darwin' ? 0 : 76; pixels[index + 1] = process.platform === 'darwin' ? 0 : 117; pixels[index + 2] = process.platform === 'darwin' ? 0 : 89; pixels[index + 3] = 255; }
    }
  };
  line(3, 6, 13, 6); line(8, 3, 8, 5); line(11, 7, 4, 17); line(5, 9, 12, 17);
  line(13, 20, 17, 10); line(17, 10, 21, 20); line(15, 16, 19, 16);
  const icon = nativeImage.createFromBitmap(pixels, { width: 24, height: 24 });
  if (process.platform === 'darwin') icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('译言 · 桌面翻译助手');
  let previousStatus = '';
  listener = snapshot => {
    if (!tray || snapshot.status === previousStatus) return;
    previousStatus = snapshot.status;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示翻译工作台', click: actions.show },
      { label: '打开 / 关闭字幕窗', click: actions.toggleSubtitle },
      { label: '解锁字幕窗', click: () => setSubtitlePreferences({ locked: false }) },
      { label: snapshot.status === 'paused' ? '恢复翻译' : '暂停翻译', enabled: ['live', 'paused'].includes(snapshot.status), click: actions.togglePause },
      { type: 'separator' },
      { label: '结束翻译并退出', click: () => app.quit() },
    ]));
  };
  listener(translationSession.getSnapshot());
  translationSession.on('snapshot', listener);
  tray.on('double-click', actions.show);
  return tray;
}

export function destroyTray(): void {
  if (listener) translationSession.off('snapshot', listener);
  listener = null;
  tray?.destroy();
  tray = null;
}
