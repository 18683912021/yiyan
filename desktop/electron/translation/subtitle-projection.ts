/** A busy input must not displace the other side of a two-way conversation. */
export function subtitleSegments<T extends { source: string; start_ms: number }>(segments: T[], dualTrack: boolean): T[] {
  if (!dualTrack) return segments.slice(-2);
  const latest = new Map<string, T>();
  for (const segment of segments) {
    const previous = latest.get(segment.source);
    if (!previous || segment.start_ms >= previous.start_ms) latest.set(segment.source, segment);
  }
  return [...latest.values()].sort((a, b) => a.start_ms - b.start_ms).slice(-2);
}

interface SubtitleText { translation_text: string; translation_state: string; preview_text?: string }

export function subtitleTranslation(segment: SubtitleText): string {
  const { translation_text, preview_text, translation_state } = segment;
  if (preview_text && (translation_state === 'pending' || translation_state === 'streaming')
      && preview_text.length > translation_text.length) return preview_text;
  return translation_text;
}

/** Follow live speech. In target-only mode hold readable text until the next target arrives. */
export function liveSubtitleSegments<T extends SubtitleText & { source: string; start_ms: number }>(
  segments: T[], dualTrack: boolean, translationOnly: boolean,
): T[] {
  if (!translationOnly) return subtitleSegments(segments, dualTrack);
  const readable = segments.filter(s => subtitleTranslation(s) || s.translation_state === 'error');
  if (!dualTrack) return readable.length ? readable.slice(-2) : segments.slice(-1);
  const latest = subtitleSegments(segments, true);
  const targets = subtitleSegments(readable, true);
  return latest.map(s => targets.find(item => item.source === s.source) ?? s)
    .sort((a, b) => a.start_ms - b.start_ms);
}

/** Keep an idle track's current source and most recent readable target in the overlay snapshot. */
export function subtitleContext<T extends SubtitleText & { segment_id: string; source: string; start_ms: number }>(segments: T[]): T[] {
  const keep = new Map(segments.slice(-30).map(segment => [segment.segment_id, segment]));
  for (const source of new Set(segments.map(segment => segment.source))) {
    const latest = segments.filter(segment => segment.source === source).at(-1);
    const translated = segments.filter(segment => segment.source === source && subtitleTranslation(segment)).at(-1);
    if (latest) keep.set(latest.segment_id, latest);
    if (translated) keep.set(translated.segment_id, translated);
  }
  return [...keep.values()].sort((a, b) => a.start_ms - b.start_ms);
}
