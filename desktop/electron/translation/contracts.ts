export type AudioSource = 'mic' | 'system';
export type Language = 'zh' | 'en' | 'ja' | 'ko' | 'fr' | 'de' | 'es';
export interface TranslationTrack { source: AudioSource; source_language: Language; target_language: Language }
export interface TranslationSegment {
  session_id: string; segment_id: string; source: AudioSource; segment_seq: number;
  start_ms: number; end_ms: number | null; time_precision: 'provider' | 'estimated';
  source_language: Language; target_language: Language; source_text: string; source_revision: number;
  translation_text: string; preview_text?: string; translation_revision: number; request_id: string | null;
  asr_state: 'partial' | 'final' | 'interrupted'; translation_state: 'pending' | 'streaming' | 'done' | 'error';
  error_code?: string | null; can_retry: boolean;
}
export interface TranslationSession {
  session_id: string; title: string; status: string; tracks: TranslationTrack[];
  started_at: string | null; ended_at: string | null; created_at: string;
  duration_ms: number; segment_count: number; error_count: number; srt_ready: boolean;
}
export type SessionStatus = 'idle' | 'preparing' | 'live' | 'pausing' | 'paused' | 'resuming' | 'draining' | 'completed' | 'partial' | 'failed' | 'reconnecting' | 'interrupted';
export interface TranslationSnapshot {
  version: number; session: TranslationSession | null; session_id: string | null;
  status: SessionStatus; connection: 'closed' | 'connecting' | 'ready' | 'reconnecting';
  segments: TranslationSegment[]; last_event_seq: number; connection_epoch: number;
  levels: Record<AudioSource, number>; error: string | null; dropped_frames: number;
  gaps: { start_ms: number; end_ms: number | null; reason: string }[];
  platform: string; elapsed_ms: number; pending_count: number;
}
export interface TranslationStartOptions {
  session_id: string; stream_url: string; token: string; tracks: TranslationTrack[];
  mic_device_id?: string; system_device_id?: string;
}
export interface CaptureCommand {
  command_id: string; action: 'prepare' | 'start' | 'stop'; tracks: TranslationTrack[];
  mic_device_id?: string; system_device_id?: string; epoch: number; system_picker_available?: boolean;
  system_audio_available?: boolean; system_audio_backend?: SystemAudioBackend;
}
export type SystemAudioBackend = 'core-audio-tap' | 'wasapi' | 'unavailable';
export interface CaptureCapabilities {
  platform: string;
  /** Retained for older renderers; Electron 43's native picker provides video only. */
  system_picker_available: boolean;
  system_audio_available: boolean;
  system_audio_backend: SystemAudioBackend;
}
export interface CaptureReady { command_id: string; ok: boolean; error?: string }
export interface CaptureFailure { source: AudioSource; error: string; epoch: number }
export interface CaptureFrame { source: AudioSource; data: Uint8Array; captured_at_ms: number; epoch: number }
export interface SubtitlePreferences { fontSize: number; opacity: number; translationOnly: boolean; locked: boolean; layout?: 'strip' | 'bilingual' | 'conversation'; maxLines?: number; holdSeconds?: number; sourceOnly?: boolean }
export interface SubtitleFitResult { height: number; constrained: boolean }
export const DEFAULT_SUBTITLE_PREFERENCES: SubtitlePreferences = { fontSize: 24, opacity: 0.85, translationOnly: false, locked: false, layout: 'bilingual', maxLines: 4, holdSeconds: 0, sourceOnly: false };
export interface TranslationAPI {
  start(options: TranslationStartOptions): Promise<TranslationSnapshot>;
  cancelStart(): Promise<TranslationSnapshot>;
  refreshAuth?(token: string): Promise<void>;
  pause(): Promise<TranslationSnapshot>; resume(): Promise<TranslationSnapshot>; stop(): Promise<TranslationSnapshot>;
  logout(options?: { discardUnsaved?: boolean }): Promise<void>; getSnapshot(): Promise<TranslationSnapshot>;
  onSnapshot(callback: (snapshot: TranslationSnapshot) => void): () => void;
  onCaptureCommand(callback: (command: CaptureCommand) => void): () => void;
  captureReady(result: CaptureReady): Promise<void>;
  captureHostReady(): Promise<void>;
  getCaptureCapabilities(): Promise<CaptureCapabilities>;
  captureFailed(failure: CaptureFailure): Promise<void>;
  sendFrame(frame: CaptureFrame): void;
}
