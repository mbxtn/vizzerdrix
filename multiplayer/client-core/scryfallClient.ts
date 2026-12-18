import type { ScryfallCard } from '@scryfall/api-types';
import { createDefaultStorage, type StorageAdapter } from './storage';

export interface CacheEntry {
    scryfallData: ScryfallCard.Any;
    cardName: string;
    scryfallId: string;
    searchKeys: string[];
    cachedAt: number;
}

export interface CacheIndex {
    byName: Record<string, string>;
    byId: Record<string, CacheEntry>;
}

export interface RelatedCardInfo {
    name: string;
    type: string;
    uri: string;
    scryfallId: string;
}

export type ProgressCallback = (
    loaded: number,
    total: number,
    currentCard: string
) => void;

export type ImageSizeVariant = 'small' | 'normal' | 'large';

interface CollectionResponse {
    data?: ScryfallCard.Any[];
    not_found?: Array<{ id?: string; name?: string; set?: string }>;
}

interface ServerResolveResponse {
    cards?: ScryfallCard.Any[];
    byQuery?: Record<string, string>;
    notFound?: string[];
}

const CACHE_KEY = 'scryfallCache';
const CACHE_VERSION_KEY = 'scryfallCacheVersion';
const CACHE_VERSION = '3.1';
const LEGACY_MIGRATABLE_VERSION = '3.0';
const MAX_CACHED_ENTRIES = 600;
const COLLECTION_BATCH_SIZE = 75;
const SERVER_RESOLVE_CHUNK_SIZE = 75;

function parseNameAndSet(rawQuery: string): {
    cleanName: string;
    frontFaceName: string;
    setCode: string | null;
} {
    const setMatch = rawQuery.match(/^(.+?)\s*\(([A-Za-z0-9]{2,6})\)\s*$/);
    const cleanName = (setMatch ? setMatch[1] : rawQuery).trim();
    const setCode = setMatch ? setMatch[2].trim().toLowerCase() : null;
    const frontFaceName = cleanName.includes('//')
        ? cleanName.split('//')[0].trim()
        : cleanName;
    return { cleanName, frontFaceName, setCode };
}

export class ScryfallClient {
    private static defaultInstance: ScryfallClient | null = null;

    private cacheIndex: CacheIndex = { byName: {}, byId: {} };
    /** Cards confirmed 404 by both exact and fuzzy Scryfall endpoints (never transient 429/5xx). */
    private confirmedNotFound = new Set<string>();

    private readonly storage: StorageAdapter;
    private readonly fetchFn: typeof fetch;
    private readonly requestDelayMs: number;
    private readonly useCollectionEndpoint: boolean;
    private readonly serverApiBase: string | null;
    private serverProxyAvailable: boolean;

    constructor(options?: {
        storage?: StorageAdapter;
        fetchFn?: typeof fetch;
        batchDelayMs?: number;
        useCollectionEndpoint?: boolean;
        /** Base URL for server-side Scryfall proxy (defaults to '' in browser, null in standalone tests). */
        serverApiBase?: string | null;
    }) {
        this.storage = options?.storage ?? createDefaultStorage();
        this.fetchFn = options?.fetchFn ?? globalThis.fetch.bind(globalThis);
        // Scryfall asks for 50-100ms between direct requests
        this.requestDelayMs = options?.batchDelayMs ?? 90;
        this.useCollectionEndpoint = options?.useCollectionEndpoint ?? true;

        const defaultBase =
            typeof window !== 'undefined' && !options?.fetchFn ? '' : null;
        this.serverApiBase =
            options?.serverApiBase !== undefined
                ? options.serverApiBase
                : defaultBase;
        this.serverProxyAvailable = this.serverApiBase !== null;

        this.initFromStorage();
    }

    static getInstance(): ScryfallClient {
        if (!ScryfallClient.defaultInstance) {
            ScryfallClient.defaultInstance = new ScryfallClient();
        }
        return ScryfallClient.defaultInstance;
    }

    private initFromStorage(): void {
        try {
            const savedVersion = this.storage.getItem(CACHE_VERSION_KEY);
            const savedCache = this.storage.getItem(CACHE_KEY);
            if (
                (savedVersion === CACHE_VERSION ||
                    savedVersion === LEGACY_MIGRATABLE_VERSION) &&
                savedCache
            ) {
                const parsed = JSON.parse(savedCache) as CacheIndex;
                if (parsed && parsed.byId) {
                    // Rebuild index cleanly from valid byId entries:
                    // - drops any stale 'failed' entries saved by older builds
                    // - ensures lowercase + face-name + front-face keys are indexed
                    this.cacheIndex = { byName: {}, byId: {} };
                    for (const entry of Object.values(parsed.byId)) {
                        if (entry?.scryfallData?.id) {
                            this.addToCache(
                                entry.scryfallData,
                                entry.searchKeys ?? []
                            );
                        }
                    }
                    if (savedVersion !== CACHE_VERSION) {
                        this.persistToStorage();
                    }
                }
            } else if (savedVersion !== null) {
                this.clearStorage();
            }
        } catch {
            this.clearStorage();
        }
    }

    private clearStorage(): void {
        this.storage.removeItem(CACHE_KEY);
        this.storage.removeItem(CACHE_VERSION_KEY);
    }

    private persistToStorage(): void {
        try {
            const payload: CacheIndex = {
                byName: this.cacheIndex.byName,
                byId: this.cacheIndex.byId,
            };
            this.storage.setItem(CACHE_KEY, JSON.stringify(payload));
            this.storage.setItem(CACHE_VERSION_KEY, CACHE_VERSION);
        } catch {
            this.evictOldestEntries();
        }
    }

    private evictOldestEntries(): void {
        const entries = Object.values(this.cacheIndex.byId);
        if (entries.length <= MAX_CACHED_ENTRIES) return;

        entries.sort((a, b) => b.cachedAt - a.cachedAt);
        const kept = entries.slice(0, MAX_CACHED_ENTRIES);
        this.cacheIndex = { byName: {}, byId: {} };

        for (const entry of kept) {
            this.addToCache(entry.scryfallData, entry.searchKeys);
        }
        try {
            this.storage.setItem(CACHE_KEY, JSON.stringify(this.cacheIndex));
            this.storage.setItem(CACHE_VERSION_KEY, CACHE_VERSION);
        } catch {
            // Ignore storage quota failure
        }
    }

    isMultiFaced(card: ScryfallCard.Any): card is ScryfallCard.AnyMultiFaced {
        return (
            'card_faces' in card &&
            Array.isArray(card.card_faces) &&
            card.card_faces.length > 1
        );
    }

    isDoubleSided(card: ScryfallCard.Any): boolean {
        return (
            this.isMultiFaced(card) &&
            card.layout !== 'adventure' &&
            card.layout !== 'split' &&
            card.layout !== 'flip'
        );
    }

    hasBackFace(cardRef: { name: string; scryfallId?: string }): boolean {
        const data = this.resolveCard(cardRef);
        return Boolean(data && this.isDoubleSided(data));
    }

    isPermanentlyNotFound(query: string): boolean {
        return (
            this.confirmedNotFound.has(query) ||
            this.confirmedNotFound.has(query.toLowerCase())
        );
    }

    private addToCache(data: ScryfallCard.Any, extraKeys: string[] = []): void {
        const rawKeys = [data.name, ...extraKeys];
        if (data.name.includes('//')) {
            for (const part of data.name.split('//')) {
                if (part.trim()) rawKeys.push(part.trim());
            }
        }
        if (this.isMultiFaced(data)) {
            for (const face of data.card_faces) {
                if (face.name) rawKeys.push(face.name);
            }
        }

        const keySet = new Set<string>();
        for (const k of rawKeys) {
            const trimmed = k?.trim();
            if (!trimmed || trimmed === 'failed') continue;
            keySet.add(trimmed);
            keySet.add(trimmed.toLowerCase());
        }

        const searchKeys = Array.from(keySet);
        this.cacheIndex.byId[data.id] = {
            scryfallData: data,
            cardName: data.name,
            scryfallId: data.id,
            searchKeys,
            cachedAt: Date.now(),
        };
        for (const key of searchKeys) {
            this.cacheIndex.byName[key] = data.id;
            this.confirmedNotFound.delete(key);
        }
    }

    getById(scryfallId: string): ScryfallCard.Any | null {
        if (!scryfallId) return null;
        return this.cacheIndex.byId[scryfallId]?.scryfallData ?? null;
    }

    get(queryName: string): ScryfallCard.Any | null {
        if (!queryName) return null;
        const trimmed = queryName.trim();
        const directId =
            this.cacheIndex.byName[trimmed] ??
            this.cacheIndex.byName[trimmed.toLowerCase()];
        if (directId && this.cacheIndex.byId[directId]) {
            return this.cacheIndex.byId[directId].scryfallData;
        }

        const { cleanName, frontFaceName } = parseNameAndSet(trimmed);
        for (const candidate of [cleanName, frontFaceName]) {
            if (!candidate) continue;
            const id =
                this.cacheIndex.byName[candidate] ??
                this.cacheIndex.byName[candidate.toLowerCase()];
            if (id && this.cacheIndex.byId[id]) {
                return this.cacheIndex.byId[id].scryfallData;
            }
        }
        return null;
    }

    resolveCard(ref: {
        name: string;
        scryfallId?: string;
    }): ScryfallCard.Any | null {
        if (ref.scryfallId) {
            const byId = this.getById(ref.scryfallId);
            if (byId) return byId;
        }
        return this.get(ref.name);
    }

    private pickImageSize(
        uris:
            | Partial<Record<'small' | 'normal' | 'large' | 'png', string>>
            | undefined,
        size: ImageSizeVariant
    ): string | null {
        if (!uris) return null;
        return (
            uris[size] ??
            uris.normal ??
            uris.large ??
            uris.small ??
            uris.png ??
            null
        );
    }

    /**
     * Picks the optimal Scryfall image resolution for a given display width in CSS pixels:
     * - 'normal' (488x680, ~50KB) for standard tabletop cards (<= 220px) — 5x faster than 'large' while still crisp on Retina
     * - 'large' (672x936, ~250KB) for magnified previews and extra-large zoomed cards (> 220px)
     */
    static pickOptimalSizeForWidth(widthPx: number): ImageSizeVariant {
        return widthPx > 220 ? 'large' : 'normal';
    }

    /**
     * Returns the direct Scryfall CDN (`cards.scryfall.io`) image URL from cached metadata.
     * Direct CDN URLs load over HTTP/2 with unlimited multiplexing and hit the browser's native cache.
     */
    getDirectCardImageUri(
        card: {
            name: string;
            scryfallId?: string;
            flipped?: boolean;
            isToken?: boolean;
        },
        size: ImageSizeVariant = 'normal'
    ): string | null {
        const data = this.resolveCard(card);
        if (!data) return null;

        if (this.isDoubleSided(data) && this.isMultiFaced(data)) {
            const faceIndex = this.resolveDfcFaceIndex(data, card);
            const face = data.card_faces[faceIndex] ?? data.card_faces[0];
            if ('image_uris' in face && face.image_uris) {
                return this.pickImageSize(face.image_uris, size);
            }
            const faceParam = faceIndex === 1 ? 'back' : 'front';
            return `https://api.scryfall.com/cards/${data.id}?format=image&face=${faceParam}&version=${size}`;
        }

        if ('image_uris' in data && data.image_uris) {
            return this.pickImageSize(data.image_uris, size);
        }

        if (this.isMultiFaced(data)) {
            const firstFace = data.card_faces[0];
            if ('image_uris' in firstFace && firstFace.image_uris) {
                return this.pickImageSize(firstFace.image_uris, size);
            }
        }

        return null;
    }

    private resolveDfcFaceIndex(
        data: ScryfallCard.AnyMultiFaced,
        card: { name: string; flipped?: boolean; isToken?: boolean }
    ): 0 | 1 {
        if (card.flipped) return 1;
        if (card.isToken) {
            const lower = card.name.toLowerCase().trim();
            const idx = data.card_faces.findIndex(
                (f) => f.name.toLowerCase() === lower
            );
            if (idx === 1) return 1;
        }
        return 0;
    }

    /**
     * Returns the same-origin server image cache URL (`/api/cards/image/:id`),
     * used when Pica canvas downscaling needs same-origin pixels or as an error fallback.
     */
    getServerProxyImageUri(
        card: {
            name: string;
            scryfallId?: string;
            flipped?: boolean;
            isToken?: boolean;
        },
        size: ImageSizeVariant = 'normal'
    ): string | null {
        if (!this.serverProxyAvailable || this.serverApiBase === null) {
            return null;
        }
        const data = this.resolveCard(card);
        if (!data) return null;

        let face: 'front' | 'back' = 'front';
        if (this.isDoubleSided(data) && this.isMultiFaced(data)) {
            face =
                this.resolveDfcFaceIndex(data, card) === 1 ? 'back' : 'front';
        }
        return `${this.serverApiBase}/api/cards/image/${encodeURIComponent(data.id)}?face=${face}&size=${size}`;
    }

    /**
     * Returns the primary image URL for rendering a card:
     * uses fast HTTP/2 Scryfall CDN (`cards.scryfall.io`) by default so cached art renders instantly,
     * or same-origin server cache when `preferSameOriginProxy` is requested (e.g. Pica canvas mode).
     */
    getCardImageUri(
        card: {
            name: string;
            scryfallId?: string;
            flipped?: boolean;
            isToken?: boolean;
        },
        size: ImageSizeVariant = 'normal',
        preferSameOriginProxy = false
    ): string | null {
        if (preferSameOriginProxy) {
            const proxied = this.getServerProxyImageUri(card, size);
            if (proxied) return proxied;
        }
        return (
            this.getDirectCardImageUri(card, size) ??
            this.getServerProxyImageUri(card, size)
        );
    }

    /**
     * Returns Scryfall's landscape `art_crop` illustration URL for deck banners/headers,
     * falling back to the normal card image if art_crop is unavailable.
     */
    getArtCropUri(card: {
        name: string;
        scryfallId?: string;
    }): string | null {
        const data = this.resolveCard(card);
        if (!data) return null;

        if ('image_uris' in data && data.image_uris?.art_crop) {
            return data.image_uris.art_crop;
        }
        if (this.isMultiFaced(data)) {
            const f0 = data.card_faces[0];
            if ('image_uris' in f0 && f0.image_uris?.art_crop) {
                return f0.image_uris.art_crop;
            }
        }
        return this.getDirectCardImageUri(card, 'normal');
    }

    getRelatedParts(card: {
        name: string;
        scryfallId?: string;
    }): RelatedCardInfo[] {
        const data = this.resolveCard(card);
        if (!data || !('all_parts' in data) || !Array.isArray(data.all_parts)) {
            return [];
        }

        const results: RelatedCardInfo[] = [];
        const seen = new Set<string>();

        for (const part of data.all_parts) {
            if (part.id === data.id || part.name === data.name) continue;
            if (part.component === 'combo_piece') continue;

            const partId = part.id || part.uri.split('/').pop() || '';
            if (!partId || seen.has(partId)) continue;
            seen.add(partId);

            results.push({
                name: part.name,
                type: part.component || 'related',
                uri: part.uri,
                scryfallId: partId,
            });
        }

        return results;
    }

    private isQueryResolved(queryName: string): boolean {
        return this.get(queryName) !== null;
    }

    /**
     * Wrapper around fetch that automatically retries on HTTP 429 (Too Many Requests)
     * or 5xx responses with exponential backoff.
     */
    private async fetchWithRetry(
        url: string,
        init?: RequestInit,
        maxRetries = 3
    ): Promise<Response> {
        let attempt = 0;
        let lastErr: unknown;

        while (attempt <= maxRetries) {
            try {
                const resp = await this.fetchFn(url, init);
                if (
                    resp.status !== 429 &&
                    (resp.status < 500 || resp.status >= 600)
                ) {
                    return resp;
                }
                if (attempt === maxRetries) {
                    return resp;
                }
                const retryAfterHeader = resp.headers?.get?.('Retry-After');
                const retryAfterMs = retryAfterHeader
                    ? Number(retryAfterHeader) * 1000
                    : 0;
                const backoffMs = Math.max(
                    retryAfterMs || 0,
                    300 * Math.pow(2, attempt)
                );
                await this.sleep(backoffMs);
            } catch (err) {
                lastErr = err;
                if (attempt === maxRetries) throw err;
                await this.sleep(250 * Math.pow(2, attempt));
            }
            attempt++;
        }

        throw lastErr ?? new Error(`Fetch failed for ${url}`);
    }

    private sleep(ms: number): Promise<void> {
        if (ms <= 0) return Promise.resolve();
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    /**
     * Loads cards by name using Scryfall's bulk POST /cards/collection endpoint (75 cards/request)
     * first, then resolves any remaining unmatched queries sequentially via /cards/named (exact -> fuzzy).
     * Never poisons cache on transient 429/network errors.
     */
    async loadByNames(
        cardNames: string[],
        onProgress?: ProgressCallback | null,
        onBatchLoaded?: () => void
    ): Promise<void> {
        const unique = Array.from(
            new Set(cardNames.map((n) => n?.trim()).filter(Boolean))
        );
        const uncached = unique.filter(
            (name) =>
                !this.isQueryResolved(name) && !this.isPermanentlyNotFound(name)
        );

        if (uncached.length === 0) {
            if (onProgress && unique.length > 0) {
                onProgress(
                    unique.length,
                    unique.length,
                    `All ${unique.length} cards loaded from cache`
                );
            }
            return;
        }

        const total = uncached.length;
        let completed = 0;
        let cacheDirty = false;
        onProgress?.(0, total, 'Loading deck...');

        // Pass 0: Prefer server-side cached Scryfall proxy (/api/cards/resolve)
        if (this.serverProxyAvailable && this.serverApiBase !== null) {
            let serverHandledAll = true;
            for (
                let i = 0;
                i < uncached.length;
                i += SERVER_RESOLVE_CHUNK_SIZE
            ) {
                const chunk = uncached.slice(i, i + SERVER_RESOLVE_CHUNK_SIZE);
                try {
                    const resp = await this.fetchWithRetry(
                        `${this.serverApiBase}/api/cards/resolve`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ names: chunk }),
                        },
                        2
                    );
                    if (!resp.ok) {
                        serverHandledAll = false;
                        break;
                    }
                    const payload =
                        (await resp.json()) as ServerResolveResponse;
                    for (const cardData of payload.cards ?? []) {
                        this.addToCache(cardData);
                        cacheDirty = true;
                    }
                    for (const [query, cardId] of Object.entries(
                        payload.byQuery ?? {}
                    )) {
                        const entry = this.cacheIndex.byId[cardId];
                        if (entry) {
                            this.addToCache(entry.scryfallData, [query]);
                            cacheDirty = true;
                        }
                    }
                    for (const nf of payload.notFound ?? []) {
                        this.confirmedNotFound.add(nf.toLowerCase());
                    }

                    completed += chunk.length;
                    onProgress?.(
                        Math.min(completed, total),
                        total,
                        chunk[chunk.length - 1] ?? ''
                    );
                    onBatchLoaded?.();
                } catch {
                    serverHandledAll = false;
                    break;
                }
            }

            if (serverHandledAll) {
                if (cacheDirty) this.persistToStorage();
                return;
            }
            // If server endpoint was unreachable, fall through to direct Scryfall resolution for any remaining cards
            this.serverProxyAvailable = false;
        }

        let remainingForFallback = uncached.filter(
            (n) => !this.isQueryResolved(n) && !this.isPermanentlyNotFound(n)
        );

        // Pass 1: Fast bulk resolution via POST /cards/collection (75 cards per request!)
        if (this.useCollectionEndpoint && uncached.length >= 2) {
            const unresolvedAfterBulk: string[] = [];

            for (
                let i = 0;
                i < uncached.length;
                i += COLLECTION_BATCH_SIZE
            ) {
                const chunk = uncached.slice(i, i + COLLECTION_BATCH_SIZE);
                const identifiers = chunk.map((raw) => {
                    const { frontFaceName, setCode } = parseNameAndSet(raw);
                    return setCode
                        ? { name: frontFaceName, set: setCode }
                        : { name: frontFaceName };
                });

                try {
                    const resp = await this.fetchWithRetry(
                        'https://api.scryfall.com/cards/collection',
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ identifiers }),
                        }
                    );

                    if (resp.ok) {
                        const payload =
                            (await resp.json()) as CollectionResponse;
                        for (const cardData of payload.data ?? []) {
                            this.addToCache(cardData);
                            cacheDirty = true;
                        }

                        // Map back each query in chunk: if resolved, bind exact raw query key too
                        for (const raw of chunk) {
                            const matched = this.get(raw);
                            if (matched) {
                                this.addToCache(matched, [raw]);
                                completed++;
                                onProgress?.(completed, total, matched.name);
                            } else {
                                unresolvedAfterBulk.push(raw);
                            }
                        }

                        onBatchLoaded?.();
                    } else {
                        // Collection endpoint unavailable or failed -> fall back to individual named queries
                        unresolvedAfterBulk.push(...chunk);
                    }
                } catch {
                    unresolvedAfterBulk.push(...chunk);
                }

                if (
                    i + COLLECTION_BATCH_SIZE < uncached.length &&
                    this.requestDelayMs > 0
                ) {
                    await this.sleep(this.requestDelayMs);
                }
            }

            remainingForFallback = unresolvedAfterBulk;
        }

        // Pass 2: Sequential rate-limit-friendly fallback (/cards/named exact -> fuzzy)
        // Handles DFC back-face names, invalid promo set codes, or fuzzy matches
        for (let idx = 0; idx < remainingForFallback.length; idx++) {
            const rawQuery = remainingForFallback[idx];
            if (this.isQueryResolved(rawQuery)) {
                completed++;
                onProgress?.(completed, total, rawQuery);
                continue;
            }

            const outcome = await this.fetchCardByNameQuery(rawQuery);
            if (outcome.status === 'found') {
                const { cleanName } = parseNameAndSet(rawQuery);
                const extras =
                    cleanName !== rawQuery ? [rawQuery, cleanName] : [rawQuery];
                this.addToCache(outcome.card, extras);
                cacheDirty = true;
                onBatchLoaded?.();
            } else if (outcome.status === 'not_found') {
                // Only record confirmed 404s so transient 429/network errors WILL retry!
                this.confirmedNotFound.add(rawQuery.toLowerCase());
            }

            completed++;
            onProgress?.(completed, total, rawQuery);

            if (
                idx < remainingForFallback.length - 1 &&
                this.requestDelayMs > 0
            ) {
                await this.sleep(this.requestDelayMs);
            }
        }

        if (cacheDirty) {
            this.persistToStorage();
        }
    }

    /**
     * Loads cards by Scryfall UUIDs using bulk POST /cards/collection first,
     * with single-card GET /cards/:id fallback.
     */
    async loadByIds(
        scryfallIds: string[],
        onProgress?: ProgressCallback | null,
        onBatchLoaded?: () => void
    ): Promise<void> {
        const unique = Array.from(
            new Set(scryfallIds.map((id) => id?.trim()).filter(Boolean))
        );
        const uncached = unique.filter(
            (id) =>
                !this.cacheIndex.byId[id] && !this.isPermanentlyNotFound(id)
        );
        if (uncached.length === 0) return;

        const total = uncached.length;
        let completed = 0;
        let cacheDirty = false;

        // Pass 0: Prefer server-side cached Scryfall proxy (/api/cards/resolve)
        if (this.serverProxyAvailable && this.serverApiBase !== null) {
            let serverHandledAll = true;
            for (
                let i = 0;
                i < uncached.length;
                i += SERVER_RESOLVE_CHUNK_SIZE
            ) {
                const chunk = uncached.slice(i, i + SERVER_RESOLVE_CHUNK_SIZE);
                try {
                    const resp = await this.fetchWithRetry(
                        `${this.serverApiBase}/api/cards/resolve`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ ids: chunk }),
                        },
                        2
                    );
                    if (!resp.ok) {
                        serverHandledAll = false;
                        break;
                    }
                    const payload =
                        (await resp.json()) as ServerResolveResponse;
                    for (const cardData of payload.cards ?? []) {
                        this.addToCache(cardData, [cardData.id]);
                        cacheDirty = true;
                    }
                    for (const nf of payload.notFound ?? []) {
                        this.confirmedNotFound.add(nf.toLowerCase());
                    }
                    completed += chunk.length;
                    onProgress?.(
                        Math.min(completed, total),
                        total,
                        chunk[chunk.length - 1] ?? ''
                    );
                    onBatchLoaded?.();
                } catch {
                    serverHandledAll = false;
                    break;
                }
            }

            if (serverHandledAll) {
                if (cacheDirty) this.persistToStorage();
                return;
            }
            this.serverProxyAvailable = false;
        }

        let remaining = uncached.filter(
            (id) => !this.cacheIndex.byId[id] && !this.isPermanentlyNotFound(id)
        );

        if (this.useCollectionEndpoint && uncached.length >= 2) {
            const unresolved: string[] = [];

            for (
                let i = 0;
                i < uncached.length;
                i += COLLECTION_BATCH_SIZE
            ) {
                const chunk = uncached.slice(i, i + COLLECTION_BATCH_SIZE);
                try {
                    const resp = await this.fetchWithRetry(
                        'https://api.scryfall.com/cards/collection',
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                identifiers: chunk.map((id) => ({ id })),
                            }),
                        }
                    );
                    if (resp.ok) {
                        const payload =
                            (await resp.json()) as CollectionResponse;
                        for (const cardData of payload.data ?? []) {
                            this.addToCache(cardData, [cardData.id]);
                            cacheDirty = true;
                        }
                        for (const id of chunk) {
                            if (this.cacheIndex.byId[id]) {
                                completed++;
                                onProgress?.(completed, total, id);
                            } else {
                                unresolved.push(id);
                            }
                        }
                        onBatchLoaded?.();
                    } else {
                        unresolved.push(...chunk);
                    }
                } catch {
                    unresolved.push(...chunk);
                }

                if (
                    i + COLLECTION_BATCH_SIZE < uncached.length &&
                    this.requestDelayMs > 0
                ) {
                    await this.sleep(this.requestDelayMs);
                }
            }

            remaining = unresolved;
        }

        for (let idx = 0; idx < remaining.length; idx++) {
            const id = remaining[idx];
            if (this.cacheIndex.byId[id]) {
                completed++;
                continue;
            }
            try {
                const resp = await this.fetchWithRetry(
                    `https://api.scryfall.com/cards/${encodeURIComponent(id)}`
                );
                if (resp.ok) {
                    const data = (await resp.json()) as ScryfallCard.Any;
                    this.addToCache(data, [id]);
                    cacheDirty = true;
                    onBatchLoaded?.();
                } else if (resp.status === 404) {
                    this.confirmedNotFound.add(id.toLowerCase());
                }
            } catch {
                // Transient network error: leave eligible for retry
            } finally {
                completed++;
                onProgress?.(completed, total, id);
            }

            if (idx < remaining.length - 1 && this.requestDelayMs > 0) {
                await this.sleep(this.requestDelayMs);
            }
        }

        if (cacheDirty) {
            this.persistToStorage();
        }
    }

    private async fetchCardByNameQuery(
        rawQuery: string
    ): Promise<
        | { status: 'found'; card: ScryfallCard.Any }
        | { status: 'not_found' }
        | { status: 'transient_error' }
    > {
        const { cleanName, frontFaceName, setCode } = parseNameAndSet(rawQuery);
        let sawTransientError = false;

        try {
            if (setCode) {
                const setResp = await this.fetchWithRetry(
                    `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(cleanName)}&set=${encodeURIComponent(setCode)}`
                );
                if (setResp.ok) {
                    return {
                        status: 'found',
                        card: (await setResp.json()) as ScryfallCard.Any,
                    };
                }
                if (setResp.status !== 404) sawTransientError = true;
                if (this.requestDelayMs > 0) {
                    await this.sleep(this.requestDelayMs);
                }
            }

            const exactResp = await this.fetchWithRetry(
                `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(cleanName)}`
            );
            if (exactResp.ok) {
                return {
                    status: 'found',
                    card: (await exactResp.json()) as ScryfallCard.Any,
                };
            }
            if (exactResp.status !== 404) sawTransientError = true;

            if (this.requestDelayMs > 0) {
                await this.sleep(this.requestDelayMs);
            }

            const fuzzyQuery =
                frontFaceName !== cleanName ? frontFaceName : cleanName;
            const fuzzyResp = await this.fetchWithRetry(
                `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(fuzzyQuery)}`
            );
            if (fuzzyResp.ok) {
                return {
                    status: 'found',
                    card: (await fuzzyResp.json()) as ScryfallCard.Any,
                };
            }
            if (fuzzyResp.status !== 404) sawTransientError = true;
        } catch {
            return { status: 'transient_error' };
        }

        return sawTransientError
            ? { status: 'transient_error' }
            : { status: 'not_found' };
    }

    clearCache(): void {
        this.cacheIndex = { byName: {}, byId: {} };
        this.confirmedNotFound.clear();
        this.clearStorage();
    }
}
