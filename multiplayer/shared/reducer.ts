import {
    appendAndCoalesceLog,
    createLogEntry,
    sanitizeChatText,
} from './gameLog';
import type { GameAction, SpawnCardSpec } from './protocol';
import {
    type CardId,
    type CardState,
    DEFAULT_STARTING_LIFE,
    type DeckCardSpec,
    type GameState,
    PLAYER_COLORS,
    type PlayerId,
    type PlayerState,
    type Zone,
    ZONES,
} from './types';

export interface ApplyOptions {
    seq?: number;
    now?: number;
    rng?: () => number;
    recordLog?: boolean;
}

export function shuffleInPlace<T>(items: T[], rng: () => number = Math.random): T[] {
    for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
}

export function pickPlayerColor(seatIndex: number, playerId: string): string {
    if (seatIndex < PLAYER_COLORS.length) {
        return PLAYER_COLORS[seatIndex];
    }
    let hash = 0;
    for (let i = 0; i < playerId.length; i++) {
        hash = playerId.charCodeAt(i) + ((hash << 5) - hash);
    }
    const hue = Math.abs(hash) % 360;
    return `hsl(${hue}, 70%, 50%)`;
}

export function createEmptyZones(): Record<Zone, CardId[]> {
    return {
        battlefield: [],
        command: [],
        exile: [],
        graveyard: [],
        hand: [],
        library: [],
    };
}

export function createEmptyGame(roomName: string): GameState {
    return {
        roomName,
        isPublic: false,
        stateVersion: 0,
        players: {},
        ackSeq: {},
        turnOrder: [],
        currentTurnIndex: 0,
        turnOrderSet: false,
        round: 1,
        log: [],
    };
}

function buildDeckCards(
    playerId: PlayerId,
    commanders: DeckCardSpec[],
    library: DeckCardSpec[],
    rng: () => number
): { cards: Record<CardId, CardState>; zones: Record<Zone, CardId[]> } {
    const cards: Record<CardId, CardState> = {};
    const zones = createEmptyZones();
    let counter = 0;

    for (const spec of commanders) {
        const id = `${playerId}-c${counter++}`;
        cards[id] = {
            id,
            name: spec.name,
            displayName: spec.name,
            scryfallId: spec.scryfallId ?? '',
            zone: 'command',
            isCommander: true,
            isToken: false,
            x: 0,
            y: 0,
            tapped: false,
            flipped: false,
            counters: 0,
        };
        zones.command.push(id);
    }

    for (const spec of library) {
        const id = `${playerId}-c${counter++}`;
        cards[id] = {
            id,
            name: spec.name,
            displayName: spec.name,
            scryfallId: spec.scryfallId ?? '',
            zone: 'library',
            isCommander: false,
            isToken: false,
            x: 0,
            y: 0,
            tapped: false,
            flipped: false,
            counters: 0,
        };
        zones.library.push(id);
    }

    shuffleInPlace(zones.library, rng);
    return { cards, zones };
}

export function addPlayerToGame(
    prevState: GameState,
    params: {
        id: PlayerId;
        name: string;
        commanders: DeckCardSpec[];
        library: DeckCardSpec[];
        now?: number;
        rng?: () => number;
        recordLog?: boolean;
    }
): GameState {
    const now = params.now ?? Date.now();
    const rng = params.rng ?? Math.random;
    const recordLog = params.recordLog ?? true;
    const state = structuredClone(prevState);

    const existingSeats = new Set(
        Object.values(state.players).map((p) => p.seatIndex)
    );
    let seatIndex = 0;
    while (existingSeats.has(seatIndex)) {
        seatIndex++;
    }

    const { cards, zones } = buildDeckCards(
        params.id,
        params.commanders,
        params.library,
        rng
    );

    const displayName =
        params.name.trim() || `Player ${Object.keys(state.players).length + 1}`;
    const color = pickPlayerColor(seatIndex, params.id);

    const player: PlayerState = {
        id: params.id,
        name: displayName,
        color,
        seatIndex,
        life: DEFAULT_STARTING_LIFE,
        isConnected: true,
        disconnectedAt: null,
        cards,
        zones,
        selectedCardIds: [],
        initialDeck: {
            commanders: structuredClone(params.commanders),
            library: structuredClone(params.library),
        },
    };

    state.players[params.id] = player;
    state.ackSeq[params.id] = 0;
    state.stateVersion++;

    if (recordLog) {
        state.log = appendAndCoalesceLog(
            state.log,
            createLogEntry({
                now,
                kind: 'system',
                meta: { type: 'player_event', subtype: 'joined' },
                player,
            })
        );
    }

    return state;
}

export function advanceTurnSkippingDisconnected(
    prevState: GameState,
    options: {
        now?: number;
        recordLog?: boolean;
        skippedPlayerName?: string;
    } = {}
): { state: GameState; changed: boolean } {
    const now = options.now ?? Date.now();
    const recordLog = options.recordLog ?? true;

    if (!prevState.turnOrderSet || prevState.turnOrder.length === 0) {
        return { state: prevState, changed: false };
    }

    const state = structuredClone(prevState);
    const total = state.turnOrder.length;

    let nextIndex = (state.currentTurnIndex + 1) % total;
    let roundIncremented = false;

    if (nextIndex === 0 && (state.currentTurnIndex !== 0 || total === 1)) {
        state.round += 1;
        roundIncremented = true;
    }

    let attempts = 0;
    while (attempts < total) {
        const candidateId = state.turnOrder[nextIndex];
        const candidate = state.players[candidateId];
        if (candidate && candidate.isConnected) {
            break;
        }
        nextIndex = (nextIndex + 1) % total;
        if (nextIndex === 0 && !roundIncremented) {
            state.round += 1;
            roundIncremented = true;
        }
        attempts++;
    }

    if (attempts >= total) {
        // No connected players remain
        state.turnOrderSet = false;
        state.currentTurnIndex = 0;
        state.round = 1;
        state.stateVersion++;
        return { state, changed: true };
    }

    state.currentTurnIndex = nextIndex;
    state.stateVersion++;

    if (recordLog) {
        if (options.skippedPlayerName) {
            state.log = appendAndCoalesceLog(
                state.log,
                createLogEntry({
                    now,
                    kind: 'system',
                    meta: { type: 'player_event', subtype: 'skipped' },
                    player: {
                        id: '',
                        name: options.skippedPlayerName,
                        color: '#9ca3af',
                    },
                })
            );
        }
        const activePlayer = state.players[state.turnOrder[state.currentTurnIndex]];
        if (activePlayer) {
            state.log = appendAndCoalesceLog(
                state.log,
                createLogEntry({
                    now,
                    kind: 'turn',
                    meta: {
                        type: 'turn_change',
                        activePlayerName: activePlayer.name,
                        round: state.round,
                    },
                    player: activePlayer,
                })
            );
        }
    }

    return { state, changed: true };
}

function removeCardFromZoneList(player: PlayerState, cardId: CardId, zone: Zone): void {
    const arr = player.zones[zone];
    const idx = arr.indexOf(cardId);
    if (idx !== -1) {
        arr.splice(idx, 1);
    }
}

export function applyGameAction(
    prevState: GameState,
    actorId: PlayerId,
    action: GameAction,
    options: ApplyOptions = {}
): GameState {
    const actor = prevState.players[actorId];
    if (!actor) {
        return prevState;
    }

    const now = options.now ?? Date.now();
    const rng = options.rng ?? Math.random;
    const recordLog = options.recordLog ?? true;

    const state = structuredClone(prevState);
    const player = state.players[actorId];

    if (options.seq !== undefined) {
        state.ackSeq[actorId] = Math.max(state.ackSeq[actorId] ?? 0, options.seq);
    }

    switch (action.type) {
        case 'MOVE_CARDS': {
            const position = action.position ?? 'top';
            const toZone = action.toZone;

            // Group moved cards by origin zone for clean logging
            const movedByOrigin = new Map<Zone, string[]>();

            for (const cardId of action.cardIds) {
                const card = player.cards[cardId];
                if (!card) continue;

                const fromZone = card.zone;

                // Remove from current zone array
                removeCardFromZoneList(player, cardId, fromZone);

                // Leaving battlefield rules
                if (fromZone === 'battlefield' && toZone !== 'battlefield') {
                    if (card.isToken) {
                        // Tokens/copies/placeholders cease to exist when leaving battlefield
                        delete player.cards[cardId];
                        continue;
                    }
                    card.tapped = false;
                    card.counters = 0;
                    card.flipped = false;
                    card.fromHandCascade = false;
                }

                // Entering battlefield from another zone
                if (fromZone !== 'battlefield' && toZone === 'battlefield') {
                    card.counters = 0;
                    card.tapped = false;
                    card.fromHandCascade = Boolean(action.fromHandCascade);
                }

                // Update battlefield coordinates if provided
                if (toZone === 'battlefield') {
                    const pt = action.coords?.[cardId];
                    if (pt) {
                        card.x = pt.x;
                        card.y = pt.y;
                        // If manually repositioned without cascade flag, clear cascade marker
                        if (fromZone === 'battlefield' && !action.fromHandCascade) {
                            card.fromHandCascade = false;
                        }
                    }
                }

                card.zone = toZone;
                if (toZone === 'library' && position === 'bottom') {
                    player.zones.library.unshift(cardId);
                } else {
                    player.zones[toZone].push(cardId);
                }

                if (fromZone !== toZone) {
                    const bucket = movedByOrigin.get(fromZone) ?? [];
                    bucket.push(card.displayName || card.name);
                    movedByOrigin.set(fromZone, bucket);
                }
            }

            // Clear player's selection after zone transfers (not pure battlefield drags)
            if (movedByOrigin.size > 0) {
                player.selectedCardIds = [];
            }

            if (recordLog) {
                for (const [fromZone, cardNames] of movedByOrigin.entries()) {
                    if (fromZone === 'library' && toZone === 'hand') {
                        state.log = appendAndCoalesceLog(
                            state.log,
                            createLogEntry({
                                now,
                                kind: 'action',
                                meta: { type: 'draw', count: cardNames.length },
                                player,
                            })
                        );
                    } else if (fromZone === 'hand' && toZone === 'library') {
                        state.log = appendAndCoalesceLog(
                            state.log,
                            createLogEntry({
                                now,
                                kind: 'action',
                                meta: {
                                    type: 'move_hidden_to_library',
                                    position,
                                    count: cardNames.length,
                                },
                                player,
                            })
                        );
                    } else {
                        state.log = appendAndCoalesceLog(
                            state.log,
                            createLogEntry({
                                now,
                                kind: 'action',
                                meta: {
                                    type: 'move_cards',
                                    fromZone,
                                    toZone,
                                    position: toZone === 'library' ? position : undefined,
                                    cardNames,
                                },
                                player,
                            })
                        );
                    }
                }
            }
            break;
        }

        case 'TAP_CARDS': {
            const changedNames: string[] = [];
            for (const cardId of action.cardIds) {
                const card = player.cards[cardId];
                if (!card || card.zone !== 'battlefield') continue;
                if (card.tapped !== action.tapped) {
                    card.tapped = action.tapped;
                    changedNames.push(card.displayName || card.name);
                }
            }
            if (recordLog && changedNames.length > 0) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: {
                            type: 'tap_cards',
                            tapped: action.tapped,
                            cardNames: changedNames,
                        },
                        player,
                    })
                );
            }
            break;
        }

        case 'FLIP_CARDS': {
            const flippedNames: string[] = [];
            for (const cardId of action.cardIds) {
                const card = player.cards[cardId];
                if (!card || card.zone === 'library') continue;
                card.flipped = !card.flipped;
                flippedNames.push(card.displayName || card.name);
            }
            if (recordLog && flippedNames.length > 0) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: { type: 'flip_cards', cardNames: flippedNames },
                        player,
                    })
                );
            }
            break;
        }

        case 'SET_COUNTERS': {
            if (action.mode === 'delta' && action.value !== 0) {
                for (const cardId of action.cardIds) {
                    const card = player.cards[cardId];
                    if (!card) continue;
                    card.counters = (card.counters ?? 0) + action.value;
                    if (recordLog) {
                        state.log = appendAndCoalesceLog(
                            state.log,
                            createLogEntry({
                                now,
                                kind: 'action',
                                meta: {
                                    type: 'counters_delta',
                                    cardId: card.id,
                                    cardName: card.displayName || card.name,
                                    delta: action.value,
                                    finalCounters: card.counters,
                                },
                                player,
                            })
                        );
                    }
                }
            } else if (action.mode === 'set') {
                const updatedNames: string[] = [];
                for (const cardId of action.cardIds) {
                    const card = player.cards[cardId];
                    if (!card) continue;
                    if (card.counters !== action.value) {
                        card.counters = action.value;
                        updatedNames.push(card.displayName || card.name);
                    }
                }
                if (recordLog && updatedNames.length > 0) {
                    state.log = appendAndCoalesceLog(
                        state.log,
                        createLogEntry({
                            now,
                            kind: 'action',
                            meta: {
                                type: 'counters_set',
                                cardNames: updatedNames,
                                value: action.value,
                            },
                            player,
                        })
                    );
                }
            }
            break;
        }

        case 'SHUFFLE_ZONE': {
            const zoneCards = player.zones[action.zone];
            if (zoneCards && zoneCards.length > 1) {
                shuffleInPlace(zoneCards, rng);
            }
            if (recordLog) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: { type: 'shuffle', zone: action.zone },
                        player,
                    })
                );
            }
            break;
        }

        case 'SPAWN_CARDS': {
            const existingIds = new Set<string>();
            for (const p of Object.values(state.players)) {
                for (const cid of Object.keys(p.cards)) {
                    existingIds.add(cid);
                }
            }

            let fallbackIdx = Object.keys(player.cards).length;
            const makeTokenId = (spec: SpawnCardSpec): CardId => {
                if (spec.id && !existingIds.has(spec.id)) {
                    existingIds.add(spec.id);
                    return spec.id;
                }
                let candidate = `${actorId}-tok-${now}-${fallbackIdx++}`;
                while (existingIds.has(candidate)) {
                    candidate = `${actorId}-tok-${now}-${fallbackIdx++}`;
                }
                existingIds.add(candidate);
                return candidate;
            };

            for (const spec of action.specs) {
                const id = makeTokenId(spec);
                const card: CardState = {
                    id,
                    name: spec.name,
                    displayName: spec.displayName ?? spec.name,
                    scryfallId: spec.scryfallId ?? '',
                    zone: 'battlefield',
                    isCommander: false,
                    isToken: true,
                    tokenKind: spec.tokenKind,
                    x: spec.x,
                    y: spec.y,
                    tapped: false,
                    flipped: Boolean(spec.flipped),
                    counters: 0,
                };
                player.cards[id] = card;
                player.zones.battlefield.push(id);

                if (recordLog) {
                    state.log = appendAndCoalesceLog(
                        state.log,
                        createLogEntry({
                            now,
                            kind: 'action',
                            meta: {
                                type: 'spawn',
                                tokenKind: spec.tokenKind,
                                cardName: card.displayName,
                                count: 1,
                            },
                            player,
                        })
                    );
                }
            }
            break;
        }

        case 'ADJUST_LIFE': {
            const startLife = player.life;
            let endLife = startLife;
            if (action.absolute !== undefined) {
                endLife = action.absolute;
            } else if (action.delta !== undefined) {
                endLife = startLife + action.delta;
            }
            if (endLife !== startLife) {
                player.life = endLife;
                if (recordLog) {
                    state.log = appendAndCoalesceLog(
                        state.log,
                        createLogEntry({
                            now,
                            kind: 'action',
                            meta: {
                                type: 'life',
                                startLife,
                                endLife,
                                delta: endLife - startLife,
                            },
                            player,
                        })
                    );
                }
            }
            break;
        }

        case 'SET_SELECTION': {
            player.selectedCardIds = Array.from(new Set(action.cardIds));
            break;
        }

        case 'PICK_TURN_ORDER': {
            const connectedPlayerIds = Object.values(state.players)
                .filter((p) => p.isConnected)
                .map((p) => p.id);
            if (connectedPlayerIds.length === 0) break;

            shuffleInPlace(connectedPlayerIds, rng);
            state.turnOrder = connectedPlayerIds;
            state.currentTurnIndex = 0;
            state.turnOrderSet = true;
            state.round = 1;

            if (recordLog) {
                const orderedNames = connectedPlayerIds.map(
                    (pid) => state.players[pid]?.name ?? pid
                );
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'turn',
                        meta: { type: 'turn_order', playerNames: orderedNames },
                        player,
                    })
                );
                const firstPlayer = state.players[connectedPlayerIds[0]];
                if (firstPlayer) {
                    state.log = appendAndCoalesceLog(
                        state.log,
                        createLogEntry({
                            now,
                            kind: 'turn',
                            meta: {
                                type: 'turn_change',
                                activePlayerName: firstPlayer.name,
                                round: 1,
                            },
                            player: firstPlayer,
                        })
                    );
                }
            }
            break;
        }

        case 'END_TURN': {
            if (!state.turnOrderSet || state.turnOrder.length === 0) break;
            const activePlayerId = state.turnOrder[state.currentTurnIndex];
            if (activePlayerId !== actorId) {
                // Only the active turn player may end their turn
                return prevState;
            }
            const advanced = advanceTurnSkippingDisconnected(state, {
                now,
                recordLog,
            });
            return advanced.state;
        }

        case 'RESET_PLAYER': {
            const commanderIds: CardId[] = [];
            const libraryIds: CardId[] = [];

            for (const zone of ZONES) {
                for (const cardId of player.zones[zone]) {
                    const card = player.cards[cardId];
                    if (!card) continue;
                    if (card.isToken) {
                        delete player.cards[cardId];
                        continue;
                    }
                    card.tapped = false;
                    card.flipped = false;
                    card.counters = 0;
                    card.x = 0;
                    card.y = 0;
                    card.fromHandCascade = false;

                    if (card.isCommander) {
                        card.zone = 'command';
                        commanderIds.push(cardId);
                    } else {
                        card.zone = 'library';
                        libraryIds.push(cardId);
                    }
                }
            }

            shuffleInPlace(libraryIds, rng);
            player.zones = {
                battlefield: [],
                command: commanderIds,
                exile: [],
                graveyard: [],
                hand: [],
                library: libraryIds,
            };
            player.selectedCardIds = [];
            player.life = DEFAULT_STARTING_LIFE;

            if (recordLog) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: { type: 'reset' },
                        player,
                    })
                );
            }
            break;
        }

        case 'SET_ROOM_PUBLIC': {
            const nextPublic = Boolean(action.isPublic);
            if (Boolean(state.isPublic) === nextPublic) return prevState;
            state.isPublic = nextPublic;
            if (recordLog) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'system',
                        meta: { type: 'room_visibility', isPublic: nextPublic },
                        player,
                    })
                );
            }
            break;
        }

        case 'SEND_CHAT': {
            const clean = sanitizeChatText(action.message);
            if (!clean) return prevState;
            if (recordLog) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'chat',
                        meta: { type: 'chat' },
                        player,
                        textOverride: clean,
                    })
                );
            }
            break;
        }
    }

    state.stateVersion++;
    return state;
}
