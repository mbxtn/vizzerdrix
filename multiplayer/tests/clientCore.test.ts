import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as createIoClient } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import {
    ClientStore,
    DeckLibrary,
    loadSavedSessions,
    MemoryStorage,
    parseDecklist,
    saveSessionInfo,
    ScryfallClient,
    SocketClient,
    type TypedClientSocket,
} from '@client-core/index';
import { EMPTY_ROOM_EXPIRY_MS, RoomManager } from '../server/roomManager';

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

describe('DeckLibrary & Lobby Overview / Multi-Room Rejoin', () => {
    it('supports full DeckLibrary CRUD, commander fallback naming, and storage persistence', () => {
        const storage = new MemoryStorage();
        const lib = new DeckLibrary(storage);

        // Save with empty name -> defaults to commander name
        const d1 = lib.saveDeck(
            {
                name: '   ',
                rawDecklist: 'Commander\n1 Orvar, the All-Form\nDeck\n30 Island',
                commanders: [{ name: 'Orvar, the All-Form', scryfallId: 'id-orvar' }],
                library: [{ name: 'Island', scryfallId: 'id-island' }],
                coverArtUri: 'https://cards.scryfall.io/art_crop/orvar.jpg',
            },
            1000
        );
        expect(d1.name).toBe('Orvar, the All-Form');
        expect(lib.getSelectedDeckId()).toBe(d1.id);

        // Edit existing deck
        const updated = lib.saveDeck(
            {
                id: d1.id,
                name: 'Orvar Clones',
                rawDecklist: d1.rawDecklist,
                commanders: d1.commanders,
                library: d1.library,
                coverArtUri: d1.coverArtUri,
            },
            2000
        );
        expect(updated.id).toBe(d1.id);
        expect(lib.listDecks()).toHaveLength(1);
        expect(lib.getDeck(d1.id)?.name).toBe('Orvar Clones');

        // Duplicate deck -> selects copy
        const copy = lib.duplicateDeck(d1.id, 3000)!;
        expect(copy).not.toBeNull();
        expect(copy.id).not.toBe(d1.id);
        expect(copy.name).toBe('Orvar Clones (Copy)');
        expect(lib.getSelectedDeckId()).toBe(copy.id);

        // Reload from storage in a brand-new DeckLibrary instance
        const reloaded = new DeckLibrary(storage);
        expect(reloaded.listDecks().map((d) => d.name)).toEqual([
            'Orvar Clones (Copy)',
            'Orvar Clones',
        ]);

        // Delete selected copy -> falls back to remaining deck
        reloaded.deleteDeck(copy.id);
        expect(reloaded.getSelectedDeckId()).toBe(d1.id);
    });

    it('migrates legacy single-session key and tracks multiple rejoinable rooms via getLobbyOverview', async () => {
        const storage = new MemoryStorage();
        // Seed legacy key to verify migration
        storage.setItem(
            'vizzerdrix-game-info',
            JSON.stringify({
                roomName: 'legacy-expired-room',
                displayName: 'Alice',
                playerId: 'p-old',
                sessionToken: 'tok-old',
                timestamp: Date.now(),
            })
        );
        expect(loadSavedSessions(storage)[0].roomName).toBe(
            'legacy-expired-room'
        );

        const httpServer = createServer();
        const io = new Server(httpServer);
        const roomManager = new RoomManager(io);

        const port = await new Promise<number>((resolve) => {
            httpServer.listen(0, () => {
                resolve((httpServer.address() as AddressInfo).port);
            });
        });

        const connectStore = async () => {
            const sock: TypedClientSocket = createIoClient(
                `http://localhost:${port}`,
                { forceNew: true, transports: ['websocket'] }
            );
            await new Promise<void>((resolve) =>
                sock.on('connect', () => resolve())
            );
            const scryfall = new ScryfallClient({
                storage,
                fetchFn: (async () =>
                    ({ ok: false, status: 404 }) as Response) as typeof fetch,
                batchDelayMs: 0,
            });
            const store = new ClientStore({
                socketClient: new SocketClient(sock),
                scryfall,
                storage,
            });
            return { sock, store };
        };

        // Join Room A with a saved deck, adjust life, then disconnect
        const cA = await connectStore();
        const savedDeck = cA.store.deckLibrary.saveDeck({
            name: 'Vizzerdrix Control',
            rawDecklist: '1 Vizzerdrix\n2 Island',
            commanders: [{ name: 'Vizzerdrix', scryfallId: 'uuid-viz' }],
            library: [
                { name: 'Island', scryfallId: 'uuid-isl-1' },
                { name: 'Island', scryfallId: 'uuid-isl-2' },
            ],
        });
        await cA.store.joinGameWithSavedDeck({
            roomName: 'pod-alpha',
            displayName: 'Alice',
            deck: savedDeck,
        });
        cA.store.dispatch({ type: 'ADJUST_LIFE', delta: -3 });
        await new Promise((r) => setTimeout(r, 30));
        cA.sock.disconnect();

        // Join Room B on a second connection sharing browser storage, then disconnect
        const cB = await connectStore();
        await cB.store.joinGameWithSavedDeck({
            roomName: 'pod-beta',
            displayName: 'Alice',
            deck: savedDeck,
        });
        await new Promise((r) => setTimeout(r, 20));
        cB.sock.disconnect();
        await new Promise((r) => setTimeout(r, 30));

        // Open Home Page on a fresh connection -> private rooms stay hidden from `overview.rooms`,
        // while the player's own active games still appear in `overview.rejoinable`!
        const cLobby = await connectStore();
        const overview = await cLobby.store.fetchLobbyOverview();

        expect(overview.rooms).toEqual([]);
        expect(overview.rejoinable.map((r) => r.roomName)).toEqual([
            'pod-beta',
            'pod-alpha',
        ]);

        const alphaSummary = overview.rejoinable.find(
            (r) => r.roomName === 'pod-alpha'
        )!;
        expect(alphaSummary.life).toBe(37);
        expect(alphaSummary.commanders[0].name).toBe('Vizzerdrix');

        // Stale legacy-expired-room was automatically pruned from localStorage
        expect(
            cLobby.store
                .getSavedSessions()
                .some((s) => s.roomName === 'legacy-expired-room')
        ).toBe(false);

        // 1-click rejoin pod-alpha directly by roomName + playerId, then toggle room public via Menu action
        const rejoined = await cLobby.store.rejoinGame({
            roomName: 'pod-alpha',
            playerId: alphaSummary.playerId,
        });
        expect(rejoined.game.players[rejoined.playerId].life).toBe(37);
        expect(rejoined.game.isPublic).toBe(false);

        cLobby.store.dispatch({ type: 'SET_ROOM_PUBLIC', isPublic: true });
        await new Promise((r) => setTimeout(r, 30));
        expect(cLobby.store.getGame()?.isPublic).toBe(true);

        // Expire pod-beta on server -> next fetchLobbyOverview lists pod-alpha publicly & prunes pod-beta
        const betaRoom = roomManager.rooms.get('pod-beta')!;
        roomManager.runPeriodicSweep(
            betaRoom.allDisconnectedSince! + EMPTY_ROOM_EXPIRY_MS + 10
        );
        saveSessionInfo(storage, {
            roomName: 'pod-beta',
            displayName: 'Alice',
            playerId: 'gone',
            sessionToken: 'gone',
        });
        const afterSweep = await cLobby.store.fetchLobbyOverview();
        expect(afterSweep.rooms.map((r) => r.roomName)).toEqual(['pod-alpha']);
        expect(
            cLobby.store
                .getSavedSessions()
                .some((s) => s.roomName === 'pod-beta')
        ).toBe(false);

        cLobby.sock.disconnect();
        await new Promise<void>((resolve) => io.close(() => resolve()));
    });
});
