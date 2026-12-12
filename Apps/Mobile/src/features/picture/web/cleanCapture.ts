/**
 * The browser picture's clean still (the continuity reference): the demo scene as the renderer
 * draws it now, without the look, LUT or any assist, as a JPEG data URL. The live (or playback)
 * `WebLivePicture` that publishes samples registers itself here; nothing is drawn or kept until a
 * reference is asked for.
 */
export type CleanCapture = (maxEdge: number) => { url: string; width: number; height: number; aspect: number } | null;

const captures = new Map<'live' | 'playback', CleanCapture>();

export function registerCleanCapture(context: 'live' | 'playback', capture: CleanCapture): () => void {
  captures.set(context, capture);
  return () => {
    if (captures.get(context) === capture) captures.delete(context);
  };
}

export function hasCleanCapture(context: 'live' | 'playback'): boolean {
  return captures.has(context);
}

export function cleanCapture(context: 'live' | 'playback', maxEdge: number) {
  try {
    return captures.get(context)?.(maxEdge) ?? null;
  } catch {
    return null;
  }
}
