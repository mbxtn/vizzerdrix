import {
    type LogEntry,
    type LogKind,
    type LogMeta,
    type PlayerState,
    ZONE_LABELS,
} from './types';

export const MAX_LOG_ENTRIES = 250;
export const COALESCE_WINDOW_MS = 1500;
export const MAX_CHAT_LENGTH = 500;

let logSequence = 0;

export function nextLogId(now: number): string {
    logSequence = (logSequence + 1) % 1_000_000;
    return `log-${now}-${logSequence}`;
}

export function sanitizeChatText(raw: string): string {
    const collapsed = raw.replace(/[\r\n\t]+/g, ' ').trim();
    if (!collapsed) return '';
    return collapsed.length > MAX_CHAT_LENGTH
        ? `${collapsed.slice(0, MAX_CHAT_LENGTH)}...`
        : collapsed;
}

export function formatCardList(names: string[], maxListed = 2): string {
    if (names.length === 0) return '0 cards';
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    if (names.length <= maxListed) {
        return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
    }
    const listed = names.slice(0, maxListed).join(', ');
    const remaining = names.length - maxListed;
    return `${listed}, and ${remaining} other${remaining === 1 ? '' : 's'}`;
}

export function describeLogMeta(meta: LogMeta, playerName?: string): string {
    const actor = playerName || 'Player';
    switch (meta.type) {
        case 'draw':
            return `${actor} drew ${meta.count === 1 ? 'a card' : `${meta.count} cards`}`;
        case 'move_hidden_to_library':
            return `${actor} put ${meta.count === 1 ? 'a card' : `${meta.count} cards`} on the ${meta.position} of their library`;
        case 'move_cards': {
            const toLabel =
                meta.toZone === 'library' && meta.position
                    ? `${meta.position} of Library`
                    : ZONE_LABELS[meta.toZone];
            const fromLabel = ZONE_LABELS[meta.fromZone];
            return `${actor} moved ${formatCardList(meta.cardNames)} from ${fromLabel} to ${toLabel}`;
        }
        case 'tap_cards':
            return `${actor} ${meta.tapped ? 'tapped' : 'untapped'} ${formatCardList(meta.cardNames)}`;
        case 'flip_cards':
            return `${actor} flipped ${formatCardList(meta.cardNames)}`;
        case 'counters_delta': {
            const abs = Math.abs(meta.delta);
            const verb = meta.delta >= 0 ? 'added' : 'removed';
            const prep = meta.delta >= 0 ? 'to' : 'from';
            return `${actor} ${verb} ${abs} counter${abs === 1 ? '' : 's'} ${prep} ${meta.cardName} (${meta.finalCounters})`;
        }
        case 'counters_set':
            return `${actor} set counters on ${formatCardList(meta.cardNames)} to ${meta.value}`;
        case 'shuffle':
            return `${actor} shuffled their ${ZONE_LABELS[meta.zone].toLowerCase()}`;
        case 'spawn': {
            if (meta.tokenKind === 'copy') {
                return `${actor} created ${meta.count === 1 ? `a copy of ${meta.cardName}` : `${meta.count} copies of ${meta.cardName}`}`;
            }
            if (meta.tokenKind === 'related') {
                return `${actor} created ${meta.count === 1 ? `${meta.cardName} token` : `${meta.count}x ${meta.cardName} tokens`}`;
            }
            if (meta.tokenKind === 'trigger') {
                return `${actor} put ${meta.cardName} ability on the stack`;
            }
            return `${actor} created placeholder "${meta.cardName}"${meta.count > 1 ? ` (x${meta.count})` : ''}`;
        }
        case 'stack_ability':
            return `${actor} put ${meta.sourceName}${meta.label ? ` (${meta.label})` : ''} trigger on the stack`;
        case 'declare_attackers':
            return `${actor} attacked ${meta.defenderName} with ${formatCardList(meta.attackerNames, 3)}`;
        case 'assign_blockers':
            return `${actor} blocked ${meta.attackerName} with ${formatCardList(meta.blockerNames, 3)}`;
        case 'target_arrow':
            return `${actor} targeted ${meta.targetName} with ${meta.sourceName}`;
        case 'hand_reveal': {
            if (meta.publicCardNames && meta.publicCardNames.length > 0) {
                return `${actor} revealed ${formatCardList(meta.publicCardNames, 4)} from hand to everyone`;
            }
            const recipient = meta.toPlayerName || 'a player';
            return `${actor} privately showed ${meta.count === 1 ? 'a card' : `${meta.count} cards`} from hand to ${recipient}`;
        }
        case 'life': {
            const abs = Math.abs(meta.delta);
            const verb = meta.delta >= 0 ? 'gained' : 'lost';
            return `${actor} ${verb} ${abs} life (${meta.startLife} → ${meta.endLife})`;
        }
        case 'reset':
            return `${actor} reset their board and shuffled into their library`;
        case 'turn_order':
            return `Turn order set: ${meta.playerNames.join(' → ')}`;
        case 'turn_change':
            return `Turn ${meta.round}: ${meta.activePlayerName}'s turn`;
        case 'player_event': {
            switch (meta.subtype) {
                case 'joined':
                    return `${actor} joined the game`;
                case 'rejoined':
                    return `${actor} rejoined the game`;
                case 'disconnected':
                    return `${actor} disconnected`;
                case 'skipped':
                    return `Skipped disconnected player ${actor}'s turn`;
                case 'left':
                    return `${actor} left the game`;
            }
        }
        case 'room_visibility':
            return `${actor} made the room ${meta.isPublic ? 'public on Open Rooms' : 'private'}`;
        case 'chat':
            return '';
    }
}

export function createLogEntry(params: {
    now: number;
    kind: LogKind;
    meta: LogMeta;
    player?: Pick<PlayerState, 'id' | 'name' | 'color'>;
    textOverride?: string;
}): LogEntry {
    const { now, kind, meta, player, textOverride } = params;
    return {
        id: nextLogId(now),
        timestamp: now,
        playerId: player?.id,
        playerName: player?.name,
        playerColor: player?.color,
        kind,
        meta,
        text: textOverride ?? describeLogMeta(meta, player?.name),
    };
}

/**
 * Appends a log entry while coalescing rapid consecutive actions by the same player
 * within `windowMs` (default 1500ms). Mutates a copy of `log` and caps length at MAX_LOG_ENTRIES.
 */
export function appendAndCoalesceLog(
    log: LogEntry[],
    entry: LogEntry,
    windowMs = COALESCE_WINDOW_MS
): LogEntry[] {
    const result = [...log];
    const prev = result[result.length - 1];

    if (
        prev &&
        prev.playerId &&
        prev.playerId === entry.playerId &&
        Math.abs(entry.timestamp - prev.timestamp) <= windowMs
    ) {
        const merged = tryMergeLogEntries(prev, entry);
        if (merged === 'cancel') {
            // Net zero effect (e.g. +1 life then -1 life immediately)
            result.pop();
            return result;
        }
        if (merged) {
            result[result.length - 1] = merged;
            return result;
        }
    }

    result.push(entry);
    if (result.length > MAX_LOG_ENTRIES) {
        return result.slice(result.length - MAX_LOG_ENTRIES);
    }
    return result;
}

function dedupeNames(names: string[]): string[] {
    return names;
}

function tryMergeLogEntries(
    prev: LogEntry,
    next: LogEntry
): LogEntry | 'cancel' | null {
    const a = prev.meta;
    const b = next.meta;

    if (a.type === 'draw' && b.type === 'draw') {
        const meta: LogMeta = { type: 'draw', count: a.count + b.count };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    if (
        a.type === 'move_hidden_to_library' &&
        b.type === 'move_hidden_to_library' &&
        a.position === b.position
    ) {
        const meta: LogMeta = {
            type: 'move_hidden_to_library',
            position: a.position,
            count: a.count + b.count,
        };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    if (
        a.type === 'move_cards' &&
        b.type === 'move_cards' &&
        a.fromZone === b.fromZone &&
        a.toZone === b.toZone &&
        a.position === b.position
    ) {
        const meta: LogMeta = {
            type: 'move_cards',
            fromZone: a.fromZone,
            toZone: a.toZone,
            position: a.position,
            cardNames: dedupeNames([...a.cardNames, ...b.cardNames]),
        };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    if (a.type === 'life' && b.type === 'life') {
        const delta = b.endLife - a.startLife;
        if (delta === 0) {
            return 'cancel';
        }
        const meta: LogMeta = {
            type: 'life',
            startLife: a.startLife,
            endLife: b.endLife,
            delta,
        };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    if (
        a.type === 'counters_delta' &&
        b.type === 'counters_delta' &&
        a.cardId === b.cardId
    ) {
        const delta = a.delta + b.delta;
        if (delta === 0) {
            return 'cancel';
        }
        const meta: LogMeta = {
            type: 'counters_delta',
            cardId: a.cardId,
            cardName: a.cardName,
            delta,
            finalCounters: b.finalCounters,
        };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    if (
        a.type === 'spawn' &&
        b.type === 'spawn' &&
        a.tokenKind === b.tokenKind &&
        a.cardName === b.cardName
    ) {
        const meta: LogMeta = {
            type: 'spawn',
            tokenKind: a.tokenKind,
            cardName: a.cardName,
            count: a.count + b.count,
        };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    if (
        a.type === 'tap_cards' &&
        b.type === 'tap_cards' &&
        a.tapped === b.tapped
    ) {
        const uniqueNames = Array.from(new Set([...a.cardNames, ...b.cardNames]));
        const meta: LogMeta = {
            type: 'tap_cards',
            tapped: a.tapped,
            cardNames: uniqueNames,
        };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    if (
        a.type === 'hand_reveal' &&
        b.type === 'hand_reveal' &&
        a.toPlayerName === b.toPlayerName &&
        Boolean(a.publicCardNames) === Boolean(b.publicCardNames)
    ) {
        const mergedPublic =
            a.publicCardNames && b.publicCardNames
                ? [...a.publicCardNames, ...b.publicCardNames]
                : undefined;
        const meta: LogMeta = {
            type: 'hand_reveal',
            toPlayerName: a.toPlayerName,
            count: a.count + b.count,
            publicCardNames: mergedPublic,
        };
        return {
            ...prev,
            timestamp: next.timestamp,
            meta,
            text: describeLogMeta(meta, prev.playerName),
        };
    }

    return null;
}
