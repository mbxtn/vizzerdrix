import type { PlayerId } from '@shared/types';

export interface StorageAdapter {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export class MemoryStorage implements StorageAdapter {
    private store = new Map<string, string>();

    getItem(key: string): string | null {
        return this.store.get(key) ?? null;
    }

    setItem(key: string, value: string): void {
        this.store.set(key, value);
    }

    removeItem(key: string): void {
        this.store.delete(key);
    }
}

export function createDefaultStorage(): StorageAdapter {
    if (
        typeof globalThis !== 'undefined' &&
        'localStorage' in globalThis &&
        globalThis.localStorage
    ) {
        return globalThis.localStorage;
    }
    return new MemoryStorage();
}

export interface SavedSessionInfo {
    roomName: string;
    displayName: string;
    playerId?: PlayerId;
    sessionToken?: string;
    timestamp: number;
}

const SESSION_STORAGE_KEY = 'vizzerdrix-game-info';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export function loadSavedSession(
    storage: StorageAdapter,
    now = Date.now()
): SavedSessionInfo | null {
    try {
        const raw = storage.getItem(SESSION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as SavedSessionInfo;
        if (!parsed.roomName || !parsed.displayName) {
            storage.removeItem(SESSION_STORAGE_KEY);
            return null;
        }
        if (now - (parsed.timestamp ?? 0) > SESSION_TTL_MS) {
            storage.removeItem(SESSION_STORAGE_KEY);
            return null;
        }
        return parsed;
    } catch {
        storage.removeItem(SESSION_STORAGE_KEY);
        return null;
    }
}

export function saveSessionInfo(
    storage: StorageAdapter,
    info: Omit<SavedSessionInfo, 'timestamp'>,
    now = Date.now()
): void {
    try {
        const payload: SavedSessionInfo = {
            ...info,
            timestamp: now,
        };
        storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
    } catch {
        // Ignore storage quota errors
    }
}

export function clearSavedSession(storage: StorageAdapter): void {
    storage.removeItem(SESSION_STORAGE_KEY);
}
