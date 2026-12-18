import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryStorage, ScryfallClient } from '@client-core/index';
import { createVizzerdrixServer } from '../server/index';

describe('Server Scryfall cache & image re-serving', () => {
    let tempDir: string;
    let closeServer: (() => Promise<void>) | null = null;

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'vizzerdrix-cache-test-'));
    });

    afterEach(async () => {
        if (closeServer) {
            await closeServer();
            closeServer = null;
        }
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('resolves decks via /cards/collection, recovers from HTTP 429, and caches/re-serves card JPEGs on disk', async () => {
        let collectionCalls = 0;
        let imageCdnCalls = 0;
        let simulateFirst429 = true;

        const orvarCard = {
            id: 'e8b43883-0aa9-4919-969f-2c713d758811',
            name: 'Orvar, the All-Form',
            layout: 'normal',
            image_uris: {
                normal: 'https://cards.scryfall.io/normal/front/e/8/orvar.jpg',
                large: 'https://cards.scryfall.io/large/front/e/8/orvar.jpg',
            },
        };
        const islandCard = {
            id: 'b2c6aa39-2d2a-459c-a555-fb48ba993373',
            name: 'Island',
            layout: 'normal',
            image_uris: {
                normal: 'https://cards.scryfall.io/normal/front/b/2/island.jpg',
                large: 'https://cards.scryfall.io/large/front/b/2/island.jpg',
            },
        };
        const fakeJpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

        const mockScryfallFetch = (async (
            input: RequestInfo | URL,
            init?: RequestInit
        ) => {
            const url = String(input);

            if (url === 'https://api.scryfall.com/cards/collection') {
                collectionCalls++;
                if (simulateFirst429) {
                    simulateFirst429 = false;
                    return new Response('Rate limited', {
                        status: 429,
                        headers: { 'Retry-After': '0' },
                    });
                }
                const body = JSON.parse(String(init?.body ?? '{}'));
                const found = [];
                for (const ident of body.identifiers ?? []) {
                    if (
                        ident.name === 'Orvar, the All-Form' ||
                        ident.id === orvarCard.id
                    ) {
                        found.push(orvarCard);
                    } else if (
                        ident.name === 'Island' ||
                        ident.id === islandCard.id
                    ) {
                        found.push(islandCard);
                    }
                }
                return new Response(
                    JSON.stringify({ data: found, not_found: [] }),
                    {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    }
                );
            }

            if (url.startsWith('https://cards.scryfall.io/')) {
                imageCdnCalls++;
                return new Response(fakeJpegBytes, {
                    status: 200,
                    headers: { 'Content-Type': 'image/jpeg' },
                });
            }

            return new Response('Not found', { status: 404 });
        }) as typeof fetch;

        const srv = createVizzerdrixServer({
            cacheDir: tempDir,
            fetchFn: mockScryfallFetch,
            minScryfallIntervalMs: 0,
        });

        const port = await new Promise<number>((resolve) => {
            srv.httpServer.listen(0, () => {
                resolve((srv.httpServer.address() as AddressInfo).port);
            });
        });

        closeServer = () =>
            new Promise<void>((resolve) => {
                srv.io.close(() => {
                    srv.httpServer.close(() => resolve());
                });
            });

        const baseUrl = `http://localhost:${port}`;

        // Simulate a client whose localStorage had a poisoned v3.0 'failed' entry for Orvar
        const poisonedStorage = new MemoryStorage();
        poisonedStorage.setItem('scryfallCacheVersion', '3.0');
        poisonedStorage.setItem(
            'scryfallCache',
            JSON.stringify({
                byName: { 'Orvar, the All-Form': 'failed' },
                byId: {},
            })
        );

        const client = new ScryfallClient({
            storage: poisonedStorage,
            serverApiBase: baseUrl,
            batchDelayMs: 0,
        });

        // Client purges poisoned 'failed' entry and resolves Orvar + Island via server proxy
        await client.loadByNames(['Orvar, the All-Form (KHM)', 'Island']);

        const resolvedOrvar = client.get('Orvar, the All-Form');
        expect(resolvedOrvar?.id).toBe(orvarCard.id);
        expect(collectionCalls).toBe(2); // initial 429 + automatic retry

        // Second client resolving the same cards hits server memory/disk cache (0 new Scryfall calls!)
        const secondClient = new ScryfallClient({
            storage: new MemoryStorage(),
            serverApiBase: baseUrl,
            batchDelayMs: 0,
        });
        await secondClient.loadByNames(['Orvar, the All-Form', 'Island']);
        expect(collectionCalls).toBe(2);

        // Default image URL uses fast HTTP/2 Scryfall CDN ('normal' ~50KB resolution)
        const cdnUrl = client.getCardImageUri({
            name: 'Orvar, the All-Form',
            scryfallId: orvarCard.id,
        });
        expect(cdnUrl).toBe(
            'https://cards.scryfall.io/normal/front/e/8/orvar.jpg'
        );

        // Same-origin proxy/fallback URL points to server disk image cache
        const proxyUrl = client.getCardImageUri(
            {
                name: 'Orvar, the All-Form',
                scryfallId: orvarCard.id,
            },
            'large',
            true
        );
        expect(proxyUrl).toBe(
            `${baseUrl}/api/cards/image/${orvarCard.id}?face=front&size=large`
        );

        // First image fetch downloads from CDN and caches to disk; second serves from disk without hitting CDN
        const imgResp1 = await fetch(proxyUrl!);
        expect(imgResp1.status).toBe(200);
        const buf1 = Buffer.from(await imgResp1.arrayBuffer());
        expect(buf1.equals(fakeJpegBytes)).toBe(true);
        expect(imageCdnCalls).toBe(1);

        const imgResp2 = await fetch(proxyUrl!);
        expect(imgResp2.status).toBe(200);
        const buf2 = Buffer.from(await imgResp2.arrayBuffer());
        expect(buf2.equals(fakeJpegBytes)).toBe(true);
        expect(imageCdnCalls).toBe(1); // Served straight from local disk cache!
    });
});
