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

const LEGACY_SESSION_KEY = 'vizzerdrix-game-info';
const SESSIONS_LIST_KEY = 'vizzerdrix-sessions-v2';
const PREFERRED_NAME_KEY = 'vizzerdrix-player-name';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_SAVED_SESSIONS = 10;

export function loadSavedSessions(
    storage: StorageAdapter,
    now = Date.now()
): SavedSessionInfo[] {
    const valid: SavedSessionInfo[] = [];

    try {
        const rawList = storage.getItem(SESSIONS_LIST_KEY);
        if (rawList) {
            const parsed = JSON.parse(rawList) as SavedSessionInfo[];
            if (Array.isArray(parsed)) {
                for (const item of parsed) {
                    if (
                        item?.roomName &&
                        item?.displayName &&
                        now - (item.timestamp ?? 0) <= SESSION_TTL_MS
                    ) {
                        valid.push(item);
                    }
                }
            }
        }

        // Migrate legacy single-session key if present
        const legacyRaw = storage.getItem(LEGACY_SESSION_KEY);
        if (legacyRaw) {
            storage.removeItem(LEGACY_SESSION_KEY);
            const legacy = JSON.parse(legacyRaw) as SavedSessionInfo;
            if (
                legacy?.roomName &&
                legacy?.displayName &&
                now - (legacy.timestamp ?? 0) <= SESSION_TTL_MS &&
                !valid.some(
                    (s) =>
                        s.roomName === legacy.roomName &&
                        (s.playerId === legacy.playerId ||
                            s.displayName === legacy.displayName)
                )
            ) {
                valid.unshift(legacy);
            }
        }
    } catch {
        storage.removeItem(SESSIONS_LIST_KEY);
        storage.removeItem(LEGACY_SESSION_KEY);
        return [];
    }

    valid.sort((a, b) => b.timestamp - a.timestamp);
    const trimmed = valid.slice(0, MAX_SAVED_SESSIONS);
    try {
        storage.setItem(SESSIONS_LIST_KEY, JSON.stringify(trimmed));
    } catch {
        // Ignore quota errors
    }
    return trimmed;
}

export function loadSavedSession(
    storage: StorageAdapter,
    now = Date.now()
): SavedSessionInfo | null {
    return loadSavedSessions(storage, now)[0] ?? null;
}

export function saveSessionInfo(
    storage: StorageAdapter,
    info: Omit<SavedSessionInfo, 'timestamp'>,
    now = Date.now()
): void {
    const existing = loadSavedSessions(storage, now).filter(
        (s) =>
            !(
                s.roomName === info.roomName &&
                ((info.playerId && s.playerId === info.playerId) ||
                    s.displayName === info.displayName)
            )
    );

    const next: SavedSessionInfo[] = [
        { ...info, timestamp: now },
        ...existing,
    ].slice(0, MAX_SAVED_SESSIONS);

    try {
        storage.setItem(SESSIONS_LIST_KEY, JSON.stringify(next));
        if (info.displayName.trim()) {
            storage.setItem(PREFERRED_NAME_KEY, info.displayName.trim());
        }
    } catch {
        // Ignore storage quota errors
    }
}

export function removeSavedSession(
    storage: StorageAdapter,
    roomName: string,
    playerId?: PlayerId,
    now = Date.now()
): void {
    const remaining = loadSavedSessions(storage, now).filter((s) => {
        if (s.roomName !== roomName) return true;
        if (playerId && s.playerId && s.playerId !== playerId) return true;
        return false;
    });
    try {
        storage.setItem(SESSIONS_LIST_KEY, JSON.stringify(remaining));
    } catch {
        // Ignore storage errors
    }
}

export function clearSavedSession(storage: StorageAdapter): void {
    storage.removeItem(SESSIONS_LIST_KEY);
    storage.removeItem(LEGACY_SESSION_KEY);
}

export function loadPreferredDisplayName(storage: StorageAdapter): string {
    const saved = storage.getItem(PREFERRED_NAME_KEY)?.trim();
    if (saved) return saved;
    return loadSavedSession(storage)?.displayName ?? '';
}

export function savePreferredDisplayName(
    storage: StorageAdapter,
    name: string
): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
        storage.setItem(PREFERRED_NAME_KEY, trimmed);
    } catch {
        // Ignore storage errors
    }
}
