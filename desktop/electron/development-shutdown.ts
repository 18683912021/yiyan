import type { App } from 'electron';

/** Terminal shutdown uses the same drain/unsaved-text guard as a normal Quit. */
export function installDevelopmentShutdown(app: Pick<App, 'isPackaged' | 'quit'>, signals: Pick<NodeJS.Process, 'on' | 'removeListener'> = process): () => void {
  if (app.isPackaged) return () => {};
  const quit = () => app.quit();
  signals.on('SIGINT', quit);
  signals.on('SIGTERM', quit);
  return () => { signals.removeListener('SIGINT', quit); signals.removeListener('SIGTERM', quit); };
}
