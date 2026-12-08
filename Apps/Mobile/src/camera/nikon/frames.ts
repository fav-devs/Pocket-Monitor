/**
 * The latest motion-JPEG live view frame per session (`VideoSource` kind `jpeg`). The session
 * publishes `data:image/jpeg` URIs; `<LivePicture>` shows the newest one. Only the newest frame
 * is kept: a slow renderer skips frames rather than queueing them.
 */
export interface JpegFrame {
  uri: string;
  width?: number;
  height?: number;
  /** Clockwise display rotation the body asks for (portrait grip), degrees. */
  rotation: number;
  at: number;
}

const latest = new Map<string, JpegFrame>();
const listeners = new Map<string, Set<(f: JpegFrame) => void>>();

export function publishJpegFrame(sessionId: string, frame: JpegFrame): void {
  latest.set(sessionId, frame);
  listeners.get(sessionId)?.forEach((l) => l(frame));
}

export function latestJpegFrame(sessionId: string): JpegFrame | null {
  return latest.get(sessionId) ?? null;
}

export function subscribeJpegFrames(sessionId: string, listener: (f: JpegFrame) => void): () => void {
  let set = listeners.get(sessionId);
  if (!set) listeners.set(sessionId, (set = new Set()));
  set.add(listener);
  return () => {
    set!.delete(listener);
  };
}

export function clearJpegFrames(sessionId: string): void {
  latest.delete(sessionId);
  listeners.delete(sessionId);
}
