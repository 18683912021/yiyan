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

/** Keep a complete bilingual sentence visible while the next sentence is pending. */
export function stableSubtitleSegments<T extends { source: string; start_ms: number; translation_text: string; translation_state: string }>(segments: T[], dualTrack: boolean): T[] {
  const completed = segments.filter(s => s.translation_state === 'done' && s.translation_text);
  if (!dualTrack) return completed.length ? completed.slice(-2) : segments.slice(-1);
  const sources = [...new Set(segments.map(s => s.source))];
  return sources.flatMap(source => {
    const ready = completed.filter(s => s.source === source).at(-1);
    const latest = segments.filter(s => s.source === source).at(-1);
    return ready ? [ready] : latest ? [latest] : [];
  }).sort((a, b) => a.start_ms - b.start_ms);
}

/** Bounded review context while retaining an idle track's latest completed sentence. */
export function subtitleContext<T extends { segment_id: string; source: string; start_ms: number; translation_state: string }>(segments: T[]): T[] {
  const keep = new Map(segments.slice(-30).map(segment => [segment.segment_id, segment]));
  for (const source of new Set(segments.map(segment => segment.source))) {
    const latest = segments.filter(segment => segment.source === source).at(-1);
    const complete = segments.filter(segment => segment.source === source && segment.translation_state === 'done').at(-1);
    if (latest) keep.set(latest.segment_id, latest);
    if (complete) keep.set(complete.segment_id, complete);
  }
  return [...keep.values()].sort((a, b) => a.start_ms - b.start_ms);
}
