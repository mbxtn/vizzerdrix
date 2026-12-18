import type { DeckCardSpec } from '@shared/types';
import { createDefaultStorage, type StorageAdapter } from './storage';

export interface SavedDeck {
    id: string;
    name: string;
    rawDecklist: string;
    commanders: DeckCardSpec[];
    library: DeckCardSpec[];
    coverArtUri?: string;
    coverCardUri?: string;
    updatedAt: number;
}

export interface SaveDeckInput {
    id?: string;
    name: string;
    rawDecklist: string;
    commanders: DeckCardSpec[];
    library: DeckCardSpec[];
    coverArtUri?: string;
    coverCardUri?: string;
}

const DECKS_STORAGE_KEY = 'vizzerdrix-decks-v1';
const SELECTED_DECK_KEY = 'vizzerdrix-selected-deck-id';

function generateDeckId(): string {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return `deck-${crypto.randomUUID().slice(0, 8)}`;
    }
    return `deck-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

export class DeckLibrary {
    private readonly storage: StorageAdapter;
    private decks: SavedDeck[] = [];
    private listeners = new Set<(decks: SavedDeck[]) => void>();

    constructor(storage?: StorageAdapter) {
        this.storage = storage ?? createDefaultStorage();
        this.decks = this.loadFromStorage();
    }

    private loadFromStorage(): SavedDeck[] {
        try {
            const raw = this.storage.getItem(DECKS_STORAGE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw) as SavedDeck[];
            if (!Array.isArray(parsed)) return [];
            return parsed
                .filter(
                    (d) =>
                        d &&
                        typeof d.id === 'string' &&
                        typeof d.name === 'string' &&
                        Array.isArray(d.commanders) &&
                        Array.isArray(d.library)
                )
                .sort((a, b) => b.updatedAt - a.updatedAt);
        } catch {
            return [];
        }
    }

    private persist(): void {
        try {
            this.storage.setItem(DECKS_STORAGE_KEY, JSON.stringify(this.decks));
        } catch {
            // Ignore quota errors
        }
        const snapshot = this.listDecks();
        for (const fn of this.listeners) {
            fn(snapshot);
        }
    }

    subscribe(fn: (decks: SavedDeck[]) => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    listDecks(): SavedDeck[] {
        return [...this.decks].sort((a, b) => b.updatedAt - a.updatedAt);
    }

    getDeck(id: string): SavedDeck | null {
        return this.decks.find((d) => d.id === id) ?? null;
    }

    getSelectedDeckId(): string | null {
        const storedId = this.storage.getItem(SELECTED_DECK_KEY);
        if (storedId && this.getDeck(storedId)) {
            return storedId;
        }
        return this.decks[0]?.id ?? null;
    }

    getSelectedDeck(): SavedDeck | null {
        const id = this.getSelectedDeckId();
        return id ? this.getDeck(id) : null;
    }

    setSelectedDeckId(id: string | null): void {
        try {
            if (id && this.getDeck(id)) {
                this.storage.setItem(SELECTED_DECK_KEY, id);
            } else {
                this.storage.removeItem(SELECTED_DECK_KEY);
            }
        } catch {
            // Ignore storage errors
        }
        const snapshot = this.listDecks();
        for (const fn of this.listeners) {
            fn(snapshot);
        }
    }

    saveDeck(input: SaveDeckInput, now = Date.now()): SavedDeck {
        const fallbackName =
            input.commanders[0]?.name ??
            input.library[0]?.name ??
            'Untitled Deck';
        const cleanName = input.name.trim() || fallbackName;

        const existingIdx = input.id
            ? this.decks.findIndex((d) => d.id === input.id)
            : -1;

        const deck: SavedDeck = {
            id:
                existingIdx >= 0
                    ? this.decks[existingIdx].id
                    : input.id || generateDeckId(),
            name: cleanName,
            rawDecklist: input.rawDecklist,
            commanders: structuredClone(input.commanders),
            library: structuredClone(input.library),
            coverArtUri: input.coverArtUri,
            coverCardUri: input.coverCardUri,
            updatedAt: now,
        };

        if (existingIdx >= 0) {
            this.decks[existingIdx] = deck;
        } else {
            this.decks.unshift(deck);
        }

        this.decks.sort((a, b) => b.updatedAt - a.updatedAt);
        try {
            this.storage.setItem(SELECTED_DECK_KEY, deck.id);
        } catch {
            // Ignore storage errors
        }
        this.persist();
        return deck;
    }

    duplicateDeck(id: string, now = Date.now()): SavedDeck | null {
        const source = this.getDeck(id);
        if (!source) return null;
        return this.saveDeck(
            {
                name: `${source.name} (Copy)`,
                rawDecklist: source.rawDecklist,
                commanders: source.commanders,
                library: source.library,
                coverArtUri: source.coverArtUri,
                coverCardUri: source.coverCardUri,
            },
            now
        );
    }

    deleteDeck(id: string): void {
        const before = this.decks.length;
        this.decks = this.decks.filter((d) => d.id !== id);
        if (this.decks.length === before) return;

        if (this.storage.getItem(SELECTED_DECK_KEY) === id) {
            const fallback = this.decks[0]?.id;
            if (fallback) {
                this.storage.setItem(SELECTED_DECK_KEY, fallback);
            } else {
                this.storage.removeItem(SELECTED_DECK_KEY);
            }
        }
        this.persist();
    }
}
