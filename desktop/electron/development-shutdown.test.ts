import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { installDevelopmentShutdown } from './development-shutdown';

describe('development terminal exit', () => {
  it('routes both signals through normal quit so before-quit can delay or cancel exit', () => {
    const signals = new EventEmitter();
    const app = { isPackaged: false, quit: vi.fn() };
    const uninstall = installDevelopmentShutdown(app, signals as unknown as NodeJS.Process);
    signals.emit('SIGINT'); signals.emit('SIGTERM');
    expect(app.quit).toHaveBeenCalledTimes(2);
    uninstall(); signals.emit('SIGTERM');
    expect(app.quit).toHaveBeenCalledTimes(2);
  });
  it('leaves packaged-app signal handling unchanged', () => {
    const signals = new EventEmitter();
    const app = { isPackaged: true, quit: vi.fn() };
    installDevelopmentShutdown(app, signals as unknown as NodeJS.Process);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });
});
