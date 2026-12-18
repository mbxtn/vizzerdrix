export type PlayerId = string;
export type CardId = string;

export const ZONES = [
    'battlefield',
    'command',
    'exile',
    'graveyard',
    'hand',
    'library',
    'stack',
] as const;

export type Zone = (typeof ZONES)[number];

export const ZONE_LABELS: Record<Zone, string> = {
    battlefield: 'Battlefield',
    command: 'Command Zone',
    exile: 'Exile',
    graveyard: 'Graveyard',
    hand: 'Hand',
    library: 'Library',
    stack: 'Stack',
};

export type TokenKind = 'placeholder' | 'copy' | 'related' | 'trigger';

/**
 * Coordinates on the battlefield are stored in normalized card-width units
 * (1.0 = width of one standard Magic card; height = CARD_ASPECT_RATIO).
 * This keeps positions consistent across 2D zoom levels, mobile screens, and future 3D/XR tables.
 */
export interface Point {
    x: number;
    y: number;
}

export const CARD_ASPECT_RATIO = 107 / 80;
export const DEFAULT_STARTING_LIFE = 40;

export const PLAYER_COLORS = [
    '#ef4444', // red
    '#3b82f6', // blue
    '#10b981', // green
    '#f59e0b', // amber
    '#8b5cf6', // purple
    '#f97316', // orange
    '#06b6d4', // cyan
    '#ec4899', // pink
    '#84cc16', // lime
    '#6366f1', // indigo
] as const;

export interface DeckCardSpec {
    name: string;
    scryfallId?: string;
}

export interface DeckDefinition {
    commanders: DeckCardSpec[];
    library: DeckCardSpec[];
}

export interface CardState {
    id: CardId;
    name: string;
    displayName: string;
    scryfallId: string;
    zone: Zone;
    isCommander: boolean;
    isToken: boolean;
    tokenKind?: TokenKind;
    x: number;
    y: number;
    tapped: boolean;
    flipped: boolean;
    counters: number;
    fromHandCascade?: boolean;
}

export interface PlayerState {
    id: PlayerId;
    name: string;
    color: string;
    seatIndex: number;
    life: number;
    isConnected: boolean;
    disconnectedAt: number | null;
    cards: Record<CardId, CardState>;
    /** Ordered card IDs per zone. For stack zones (library, graveyard, exile, command), index 0 is bottom and last index is top. */
    zones: Record<Zone, CardId[]>;
    selectedCardIds: CardId[];
    initialDeck: DeckDefinition;
}

export interface StackItemRef {
    cardId: CardId;
    ownerId: PlayerId;
}

export interface CombatBlockerRef {
    cardId: CardId;
    ownerId: PlayerId;
}

export interface CombatAssignment {
    attackerCardId: CardId;
    attackerOwnerId: PlayerId;
    defenderPlayerId: PlayerId;
    defenderCardId?: CardId;
    blockerRefs: CombatBlockerRef[];
}

export type ArrowTarget =
    | { kind: 'card'; cardId: CardId; ownerId: PlayerId }
    | { kind: 'player'; playerId: PlayerId };

export interface TargetArrow {
    id: string;
    fromCardId: CardId;
    fromOwnerId: PlayerId;
    to: ArrowTarget;
    createdAt: number;
}

export interface RevealedHandCard {
    id: CardId;
    name: string;
    displayName: string;
    scryfallId: string;
    flipped: boolean;
}

export interface HandRevealPayload {
    id: string;
    timestamp: number;
    fromPlayerId: PlayerId;
    fromPlayerName: string;
    fromPlayerColor: string;
    to: PlayerId | 'all';
    toPlayerName?: string;
    cards: RevealedHandCard[];
}

export type LogKind = 'system' | 'action' | 'turn' | 'chat';

export type LogMeta =
    | { type: 'draw'; count: number }
    | { type: 'move_hidden_to_library'; position: 'top' | 'bottom'; count: number }
    | { type: 'move_cards'; fromZone: Zone; toZone: Zone; position?: 'top' | 'bottom'; cardNames: string[] }
    | { type: 'tap_cards'; tapped: boolean; cardNames: string[] }
    | { type: 'flip_cards'; cardNames: string[] }
    | { type: 'counters_delta'; cardId: CardId; cardName: string; delta: number; finalCounters: number }
    | { type: 'counters_set'; cardNames: string[]; value: number }
    | { type: 'shuffle'; zone: Zone }
    | { type: 'spawn'; tokenKind: TokenKind; cardName: string; count: number }
    | { type: 'stack_ability'; sourceName: string; label?: string }
    | { type: 'declare_attackers'; defenderName: string; attackerNames: string[] }
    | { type: 'assign_blockers'; attackerName: string; blockerNames: string[] }
    | { type: 'target_arrow'; sourceName: string; targetName: string }
    | {
          type: 'hand_reveal';
          toPlayerName?: string;
          count: number;
          publicCardNames?: string[];
      }
    | { type: 'life'; startLife: number; endLife: number; delta: number }
    | { type: 'reset' }
    | { type: 'turn_order'; playerNames: string[] }
    | { type: 'turn_change'; activePlayerName: string; round: number }
    | { type: 'player_event'; subtype: 'joined' | 'rejoined' | 'disconnected' | 'skipped' | 'left' }
    | { type: 'room_visibility'; isPublic: boolean }
    | { type: 'chat' };

export interface LogEntry {
    id: string;
    timestamp: number;
    playerId?: PlayerId;
    playerName?: string;
    playerColor?: string;
    kind: LogKind;
    text: string;
    meta: LogMeta;
}

export interface GameState {
    roomName: string;
    isPublic: boolean;
    stateVersion: number;
    players: Record<PlayerId, PlayerState>;
    ackSeq: Record<PlayerId, number>;
    turnOrder: PlayerId[];
    currentTurnIndex: number;
    turnOrderSet: boolean;
    round: number;
    /** Global LIFO spell & ability stack (index 0 = bottom/oldest, last index = top/newest to resolve). */
    stack: StackItemRef[];
    /** Active combat attacker & blocker assignments keyed by attackerCardId. */
    combat: Record<CardId, CombatAssignment>;
    /** Active visual targeting arrows between cards and players. */
    arrows: TargetArrow[];
    log: LogEntry[];
}

export interface LobbyPlayerSummary {
    id: PlayerId;
    name: string;
    color: string;
    life: number;
    isConnected: boolean;
    commanders: DeckCardSpec[];
}

export interface LobbyRoomSummary {
    roomName: string;
    players: LobbyPlayerSummary[];
    turnOrderSet: boolean;
    round: number;
    activePlayerName: string | null;
}

export interface RejoinCandidateCheck {
    roomName: string;
    playerId?: PlayerId;
    sessionToken?: string;
    displayName?: string;
}

export interface RejoinableSessionSummary {
    roomName: string;
    playerId: PlayerId;
    displayName: string;
    life: number;
    isConnectedElsewhere: boolean;
    commanders: DeckCardSpec[];
    room: LobbyRoomSummary;
}

export interface LobbyOverview {
    rooms: LobbyRoomSummary[];
    rejoinable: RejoinableSessionSummary[];
}
