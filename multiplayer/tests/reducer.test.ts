import { describe, expect, it } from 'vitest';
import {
    addPlayerToGame,
    applyGameAction,
    createEmptyGame,
} from '@shared/reducer';

describe('shared reducer', () => {
    function setupTwoPlayerGame() {
        let game = createEmptyGame('pod-1');
        game = addPlayerToGame(game, {
            id: 'p1',
            name: 'Alice',
            commanders: [{ name: 'Atraxa', scryfallId: 'uuid-atraxa' }],
            library: [
                { name: 'Sol Ring', scryfallId: 'uuid-sol' },
                { name: 'Island', scryfallId: 'uuid-island' },
                { name: 'Swamp', scryfallId: 'uuid-swamp' },
            ],
            now: 1000,
            rng: () => 0.99, // deterministic no-swap order
        });
        game = addPlayerToGame(game, {
            id: 'p2',
            name: 'Bob',
            commanders: [{ name: 'Krenko', scryfallId: 'uuid-krenko' }],
            library: [{ name: 'Mountain', scryfallId: 'uuid-mtn' }],
            now: 1010,
            rng: () => 0.99,
        });
        return game;
    }

    it('initializes players with commanders, library, seats, and 40 life', () => {
        const game = setupTwoPlayerGame();
        const alice = game.players.p1;
        const bob = game.players.p2;

        expect(alice.seatIndex).toBe(0);
        expect(bob.seatIndex).toBe(1);
        expect(alice.life).toBe(40);
        expect(alice.zones.command).toHaveLength(1);
        expect(alice.zones.library).toHaveLength(3);

        const commander = alice.cards[alice.zones.command[0]];
        expect(commander.name).toBe('Atraxa');
        expect(commander.isCommander).toBe(true);
        expect(commander.scryfallId).toBe('uuid-atraxa');
    });

    it('preserves top vs bottom ordering on MOVE_CARDS to library', () => {
        let game = setupTwoPlayerGame();
        const alice = game.players.p1;
        const topCardId = alice.zones.library[alice.zones.library.length - 1];

        // Draw top card to hand
        game = applyGameAction(
            game,
            'p1',
            { type: 'MOVE_CARDS', cardIds: [topCardId], toZone: 'hand' },
            { now: 2000, seq: 1 }
        );
        expect(game.players.p1.zones.hand).toEqual([topCardId]);
        expect(game.ackSeq.p1).toBe(1);

        // Send card from hand to bottom of library (index 0)
        game = applyGameAction(
            game,
            'p1',
            {
                type: 'MOVE_CARDS',
                cardIds: [topCardId],
                toZone: 'library',
                position: 'bottom',
            },
            { now: 2100, seq: 2 }
        );
        expect(game.players.p1.zones.library[0]).toBe(topCardId);
    });

    it('resets tapped, counters, and flipped when leaving battlefield and vaporizes tokens', () => {
        let game = setupTwoPlayerGame();
        const cmdId = game.players.p1.zones.command[0];

        // Cast commander to battlefield at (2.5, 1.5) card units
        game = applyGameAction(game, 'p1', {
            type: 'MOVE_CARDS',
            cardIds: [cmdId],
            toZone: 'battlefield',
            coords: { [cmdId]: { x: 2.5, y: 1.5 } },
        });
        expect(game.players.p1.cards[cmdId].x).toBe(2.5);
        expect(game.players.p1.cards[cmdId].y).toBe(1.5);

        // Tap, flip, and add counters
        game = applyGameAction(game, 'p1', {
            type: 'TAP_CARDS',
            cardIds: [cmdId],
            tapped: true,
        });
        game = applyGameAction(game, 'p1', {
            type: 'FLIP_CARDS',
            cardIds: [cmdId],
        });
        game = applyGameAction(game, 'p1', {
            type: 'SET_COUNTERS',
            cardIds: [cmdId],
            mode: 'delta',
            value: 3,
        });

        expect(game.players.p1.cards[cmdId].tapped).toBe(true);
        expect(game.players.p1.cards[cmdId].flipped).toBe(true);
        expect(game.players.p1.cards[cmdId].counters).toBe(3);

        // Spawn a token copy on battlefield
        game = applyGameAction(game, 'p1', {
            type: 'SPAWN_CARDS',
            specs: [
                {
                    id: 'tok-1',
                    name: 'Atraxa',
                    scryfallId: 'uuid-atraxa',
                    tokenKind: 'copy',
                    x: 3,
                    y: 1.5,
                },
            ],
        });
        expect(game.players.p1.cards['tok-1']).toBeDefined();

        // Move both commander and token to graveyard
        game = applyGameAction(game, 'p1', {
            type: 'MOVE_CARDS',
            cardIds: [cmdId, 'tok-1'],
            toZone: 'graveyard',
        });

        // Token is deleted; commander resets state in graveyard
        expect(game.players.p1.cards['tok-1']).toBeUndefined();
        expect(game.players.p1.zones.graveyard).toEqual([cmdId]);
        expect(game.players.p1.cards[cmdId].tapped).toBe(false);
        expect(game.players.p1.cards[cmdId].flipped).toBe(false);
        expect(game.players.p1.cards[cmdId].counters).toBe(0);
    });

    it('manages turn order, turn advancement, disconnected player skipping, and round counter', () => {
        let game = setupTwoPlayerGame();

        game = applyGameAction(
            game,
            'p1',
            { type: 'PICK_TURN_ORDER' },
            { rng: () => 0.99 }
        );
        expect(game.turnOrderSet).toBe(true);
        expect(game.turnOrder).toEqual(['p1', 'p2']);
        expect(game.currentTurnIndex).toBe(0);
        expect(game.round).toBe(1);

        // Non-active player trying to end turn is ignored
        const ignored = applyGameAction(game, 'p2', { type: 'END_TURN' });
        expect(ignored.currentTurnIndex).toBe(0);

        // p1 ends turn -> p2 active
        game = applyGameAction(game, 'p1', { type: 'END_TURN' });
        expect(game.currentTurnIndex).toBe(1);
        expect(game.round).toBe(1);

        // p2 ends turn -> wraps to p1 and increments round to 2
        game = applyGameAction(game, 'p2', { type: 'END_TURN' });
        expect(game.currentTurnIndex).toBe(0);
        expect(game.round).toBe(2);

        // Disconnect p2, then p1 ends turn -> skips p2 and wraps to p1 at round 3
        game.players.p2.isConnected = false;
        game = applyGameAction(game, 'p1', { type: 'END_TURN' });
        expect(game.currentTurnIndex).toBe(0);
        expect(game.round).toBe(3);
    });

    it('RESET_PLAYER removes tokens, returns commanders to command zone, and resets life', () => {
        let game = setupTwoPlayerGame();
        const cmdId = game.players.p1.zones.command[0];
        const libCardId = game.players.p1.zones.library[0];

        game = applyGameAction(game, 'p1', {
            type: 'MOVE_CARDS',
            cardIds: [cmdId, libCardId],
            toZone: 'battlefield',
        });
        game = applyGameAction(game, 'p1', {
            type: 'SPAWN_CARDS',
            specs: [{ id: 'tok-9', name: 'Zombie', tokenKind: 'placeholder', x: 1, y: 1 }],
        });
        game = applyGameAction(game, 'p1', { type: 'ADJUST_LIFE', delta: -12 });
        expect(game.players.p1.life).toBe(28);

        game = applyGameAction(game, 'p1', { type: 'RESET_PLAYER' });
        const alice = game.players.p1;
        expect(alice.life).toBe(40);
        expect(alice.cards['tok-9']).toBeUndefined();
        expect(alice.zones.battlefield).toHaveLength(0);
        expect(alice.zones.command).toEqual([cmdId]);
        expect(alice.zones.library).toHaveLength(3);
    });

    it('flips both regular cards and battlefield tokens, while preventing flips inside library', () => {
        let game = setupTwoPlayerGame();
        const libCardId = game.players.p1.zones.library[0];
        const cmdId = game.players.p1.zones.command[0];

        // Library cards do not flip
        game = applyGameAction(game, 'p1', {
            type: 'FLIP_CARDS',
            cardIds: [libCardId],
        });
        expect(game.players.p1.cards[libCardId].flipped).toBe(false);

        // Regular card & token copy on battlefield both toggle flipped cleanly
        game = applyGameAction(game, 'p1', {
            type: 'MOVE_CARDS',
            cardIds: [cmdId],
            toZone: 'battlefield',
        });
        game = applyGameAction(game, 'p1', {
            type: 'SPAWN_CARDS',
            specs: [
                {
                    id: 'tok-copy',
                    name: 'Glasspool Mimic',
                    tokenKind: 'copy',
                    x: 1,
                    y: 1,
                },
            ],
        });

        game = applyGameAction(game, 'p1', {
            type: 'FLIP_CARDS',
            cardIds: [cmdId, 'tok-copy'],
        });
        expect(game.players.p1.cards[cmdId].flipped).toBe(true);
        expect(game.players.p1.cards['tok-copy'].flipped).toBe(true);

        game = applyGameAction(game, 'p1', {
            type: 'FLIP_CARDS',
            cardIds: [cmdId, 'tok-copy'],
        });
        expect(game.players.p1.cards[cmdId].flipped).toBe(false);
        expect(game.players.p1.cards['tok-copy'].flipped).toBe(false);
    });

    it('manages LIFO shared stack, trigger abilities, target arrows, and automatic pruning on resolution', () => {
        let game = setupTwoPlayerGame();
        const aliceCmd = game.players.p1.zones.command[0];
        const bobCard = game.players.p2.zones.library[0];

        // Move Bob's card to hand, then Alice casts Atraxa to Stack
        game = applyGameAction(game, 'p2', {
            type: 'MOVE_CARDS',
            cardIds: [bobCard],
            toZone: 'hand',
        });
        game = applyGameAction(game, 'p1', {
            type: 'MOVE_CARDS',
            cardIds: [aliceCmd],
            toZone: 'stack',
        });

        // Bob responds on the stack and targets Alice's spell on the stack
        game = applyGameAction(game, 'p2', {
            type: 'MOVE_CARDS',
            cardIds: [bobCard],
            toZone: 'stack',
        });
        game = applyGameAction(game, 'p2', {
            type: 'ADD_TARGET_ARROW',
            arrowId: 'arr-1',
            fromCardId: bobCard,
            to: { kind: 'card', cardId: aliceCmd, ownerId: 'p1' },
        });

        // Alice puts an ability trigger on top of the stack
        game = applyGameAction(game, 'p1', {
            type: 'PUSH_ABILITY_TO_STACK',
            sourceCardId: aliceCmd,
            abilityCardId: 'trig-1',
            label: 'Ward',
        });

        expect(game.stack).toEqual([
            { cardId: aliceCmd, ownerId: 'p1' },
            { cardId: bobCard, ownerId: 'p2' },
            { cardId: 'trig-1', ownerId: 'p1' },
        ]);
        expect(game.players.p1.cards['trig-1'].displayName).toBe(
            'Atraxa (Ward)'
        );
        expect(game.arrows).toHaveLength(1);

        // Resolve trigger -> temporary trigger token is deleted and popped from stack
        game = applyGameAction(game, 'p1', {
            type: 'MOVE_CARDS',
            cardIds: ['trig-1'],
            toZone: 'graveyard',
        });
        expect(game.players.p1.cards['trig-1']).toBeUndefined();
        expect(game.stack).toHaveLength(2);

        // Resolve Bob's stack card to graveyard -> automatically prunes Bob's target arrow
        game = applyGameAction(game, 'p2', {
            type: 'MOVE_CARDS',
            cardIds: [bobCard],
            toZone: 'graveyard',
        });
        expect(game.stack).toEqual([{ cardId: aliceCmd, ownerId: 'p1' }]);
        expect(game.arrows).toHaveLength(0);
    });

    it('tracks attackers, single/multi blockers, zone-exit pruning, and END_TURN combat cleanup', () => {
        let game = setupTwoPlayerGame();
        const a1 = game.players.p1.zones.command[0];
        const a2 = game.players.p1.zones.library[0];
        const b1 = game.players.p2.zones.command[0];
        const b2 = game.players.p2.zones.library[0];

        // Put creatures onto both battlefields and set turn order
        game = applyGameAction(game, 'p1', {
            type: 'MOVE_CARDS',
            cardIds: [a1, a2],
            toZone: 'battlefield',
        });
        game = applyGameAction(game, 'p2', {
            type: 'MOVE_CARDS',
            cardIds: [b1, b2],
            toZone: 'battlefield',
        });
        game = applyGameAction(
            game,
            'p1',
            { type: 'PICK_TURN_ORDER' },
            { rng: () => 0.99 }
        );

        // Alice declares a1 and a2 attacking Bob (auto-tapping both)
        game = applyGameAction(game, 'p1', {
            type: 'DECLARE_ATTACKERS',
            attackerCardIds: [a1, a2],
            defenderPlayerId: 'p2',
            tapAttackers: true,
        });
        expect(game.players.p1.cards[a1].tapped).toBe(true);
        expect(game.players.p1.cards[a2].tapped).toBe(true);
        expect(Object.keys(game.combat)).toEqual([a1, a2]);

        // Bob double-blocks a1 with b1 and b2
        game = applyGameAction(game, 'p2', {
            type: 'ASSIGN_BLOCKERS',
            blockerCardIds: [b1, b2],
            attackerCardId: a1,
        });
        expect(game.combat[a1].blockerRefs.map((b) => b.cardId)).toEqual([
            b1,
            b2,
        ]);

        // Bob moves b2 to block a2 instead (default non-additive moves b2 off a1)
        game = applyGameAction(game, 'p2', {
            type: 'ASSIGN_BLOCKERS',
            blockerCardIds: [b2],
            attackerCardId: a2,
        });
        expect(game.combat[a1].blockerRefs.map((b) => b.cardId)).toEqual([b1]);
        expect(game.combat[a2].blockerRefs.map((b) => b.cardId)).toEqual([b2]);

        // b1 dies (moves to graveyard) -> automatically pruned from a1's blockers
        game = applyGameAction(game, 'p2', {
            type: 'MOVE_CARDS',
            cardIds: [b1],
            toZone: 'graveyard',
        });
        expect(game.combat[a1].blockerRefs).toEqual([]);

        // Alice ends turn -> combat and target arrows auto-clear
        game = applyGameAction(game, 'p1', { type: 'END_TURN' });
        expect(game.combat).toEqual({});
    });
});
