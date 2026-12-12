/** A captured reference picture on its way to storage, with the shape it was taken at. */
export type CapturedStill = (
  | { kind: 'file'; uri: string; /** The source file is a hand-over copy that can go. */ temporary?: boolean }
  | { kind: 'jpeg'; bytes: Uint8Array }
  | { kind: 'dataUrl'; url: string }
) & {
  width: number;
  height: number;
  /** Display aspect (desqueezed). */
  aspect: number;
};
