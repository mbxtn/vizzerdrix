import type {
    ArrowTarget,
    CardId,
    DeckCardSpec,
    GameState,
    HandRevealPayload,
    LobbyOverview,
    PlayerId,
    Point,
    RejoinCandidateCheck,
    TokenKind,
    Zone,
} from './types';

export interface Success<T> {
    status: 'success';
    value: T;
}

export interface Failure {
    status: 'error';
    message: string;
    code?: number;
}

export type StatusOr<T> = Success<T> | Failure;

export interface SpawnCardSpec {
    id?: CardId;
    name: string;
    displayName?: string;
    scryfallId?: string;
    tokenKind: TokenKind;
    x: number;
    y: number;
    flipped?: boolean;
}

export type GameAction =
    | {
          type: 'MOVE_CARDS';
          cardIds: CardId[];
          toZone: Zone;
          position?: 'top' | 'bottom';
          coords?: Record<CardId, Point>;
          fromHandCascade?: boolean;
      }
    | {
          type: 'TAP_CARDS';
          cardIds: CardId[];
          tapped: boolean;
      }
    | {
          type: 'FLIP_CARDS';
          cardIds: CardId[];
      }
    | {
          type: 'SET_COUNTERS';
          cardIds: CardId[];
          mode: 'delta' | 'set';
          value: number;
      }
    | {
          type: 'SHUFFLE_ZONE';
          zone: Zone;
      }
    | {
          type: 'SPAWN_CARDS';
          specs: SpawnCardSpec[];
      }
    | {
          type: 'PUSH_ABILITY_TO_STACK';
          sourceCardId: CardId;
          abilityCardId?: CardId;
          label?: string;
      }
    | {
          type: 'DECLARE_ATTACKERS';
          attackerCardIds: CardId[];
          defenderPlayerId: PlayerId;
          defenderCardId?: CardId;
          tapAttackers?: boolean;
      }
    | {
          type: 'REMOVE_ATTACKERS';
          attackerCardIds: CardId[];
      }
    | {
          type: 'ASSIGN_BLOCKERS';
          blockerCardIds: CardId[];
          attackerCardId: CardId;
          additive?: boolean;
      }
    | {
          type: 'REMOVE_BLOCKERS';
          blockerCardIds: CardId[];
          attackerCardId?: CardId;
      }
    | {
          type: 'CLEAR_COMBAT';
      }
    | {
          type: 'ADD_TARGET_ARROW';
          arrowId?: string;
          fromCardId: CardId;
          to: ArrowTarget;
      }
    | {
          type: 'CLEAR_TARGET_ARROWS';
          fromCardIds?: CardId[];
          arrowId?: string;
      }
    | {
          type: 'ADJUST_LIFE';
          delta?: number;
          absolute?: number;
      }
    | {
          type: 'SET_SELECTION';
          cardIds: CardId[];
      }
    | {
          type: 'PICK_TURN_ORDER';
      }
    | {
          type: 'END_TURN';
      }
    | {
          type: 'RESET_PLAYER';
      }
    | {
          type: 'SET_ROOM_PUBLIC';
          isPublic: boolean;
      }
    | {
          type: 'SEND_CHAT';
          message: string;
      };

export interface JoinGameRequest {
    roomName: string;
    displayName: string;
    commanders: DeckCardSpec[];
    library: DeckCardSpec[];
}

export interface JoinGameResponse {
    game: GameState;
    playerId: PlayerId;
    sessionToken: string;
}

export interface RejoinGameRequest {
    roomName: string;
    playerId?: PlayerId;
    sessionToken?: string;
    displayName?: string;
}

export interface RejoinGameResponse {
    game: GameState;
    playerId: PlayerId;
    sessionToken: string;
}

export interface DispatchActionEnvelope {
    seq: number;
    action: GameAction;
}

export interface DispatchActionAck {
    stateVersion: number;
    ackSeq: number;
}

export interface SelectionBroadcast {
    playerId: PlayerId;
    selectedCardIds: CardId[];
    stateVersion: number;
}

export interface RevealHandCardsRequest {
    cardIds: CardId[];
    to: PlayerId | 'all';
}

export interface ServerToClientEvents {
    stateUpdate: (game: GameState) => void;
    selectionUpdate: (payload: SelectionBroadcast) => void;
    handCardsRevealed: (payload: HandRevealPayload) => void;
    lobbyChanged: () => void;
}

export interface ClientToServerEvents {
    joinGame: (
        req: JoinGameRequest,
        onResult: (res: StatusOr<JoinGameResponse>) => void
    ) => void;
    rejoinGame: (
        req: RejoinGameRequest,
        onResult: (res: StatusOr<RejoinGameResponse>) => void
    ) => void;
    canRejoin: (
        req: RejoinGameRequest,
        onResult: (canRejoin: boolean) => void
    ) => void;
    getLobbyOverview: (
        candidates: RejoinCandidateCheck[],
        onResult: (overview: LobbyOverview) => void
    ) => void;
    dispatchAction: (
        envelope: DispatchActionEnvelope,
        onResult?: (res: StatusOr<DispatchActionAck>) => void
    ) => void;
    revealHandCards: (
        req: RevealHandCardsRequest,
        onResult: (res: StatusOr<HandRevealPayload>) => void
    ) => void;
    leaveGame: (onResult?: () => void) => void;
}

export interface InterServerEvents {
    ping: () => void;
}

export interface SocketData {
    roomName?: string;
    playerId?: PlayerId;
}
