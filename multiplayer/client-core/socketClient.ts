import { io, type Socket } from 'socket.io-client';
import type {
    ClientToServerEvents,
    DispatchActionAck,
    DispatchActionEnvelope,
    JoinGameRequest,
    JoinGameResponse,
    RejoinGameRequest,
    RejoinGameResponse,
    RevealHandCardsRequest,
    SelectionBroadcast,
    ServerToClientEvents,
    StatusOr,
} from '@shared/protocol';
import type {
    GameState,
    HandRevealPayload,
    LobbyOverview,
    RejoinCandidateCheck,
} from '@shared/types';

export type TypedClientSocket = Socket<
    ServerToClientEvents,
    ClientToServerEvents
>;

export class SocketClient {
    readonly socket: TypedClientSocket;

    constructor(existingSocket?: TypedClientSocket, url?: string) {
        this.socket = existingSocket ?? (url ? io(url) : io());
    }

    joinGame(req: JoinGameRequest): Promise<JoinGameResponse> {
        return new Promise((resolve, reject) => {
            this.socket.emit('joinGame', req, (res: StatusOr<JoinGameResponse>) => {
                if (res.status === 'success') {
                    resolve(res.value);
                } else {
                    reject(new Error(res.message));
                }
            });
        });
    }

    rejoinGame(req: RejoinGameRequest): Promise<RejoinGameResponse> {
        return new Promise((resolve, reject) => {
            this.socket.emit(
                'rejoinGame',
                req,
                (res: StatusOr<RejoinGameResponse>) => {
                    if (res.status === 'success') {
                        resolve(res.value);
                    } else {
                        reject(new Error(res.message));
                    }
                }
            );
        });
    }

    canRejoin(req: RejoinGameRequest): Promise<boolean> {
        return new Promise((resolve) => {
            this.socket.emit('canRejoin', req, resolve);
        });
    }

    getLobbyOverview(
        candidates: RejoinCandidateCheck[]
    ): Promise<LobbyOverview> {
        return new Promise((resolve, reject) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    reject(new Error('Lobby overview request timed out'));
                }
            }, 4000);

            this.socket.emit('getLobbyOverview', candidates, (overview) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(overview);
                }
            });
        });
    }

    dispatchAction(
        envelope: DispatchActionEnvelope
    ): Promise<DispatchActionAck | void> {
        return new Promise((resolve, reject) => {
            this.socket.emit('dispatchAction', envelope, (res) => {
                if (res.status === 'success') {
                    resolve(res.value);
                } else {
                    reject(new Error(res.message));
                }
            });
        });
    }

    revealHandCards(req: RevealHandCardsRequest): Promise<HandRevealPayload> {
        return new Promise((resolve, reject) => {
            this.socket.emit('revealHandCards', req, (res) => {
                if (res.status === 'success') {
                    resolve(res.value);
                } else {
                    reject(new Error(res.message));
                }
            });
        });
    }

    leaveGame(): Promise<void> {
        return new Promise((resolve) => {
            this.socket.emit('leaveGame', () => resolve());
        });
    }

    onStateUpdate(fn: (game: GameState) => void): () => void {
        this.socket.on('stateUpdate', fn);
        return () => this.socket.off('stateUpdate', fn);
    }

    onSelectionUpdate(fn: (payload: SelectionBroadcast) => void): () => void {
        this.socket.on('selectionUpdate', fn);
        return () => this.socket.off('selectionUpdate', fn);
    }

    onHandCardsRevealed(fn: (payload: HandRevealPayload) => void): () => void {
        this.socket.on('handCardsRevealed', fn);
        return () => this.socket.off('handCardsRevealed', fn);
    }

    onLobbyChanged(fn: () => void): () => void {
        this.socket.on('lobbyChanged', fn);
        return () => this.socket.off('lobbyChanged', fn);
    }

    onConnect(fn: () => void): () => void {
        this.socket.on('connect', fn);
        return () => this.socket.off('connect', fn);
    }

    onDisconnect(fn: (reason: string) => void): () => void {
        this.socket.on('disconnect', fn);
        return () => this.socket.off('disconnect', fn);
    }
}
