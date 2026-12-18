import {
    appendAndCoalesceLog,
    createLogEntry,
    sanitizeChatText,
} from './gameLog';
import type { GameAction, SpawnCardSpec } from './protocol';
import {
    type ArrowTarget,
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
        stack: [],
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
        stack: [],
        combat: {},
        arrows: [],
        log: [],
    };
}

export function pruneDanglingRelations(state: GameState): void {
    state.stack = (state.stack ?? []).filter((item) => {
        const c = state.players[item.ownerId]?.cards[item.cardId];
        return Boolean(c && c.zone === 'stack');
    });

    const nextCombat: GameState['combat'] = {};
    for (const [attackerId, assignment] of Object.entries(state.combat ?? {})) {
        const attacker =
            state.players[assignment.attackerOwnerId]?.cards[attackerId];
        const defenderPlayer = state.players[assignment.defenderPlayerId];
        if (!attacker || attacker.zone !== 'battlefield' || !defenderPlayer) {
            continue;
        }
        let defenderCardId = assignment.defenderCardId;
        if (defenderCardId) {
            const defCard = defenderPlayer.cards[defenderCardId];
            if (!defCard || defCard.zone !== 'battlefield') {
                defenderCardId = undefined;
            }
        }
        const blockerRefs = assignment.blockerRefs.filter((b) => {
            const bc = state.players[b.ownerId]?.cards[b.cardId];
            return Boolean(bc && bc.zone === 'battlefield');
        });
        nextCombat[attackerId] = {
            ...assignment,
            defenderCardId,
            blockerRefs,
        };
    }
    state.combat = nextCombat;

    state.arrows = (state.arrows ?? []).filter((arrow) => {
        const fromCard =
            state.players[arrow.fromOwnerId]?.cards[arrow.fromCardId];
        if (
            !fromCard ||
            (fromCard.zone !== 'battlefield' && fromCard.zone !== 'stack')
        ) {
            return false;
        }
        if (arrow.to.kind === 'player') {
            return Boolean(state.players[arrow.to.playerId]);
        }
        const toCard = state.players[arrow.to.ownerId]?.cards[arrow.to.cardId];
        return Boolean(
            toCard && toCard.zone !== 'library' && toCard.zone !== 'hand'
        );
    });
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
        state.combat = {};
        state.arrows = [];
        state.stateVersion++;
        return { state, changed: true };
    }

    state.currentTurnIndex = nextIndex;
    state.combat = {};
    state.arrows = [];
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

                if (fromZone === 'stack') {
                    state.stack = state.stack.filter(
                        (s) =>
                            !(s.cardId === cardId && s.ownerId === actorId)
                    );
                }

                // Leaving stack rules for triggers & spell copies
                if (fromZone === 'stack' && toZone !== 'stack') {
                    if (
                        card.isToken &&
                        (card.tokenKind === 'trigger' ||
                            toZone !== 'battlefield')
                    ) {
                        const bucket = movedByOrigin.get(fromZone) ?? [];
                        bucket.push(card.displayName || card.name);
                        movedByOrigin.set(fromZone, bucket);
                        delete player.cards[cardId];
                        continue;
                    }
                }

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

                // Clear active arrows originating from this card when it changes zones (except entering stack)
                if (fromZone !== toZone) {
                    state.arrows = state.arrows.filter(
                        (a) =>
                            !(
                                a.fromCardId === cardId &&
                                a.fromOwnerId === actorId
                            )
                    );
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

                if (toZone === 'stack') {
                    state.stack = state.stack.filter(
                        (s) =>
                            !(s.cardId === cardId && s.ownerId === actorId)
                    );
                    state.stack.push({ cardId, ownerId: actorId });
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

        case 'PUSH_ABILITY_TO_STACK': {
            const source = player.cards[action.sourceCardId];
            if (!source) return prevState;

            const existingIds = new Set<string>();
            for (const p of Object.values(state.players)) {
                for (const cid of Object.keys(p.cards)) {
                    existingIds.add(cid);
                }
            }

            let abilityId = action.abilityCardId;
            if (!abilityId || existingIds.has(abilityId)) {
                let idx = Object.keys(player.cards).length;
                abilityId = `${actorId}-trig-${now}-${idx++}`;
                while (existingIds.has(abilityId)) {
                    abilityId = `${actorId}-trig-${now}-${idx++}`;
                }
            }

            const cleanLabel = action.label?.trim();
            const baseName = source.displayName || source.name;
            const triggerCard: CardState = {
                id: abilityId,
                name: source.name,
                displayName: cleanLabel
                    ? `${baseName} (${cleanLabel})`
                    : `${baseName} [Trigger]`,
                scryfallId: source.scryfallId,
                zone: 'stack',
                isCommander: false,
                isToken: true,
                tokenKind: 'trigger',
                x: 0,
                y: 0,
                tapped: false,
                flipped: source.flipped,
                counters: 0,
            };

            player.cards[abilityId] = triggerCard;
            player.zones.stack.push(abilityId);
            state.stack.push({ cardId: abilityId, ownerId: actorId });

            if (recordLog) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: {
                            type: 'stack_ability',
                            sourceName: baseName,
                            label: cleanLabel || undefined,
                        },
                        player,
                    })
                );
            }
            break;
        }

        case 'DECLARE_ATTACKERS': {
            const defender = state.players[action.defenderPlayerId];
            if (!defender || action.defenderPlayerId === actorId) {
                return prevState;
            }
            let validDefenderCardId: CardId | undefined;
            if (action.defenderCardId) {
                const dc = defender.cards[action.defenderCardId];
                if (dc && dc.zone === 'battlefield') {
                    validDefenderCardId = dc.id;
                }
            }

            const declaredNames: string[] = [];
            for (const cardId of action.attackerCardIds) {
                const card = player.cards[cardId];
                if (!card || card.zone !== 'battlefield') continue;

                if (action.tapAttackers && !card.tapped) {
                    card.tapped = true;
                }

                const prev = state.combat[cardId];
                const keepBlockers =
                    prev &&
                    prev.defenderPlayerId === action.defenderPlayerId &&
                    prev.defenderCardId === validDefenderCardId;

                state.combat[cardId] = {
                    attackerCardId: cardId,
                    attackerOwnerId: actorId,
                    defenderPlayerId: action.defenderPlayerId,
                    defenderCardId: validDefenderCardId,
                    blockerRefs: keepBlockers ? prev.blockerRefs : [],
                };
                declaredNames.push(card.displayName || card.name);
            }

            if (declaredNames.length === 0) return prevState;

            if (recordLog) {
                const defTargetLabel = validDefenderCardId
                    ? `${defender.cards[validDefenderCardId]?.displayName || defender.cards[validDefenderCardId]?.name} (${defender.name})`
                    : defender.name;
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: {
                            type: 'declare_attackers',
                            defenderName: defTargetLabel,
                            attackerNames: declaredNames,
                        },
                        player,
                    })
                );
            }
            break;
        }

        case 'REMOVE_ATTACKERS': {
            let changed = false;
            for (const cardId of action.attackerCardIds) {
                const existing = state.combat[cardId];
                if (existing && existing.attackerOwnerId === actorId) {
                    delete state.combat[cardId];
                    changed = true;
                }
            }
            if (!changed) return prevState;
            break;
        }

        case 'ASSIGN_BLOCKERS': {
            const assignment = state.combat[action.attackerCardId];
            if (!assignment) return prevState;

            const attackerOwner = state.players[assignment.attackerOwnerId];
            const attackerCard = attackerOwner?.cards[action.attackerCardId];
            if (!attackerCard) return prevState;

            const assignedNames: string[] = [];
            for (const blockerId of action.blockerCardIds) {
                const blockerCard = player.cards[blockerId];
                if (!blockerCard || blockerCard.zone !== 'battlefield') continue;

                const alreadyOnThisAttacker = assignment.blockerRefs.some(
                    (b) => b.cardId === blockerId && b.ownerId === actorId
                );

                // Toggle off if single-clicking/dragging the same blocker onto the same attacker again
                if (
                    alreadyOnThisAttacker &&
                    action.blockerCardIds.length === 1
                ) {
                    assignment.blockerRefs = assignment.blockerRefs.filter(
                        (b) =>
                            !(b.cardId === blockerId && b.ownerId === actorId)
                    );
                    continue;
                }

                // Unless additive (Shift-block for multi-attacker blockers), move blocker from other attackers
                if (!action.additive) {
                    for (const [otherAtkId, otherAssign] of Object.entries(
                        state.combat
                    )) {
                        if (otherAtkId === action.attackerCardId) continue;
                        otherAssign.blockerRefs =
                            otherAssign.blockerRefs.filter(
                                (b) =>
                                    !(
                                        b.cardId === blockerId &&
                                        b.ownerId === actorId
                                    )
                            );
                    }
                }

                if (!alreadyOnThisAttacker) {
                    assignment.blockerRefs.push({
                        cardId: blockerId,
                        ownerId: actorId,
                    });
                    assignedNames.push(
                        blockerCard.displayName || blockerCard.name
                    );
                }
            }

            if (recordLog && assignedNames.length > 0) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: {
                            type: 'assign_blockers',
                            attackerName:
                                attackerCard.displayName || attackerCard.name,
                            blockerNames: assignedNames,
                        },
                        player,
                    })
                );
            }
            break;
        }

        case 'REMOVE_BLOCKERS': {
            const targetSet = new Set(action.blockerCardIds);
            for (const [atkId, assignment] of Object.entries(state.combat)) {
                if (action.attackerCardId && atkId !== action.attackerCardId) {
                    continue;
                }
                assignment.blockerRefs = assignment.blockerRefs.filter(
                    (b) => !(b.ownerId === actorId && targetSet.has(b.cardId))
                );
            }
            break;
        }

        case 'CLEAR_COMBAT': {
            if (Object.keys(state.combat).length === 0) return prevState;
            state.combat = {};
            break;
        }

        case 'ADD_TARGET_ARROW': {
            const sourceCard = player.cards[action.fromCardId];
            if (
                !sourceCard ||
                (sourceCard.zone !== 'battlefield' &&
                    sourceCard.zone !== 'stack')
            ) {
                return prevState;
            }

            let targetLabel = '';
            const to: ArrowTarget = action.to;
            if (to.kind === 'player') {
                const targetPlayer = state.players[to.playerId];
                if (!targetPlayer) return prevState;
                targetLabel = targetPlayer.name;
            } else {
                const targetOwner = state.players[to.ownerId];
                const targetCard = targetOwner?.cards[to.cardId];
                if (
                    !targetOwner ||
                    !targetCard ||
                    targetCard.zone === 'library' ||
                    targetCard.zone === 'hand'
                ) {
                    return prevState;
                }
                if (
                    to.ownerId === actorId &&
                    to.cardId === action.fromCardId
                ) {
                    return prevState;
                }
                const cName = targetCard.displayName || targetCard.name;
                targetLabel =
                    to.ownerId === actorId
                        ? cName
                        : `${cName} (${targetOwner.name})`;
            }

            // Toggle off if identical arrow already exists
            const existingIdx = state.arrows.findIndex(
                (a) =>
                    a.fromOwnerId === actorId &&
                    a.fromCardId === action.fromCardId &&
                    a.to.kind === to.kind &&
                    (to.kind === 'player'
                        ? a.to.kind === 'player' &&
                          a.to.playerId === to.playerId
                        : a.to.kind === 'card' &&
                          a.to.cardId === to.cardId &&
                          a.to.ownerId === to.ownerId)
            );
            if (existingIdx >= 0) {
                state.arrows.splice(existingIdx, 1);
                break;
            }

            const arrowId =
                action.arrowId ||
                `arr-${actorId}-${now}-${state.arrows.length + 1}`;
            state.arrows.push({
                id: arrowId,
                fromCardId: action.fromCardId,
                fromOwnerId: actorId,
                to,
                createdAt: now,
            });

            if (recordLog) {
                state.log = appendAndCoalesceLog(
                    state.log,
                    createLogEntry({
                        now,
                        kind: 'action',
                        meta: {
                            type: 'target_arrow',
                            sourceName:
                                sourceCard.displayName || sourceCard.name,
                            targetName: targetLabel,
                        },
                        player,
                    })
                );
            }
            break;
        }

        case 'CLEAR_TARGET_ARROWS': {
            const before = state.arrows.length;
            if (action.arrowId) {
                state.arrows = state.arrows.filter(
                    (a) => a.id !== action.arrowId
                );
            } else if (action.fromCardIds && action.fromCardIds.length > 0) {
                const idSet = new Set(action.fromCardIds);
                state.arrows = state.arrows.filter(
                    (a) =>
                        !(
                            a.fromOwnerId === actorId &&
                            idSet.has(a.fromCardId)
                        )
                );
            } else {
                state.arrows = state.arrows.filter(
                    (a) => a.fromOwnerId !== actorId
                );
            }
            if (state.arrows.length === before) return prevState;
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
            state.combat = {};
            state.arrows = [];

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
                stack: [],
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

    pruneDanglingRelations(state);
    state.stateVersion++;
    return state;
}
