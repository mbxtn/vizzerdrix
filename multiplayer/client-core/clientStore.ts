import type {
    GameAction,
    JoinGameResponse,
    RejoinGameResponse,
    SelectionBroadcast,
} from '@shared/protocol';
import { applyGameAction, shuffleInPlace } from '@shared/reducer';
import type {
    CardId,
    CardState,
    DeckCardSpec,
    GameState,
    HandRevealPayload,
    LobbyOverview,
    PlayerId,
    PlayerState,
    Zone,
} from '@shared/types';
import { DeckLibrary, type SavedDeck } from './deckLibrary';
import { ScryfallClient } from './scryfallClient';
import { SocketClient } from './socketClient';
import {
    createDefaultStorage,
    loadPreferredDisplayName,
    loadSavedSession,
    loadSavedSessions,
    removeSavedSession,
    type SavedSessionInfo,
    savePreferredDisplayName,
    saveSessionInfo,
    type StorageAdapter,
} from './storage';

export interface PendingAction {
    seq: number;
    action: GameAction;
}

export interface StoreChangeMeta {
    reason:
        | 'joined'
        | 'rejoined'
        | 'optimistic_action'
        | 'server_state'
        | 'selection_update'
        | 'view_changed'
        | 'cards_loaded'
        | 'disconnected'
        | 'left';
    activeTurnChanged?: boolean;
    activeTurnPlayerId?: PlayerId | null;
    becameMyTurn?: boolean;
}

export type StoreListener = (
    game: GameState | null,
    meta: StoreChangeMeta
) => void;

export class ClientStore {
    readonly socketClient: SocketClient;
    readonly scryfall: ScryfallClient;
    readonly storage: StorageAdapter;
    readonly deckLibrary: DeckLibrary;

    private authoritativeGame: GameState | null = null;
    private optimisticGame: GameState | null = null;
    private pendingActions: PendingAction[] = [];
    private nextSeq = 1;

    private myPlayerId: PlayerId | null = null;
    private sessionToken: string | null = null;
    private viewedPlayerId: PlayerId | null = null;
    private hoveredCardId: CardId | null = null;
    private connected = false;

    private listeners = new Set<StoreListener>();
    private lobbyListeners = new Set<() => void>();
    private handRevealListeners = new Set<
        (payload: HandRevealPayload, isSentByMe: boolean) => void
    >();
    private loadingIdsInFlight = new Set<string>();
    private loadingNamesInFlight = new Set<string>();
    private backgroundRetryTimer: ReturnType<typeof setTimeout> | null = null;
    private backgroundRetryAttempt = 0;
    private opponentLibraryShuffleCache = new Map<string, CardId[]>();

    constructor(options?: {
        socketClient?: SocketClient;
        scryfall?: ScryfallClient;
        storage?: StorageAdapter;
        deckLibrary?: DeckLibrary;
    }) {
        this.storage = options?.storage ?? createDefaultStorage();
        this.scryfall =
            options?.scryfall ??
            new ScryfallClient({ storage: this.storage });
        this.deckLibrary =
            options?.deckLibrary ?? new DeckLibrary(this.storage);
        this.socketClient = options?.socketClient ?? new SocketClient();

        this.bindSocketEvents();
    }

    private bindSocketEvents(): void {
        this.socketClient.onConnect(() => {
            this.connected = true;
            this.notifyLobbyChanged();
        });

        this.socketClient.onDisconnect(() => {
            this.connected = false;
            this.notify({ reason: 'disconnected' });
        });

        this.socketClient.onStateUpdate((incomingGame) => {
            this.acceptServerGame(incomingGame, 'server_state');
        });

        this.socketClient.onSelectionUpdate((payload: SelectionBroadcast) => {
            this.acceptSelectionBroadcast(payload);
        });

        this.socketClient.onHandCardsRevealed((payload: HandRevealPayload) => {
            const uncachedIds = payload.cards
                .map((c) => c.scryfallId)
                .filter(
                    (id) =>
                        Boolean(id) &&
                        !this.scryfall.getById(id) &&
                        !this.scryfall.isPermanentlyNotFound(id)
                );
            if (uncachedIds.length > 0) {
                void this.scryfall.loadByIds(uncachedIds).then(() => {
                    this.notify({ reason: 'cards_loaded' });
                });
            }
            for (const fn of this.handRevealListeners) {
                fn(payload, false);
            }
        });

        this.socketClient.onLobbyChanged(() => {
            this.notifyLobbyChanged();
        });
    }

    onLobbyChange(fn: () => void): () => void {
        this.lobbyListeners.add(fn);
        return () => this.lobbyListeners.delete(fn);
    }

    onHandReveal(
        fn: (payload: HandRevealPayload, isSentByMe: boolean) => void
    ): () => void {
        this.handRevealListeners.add(fn);
        return () => this.handRevealListeners.delete(fn);
    }

    async revealHandCards(
        cardIds: CardId[],
        to: PlayerId | 'all'
    ): Promise<HandRevealPayload> {
        const payload = await this.socketClient.revealHandCards({
            cardIds,
            to,
        });
        for (const fn of this.handRevealListeners) {
            fn(payload, true);
        }
        return payload;
    }

    private notifyLobbyChanged(): void {
        for (const fn of this.lobbyListeners) {
            fn();
        }
    }

    subscribe(listener: StoreListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notify(meta: StoreChangeMeta): void {
        for (const listener of this.listeners) {
            listener(this.optimisticGame, meta);
        }
    }

    getGame(): GameState | null {
        return this.optimisticGame;
    }

    getMyPlayerId(): PlayerId | null {
        return this.myPlayerId;
    }

    getMyPlayer(): PlayerState | null {
        if (!this.optimisticGame || !this.myPlayerId) return null;
        return this.optimisticGame.players[this.myPlayerId] ?? null;
    }

    getViewedPlayerId(): PlayerId | null {
        if (!this.optimisticGame) return this.myPlayerId;
        if (
            this.viewedPlayerId &&
            this.optimisticGame.players[this.viewedPlayerId]
        ) {
            return this.viewedPlayerId;
        }
        return this.myPlayerId;
    }

    setViewedPlayerId(playerId: PlayerId): void {
        if (!this.optimisticGame?.players[playerId]) return;
        if (this.viewedPlayerId === playerId) return;
        this.viewedPlayerId = playerId;
        this.hoveredCardId = null;
        this.notify({ reason: 'view_changed' });
    }

    isViewingOwnZones(): boolean {
        return Boolean(
            this.myPlayerId && this.getViewedPlayerId() === this.myPlayerId
        );
    }

    getHoveredCardId(): CardId | null {
        return this.hoveredCardId;
    }

    setHoveredCardId(cardId: CardId | null): void {
        this.hoveredCardId = cardId;
    }

    isConnected(): boolean {
        return this.connected || this.socketClient.socket.connected;
    }

    getSavedSession(): SavedSessionInfo | null {
        return loadSavedSession(this.storage);
    }

    getSavedSessions(): SavedSessionInfo[] {
        return loadSavedSessions(this.storage);
    }

    dismissSavedSession(roomName: string, playerId?: PlayerId): void {
        removeSavedSession(this.storage, roomName, playerId);
        this.notifyLobbyChanged();
    }

    getPreferredDisplayName(): string {
        return loadPreferredDisplayName(this.storage);
    }

    setPreferredDisplayName(name: string): void {
        savePreferredDisplayName(this.storage, name);
    }

    async fetchLobbyOverview(): Promise<LobbyOverview> {
        const saved = this.getSavedSessions();
        const preferredName = this.getPreferredDisplayName();
        const candidates = saved.map((s) => ({
            roomName: s.roomName,
            playerId: s.playerId,
            sessionToken: s.sessionToken,
            displayName: s.displayName || preferredName || undefined,
        }));

        const overview = await this.socketClient.getLobbyOverview(candidates);

        // Automatically prune any saved sessions whose room or player seat expired on the server.
        // Note: `overview.rooms` only includes public rooms, whereas `overview.rejoinable` verifies
        // both public and private active seats matching our saved candidates.
        const validRejoinRooms = new Set(
            overview.rejoinable.map((r) => r.roomName)
        );
        const validRejoinKeys = new Set(
            overview.rejoinable.map((r) => `${r.roomName}:${r.playerId}`)
        );
        for (const s of saved) {
            if (!validRejoinRooms.has(s.roomName)) {
                removeSavedSession(this.storage, s.roomName, s.playerId);
            } else if (
                s.playerId &&
                !validRejoinKeys.has(`${s.roomName}:${s.playerId}`)
            ) {
                removeSavedSession(this.storage, s.roomName, s.playerId);
            }
        }

        return overview;
    }

    /**
     * Resolves card names against ScryfallClient into DeckCardSpec[] carrying Scryfall UUIDs.
     */
    buildDeckSpecs(cardNames: string[]): DeckCardSpec[] {
        return cardNames.map((rawName) => {
            const data = this.scryfall.get(rawName);
            return {
                name: data?.name ?? rawName.replace(/\s*\([^)]+\)\s*$/, '').trim(),
                scryfallId: data?.id ?? '',
            };
        });
    }

    async joinGameWithSpecs(params: {
        roomName: string;
        displayName: string;
        commanders: DeckCardSpec[];
        library: DeckCardSpec[];
    }): Promise<JoinGameResponse> {
        const res = await this.socketClient.joinGame({
            roomName: params.roomName,
            displayName: params.displayName,
            commanders: params.commanders,
            library: params.library,
        });

        this.myPlayerId = res.playerId;
        this.sessionToken = res.sessionToken;
        this.viewedPlayerId = res.playerId;
        this.pendingActions = [];
        this.nextSeq = 1;

        saveSessionInfo(this.storage, {
            roomName: params.roomName,
            displayName: params.displayName,
            playerId: res.playerId,
            sessionToken: res.sessionToken,
        });

        this.acceptServerGame(res.game, 'joined');
        return res;
    }

    async joinGameWithSavedDeck(params: {
        roomName: string;
        displayName: string;
        deck: SavedDeck;
    }): Promise<JoinGameResponse> {
        return this.joinGameWithSpecs({
            roomName: params.roomName,
            displayName: params.displayName,
            commanders: params.deck.commanders,
            library: params.deck.library,
        });
    }

    async joinGame(params: {
        roomName: string;
        displayName: string;
        commanderNames: string[];
        libraryNames: string[];
    }): Promise<JoinGameResponse> {
        const commanders = this.buildDeckSpecs(params.commanderNames);
        const library = this.buildDeckSpecs(params.libraryNames);
        return this.joinGameWithSpecs({
            roomName: params.roomName,
            displayName: params.displayName,
            commanders,
            library,
        });
    }

    async rejoinGame(params: {
        roomName: string;
        displayName?: string;
        playerId?: PlayerId;
    }): Promise<RejoinGameResponse> {
        const savedList = this.getSavedSessions();
        const matchedSaved = savedList.find(
            (s) =>
                s.roomName === params.roomName &&
                ((params.playerId && s.playerId === params.playerId) ||
                    (!params.playerId &&
                        (!params.displayName ||
                            s.displayName === params.displayName)))
        );

        const res = await this.socketClient.rejoinGame({
            roomName: params.roomName,
            displayName: params.displayName || matchedSaved?.displayName,
            playerId: matchedSaved?.playerId ?? params.playerId,
            sessionToken: matchedSaved?.sessionToken,
        });

        this.myPlayerId = res.playerId;
        this.sessionToken = res.sessionToken;
        this.viewedPlayerId = res.playerId;
        this.pendingActions = [];
        this.nextSeq = (res.game.ackSeq[res.playerId] ?? 0) + 1;

        const actualName =
            res.game.players[res.playerId]?.name ??
            params.displayName ??
            matchedSaved?.displayName ??
            'Player';
        saveSessionInfo(this.storage, {
            roomName: params.roomName,
            displayName: actualName,
            playerId: res.playerId,
            sessionToken: res.sessionToken,
        });

        this.acceptServerGame(res.game, 'rejoined');
        return res;
    }

    async leaveGame(): Promise<void> {
        const leavingRoom = this.authoritativeGame?.roomName;
        const leavingPlayerId = this.myPlayerId ?? undefined;
        await this.socketClient.leaveGame();
        if (leavingRoom) {
            removeSavedSession(this.storage, leavingRoom, leavingPlayerId);
        }
        this.authoritativeGame = null;
        this.optimisticGame = null;
        this.myPlayerId = null;
        this.sessionToken = null;
        this.viewedPlayerId = null;
        this.pendingActions = [];
        this.opponentLibraryShuffleCache.clear();
        this.notify({ reason: 'left' });
    }

    /**
     * Applies an action optimistically to local state and dispatches it to the server.
     */
    dispatch(action: GameAction): void {
        if (!this.optimisticGame || !this.myPlayerId) return;

        const seq = this.nextSeq++;
        this.pendingActions.push({ seq, action });

        this.optimisticGame = applyGameAction(
            this.optimisticGame,
            this.myPlayerId,
            action,
            {
                seq,
                recordLog: action.type === 'SEND_CHAT', // Authoritative coalesced logs come from server
            }
        );

        this.notify({ reason: 'optimistic_action' });

        this.socketClient.dispatchAction({ seq, action }).catch(() => {
            // On rejection, drop failed action and recompute from authoritative state
            this.pendingActions = this.pendingActions.filter(
                (item) => item.seq !== seq
            );
            this.recomputeOptimisticState();
            this.notify({ reason: 'server_state' });
        });
    }

    /**
     * Convenience helper to find a card and its owner anywhere in the game.
     */
    findCardGlobal(
        cardId: CardId
    ): { card: CardState; ownerId: PlayerId } | null {
        const game = this.optimisticGame;
        if (!game) return null;

        // Check viewed player first, then self, then remaining players
        const checkOrder: PlayerId[] = [];
        const viewed = this.getViewedPlayerId();
        if (viewed) checkOrder.push(viewed);
        if (this.myPlayerId && !checkOrder.includes(this.myPlayerId)) {
            checkOrder.push(this.myPlayerId);
        }
        for (const pid of Object.keys(game.players)) {
            if (!checkOrder.includes(pid)) checkOrder.push(pid);
        }

        for (const pid of checkOrder) {
            const card = game.players[pid]?.cards[cardId];
            if (card) {
                return { card, ownerId: pid };
            }
        }
        return null;
    }

    /**
     * Returns ordered CardState[] for a player's zone.
     * For an opponent's library, returns a deterministically cached shuffled order
     * so inspecting an opponent's library never leaks their real topdeck order.
     */
    getZoneCards(playerId: PlayerId, zone: Zone): CardState[] {
        const game = this.optimisticGame;
        const player = game?.players[playerId];
        if (!player) return [];

        let cardIds = player.zones[zone] ?? [];

        if (zone === 'library' && playerId !== this.myPlayerId) {
            const cacheKey = `${playerId}:${cardIds.length}:${cardIds[0] ?? ''}`;
            let shuffled = this.opponentLibraryShuffleCache.get(cacheKey);
            if (!shuffled) {
                shuffled = shuffleInPlace([...cardIds]);
                this.opponentLibraryShuffleCache.set(cacheKey, shuffled);
                if (this.opponentLibraryShuffleCache.size > 16) {
                    const oldest = this.opponentLibraryShuffleCache
                        .keys()
                        .next().value;
                    if (oldest) this.opponentLibraryShuffleCache.delete(oldest);
                }
            }
            cardIds = shuffled;
        }

        const result: CardState[] = [];
        for (const id of cardIds) {
            const c = player.cards[id];
            if (c) result.push(c);
        }
        return result;
    }

    private acceptServerGame(
        incoming: GameState,
        reason: 'joined' | 'rejoined' | 'server_state'
    ): void {
        const prevGame = this.authoritativeGame;
        const prevActiveTurnId =
            prevGame && prevGame.turnOrderSet
                ? prevGame.turnOrder[prevGame.currentTurnIndex] ?? null
                : null;
        const prevRound = prevGame?.round ?? 0;
        const prevTurnSet = prevGame?.turnOrderSet ?? false;

        this.authoritativeGame = incoming;

        if (this.myPlayerId) {
            const ack = incoming.ackSeq[this.myPlayerId] ?? 0;
            this.pendingActions = this.pendingActions.filter(
                (p) => p.seq > ack
            );
        }

        // Ensure viewedPlayerId still points to an existing player
        if (
            !this.viewedPlayerId ||
            !incoming.players[this.viewedPlayerId]
        ) {
            this.viewedPlayerId = this.myPlayerId;
        }

        this.recomputeOptimisticState();

        const nextActiveTurnId =
            incoming.turnOrderSet
                ? incoming.turnOrder[incoming.currentTurnIndex] ?? null
                : null;

        const activeTurnChanged =
            reason === 'server_state' &&
            incoming.turnOrderSet &&
            (!prevTurnSet ||
                prevActiveTurnId !== nextActiveTurnId ||
                prevRound !== incoming.round);

        const becameMyTurn = Boolean(
            activeTurnChanged &&
                this.myPlayerId &&
                nextActiveTurnId === this.myPlayerId
        );

        this.ensureCardsCachedInBackground(incoming);

        this.notify({
            reason,
            activeTurnChanged,
            activeTurnPlayerId: nextActiveTurnId,
            becameMyTurn,
        });
    }

    private acceptSelectionBroadcast(payload: SelectionBroadcast): void {
        if (this.authoritativeGame?.players[payload.playerId]) {
            this.authoritativeGame.players[payload.playerId].selectedCardIds =
                payload.selectedCardIds;
        }
        // If it's our own selection and we still have newer SET_SELECTION actions in flight, recompute keeps ours
        this.recomputeOptimisticState();
        this.notify({ reason: 'selection_update' });
    }

    private recomputeOptimisticState(): void {
        if (!this.authoritativeGame) {
            this.optimisticGame = null;
            return;
        }
        if (!this.myPlayerId || this.pendingActions.length === 0) {
            this.optimisticGame = structuredClone(this.authoritativeGame);
            return;
        }

        let current = structuredClone(this.authoritativeGame);
        for (const item of this.pendingActions) {
            current = applyGameAction(current, this.myPlayerId, item.action, {
                seq: item.seq,
                recordLog: item.action.type === 'SEND_CHAT',
            });
        }
        this.optimisticGame = current;
    }

    private ensureCardsCachedInBackground(game: GameState, isRetry = false): void {
        if (!isRetry) {
            this.backgroundRetryAttempt = 0;
        }
        if (this.backgroundRetryTimer) {
            clearTimeout(this.backgroundRetryTimer);
            this.backgroundRetryTimer = null;
        }

        const missingIds: string[] = [];
        const missingNames: string[] = [];

        for (const player of Object.values(game.players)) {
            for (const card of Object.values(player.cards)) {
                if (this.scryfall.resolveCard(card)) continue;

                if (card.scryfallId) {
                    if (
                        !this.scryfall.isPermanentlyNotFound(card.scryfallId) &&
                        !this.loadingIdsInFlight.has(card.scryfallId)
                    ) {
                        missingIds.push(card.scryfallId);
                        this.loadingIdsInFlight.add(card.scryfallId);
                    }
                } else if (
                    card.name &&
                    !this.scryfall.isPermanentlyNotFound(card.name) &&
                    !this.loadingNamesInFlight.has(card.name)
                ) {
                    missingNames.push(card.name);
                    this.loadingNamesInFlight.add(card.name);
                }
            }
        }

        const uniqueIds = Array.from(new Set(missingIds));
        const uniqueNames = Array.from(new Set(missingNames));
        if (uniqueIds.length === 0 && uniqueNames.length === 0) return;

        const notifyProgressively = () => {
            this.notify({ reason: 'cards_loaded' });
        };

        Promise.all([
            uniqueIds.length > 0
                ? this.scryfall.loadByIds(uniqueIds, null, notifyProgressively)
                : Promise.resolve(),
            uniqueNames.length > 0
                ? this.scryfall.loadByNames(
                      uniqueNames,
                      null,
                      notifyProgressively
                  )
                : Promise.resolve(),
        ])
            .then(() => {
                this.notify({ reason: 'cards_loaded' });
            })
            .finally(() => {
                for (const id of uniqueIds) this.loadingIdsInFlight.delete(id);
                for (const n of uniqueNames) this.loadingNamesInFlight.delete(n);

                // Check if any cards are still unresolved due to transient network/rate-limit errors
                const latestGame = this.optimisticGame;
                if (!latestGame || this.backgroundRetryAttempt >= 4) return;

                let stillUnresolved = false;
                for (const p of Object.values(latestGame.players)) {
                    for (const c of Object.values(p.cards)) {
                        if (this.scryfall.resolveCard(c)) continue;
                        const key = c.scryfallId || c.name;
                        if (key && !this.scryfall.isPermanentlyNotFound(key)) {
                            stillUnresolved = true;
                            break;
                        }
                    }
                    if (stillUnresolved) break;
                }

                if (stillUnresolved) {
                    const delayMs = 1500 * Math.pow(2, this.backgroundRetryAttempt++);
                    this.backgroundRetryTimer = setTimeout(() => {
                        if (this.optimisticGame) {
                            this.ensureCardsCachedInBackground(
                                this.optimisticGame,
                                true
                            );
                        }
                    }, delayMs);
                }
            });
    }
}
