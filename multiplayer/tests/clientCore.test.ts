import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as createIoClient } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import {
    ClientStore,
    MemoryStorage,
    parseDecklist,
    ScryfallClient,
    SocketClient,
    type TypedClientSocket,
} from '@client-core/index';
import { RoomManager } from '../server/roomManager';

describe('deckParser', () => {
    it('parses Arena, MTGO, Moxfield, and section-header formats', () => {
        const raw = `
Commander
1 Atraxa, Praetors' Voice (CM2) 10 *F*

Deck
4x Lightning Bolt
1 Sol Ring [C14]
2 Snow-Covered Wastes (MH3) 309
1 Arcane Signet #Ramp

Sideboard
1 Grafdigger's Cage
`;
        const parsed = parseDecklist(raw);
        expect(parsed.detectedCommanders).toEqual([
            "Atraxa, Praetors' Voice (CM2)",
        ]);
        expect(parsed.entries.map((e) => [e.cleanName, e.count, e.setCode])).toEqual([
            ["Atraxa, Praetors' Voice", 1, 'cm2'],
            ['Lightning Bolt', 4, undefined],
            ['Sol Ring', 1, 'c14'],
            ['Snow-Covered Wastes', 2, 'mh3'],
            ['Arcane Signet', 1, undefined],
        ]);
        expect(parsed.flatCards).toHaveLength(9);
    });
});

describe('ScryfallClient', () => {
    it('caches successful cards, resolves DFC faces & all_parts, and omits failed lookups from storage', async () => {
        const storage = new MemoryStorage();
        const mockCards: Record<string, any> = {
            'delver of secrets': {
                id: 'uuid-delver',
                name: 'Delver of Secrets // Insectile Aberration',
                layout: 'transform',
                card_faces: [
                    {
                        name: 'Delver of Secrets',
                        image_uris: { normal: 'https://img/delver-front.jpg', large: 'https://img/delver-front-lg.jpg' },
                    },
                    {
                        name: 'Insectile Aberration',
                        image_uris: { normal: 'https://img/delver-back.jpg', large: 'https://img/delver-back-lg.jpg' },
                    },
                ],
                all_parts: [
                    {
                        id: 'uuid-delver',
                        name: 'Delver of Secrets // Insectile Aberration',
                        component: 'combo_piece',
                        uri: 'https://api.scryfall.com/cards/uuid-delver',
                    },
                    {
                        id: 'uuid-insect-token',
                        name: 'Human Wizard Checklist',
                        component: 'token',
                        uri: 'https://api.scryfall.com/cards/uuid-insect-token',
                    },
                ],
            },
        };

        const fakeFetch = (async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('Delver%20of%20Secrets')) {
                return {
                    ok: true,
                    json: async () => mockCards['delver of secrets'],
                } as Response;
            }
            return { ok: false, status: 404 } as Response;
        }) as typeof fetch;

        const client = new ScryfallClient({
            storage,
            fetchFn: fakeFetch,
            batchDelayMs: 0,
        });

        await client.loadByNames(['Delver of Secrets', 'TotallyFakeCardName']);

        expect(client.get('Delver of Secrets')?.id).toBe('uuid-delver');
        expect(client.get('Insectile Aberration')?.id).toBe('uuid-delver');
        expect(
            client.getCardImageUri({
                name: 'Delver of Secrets',
                scryfallId: 'uuid-delver',
                flipped: false,
            })
        ).toBe('https://img/delver-front.jpg');
        expect(
            client.getCardImageUri(
                {
                    name: 'Delver of Secrets',
                    scryfallId: 'uuid-delver',
                    flipped: true,
                },
                'large'
            )
        ).toBe('https://img/delver-back-lg.jpg');

        const parts = client.getRelatedParts({
            name: 'Delver of Secrets',
            scryfallId: 'uuid-delver',
        });
        expect(parts).toHaveLength(1);
        expect(parts[0].scryfallId).toBe('uuid-insect-token');

        // Verify failed lookup was NOT persisted into storage
        const savedRaw = JSON.parse(storage.getItem('scryfallCache')!);
        expect(savedRaw.byName['TotallyFakeCardName']).toBeUndefined();
    });
});

describe('ClientStore optimistic sync', () => {
    it('applies optimistic actions immediately and reconciles cleanly with server ackSeq', async () => {
        const httpServer = createServer();
        const io = new Server(httpServer);
        new RoomManager(io);

        const port = await new Promise<number>((resolve) => {
            httpServer.listen(0, () => {
                resolve((httpServer.address() as AddressInfo).port);
            });
        });

        const rawSocket: TypedClientSocket = createIoClient(
            `http://localhost:${port}`,
            { forceNew: true, transports: ['websocket'] }
        );
        await new Promise<void>((resolve) => rawSocket.on('connect', () => resolve()));

        const storage = new MemoryStorage();
        const scryfall = new ScryfallClient({
            storage,
            fetchFn: (async () => ({ ok: false, status: 404 }) as Response) as typeof fetch,
            batchDelayMs: 0,
        });
        const store = new ClientStore({
            socketClient: new SocketClient(rawSocket),
            scryfall,
            storage,
        });

        await store.joinGame({
            roomName: 'opt-room',
            displayName: 'Alice',
            commanderNames: ['Vizzerdrix'],
            libraryNames: ['Island', 'Island'],
        });

        // Dispatch life change -> optimistic state reflects 39 immediately (0ms)
        store.dispatch({ type: 'ADJUST_LIFE', delta: -1 });
        expect(store.getMyPlayer()?.life).toBe(39);

        // Wait for server roundtrip -> life stays 39 (not double-applied!) and log arrives
        await new Promise((r) => setTimeout(r, 40));
        expect(store.getMyPlayer()?.life).toBe(39);
        const logs = store.getGame()!.log;
        expect(logs[logs.length - 1].text).toContain('lost 1 life');

        rawSocket.disconnect();
        await new Promise<void>((resolve) => io.close(() => resolve()));
    });
});
