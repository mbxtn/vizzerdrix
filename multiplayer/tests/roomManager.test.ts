import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
    ClientToServerEvents,
    InterServerEvents,
    JoinGameResponse,
    RejoinGameResponse,
    SelectionBroadcast,
    ServerToClientEvents,
    SocketData,
    StatusOr,
} from '@shared/protocol';
import type { GameState } from '@shared/types';
import {
    DISCONNECT_EXPIRY_MS,
    EMPTY_ROOM_EXPIRY_MS,
    RoomManager,
} from '../server/roomManager';

type TypedClient = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

describe('RoomManager Socket.IO integration', () => {
    let httpServer: HttpServer;
    let io: Server<
        ClientToServerEvents,
        ServerToClientEvents,
        InterServerEvents,
        SocketData
    >;
    let roomManager: RoomManager;
    let port: number;
    const clients: TypedClient[] = [];

    function connectClient(): Promise<TypedClient> {
        return new Promise((resolve) => {
            const client: TypedClient = createClient(`http://localhost:${port}`, {
                forceNew: true,
                transports: ['websocket'],
            });
            clients.push(client);
            client.on('connect', () => resolve(client));
        });
    }

    function emitJoin(
        client: TypedClient,
        roomName: string,
        displayName: string
    ): Promise<StatusOr<JoinGameResponse>> {
        return new Promise((resolve) => {
            client.emit(
                'joinGame',
                {
                    roomName,
                    displayName,
                    commanders: [{ name: 'Vizzerdrix', scryfallId: 'uuid-viz' }],
                    library: [
                        { name: 'Island', scryfallId: 'uuid-isl-1' },
                        { name: 'Island', scryfallId: 'uuid-isl-2' },
                    ],
                },
                resolve
            );
        });
    }

    beforeEach(async () => {
        httpServer = createServer();
        io = new Server(httpServer);
        roomManager = new RoomManager(io);
        await new Promise<void>((resolve) => {
            httpServer.listen(0, () => {
                port = (httpServer.address() as AddressInfo).port;
                resolve();
            });
        });
    });

    afterEach(async () => {
        for (const c of clients.splice(0)) {
            if (c.connected) c.disconnect();
        }
        await new Promise<void>((resolve) => io.close(() => resolve()));
    });

    it('joins multiple players, syncs actions with ackSeq, and broadcasts lightweight selections', async () => {
        const c1 = await connectClient();
        const c2 = await connectClient();

        const res1 = await emitJoin(c1, 'edh-pod', 'Alice');
        expect(res1.status).toBe('success');
        if (res1.status !== 'success') throw new Error('join failed');

        const res2 = await emitJoin(c2, 'edh-pod', 'Bob');
        expect(res2.status).toBe('success');
        if (res2.status !== 'success') throw new Error('join failed');

        const aliceId = res1.value.playerId;
        const bobId = res2.value.playerId;
        expect(Object.keys(res2.value.game.players)).toEqual([aliceId, bobId]);

        // Listen for stateUpdate on Bob when Alice draws a card
        const topCardId =
            res1.value.game.players[aliceId].zones.library[1];
        const bobUpdatePromise = new Promise<GameState>((resolve) => {
            c2.once('stateUpdate', resolve);
        });

        await new Promise<void>((resolve) => {
            c1.emit(
                'dispatchAction',
                {
                    seq: 7,
                    action: {
                        type: 'MOVE_CARDS',
                        cardIds: [topCardId],
                        toZone: 'hand',
                    },
                },
                (ack) => {
                    expect(ack.status).toBe('success');
                    if (ack.status === 'success') {
                        expect(ack.value.ackSeq).toBe(7);
                    }
                    resolve();
                }
            );
        });

        const bobGame = await bobUpdatePromise;
        expect(bobGame.players[aliceId].zones.hand).toEqual([topCardId]);
        expect(bobGame.ackSeq[aliceId]).toBe(7);

        // Selection uses lightweight selectionUpdate event
        const selectionPromise = new Promise<SelectionBroadcast>((resolve) => {
            c2.once('selectionUpdate', resolve);
        });
        c1.emit('dispatchAction', {
            seq: 8,
            action: { type: 'SET_SELECTION', cardIds: [topCardId] },
        });
        const sel = await selectionPromise;
        expect(sel.playerId).toBe(aliceId);
        expect(sel.selectedCardIds).toEqual([topCardId]);
    });

    it('preserves playerId and turnOrder across disconnect + rejoin by token or display name', async () => {
        const c1 = await connectClient();
        const c2 = await connectClient();

        const r1 = await emitJoin(c1, 'rejoin-pod', 'Alice');
        const r2 = await emitJoin(c2, 'rejoin-pod', 'Bob');
        if (r1.status !== 'success' || r2.status !== 'success') {
            throw new Error('join failed');
        }

        // Start turn order
        await new Promise<void>((resolve) => {
            c1.emit(
                'dispatchAction',
                { seq: 1, action: { type: 'PICK_TURN_ORDER' } },
                () => resolve()
            );
        });

        const room = roomManager.rooms.get('rejoin-pod')!;
        const activeFirstId = room.game.turnOrder[0];
        const activeClient =
            activeFirstId === r1.value.playerId ? c1 : c2;
        const activeToken =
            activeFirstId === r1.value.playerId
                ? r1.value.sessionToken
                : r2.value.sessionToken;

        // Disconnect whoever is active on turn 0 -> turn should auto-advance to index 1
        const otherClient = activeClient === c1 ? c2 : c1;
        const afterDisconnectState = new Promise<GameState>((resolve) => {
            const onState = (s: GameState) => {
                if (!s.players[activeFirstId]?.isConnected) {
                    otherClient.off('stateUpdate', onState);
                    resolve(s);
                }
            };
            otherClient.on('stateUpdate', onState);
        });
        activeClient.disconnect();

        const updatedState = await afterDisconnectState;
        expect(updatedState.players[activeFirstId].isConnected).toBe(false);
        expect(updatedState.currentTurnIndex).toBe(1);

        // Reconnect with a brand-new socket using sessionToken -> stable playerId preserved!
        const cRejoined = await connectClient();
        const rejoinRes = await new Promise<StatusOr<RejoinGameResponse>>(
            (resolve) => {
                cRejoined.emit(
                    'rejoinGame',
                    {
                        roomName: 'rejoin-pod',
                        playerId: activeFirstId,
                        sessionToken: activeToken,
                    },
                    resolve
                );
            }
        );

        expect(rejoinRes.status).toBe('success');
        if (rejoinRes.status !== 'success') throw new Error('rejoin failed');
        expect(rejoinRes.value.playerId).toBe(activeFirstId);
        expect(rejoinRes.value.game.players[activeFirstId].isConnected).toBe(true);
        expect(rejoinRes.value.game.turnOrder).toContain(activeFirstId);

        // Also verify display-name fallback rejoin when solo player refreshes tab
        otherClient.disconnect();
        cRejoined.disconnect();
        await new Promise((r) => setTimeout(r, 30));

        const cNameFallback = await connectClient();
        const fallbackRes = await new Promise<StatusOr<RejoinGameResponse>>(
            (resolve) => {
                cNameFallback.emit(
                    'rejoinGame',
                    {
                        roomName: 'rejoin-pod',
                        displayName: 'Alice',
                    },
                    resolve
                );
            }
        );
        expect(fallbackRes.status).toBe('success');
        if (fallbackRes.status === 'success') {
            expect(fallbackRes.value.playerId).toBe(r1.value.playerId);
        }
    });

    it('cleans up expired disconnected players and abandoned rooms during periodic sweep', async () => {
        const c1 = await connectClient();
        const c2 = await connectClient();
        const r1 = await emitJoin(c1, 'sweep-pod', 'Alice');
        const r2 = await emitJoin(c2, 'sweep-pod', 'Bob');
        if (r1.status !== 'success' || r2.status !== 'success') {
            throw new Error('join failed');
        }

        c2.disconnect();
        await new Promise((r) => setTimeout(r, 30));

        const room = roomManager.rooms.get('sweep-pod')!;
        const disconnectedAt =
            room.game.players[r2.value.playerId].disconnectedAt!;
        expect(disconnectedAt).toBeTypeOf('number');

        // Advance past 1 hour -> Bob is removed while Alice remains
        roomManager.runPeriodicSweep(disconnectedAt + DISCONNECT_EXPIRY_MS + 10);
        expect(room.game.players[r2.value.playerId]).toBeUndefined();
        expect(room.game.players[r1.value.playerId]).toBeDefined();

        // Now Alice disconnects too -> room expires after EMPTY_ROOM_EXPIRY_MS
        c1.disconnect();
        await new Promise((r) => setTimeout(r, 30));
        const allGoneAt = room.allDisconnectedSince!;
        roomManager.runPeriodicSweep(allGoneAt + EMPTY_ROOM_EXPIRY_MS + 10);
        expect(roomManager.rooms.has('sweep-pod')).toBe(false);
    });
});
