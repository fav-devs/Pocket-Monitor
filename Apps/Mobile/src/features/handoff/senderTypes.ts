import type { HandoffManifestV1, HandoffRoute, OutboxEntry } from '@/core/handoff';

/** How this device reaches AI Cut right now. */
export interface HandoffAvailability {
  route: HandoffRoute;
  /** iOS: the App Group container exists in this build. Null elsewhere. */
  appGroup: boolean | null;
  /** AI Cut found on this device (iOS `canOpenURL`, Android package query). Null when unknown. */
  installed: boolean | null;
  /** Desktop: the inbox folder. */
  inbox?: string;
}

export interface HandoffSendResult {
  route: HandoffRoute;
  /** iOS: AI Cut was opened on the batch. Android: AI Cut was asked directly (no chooser). */
  opened: boolean;
  installed: boolean | null;
}

/** The platform half (`sender.ts` phones, `sender.web.ts` desktop app and browser). */
export interface HandoffSender {
  /** Batches need a file on this device for each clip (phones). The desktop finds them in its cache. */
  requiresLocalFiles: boolean;
  availability(): Promise<HandoffAvailability>;
  send(entry: OutboxEntry, options: { manifest: HandoffManifestV1; route: HandoffRoute; open: boolean; title: string }): Promise<HandoffSendResult>;
  /** Moves an editor export out of the way of its clean-up, for a batch that waits. Returns its new URI. */
  keepExport(uri: string, batchId: string, fileName: string): Promise<string>;
  /** Removes the files a batch kept for itself (editor exports), once sent or discarded. */
  discardSources(entry: OutboxEntry): Promise<void>;
  /** A local file's size in bytes (0 when unknown). */
  sizeOf(uri: string): number;
}
