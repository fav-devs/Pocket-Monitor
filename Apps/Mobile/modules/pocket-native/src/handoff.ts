import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

/**
 * `PocketHandoff`: the native half of the hand-off to AI Cut (`docs/clip-metadata.md` §6).
 * Which files a batch holds, its names and its manifest are decided in TypeScript
 * (`src/core/handoff`); native code only puts files where the platform needs them.
 *
 * - iOS (`ios/Handoff`): the App Group container (`PocketHandoffAppGroup` in Info.plist, default
 *   `group.video.sondr.shared`), `Inbox/.partial-<id>/` filled (APFS clone, else a copy after a
 *   free-space check) then renamed to `Inbox/<id>/`; `canOpenURL("sondr://")` and the import URL.
 * - Android (`android/.../handoff`): each file hard-linked (else copied) into the batch's cache
 *   folder under its batch name, then an explicit `ACTION_SEND_MULTIPLE` to `video.sondr.app`
 *   through expo-sharing's FileProvider, or the chooser when AI Cut is not installed.
 *
 * Null on web and in builds without the module.
 */

export interface PocketHandoffIosStatus {
  /** The App Group id this build looks for. */
  appGroup: string;
  /** The App Group container exists (the entitlement is signed in). */
  available: boolean;
  /** `canOpenURL("sondr://")`. */
  aiCutInstalled: boolean;
}

export interface PocketHandoffBatchRecord {
  /** Batch id (UUID): the folder name. */
  id: string;
  /** File URIs or paths, in order. */
  sources: string[];
  /** The name of each in the batch folder. */
  names: string[];
}

export interface PocketHandoffIosModule {
  status(): Promise<PocketHandoffIosStatus>;
  /** Writes `Inbox/<id>/` (via `.partial-<id>`). Resolves with its path. An id already written resolves too. */
  writeBatch(batch: PocketHandoffBatchRecord): Promise<string>;
  /** Opens `sondr://import?source=pocketmonitor&batch=<id>`. False when AI Cut is not installed. */
  openAiCut(batchId: string): Promise<boolean>;
}

export interface PocketHandoffSendRecord extends PocketHandoffBatchRecord {
  /** The batch's folder in the app's cache (where the sidecars and the manifest already are). */
  folder: string;
  /** MIME type of each file. */
  mimeTypes: string[];
  /** The chooser's title when AI Cut is not installed. */
  title: string;
}

export interface PocketHandoffAndroidModule {
  status(): { aiCutInstalled: boolean };
  /** `direct` when AI Cut was asked; `chooser` when the system chooser was shown instead. */
  send(request: PocketHandoffSendRecord): Promise<'direct' | 'chooser'>;
}

const native = requireOptionalNativeModule<object>('PocketHandoff');

export const PocketHandoffIos: PocketHandoffIosModule | null = Platform.OS === 'ios' ? (native as PocketHandoffIosModule | null) : null;
export const PocketHandoffAndroid: PocketHandoffAndroidModule | null = Platform.OS === 'android' ? (native as PocketHandoffAndroidModule | null) : null;
