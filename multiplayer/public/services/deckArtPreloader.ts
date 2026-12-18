import {
    type ImageSizeVariant,
    ScryfallClient,
} from '@client-core/scryfallClient';
import type { DeckCardSpec, GameState, PlayerId } from '@shared/types';

/**
 * Priority tiers:
 * 0 = Visible right now (commanders, hand, battlefield, top of graveyard/exile)
 * 1 = Local player's full decklist (library + DFC back faces)
 * 2 = Opponents' full decklists (commanders, libraries, DFC back faces)
 */
export type PreloadPriority = 0 | 1 | 2;

interface QueuedImage {
    url: string;
    priority: PreloadPriority;
}

const MAX_CONCURRENT_PRELOADS = 10;
const MAX_DECODED_POOL_SIZE = 360;

/**
 * Pre-fetches and pre-decodes (`img.decode()`) card images for every player's decklist
 * over HTTP/2 and retains live HTMLImageElement references in RAM so drawing, searching
 * ("View All"), or seeing opponent plays renders in 0ms without re-decoding or flicker.
 */
export class DeckArtPreloader {
    private readonly scryfall: ScryfallClient;
    private readonly decodedPool = new Map<string, HTMLImageElement>();
    private readonly inFlight = new Set<string>();
    private readonly queuedByUrl = new Map<string, QueuedImage>();
    private activeWorkers = 0;
    private lastSyncedStateKey = '';

    constructor(scryfall: ScryfallClient) {
        this.scryfall = scryfall;
    }

    isReady(url: string): boolean {
        return this.decodedPool.has(url);
    }

    markLoaded(url: string, img?: HTMLImageElement): void {
        if (!url || this.decodedPool.has(url)) return;
        if (img && img.complete && img.naturalWidth > 0) {
            this.retainDecodedImage(url, img.cloneNode(false) as HTMLImageElement);
        }
    }

    getClonedImage(url: string): HTMLImageElement | null {
        const template = this.decodedPool.get(url);
        if (!template) return null;
        // Touch LRU order
        this.decodedPool.delete(url);
        this.decodedPool.set(url, template);
        return template.cloneNode(false) as HTMLImageElement;
    }

    /**
     * Starts preloading & decoding card art for a raw list of decklist query names
     * (called right after metadata resolves on the Join screen while the user selects commanders).
     */
    preloadDeckQueryNames(
        queryNames: string[],
        size: ImageSizeVariant = 'normal',
        useProxy = false
    ): void {
        for (const name of queryNames) {
            const frontUrl = this.scryfall.getCardImageUri(
                { name, flipped: false },
                size,
                useProxy
            );
            if (frontUrl) this.enqueue(frontUrl, 1);

            if (this.scryfall.hasBackFace({ name })) {
                const backUrl = this.scryfall.getCardImageUri(
                    { name, flipped: true },
                    size,
                    useProxy
                );
                if (backUrl) this.enqueue(backUrl, 1);
            }
        }
    }

    /**
     * Preloads and decodes unique card images for a saved deck's DeckCardSpec list
     * while the player is browsing the Home Page so entering a game renders immediately.
     */
    preloadDeckSpecs(
        specs: DeckCardSpec[],
        size: ImageSizeVariant = 'normal',
        useProxy = false
    ): void {
        const seen = new Set<string>();
        for (const spec of specs) {
            const key = spec.scryfallId || spec.name;
            if (!key || seen.has(key)) continue;
            seen.add(key);

            const frontUrl = this.scryfall.getCardImageUri(
                { name: spec.name, scryfallId: spec.scryfallId, flipped: false },
                size,
                useProxy
            );
            if (frontUrl) this.enqueue(frontUrl, 1);

            if (
                this.scryfall.hasBackFace({
                    name: spec.name,
                    scryfallId: spec.scryfallId,
                })
            ) {
                const backUrl = this.scryfall.getCardImageUri(
                    {
                        name: spec.name,
                        scryfallId: spec.scryfallId,
                        flipped: true,
                    },
                    size,
                    useProxy
                );
                if (backUrl) this.enqueue(backUrl, 1);
            }
        }
    }

    /**
     * Inspects `GameState` and prioritizes preloading art for all players' cards:
     * 1. Visible zones (command, hand, battlefield, top of graveyard/exile) -> Priority 0
     * 2. Local player's library + DFC back faces -> Priority 1
     * 3. Opponents' libraries + DFC back faces -> Priority 2
     */
    syncFromGameState(
        game: GameState,
        myPlayerId: PlayerId | null,
        cardWidthPx: number,
        useProxy = false
    ): void {
        const size = ScryfallClient.pickOptimalSizeForWidth(cardWidthPx);
        const playerIds = Object.keys(game.players);
        const totalCards = playerIds.reduce(
            (sum, pid) => sum + Object.keys(game.players[pid].cards).length,
            0
        );
        const stateKey = `${playerIds.join(',')}:${totalCards}:${size}:${useProxy}`;
        const fullScanNeeded = stateKey !== this.lastSyncedStateKey;
        this.lastSyncedStateKey = stateKey;

        for (const player of Object.values(game.players)) {
            const isMe = player.id === myPlayerId;

            // Always ensure currently visible cards are Priority 0
            const visibleIds = [
                ...player.zones.command,
                ...player.zones.battlefield,
                ...player.zones.stack,
                ...(isMe ? player.zones.hand : []),
            ];
            const topGrave =
                player.zones.graveyard[player.zones.graveyard.length - 1];
            const topExile = player.zones.exile[player.zones.exile.length - 1];
            if (topGrave) visibleIds.push(topGrave);
            if (topExile) visibleIds.push(topExile);

            for (const cid of visibleIds) {
                const card = player.cards[cid];
                if (!card) continue;
                const uri = this.scryfall.getCardImageUri(card, size, useProxy);
                if (uri) this.enqueue(uri, 0);
            }

            if (!fullScanNeeded) continue;

            // Enqueue full decklists (libraries, graveyards, exiles, DFC backs) so future draws/plays are instant
            const deckPriority: PreloadPriority = isMe ? 1 : 2;
            const seenScryfallKeys = new Set<string>();

            for (const card of Object.values(player.cards)) {
                const dedupeKey = card.scryfallId || card.name;
                if (seenScryfallKeys.has(dedupeKey)) continue;
                seenScryfallKeys.add(dedupeKey);

                const frontUri = this.scryfall.getCardImageUri(
                    { ...card, flipped: false },
                    size,
                    useProxy
                );
                if (frontUri) this.enqueue(frontUri, deckPriority);

                if (this.scryfall.hasBackFace(card)) {
                    const backUri = this.scryfall.getCardImageUri(
                        { ...card, flipped: true },
                        size,
                        useProxy
                    );
                    if (backUri) this.enqueue(backUri, deckPriority);
                }
            }
        }
    }

    enqueue(url: string, priority: PreloadPriority): void {
        if (!url || this.decodedPool.has(url) || this.inFlight.has(url)) {
            return;
        }
        const existing = this.queuedByUrl.get(url);
        if (existing) {
            if (priority < existing.priority) {
                existing.priority = priority;
            }
            return;
        }
        this.queuedByUrl.set(url, { url, priority });
        this.pump();
    }

    private pickNextQueued(): QueuedImage | null {
        let best: QueuedImage | null = null;
        for (const item of this.queuedByUrl.values()) {
            if (!best || item.priority < best.priority) {
                best = item;
                if (best.priority === 0) break;
            }
        }
        if (best) {
            this.queuedByUrl.delete(best.url);
        }
        return best;
    }

    private pump(): void {
        while (this.activeWorkers < MAX_CONCURRENT_PRELOADS) {
            const next = this.pickNextQueued();
            if (!next) break;

            this.activeWorkers++;
            this.inFlight.add(next.url);

            this.preloadSingle(next.url).finally(() => {
                this.inFlight.delete(next.url);
                this.activeWorkers--;
                this.pump();
            });
        }
    }

    private preloadSingle(url: string): Promise<void> {
        return new Promise((resolve) => {
            const img = new Image();
            img.decoding = 'async';

            const finish = (ok: boolean) => {
                if (ok) {
                    if (typeof img.decode === 'function') {
                        img.decode()
                            .catch(() => undefined)
                            .finally(() => {
                                this.retainDecodedImage(url, img);
                                resolve();
                            });
                    } else {
                        this.retainDecodedImage(url, img);
                        resolve();
                    }
                } else {
                    resolve();
                }
            };

            img.onload = () => finish(true);
            img.onerror = () => finish(false);
            img.src = url;
        });
    }

    private retainDecodedImage(url: string, img: HTMLImageElement): void {
        this.decodedPool.set(url, img);
        if (this.decodedPool.size > MAX_DECODED_POOL_SIZE) {
            const oldestKey = this.decodedPool.keys().next().value;
            if (oldestKey) this.decodedPool.delete(oldestKey);
        }
    }
}
