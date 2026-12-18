import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import {
    appendAndCoalesceLog,
    createLogEntry,
} from '@shared/gameLog';
import type {
    ClientToServerEvents,
    DispatchActionAck,
    DispatchActionEnvelope,
    InterServerEvents,
    JoinGameRequest,
    JoinGameResponse,
    RejoinGameRequest,
    RejoinGameResponse,
    ServerToClientEvents,
    SocketData,
    StatusOr,
} from '@shared/protocol';
import {
    addPlayerToGame,
    advanceTurnSkippingDisconnected,
    applyGameAction,
    createEmptyGame,
} from '@shared/reducer';
import type { GameState, PlayerId } from '@shared/types';

export const DISCONNECT_EXPIRY_MS = 60 * 60 * 1000; // 1 hour
export const EMPTY_ROOM_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes for solo refresh/rejoin

export interface PlayerSession {
    sessionToken: string;
    socketId: string | null;
}

export interface RoomRecord {
    game: GameState;
    sessions: Map<PlayerId, PlayerSession>;
    allDisconnectedSince: number | null;
}

type TypedServer = Server<
    ClientToServerEvents,
    ServerToClientEvents,
    InterServerEvents,
    SocketData
>;

type TypedSocket = Socket<
    ClientToServerEvents,
    ServerToClientEvents,
    InterServerEvents,
    SocketData
>;

export class RoomManager {
    readonly io: TypedServer;
    readonly rooms: Map<string, RoomRecord> = new Map();

    constructor(io: TypedServer) {
        this.io = io;
        this.io.on('connection', (socket) => this.bindSocket(socket));
    }

    private bindSocket(socket: TypedSocket): void {
        socket.on('joinGame', (req, onResult) => {
            const res = this.handleJoinGame(socket, req);
            onResult(res);
        });

        socket.on('rejoinGame', (req, onResult) => {
            const res = this.handleRejoinGame(socket, req);
            onResult(res);
        });

        socket.on('canRejoin', (req, onResult) => {
            onResult(this.canRejoin(req));
        });

        socket.on('dispatchAction', (envelope, onResult) => {
            const res = this.handleDispatchAction(socket, envelope);
            onResult?.(res);
        });

        socket.on('leaveGame', (onResult) => {
            this.handleLeaveGame(socket);
            onResult?.();
        });

        socket.on('disconnect', () => {
            this.handleDisconnect(socket);
        });
    }

    handleJoinGame(
        socket: TypedSocket,
        req: JoinGameRequest,
        now = Date.now()
    ): StatusOr<JoinGameResponse> {
        const roomName = req.roomName?.trim();
        const displayName = req.displayName?.trim();
        const commanders = Array.isArray(req.commanders) ? req.commanders : [];
        const library = Array.isArray(req.library) ? req.library : [];

        if (!roomName || !displayName) {
            return {
                status: 'error',
                message: 'Room name and display name are required.',
            };
        }
        if (commanders.length === 0 && library.length === 0) {
            return {
                status: 'error',
                message: 'Decklist must contain at least one card.',
            };
        }

        // If this socket was already in another room, cleanly detach first
        if (socket.data.roomName && socket.data.playerId) {
            this.handleDisconnect(socket, now);
            socket.leave(socket.data.roomName);
        }

        let room = this.rooms.get(roomName);
        if (!room) {
            room = {
                game: createEmptyGame(roomName),
                sessions: new Map(),
                allDisconnectedSince: null,
            };
            this.rooms.set(roomName, room);
        }

        const playerId = `p-${randomUUID().slice(0, 8)}`;
        const sessionToken = randomUUID();

        room.game = addPlayerToGame(room.game, {
            id: playerId,
            name: displayName,
            commanders,
            library,
            now,
        });
        room.sessions.set(playerId, {
            sessionToken,
            socketId: socket.id,
        });
        room.allDisconnectedSince = null;

        socket.data.roomName = roomName;
        socket.data.playerId = playerId;
        socket.join(roomName);

        this.emitState(roomName);

        return {
            status: 'success',
            value: {
                game: room.game,
                playerId,
                sessionToken,
            },
        };
    }

    canRejoin(req: RejoinGameRequest): boolean {
        const roomName = req.roomName?.trim();
        if (!roomName) return false;
        const room = this.rooms.get(roomName);
        if (!room) return false;
        return this.findRejoinCandidate(room, req) !== null;
    }

    private findRejoinCandidate(
        room: RoomRecord,
        req: RejoinGameRequest
    ): PlayerId | null {
        // 1. Exact sessionToken match (highest priority; safe even during transient socket overlap)
        if (req.playerId && req.sessionToken) {
            const session = room.sessions.get(req.playerId);
            if (
                session &&
                session.sessionToken === req.sessionToken &&
                room.game.players[req.playerId]
            ) {
                return req.playerId;
            }
        }

        // 2. Fallback: match by displayName (prefers disconnected player, or existing player with same name)
        const targetName = req.displayName?.trim();
        if (targetName) {
            const players = Object.values(room.game.players);
            const disconnectedMatch = players.find(
                (p) => !p.isConnected && p.name === targetName
            );
            if (disconnectedMatch) {
                return disconnectedMatch.id;
            }
            const connectedMatch = players.find((p) => p.name === targetName);
            if (connectedMatch) {
                return connectedMatch.id;
            }
        }

        return null;
    }

    handleRejoinGame(
        socket: TypedSocket,
        req: RejoinGameRequest,
        now = Date.now()
    ): StatusOr<RejoinGameResponse> {
        const roomName = req.roomName?.trim();
        if (!roomName) {
            return { status: 'error', message: 'Room name is required.' };
        }

        const room = this.rooms.get(roomName);
        if (!room) {
            return { status: 'error', message: 'Room not found.' };
        }

        const targetPlayerId = this.findRejoinCandidate(room, req);
        if (!targetPlayerId) {
            return {
                status: 'error',
                message: 'No matching player found in this room.',
            };
        }

        const player = room.game.players[targetPlayerId];
        const prevSession = room.sessions.get(targetPlayerId);

        // If an older stale socket is still bound, detach its socketData so its eventual disconnect won't clobber us
        if (prevSession?.socketId && prevSession.socketId !== socket.id) {
            const oldSocket = this.io.sockets.sockets.get(prevSession.socketId);
            if (oldSocket) {
                oldSocket.data.roomName = undefined;
                oldSocket.data.playerId = undefined;
                oldSocket.leave(roomName);
            }
        }

        const sessionToken = prevSession?.sessionToken ?? randomUUID();
        room.sessions.set(targetPlayerId, {
            sessionToken,
            socketId: socket.id,
        });

        const state = structuredClone(room.game);
        state.players[targetPlayerId].isConnected = true;
        state.players[targetPlayerId].disconnectedAt = null;
        state.stateVersion++;
        state.log = appendAndCoalesceLog(
            state.log,
            createLogEntry({
                now,
                kind: 'system',
                meta: { type: 'player_event', subtype: 'rejoined' },
                player,
            })
        );
        room.game = state;
        room.allDisconnectedSince = null;

        socket.data.roomName = roomName;
        socket.data.playerId = targetPlayerId;
        socket.join(roomName);

        this.emitState(roomName);

        return {
            status: 'success',
            value: {
                game: room.game,
                playerId: targetPlayerId,
                sessionToken,
            },
        };
    }

    handleDispatchAction(
        socket: TypedSocket,
        envelope: DispatchActionEnvelope,
        now = Date.now()
    ): StatusOr<DispatchActionAck> {
        const { roomName, playerId } = socket.data;
        if (!roomName || !playerId) {
            return { status: 'error', message: 'Not joined to a room.' };
        }

        const room = this.rooms.get(roomName);
        if (!room || !room.game.players[playerId]) {
            return { status: 'error', message: 'Room or player no longer exists.' };
        }

        room.game = applyGameAction(room.game, playerId, envelope.action, {
            seq: envelope.seq,
            now,
            recordLog: true,
        });

        const ackSeq = room.game.ackSeq[playerId] ?? envelope.seq;

        if (envelope.action.type === 'SET_SELECTION') {
            this.io.to(roomName).emit('selectionUpdate', {
                playerId,
                selectedCardIds: room.game.players[playerId].selectedCardIds,
                stateVersion: room.game.stateVersion,
            });
        } else {
            this.emitState(roomName);
        }

        return {
            status: 'success',
            value: {
                stateVersion: room.game.stateVersion,
                ackSeq,
            },
        };
    }

    handleLeaveGame(socket: TypedSocket, now = Date.now()): void {
        const { roomName, playerId } = socket.data;
        if (!roomName || !playerId) return;

        socket.leave(roomName);
        socket.data.roomName = undefined;
        socket.data.playerId = undefined;

        const room = this.rooms.get(roomName);
        if (!room || !room.game.players[playerId]) return;

        this.removePlayerPermanently(roomName, room, playerId, 'left', now);
    }

    handleDisconnect(socket: TypedSocket, now = Date.now()): void {
        const { roomName, playerId } = socket.data;
        if (!roomName || !playerId) return;

        const room = this.rooms.get(roomName);
        if (!room) return;

        const session = room.sessions.get(playerId);
        // Ignore late disconnect from a superseded socket after rejoin
        if (session && session.socketId && session.socketId !== socket.id) {
            return;
        }
        if (session) {
            session.socketId = null;
        }

        const player = room.game.players[playerId];
        if (!player || !player.isConnected) return;

        let state = structuredClone(room.game);
        state.players[playerId].isConnected = false;
        state.players[playerId].disconnectedAt = now;
        state.players[playerId].selectedCardIds = [];
        state.stateVersion++;
        state.log = appendAndCoalesceLog(
            state.log,
            createLogEntry({
                now,
                kind: 'system',
                meta: { type: 'player_event', subtype: 'disconnected' },
                player,
            })
        );

        // If it was currently this disconnected player's turn, advance immediately
        if (
            state.turnOrderSet &&
            state.turnOrder[state.currentTurnIndex] === playerId
        ) {
            const advanced = advanceTurnSkippingDisconnected(state, {
                now,
                recordLog: true,
                skippedPlayerName: player.name,
            });
            state = advanced.state;
        }

        room.game = state;

        const anyConnected = Object.values(room.game.players).some(
            (p) => p.isConnected
        );
        if (!anyConnected) {
            room.allDisconnectedSince = now;
        } else {
            this.emitState(roomName);
        }
    }

    /**
     * Periodic sweep:
     * 1. Auto-skips any disconnected player whose turn it currently is
     * 2. Removes players disconnected longer than DISCONNECT_EXPIRY_MS
     * 3. Deletes rooms where everyone has been disconnected longer than EMPTY_ROOM_EXPIRY_MS
     */
    runPeriodicSweep(now = Date.now()): void {
        for (const [roomName, room] of this.rooms.entries()) {
            // Check empty/all-disconnected room expiry
            const players = Object.values(room.game.players);
            if (players.length === 0) {
                this.rooms.delete(roomName);
                continue;
            }

            const anyConnected = players.some((p) => p.isConnected);
            if (
                !anyConnected &&
                room.allDisconnectedSince !== null &&
                now - room.allDisconnectedSince > EMPTY_ROOM_EXPIRY_MS
            ) {
                this.rooms.delete(roomName);
                continue;
            }

            // Expire individual players disconnected > 1 hour
            const expiredIds = players
                .filter(
                    (p) =>
                        !p.isConnected &&
                        p.disconnectedAt !== null &&
                        now - p.disconnectedAt > DISCONNECT_EXPIRY_MS
                )
                .map((p) => p.id);

            for (const expiredId of expiredIds) {
                this.removePlayerPermanently(
                    roomName,
                    room,
                    expiredId,
                    'left',
                    now
                );
            }

            if (!this.rooms.has(roomName)) continue;

            // Ensure active turn isn't sitting on a disconnected player
            if (room.game.turnOrderSet && room.game.turnOrder.length > 0) {
                const activeId =
                    room.game.turnOrder[room.game.currentTurnIndex];
                const activePlayer = room.game.players[activeId];
                if (!activePlayer || !activePlayer.isConnected) {
                    const advanced = advanceTurnSkippingDisconnected(
                        room.game,
                        {
                            now,
                            recordLog: true,
                            skippedPlayerName: activePlayer?.name,
                        }
                    );
                    if (advanced.changed) {
                        room.game = advanced.state;
                        this.emitState(roomName);
                    }
                }
            }
        }
    }

    private removePlayerPermanently(
        roomName: string,
        room: RoomRecord,
        playerId: PlayerId,
        subtype: 'left',
        now: number
    ): void {
        const departing = room.game.players[playerId];
        if (!departing) return;

        const state = structuredClone(room.game);
        delete state.players[playerId];
        delete state.ackSeq[playerId];
        room.sessions.delete(playerId);

        const turnIdx = state.turnOrder.indexOf(playerId);
        if (turnIdx !== -1) {
            const wasActiveTurn = state.currentTurnIndex === turnIdx;
            state.turnOrder.splice(turnIdx, 1);
            if (state.turnOrder.length === 0) {
                state.turnOrderSet = false;
                state.currentTurnIndex = 0;
                state.round = 1;
            } else if (state.currentTurnIndex > turnIdx) {
                state.currentTurnIndex--;
            } else if (
                wasActiveTurn &&
                state.currentTurnIndex >= state.turnOrder.length
            ) {
                state.currentTurnIndex = 0;
            }
        }

        if (Object.keys(state.players).length === 0) {
            this.rooms.delete(roomName);
            return;
        }

        state.stateVersion++;
        state.log = appendAndCoalesceLog(
            state.log,
            createLogEntry({
                now,
                kind: 'system',
                meta: { type: 'player_event', subtype },
                player: departing,
            })
        );
        room.game = state;

        const anyConnected = Object.values(room.game.players).some(
            (p) => p.isConnected
        );
        if (!anyConnected) {
            room.allDisconnectedSince = room.allDisconnectedSince ?? now;
        } else {
            this.emitState(roomName);
        }
    }

    emitState(roomName: string): void {
        const room = this.rooms.get(roomName);
        if (room) {
            this.io.to(roomName).emit('stateUpdate', room.game);
        }
    }
}
