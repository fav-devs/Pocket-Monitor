import type { SocketFactory } from './ptpipConnection';

/** Browsers and the desktop web view cannot open raw TCP: Nikon needs the phone app. */
export function nativeSocketFactory(): SocketFactory | null {
  return null;
}
