import type { ClientStore } from '@client-core/clientStore';
import type { RelatedCardInfo } from '@client-core/scryfallClient';
import type { SpawnCardSpec } from '@shared/protocol';
import type { CardId, CardState } from '@shared/types';
import { GRID_STEP_UNITS, snapPointUnits } from '../services/grid';
import type { SettingsManager } from './modals/settingsManager';

function makeClientTokenId(): string {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return `tok-${crypto.randomUUID()}`;
    }
    return `tok-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

export class TokenSpawner {
    private readonly store: ClientStore;
    private readonly settings: SettingsManager;

    constructor(store: ClientStore, settings: SettingsManager) {
        this.store = store;
        this.settings = settings;
    }

    /**
     * Creates temporary copies on our battlefield of our own target cards.
     */
    cloneOwnedCards(cards: CardState[]): void {
        const myId = this.store.getMyPlayerId();
        if (!myId || cards.length === 0) return;

        this.store.setViewedPlayerId(myId);
        const snap = this.settings.get('isSnapToGridEnabled');

        const specs: SpawnCardSpec[] = cards.map((card, idx) => {
            const base = snapPointUnits(
                {
                    x: (card.zone === 'battlefield' ? card.x : 0.75) + GRID_STEP_UNITS,
                    y: (card.zone === 'battlefield' ? card.y : 0.75) + GRID_STEP_UNITS,
                },
                snap
            );
            return {
                id: makeClientTokenId(),
                name: card.name,
                displayName: card.displayName || card.name,
                scryfallId: card.scryfallId,
                tokenKind: 'copy',
                x: Number((base.x + idx * 0.15).toFixed(4)),
                y: Number((base.y + idx * 0.15).toFixed(4)),
                flipped: card.flipped,
            };
        });

        this.store.dispatch({ type: 'SPAWN_CARDS', specs });
        this.store.dispatch({ type: 'SET_SELECTION', cardIds: [] });
    }

    /**
     * Spawns temporary copies of arbitrary cards (e.g. opponent permanents/spells) onto our own battlefield.
     */
    copyCardsToMyBattlefield(sourceCards: CardState[]): void {
        const myId = this.store.getMyPlayerId();
        if (!myId || sourceCards.length === 0) return;

        this.store.setViewedPlayerId(myId);
        const snap = this.settings.get('isSnapToGridEnabled');
        const base = snapPointUnits({ x: 0.75, y: 0.75 }, snap);

        const specs: SpawnCardSpec[] = sourceCards.map((card, idx) => ({
            id: makeClientTokenId(),
            name: card.name,
            displayName: card.displayName || card.name,
            scryfallId: card.scryfallId,
            tokenKind: 'copy',
            x: Number((base.x + idx * GRID_STEP_UNITS).toFixed(4)),
            y: Number((base.y + idx * GRID_STEP_UNITS).toFixed(4)),
            flipped: card.flipped,
        }));

        this.store.dispatch({ type: 'SPAWN_CARDS', specs });
        this.store.dispatch({ type: 'SET_SELECTION', cardIds: [] });
    }

    /**
     * Checks if we selected opponent cards (or if opponents currently have cards selected)
     * and spawns copies of them onto our own battlefield.
     */
    copyOpponentSelectedCards(): boolean {
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        if (!game || !myId) return false;

        const me = game.players[myId];
        const sourceCards: CardState[] = [];
        const seenCardIds = new Set<CardId>();

        // 1. Check our own selection for cards belonging to opponents
        for (const selectedId of me?.selectedCardIds ?? []) {
            const found = this.store.findCardGlobal(selectedId);
            if (found && found.ownerId !== myId && !seenCardIds.has(selectedId)) {
                seenCardIds.add(selectedId);
                sourceCards.push(found.card);
            }
        }

        // 2. Otherwise check opponents' active selections
        if (sourceCards.length === 0) {
            for (const player of Object.values(game.players)) {
                if (player.id === myId) continue;
                for (const selectedId of player.selectedCardIds) {
                    const found = this.store.findCardGlobal(selectedId);
                    if (found && !seenCardIds.has(selectedId)) {
                        seenCardIds.add(selectedId);
                        sourceCards.push(found.card);
                    }
                }
            }
        }

        if (sourceCards.length === 0) return false;

        this.store.setViewedPlayerId(myId);
        const snap = this.settings.get('isSnapToGridEnabled');
        const base = snapPointUnits({ x: 0.75, y: 0.75 }, snap);

        // Deduplicate by card name + scryfallId to match legacy X-key behavior on opponent selections
        const uniqueByCardKey = new Map<string, CardState>();
        for (const c of sourceCards) {
            const key = `${c.scryfallId || c.name}`;
            if (!uniqueByCardKey.has(key)) {
                uniqueByCardKey.set(key, c);
            }
        }

        const specs: SpawnCardSpec[] = Array.from(uniqueByCardKey.values()).map(
            (card, idx) => ({
                id: makeClientTokenId(),
                name: card.name,
                displayName: card.displayName || card.name,
                scryfallId: card.scryfallId,
                tokenKind: 'copy',
                x: Number((base.x + idx * GRID_STEP_UNITS).toFixed(4)),
                y: Number((base.y + idx * GRID_STEP_UNITS).toFixed(4)),
                flipped: card.flipped,
            })
        );

        this.store.dispatch({ type: 'SPAWN_CARDS', specs });
        this.store.dispatch({ type: 'SET_SELECTION', cardIds: [] });
        return true;
    }

    async spawnRelatedToken(related: RelatedCardInfo): Promise<void> {
        const myId = this.store.getMyPlayerId();
        if (!myId) return;

        this.store.setViewedPlayerId(myId);
        const pos = snapPointUnits(
            { x: 0.75, y: 0.75 },
            this.settings.get('isSnapToGridEnabled')
        );

        if (
            related.scryfallId &&
            !this.store.scryfall.getById(related.scryfallId)
        ) {
            await this.store.scryfall.loadByIds([related.scryfallId]);
        }

        this.store.dispatch({
            type: 'SPAWN_CARDS',
            specs: [
                {
                    id: makeClientTokenId(),
                    name: related.name,
                    displayName: related.name,
                    scryfallId: related.scryfallId,
                    tokenKind: 'related',
                    x: pos.x,
                    y: pos.y,
                },
            ],
        });
    }
}
