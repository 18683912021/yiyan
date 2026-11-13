import {NativeEventEmitter, NativeModules} from 'react-native';
const module = NativeModules.AudioCapture;
const emitter = module ? new NativeEventEmitter(module) : null;
export const native = {
  startMic: (): Promise<void> => module.startMic(),
  stopMic: (): Promise<void> => module.stopMic(),
  get: (key: string): Promise<string | null> => module.getPreference(key),
  set: (key: string, value: string): Promise<void> =>
    module.storePreference(key, value),
  remove: (key: string): Promise<void> => module.removePreference(key),
  copy: (value: string): Promise<void> => module.copyText(value),
  exportFile: (name: string, text: string): Promise<string | null> =>
    module.exportFile(name, text),
  shareFile: (name: string, text: string): Promise<void> =>
    module.shareTextFile(name, text),
  readText: (uri: string): Promise<string> => module.readText(uri),
  discard: (uri: string): Promise<void> => module.discardFile(uri),
  pick: (
    types: string[],
  ): Promise<{uri: string; name: string; type: string; size: number} | null> =>
    (NativeModules.FilePicker || module).pickDocument(types),
  on: <T>(name: string, cb: (event: T) => void) =>
    emitter?.addListener(name, cb) ?? {remove() {}},
  overlayAllowed: (): Promise<boolean> => module.overlayAllowed(),
  requestOverlay: (): Promise<void> => module.requestOverlay(),
  setOverlay: (enabled: boolean): Promise<void> => module.setOverlay(enabled),
  updateOverlay: (
    source: string,
    target: string,
    size: number,
    bilingual: boolean,
  ) => module.updateOverlay(source, target, size, bilingual),
};
