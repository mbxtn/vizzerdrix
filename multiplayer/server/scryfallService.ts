import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ScryfallCard } from '@scryfall/api-types';

export type ImageFace = 'front' | 'back';
export type ImageSize = 'small' | 'normal' | 'large';

interface DiskMetadataStore {
    version: string;
    byId: Record<string, ScryfallCard.Any>;
    byName: Record<string, string>;
}

interface CollectionApiResponse {
    data?: ScryfallCard.Any[];
    not_found?: Array<{ id?: string; name?: string; set?: string }>;
}

const STORE_VERSION = '1.0';
const COLLECTION_BATCH_SIZE = 75;
const SCRYFALL_HEADERS = {
    'User-Agent': 'VizzerdrixMultiplayer/1.0',
    Accept: 'application/json',
};

function parseQueryNameAndSet(rawQuery: string): {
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

export class ScryfallServerCache {
    private readonly cacheDir: string;
    private readonly imagesDir: string;
    private readonly metadataPath: string;
    private readonly fetchFn: typeof fetch;
    private readonly minRequestIntervalMs: number;

    private byId: Record<string, ScryfallCard.Any> = {};
    private byName: Record<string, string> = {};
    private confirmedNotFound = new Set<string>();

    // Centralized rate-limiter chain across ALL concurrent clients
    private rateGate: Promise<void> = Promise.resolve();
    private lastApiCallAt = 0;

    // In-flight deduplication for images & card IDs
    private imageDownloadsInFlight = new Map<string, Promise<Buffer | null>>();
    private persistTimeout: ReturnType<typeof setTimeout> | null = null;

    constructor(options: {
        cacheDir: string;
        fetchFn?: typeof fetch;
        minRequestIntervalMs?: number;
    }) {
        this.cacheDir = options.cacheDir;
        this.imagesDir = join(this.cacheDir, 'images');
        this.metadataPath = join(this.cacheDir, 'cards.json');
        this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
        // Scryfall guidelines: 50-100ms delay between API requests (~10 req/s max)
        this.minRequestIntervalMs = options.minRequestIntervalMs ?? 100;

        mkdirSync(this.imagesDir, { recursive: true });
        this.loadFromDisk();
    }

    private loadFromDisk(): void {
        try {
            if (!existsSync(this.metadataPath)) return;
            const raw = readFileSync(this.metadataPath, 'utf-8');
            const parsed = JSON.parse(raw) as DiskMetadataStore;
            if (parsed && parsed.version === STORE_VERSION && parsed.byId) {
                for (const card of Object.values(parsed.byId)) {
                    if (card?.id) {
                        this.indexCard(card);
                    }
                }
            }
        } catch (err) {
            console.warn('ScryfallServerCache: starting fresh metadata cache:', err);
        }
    }

    private schedulePersist(): void {
        if (this.persistTimeout) return;
        this.persistTimeout = setTimeout(() => {
            this.persistTimeout = null;
            void this.flushToDisk();
        }, 250);
        this.persistTimeout.unref?.();
    }

    async flushToDisk(): Promise<void> {
        try {
            const payload: DiskMetadataStore = {
                version: STORE_VERSION,
                byId: this.byId,
                byName: this.byName,
            };
            const tmpPath = `${this.metadataPath}.tmp`;
            await writeFile(tmpPath, JSON.stringify(payload), 'utf-8');
            await rename(tmpPath, this.metadataPath);
        } catch (err) {
            console.error('ScryfallServerCache: failed saving metadata cache:', err);
        }
    }

    private isMultiFaced(
        card: ScryfallCard.Any
    ): card is ScryfallCard.AnyMultiFaced {
        return (
            'card_faces' in card &&
            Array.isArray(card.card_faces) &&
            card.card_faces.length > 1
        );
    }

    private isDoubleSided(card: ScryfallCard.Any): boolean {
        return (
            this.isMultiFaced(card) &&
            card.layout !== 'adventure' &&
            card.layout !== 'split' &&
            card.layout !== 'flip'
        );
    }

    private indexCard(card: ScryfallCard.Any, extraKeys: string[] = []): void {
        this.byId[card.id] = card;

        const keys = [card.name, ...extraKeys];
        if (card.name.includes('//')) {
            for (const part of card.name.split('//')) {
                if (part.trim()) keys.push(part.trim());
            }
        }
        if (this.isMultiFaced(card)) {
            for (const face of card.card_faces) {
                if (face.name) keys.push(face.name);
            }
        }

        for (const key of keys) {
            const clean = key?.trim();
            if (!clean) continue;
            this.byName[clean] = card.id;
            this.byName[clean.toLowerCase()] = card.id;
            this.confirmedNotFound.delete(clean.toLowerCase());
        }
    }

    getById(id: string): ScryfallCard.Any | null {
        return this.byId[id] ?? null;
    }

    getByName(query: string): ScryfallCard.Any | null {
        if (!query) return null;
        const trimmed = query.trim();
        const directId =
            this.byName[trimmed] ?? this.byName[trimmed.toLowerCase()];
        if (directId && this.byId[directId]) {
            return this.byId[directId];
        }

        const { cleanName, frontFaceName } = parseQueryNameAndSet(trimmed);
        for (const candidate of [cleanName, frontFaceName]) {
            if (!candidate) continue;
            const cid =
                this.byName[candidate] ?? this.byName[candidate.toLowerCase()];
            if (cid && this.byId[cid]) {
                return this.byId[cid];
            }
        }
        return null;
    }

    /**
     * Serializes all outbound Scryfall API calls across the server with >= 100ms spacing
     * and automatic exponential backoff on HTTP 429 / 5xx.
     */
    private enqueueScryfallApiFetch(
        url: string,
        init?: RequestInit
    ): Promise<Response> {
        const run = async (): Promise<Response> => {
            let attempt = 0;
            const maxRetries = 3;

            while (true) {
                const elapsed = Date.now() - this.lastApiCallAt;
                if (elapsed < this.minRequestIntervalMs) {
                    await new Promise((r) =>
                        setTimeout(r, this.minRequestIntervalMs - elapsed)
                    );
                }
                this.lastApiCallAt = Date.now();

                try {
                    const resp = await this.fetchFn(url, {
                        ...init,
                        headers: {
                            ...SCRYFALL_HEADERS,
                            ...(init?.headers ?? {}),
                        },
                    });

                    if (
                        resp.status !== 429 &&
                        (resp.status < 500 || resp.status >= 600)
                    ) {
                        return resp;
                    }

                    if (attempt >= maxRetries) {
                        return resp;
                    }

                    const retryHeader = resp.headers?.get?.('Retry-After');
                    const retryMs = retryHeader
                        ? Number(retryHeader) * 1000
                        : 0;
                    const waitMs = Math.max(
                        retryMs || 0,
                        400 * Math.pow(2, attempt)
                    );
                    await new Promise((r) => setTimeout(r, waitMs));
                } catch (err) {
                    if (attempt >= maxRetries) throw err;
                    await new Promise((r) =>
                        setTimeout(r, 300 * Math.pow(2, attempt))
                    );
                }
                attempt++;
            }
        };

        const task = this.rateGate.then(run, run);
        this.rateGate = task.then(
            () => undefined,
            () => undefined
        );
        return task;
    }

    /**
     * Resolves an arbitrary list of card queries and/or Scryfall UUIDs,
     * returning all matched ScryfallCard objects plus a query->id map.
     */
    async resolveCards(params: {
        names?: string[];
        ids?: string[];
    }): Promise<{
        cards: ScryfallCard.Any[];
        byQuery: Record<string, string>;
        notFound: string[];
    }> {
        const names = Array.from(
            new Set((params.names ?? []).map((n) => n?.trim()).filter(Boolean))
        );
        const ids = Array.from(
            new Set((params.ids ?? []).map((id) => id?.trim()).filter(Boolean))
        );

        const resultCards = new Map<string, ScryfallCard.Any>();
        const byQuery: Record<string, string> = {};
        const notFound: string[] = [];
        let dirty = false;

        // 1. Check local server memory/disk cache first
        const uncachedIds: string[] = [];
        for (const id of ids) {
            const hit = this.getById(id);
            if (hit) {
                resultCards.set(hit.id, hit);
                byQuery[id] = hit.id;
            } else if (!this.confirmedNotFound.has(id.toLowerCase())) {
                uncachedIds.push(id);
            } else {
                notFound.push(id);
            }
        }

        const uncachedNames: string[] = [];
        for (const rawName of names) {
            const hit = this.getByName(rawName);
            if (hit) {
                resultCards.set(hit.id, hit);
                byQuery[rawName] = hit.id;
            } else if (!this.confirmedNotFound.has(rawName.toLowerCase())) {
                uncachedNames.push(rawName);
            } else {
                notFound.push(rawName);
            }
        }

        // 2. Bulk resolve uncached IDs via POST /cards/collection
        for (let i = 0; i < uncachedIds.length; i += COLLECTION_BATCH_SIZE) {
            const chunk = uncachedIds.slice(i, i + COLLECTION_BATCH_SIZE);
            try {
                const resp = await this.enqueueScryfallApiFetch(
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
                    const data = (await resp.json()) as CollectionApiResponse;
                    for (const card of data.data ?? []) {
                        this.indexCard(card);
                        resultCards.set(card.id, card);
                        byQuery[card.id] = card.id;
                        dirty = true;
                    }
                }
            } catch {
                // Individual fallback below
            }

            for (const id of chunk) {
                if (!this.byId[id]) {
                    try {
                        const single = await this.enqueueScryfallApiFetch(
                            `https://api.scryfall.com/cards/${encodeURIComponent(id)}`
                        );
                        if (single.ok) {
                            const card =
                                (await single.json()) as ScryfallCard.Any;
                            this.indexCard(card);
                            resultCards.set(card.id, card);
                            byQuery[id] = card.id;
                            dirty = true;
                        } else if (single.status === 404) {
                            this.confirmedNotFound.add(id.toLowerCase());
                            notFound.push(id);
                        }
                    } catch {
                        // Leave uncached for next retry
                    }
                }
            }
        }

        // 3. Bulk resolve uncached Names via POST /cards/collection (75 cards/call)
        const fallbackNames: string[] = [];
        if (uncachedNames.length >= 2) {
            for (
                let i = 0;
                i < uncachedNames.length;
                i += COLLECTION_BATCH_SIZE
            ) {
                const chunk = uncachedNames.slice(i, i + COLLECTION_BATCH_SIZE);
                const identifiers = chunk.map((raw) => {
                    const { frontFaceName, setCode } =
                        parseQueryNameAndSet(raw);
                    return setCode
                        ? { name: frontFaceName, set: setCode }
                        : { name: frontFaceName };
                });

                try {
                    const resp = await this.enqueueScryfallApiFetch(
                        'https://api.scryfall.com/cards/collection',
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ identifiers }),
                        }
                    );

                    if (resp.ok) {
                        const data =
                            (await resp.json()) as CollectionApiResponse;
                        for (const card of data.data ?? []) {
                            this.indexCard(card);
                            dirty = true;
                        }
                        for (const raw of chunk) {
                            const matched = this.getByName(raw);
                            if (matched) {
                                this.indexCard(matched, [raw]);
                                resultCards.set(matched.id, matched);
                                byQuery[raw] = matched.id;
                                dirty = true;
                            } else {
                                fallbackNames.push(raw);
                            }
                        }
                    } else {
                        fallbackNames.push(...chunk);
                    }
                } catch {
                    fallbackNames.push(...chunk);
                }
            }
        } else {
            fallbackNames.push(...uncachedNames);
        }

        // 4. Individual /cards/named (exact -> fuzzy) fallback for DFC back faces, promo sets, etc.
        for (const rawQuery of fallbackNames) {
            const already = this.getByName(rawQuery);
            if (already) {
                resultCards.set(already.id, already);
                byQuery[rawQuery] = already.id;
                continue;
            }

            const outcome = await this.fetchSingleByName(rawQuery);
            if (outcome.status === 'found') {
                const { cleanName } = parseQueryNameAndSet(rawQuery);
                this.indexCard(outcome.card, [rawQuery, cleanName]);
                resultCards.set(outcome.card.id, outcome.card);
                byQuery[rawQuery] = outcome.card.id;
                dirty = true;
            } else if (outcome.status === 'not_found') {
                this.confirmedNotFound.add(rawQuery.toLowerCase());
                notFound.push(rawQuery);
            }
        }

        if (dirty) {
            this.schedulePersist();
        }

        return {
            cards: Array.from(resultCards.values()),
            byQuery,
            notFound,
        };
    }

    private async fetchSingleByName(
        rawQuery: string
    ): Promise<
        | { status: 'found'; card: ScryfallCard.Any }
        | { status: 'not_found' }
        | { status: 'transient_error' }
    > {
        const { cleanName, frontFaceName, setCode } =
            parseQueryNameAndSet(rawQuery);
        let sawTransient = false;

        try {
            if (setCode) {
                const r = await this.enqueueScryfallApiFetch(
                    `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(cleanName)}&set=${encodeURIComponent(setCode)}`
                );
                if (r.ok) {
                    return {
                        status: 'found',
                        card: (await r.json()) as ScryfallCard.Any,
                    };
                }
                if (r.status !== 404) sawTransient = true;
            }

            const exact = await this.enqueueScryfallApiFetch(
                `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(cleanName)}`
            );
            if (exact.ok) {
                return {
                    status: 'found',
                    card: (await exact.json()) as ScryfallCard.Any,
                };
            }
            if (exact.status !== 404) sawTransient = true;

            const fuzzyTarget =
                frontFaceName !== cleanName ? frontFaceName : cleanName;
            const fuzzy = await this.enqueueScryfallApiFetch(
                `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(fuzzyTarget)}`
            );
            if (fuzzy.ok) {
                return {
                    status: 'found',
                    card: (await fuzzy.json()) as ScryfallCard.Any,
                };
            }
            if (fuzzy.status !== 404) sawTransient = true;
        } catch {
            return { status: 'transient_error' };
        }

        return sawTransient
            ? { status: 'transient_error' }
            : { status: 'not_found' };
    }

    /**
     * Resolves and caches a card face JPEG on local disk (`images/{id}_{face}_{size}.jpg`),
     * returning the file path or Buffer so Express can serve it directly from same-origin.
     */
    getImageDiskPath(
        scryfallId: string,
        face: ImageFace = 'front',
        size: ImageSize = 'large'
    ): string {
        const safeId = scryfallId.replace(/[^a-zA-Z0-9-]/g, '');
        return join(this.imagesDir, `${safeId}_${face}_${size}.jpg`);
    }

    private extractRemoteImageUrl(
        card: ScryfallCard.Any,
        face: ImageFace,
        size: ImageSize
    ): string | null {
        const pick = (
            uris:
                | Partial<Record<'small' | 'normal' | 'large' | 'png', string>>
                | undefined
        ) =>
            uris?.[size] ??
            uris?.large ??
            uris?.normal ??
            uris?.small ??
            uris?.png ??
            null;

        if (this.isDoubleSided(card) && this.isMultiFaced(card)) {
            const idx = face === 'back' ? 1 : 0;
            const faceObj = card.card_faces[idx] ?? card.card_faces[0];
            if ('image_uris' in faceObj && faceObj.image_uris) {
                return pick(faceObj.image_uris);
            }
        }

        if ('image_uris' in card && card.image_uris) {
            return pick(card.image_uris);
        }

        if (this.isMultiFaced(card)) {
            const f0 = card.card_faces[0];
            if ('image_uris' in f0 && f0.image_uris) {
                return pick(f0.image_uris);
            }
        }

        return `https://api.scryfall.com/cards/${encodeURIComponent(card.id)}?format=image&face=${face}&version=${size}`;
    }

    async ensureCardImageCached(
        scryfallId: string,
        face: ImageFace = 'front',
        size: ImageSize = 'large'
    ): Promise<{ diskPath: string; buffer?: Buffer } | null> {
        const diskPath = this.getImageDiskPath(scryfallId, face, size);
        if (existsSync(diskPath)) {
            return { diskPath };
        }

        const flightKey = `${scryfallId}:${face}:${size}`;
        let inFlight = this.imageDownloadsInFlight.get(flightKey);

        if (!inFlight) {
            inFlight = (async (): Promise<Buffer | null> => {
                // Ensure card metadata is loaded so we have the direct cards.scryfall.io CDN URL
                let card = this.getById(scryfallId);
                if (!card) {
                    const resolved = await this.resolveCards({
                        ids: [scryfallId],
                    });
                    card = resolved.cards[0] ?? null;
                }
                if (!card) return null;

                const remoteUrl = this.extractRemoteImageUrl(card, face, size);
                if (!remoteUrl) return null;

                // Download from cards.scryfall.io CDN (with up to 2 gentle retries)
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        const resp = remoteUrl.includes('api.scryfall.com')
                            ? await this.enqueueScryfallApiFetch(remoteUrl)
                            : await this.fetchFn(remoteUrl, {
                                  headers: {
                                      'User-Agent':
                                          'VizzerdrixMultiplayer/1.0',
                                  },
                              });

                        if (resp.ok) {
                            const arrayBuf = await resp.arrayBuffer();
                            const buf = Buffer.from(arrayBuf);
                            if (buf.length > 0) {
                                const tmp = `${diskPath}.${process.pid}.${Date.now()}.tmp`;
                                await writeFile(tmp, buf);
                                await rename(tmp, diskPath);
                                return buf;
                            }
                        } else if (resp.status === 404) {
                            return null;
                        }
                    } catch {
                        // Retry after gentle backoff
                    }
                    await new Promise((r) =>
                        setTimeout(r, 300 * Math.pow(2, attempt))
                    );
                }
                return null;
            })().finally(() => {
                this.imageDownloadsInFlight.delete(flightKey);
            });

            this.imageDownloadsInFlight.set(flightKey, inFlight);
        }

        const buffer = await inFlight;
        if (!buffer) return null;
        return { diskPath, buffer };
    }
}
