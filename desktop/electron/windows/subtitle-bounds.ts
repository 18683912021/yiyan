export interface WindowBounds { x: number; y: number; width: number; height: number }
/** Fit text without covering the screen or moving an already-visible dragged window. */
export function fitSubtitleBounds(current: WindowBounds, area: WindowBounds, requestedHeight: number): WindowBounds {
  const margin = 16;
  const maximum = Math.max(1, Math.min(640, area.height - margin * 2, Math.floor(area.height * .7)));
  const height = Math.min(maximum, Math.max(Math.min(160, maximum), Math.ceil(requestedHeight)));
  const minimumY = area.y + margin;
  const maximumY = area.y + area.height - margin - height;
  // Grow upwards only when necessary, preserving the existing bottom edge.
  const preferredY = current.y + height > area.y + area.height - margin ? current.y + current.height - height : current.y;
  return { ...current, height, y: Math.max(minimumY, Math.min(preferredY, maximumY)) };
}
