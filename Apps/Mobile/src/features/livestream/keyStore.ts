import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';

/**
 * Stream keys (and the server a service hands out with its key) per service, in the platform's
 * secure storage: the iOS keychain, the Android Keystore-backed store. Never in AsyncStorage or a
 * persisted zustand store, never logged. Web and the desktop app keep them in memory only for the
 * page's life (there is no secure store in a browser).
 *
 * Upstream: OpenCine `StreamKeyStore` (227f5373 Apple keychain, 7b3495ab Android Keystore).
 * `unavailable` means the store is locked (a phone not yet unlocked since boot): never treated as
 * absent, so Save is not offered over a key that is there.
 */
export type StreamKeyState = 'absent' | 'saved' | 'unavailable';

const memory = new Map<string, string>();
const keyName = (serviceId: string) => `pm.stream.key.${serviceId}`.replace(/[^A-Za-z0-9._-]/g, '_');
const serverName = (serviceId: string) => `pm.stream.server.${serviceId}`.replace(/[^A-Za-z0-9._-]/g, '_');
const secure = Platform.OS === 'ios' || Platform.OS === 'android';
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

async function read(name: string): Promise<string | null> {
  if (!secure) return memory.get(name) ?? null;
  return SecureStore.getItemAsync(name, options);
}

async function write(name: string, value: string): Promise<void> {
  if (!secure) {
    memory.set(name, value);
    return;
  }
  await SecureStore.setItemAsync(name, value, options);
}

async function remove(name: string): Promise<void> {
  memory.delete(name);
  if (secure) await SecureStore.deleteItemAsync(name, options);
}

interface KeyStoreState {
  /** Per service: whether a key is saved. Loaded on first look. */
  keys: Record<string, StreamKeyState>;
  /** Per service: the saved server (not secret, but kept with the key). */
  servers: Record<string, string>;
}

/** What the settings and the monitor show. Holds no key, only whether one is saved. */
export const useStreamKeys = create<KeyStoreState>(() => ({ keys: {}, servers: {} }));

function note(serviceId: string, state: StreamKeyState, server?: string | null) {
  useStreamKeys.setState((s) => {
    const servers = { ...s.servers };
    if (server === null) delete servers[serviceId];
    else if (server !== undefined) servers[serviceId] = server;
    return { keys: { ...s.keys, [serviceId]: state }, servers };
  });
}

/** Loads whether a key is saved for `serviceId` (and its server). */
export async function loadStreamKeyState(serviceId: string): Promise<StreamKeyState> {
  try {
    const [key, server] = await Promise.all([read(keyName(serviceId)), read(serverName(serviceId))]);
    const state: StreamKeyState = key ? 'saved' : 'absent';
    note(serviceId, state, server ?? null);
    return state;
  } catch {
    note(serviceId, 'unavailable');
    return 'unavailable';
  }
}

/** Saves the key (and the server when the service asks for one). The key is trimmed. */
export async function saveStreamKey(serviceId: string, key: string, server: string | null): Promise<void> {
  await write(keyName(serviceId), key.trim());
  if (server != null) await write(serverName(serviceId), server.trim());
  note(serviceId, 'saved', server != null ? server.trim() : undefined);
}

export async function removeStreamKey(serviceId: string): Promise<void> {
  await remove(keyName(serviceId));
  await remove(serverName(serviceId));
  note(serviceId, 'absent', null);
}

/** The key and server for a start. Secret: pass straight to the publisher, never to a log. */
export async function readStreamCredentials(serviceId: string): Promise<{ key: string | null; server: string | null }> {
  const [key, server] = await Promise.all([read(keyName(serviceId)), read(serverName(serviceId))]);
  return { key, server };
}

/** Saves only the server (Instagram and Custom server), keeping the saved key. */
export async function saveStreamServer(serviceId: string, server: string): Promise<void> {
  const trimmed = server.trim();
  if (trimmed) await write(serverName(serviceId), trimmed);
  else await remove(serverName(serviceId));
  useStreamKeys.setState((s) => {
    const servers = { ...s.servers };
    if (trimmed) servers[serviceId] = trimmed;
    else delete servers[serviceId];
    return { servers };
  });
}
