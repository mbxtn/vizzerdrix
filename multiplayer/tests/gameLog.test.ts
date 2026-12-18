import { describe, expect, it } from 'vitest';
import { addPlayerToGame, applyGameAction, createEmptyGame } from '@shared/reducer';

describe('coalescing game log', () => {
    function setupSinglePlayer() {
        const game = createEmptyGame('log-room');
        return addPlayerToGame(game, {
            id: 'p1',
            name: 'Alice',
            commanders: [{ name: 'Vizzerdrix' }],
            library: [
                { name: 'Island 1' },
                { name: 'Island 2' },
                { name: 'Island 3' },
                { name: 'Sol Ring' },
                { name: 'Arcane Signet' },
            ],
            now: 1000,
            rng: () => 0.99,
        });
    }

    it('coalesces rapid draws and hides card names from library to hand', () => {
        let game = setupSinglePlayer();
        const ids = [...game.players.p1.zones.library].reverse().slice(0, 3);

        game = applyGameAction(
            game,
            'p1',
            { type: 'MOVE_CARDS', cardIds: [ids[0]], toZone: 'hand' },
            { now: 2000 }
        );
        game = applyGameAction(
            game,
            'p1',
            { type: 'MOVE_CARDS', cardIds: [ids[1]], toZone: 'hand' },
            { now: 2300 }
        );
        game = applyGameAction(
            game,
            'p1',
            { type: 'MOVE_CARDS', cardIds: [ids[2]], toZone: 'hand' },
            { now: 2600 }
        );

        const last = game.log[game.log.length - 1];
        expect(last.text).toBe('Alice drew 3 cards');
        expect(last.text).not.toContain('Sol Ring');
        expect(last.text).not.toContain('Arcane Signet');
    });

    it('coalesces rapid life adjustments and cancels net-zero changes', () => {
        let game = setupSinglePlayer();
        const initialLogLen = game.log.length;

        game = applyGameAction(game, 'p1', { type: 'ADJUST_LIFE', delta: -1 }, { now: 3000 });
        game = applyGameAction(game, 'p1', { type: 'ADJUST_LIFE', delta: -1 }, { now: 3200 });
        game = applyGameAction(game, 'p1', { type: 'ADJUST_LIFE', delta: -3 }, { now: 3500 });

        expect(game.log).toHaveLength(initialLogLen + 1);
        expect(game.log[game.log.length - 1].text).toBe('Alice lost 5 life (40 → 35)');

        // Undo back to 40 within coalescing window cancels the entry completely
        game = applyGameAction(game, 'p1', { type: 'ADJUST_LIFE', delta: 5 }, { now: 3900 });
        expect(game.log).toHaveLength(initialLogLen);
    });

    it('suppresses battlefield-to-battlefield repositioning from game log', () => {
        let game = setupSinglePlayer();
        const cmdId = game.players.p1.zones.command[0];

        game = applyGameAction(
            game,
            'p1',
            {
                type: 'MOVE_CARDS',
                cardIds: [cmdId],
                toZone: 'battlefield',
                coords: { [cmdId]: { x: 1, y: 1 } },
            },
            { now: 4000 }
        );
        const logCountAfterCast = game.log.length;

        // Repositioning on battlefield does not add log spam
        game = applyGameAction(
            game,
            'p1',
            {
                type: 'MOVE_CARDS',
                cardIds: [cmdId],
                toZone: 'battlefield',
                coords: { [cmdId]: { x: 4, y: 2 } },
            },
            { now: 4500 }
        );
        expect(game.log).toHaveLength(logCountAfterCast);
    });

    it('sanitizes and appends chat messages without coalescing', () => {
        let game = setupSinglePlayer();
        game = applyGameAction(
            game,
            'p1',
            { type: 'SEND_CHAT', message: '  Good luck everyone!  ' },
            { now: 5000 }
        );
        const last = game.log[game.log.length - 1];
        expect(last.kind).toBe('chat');
        expect(last.text).toBe('Good luck everyone!');
    });
});
