/**
 * TCP byte sockets from the native `PocketTcp` module (modules/pocket-native ios/Tcp,
 * android tcp/). Null when the build has no such module (older dev clients).
 */
import { requireOptionalNativeModule } from 'expo';
import type { ByteSocket, SocketFactory } from './ptpipConnection';

type Subscription = { remove(): void };

interface PocketTcpNativeModule {
  connect(socketId: string, host: string, port: number, timeoutMs: number): Promise<void>;
  write(socketId: string, bytes: Uint8Array): Promise<void>;
  close(socketId: string): void;
  addListener(event: 'onData', cb: (e: { socketId: string; bytes: unknown }) => void): Subscription;
  addListener(event: 'onClosed', cb: (e: { socketId: string; reason: string }) => void): Subscription;
}

/** Swift `Data` arrives as `Uint8Array`, Kotlin `ByteArray` as an `ArrayBuffer`. */
function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  return new Uint8Array(0);
}

let counter = 0;

export function nativeSocketFactory(): SocketFactory | null {
  const tcp = requireOptionalNativeModule<PocketTcpNativeModule>('PocketTcp');
  if (!tcp) return null;
  return async (host, port, timeoutMs) => {
    const id = `tcp-${Date.now().toString(36)}-${++counter}`;
    const dataListeners = new Set<(c: Uint8Array) => void>();
    const closeListeners = new Set<(r: string) => void>();
    const subs = [
      tcp.addListener('onData', (e) => {
        if (e.socketId === id) {
          const bytes = toBytes(e.bytes);
          dataListeners.forEach((l) => l(bytes));
        }
      }),
      tcp.addListener('onClosed', (e) => {
        if (e.socketId === id) closeListeners.forEach((l) => l(e.reason));
      }),
    ];
    try {
      await tcp.connect(id, host, port, timeoutMs);
    } catch (e) {
      subs.forEach((s) => s.remove());
      throw e;
    }
    const socket: ByteSocket = {
      write: (bytes) => tcp.write(id, bytes),
      onData: (l) => (dataListeners.add(l), () => dataListeners.delete(l)),
      onClose: (l) => (closeListeners.add(l), () => closeListeners.delete(l)),
      close: () => {
        subs.forEach((s) => s.remove());
        tcp.close(id);
      },
    };
    return socket;
  };
}
