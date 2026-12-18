import type { ClientStore } from '@client-core/clientStore';
import type { CardId, PlayerId } from '@shared/types';

export type ActiveInteractionMode =
    | { kind: 'idle' }
    | { kind: 'attack'; attackerIds: CardId[] }
    | { kind: 'block'; blockerIds: CardId[] }
    | { kind: 'target'; fromCardId: CardId };

export class InteractionModeController {
    private readonly store: ClientStore;
    private readonly showMessage: (msg: string) => void;
    private readonly bannerEl: HTMLElement | null;

    private mode: ActiveInteractionMode = { kind: 'idle' };
    private pointer: { x: number; y: number } | null = null;
    private isAltDragging = false;
    private listeners = new Set<(reason: 'mode' | 'pointer') => void>();

    constructor(store: ClientStore, showMessage: (msg: string) => void) {
        this.store = store;
        this.showMessage = showMessage;
        this.bannerEl = document.getElementById('interaction-mode-banner');

        this.bindGlobalPointerTracking();
    }

    onChange(fn: (reason: 'mode' | 'pointer') => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    private emit(reason: 'mode' | 'pointer' = 'mode'): void {
        if (reason === 'mode') {
            this.renderBanner();
        }
        for (const fn of this.listeners) {
            fn(reason);
        }
    }

    getMode(): ActiveInteractionMode {
        return this.mode;
    }

    isActive(): boolean {
        return this.mode.kind !== 'idle';
    }

    getPointer(): { x: number; y: number } | null {
        return this.pointer;
    }

    startAttackMode(attackerIds: CardId[]): void {
        const me = this.store.getMyPlayer();
        const game = this.store.getGame();
        if (!me || !game) return;

        const validIds = attackerIds.filter(
            (id) => me.cards[id]?.zone === 'battlefield'
        );
        if (validIds.length === 0) {
            this.showMessage(
                'Select one or more cards on your battlefield to declare attackers.'
            );
            return;
        }

        const opponents = Object.keys(game.players).filter(
            (pid) => pid !== me.id
        );
        if (opponents.length === 0) {
            this.showMessage(
                'At least one opponent must be in the room to declare attackers.'
            );
            return;
        }

        // In a 1v1 game with only 1 opponent (and if not holding Alt to aim at a Planeswalker),
        // still allow clicking the opponent tab OR Planeswalker, OR wait: showing the picker mode
        // lets you attack either the opponent OR their Planeswalker/Battle!
        this.mode = { kind: 'attack', attackerIds: validIds };
        this.isAltDragging = false;
        this.emit();
    }

    startBlockMode(blockerIds: CardId[]): void {
        const me = this.store.getMyPlayer();
        const game = this.store.getGame();
        if (!me || !game) return;

        const validIds = blockerIds.filter(
            (id) => me.cards[id]?.zone === 'battlefield'
        );
        if (validIds.length === 0) {
            this.showMessage(
                'Select one or more creatures on your battlefield to assign blockers.'
            );
            return;
        }

        if (Object.keys(game.combat ?? {}).length === 0) {
            this.showMessage('No attackers are currently declared.');
            return;
        }

        this.mode = { kind: 'block', blockerIds: validIds };
        this.isAltDragging = false;
        this.emit();
    }

    startTargetMode(fromCardId: CardId, viaAltDrag = false): void {
        const me = this.store.getMyPlayer();
        const card = me?.cards[fromCardId];
        if (!card || (card.zone !== 'battlefield' && card.zone !== 'stack')) {
            this.showMessage(
                'Select a card on your battlefield or on the Stack to point a target arrow.'
            );
            return;
        }

        this.mode = { kind: 'target', fromCardId };
        this.isAltDragging = viaAltDrag;
        this.emit();
    }

    cancel(): void {
        if (this.mode.kind === 'idle') return;
        this.mode = { kind: 'idle' };
        this.isAltDragging = false;
        this.emit();
    }

    completeAttackOnPlayer(
        defenderPlayerId: PlayerId,
        keepUntapped = false
    ): boolean {
        if (this.mode.kind !== 'attack') return false;
        const myId = this.store.getMyPlayerId();
        if (!myId || defenderPlayerId === myId) return false;

        this.store.dispatch({
            type: 'DECLARE_ATTACKERS',
            attackerCardIds: this.mode.attackerIds,
            defenderPlayerId,
            tapAttackers: !keepUntapped,
        });
        this.cancel();
        return true;
    }

    completeAttackOnCard(
        defenderPlayerId: PlayerId,
        defenderCardId: CardId,
        keepUntapped = false
    ): boolean {
        if (this.mode.kind !== 'attack') return false;
        const myId = this.store.getMyPlayerId();
        if (!myId || defenderPlayerId === myId) return false;

        this.store.dispatch({
            type: 'DECLARE_ATTACKERS',
            attackerCardIds: this.mode.attackerIds,
            defenderPlayerId,
            defenderCardId,
            tapAttackers: !keepUntapped,
        });
        this.cancel();
        return true;
    }

    completeBlockOnAttacker(attackerCardId: CardId, additive = false): boolean {
        if (this.mode.kind !== 'block') return false;
        this.store.dispatch({
            type: 'ASSIGN_BLOCKERS',
            blockerCardIds: this.mode.blockerIds,
            attackerCardId,
            additive,
        });
        this.cancel();
        return true;
    }

    completeTargetOnPlayer(playerId: PlayerId): boolean {
        if (this.mode.kind !== 'target') return false;
        this.store.dispatch({
            type: 'ADD_TARGET_ARROW',
            arrowId: `arr-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            fromCardId: this.mode.fromCardId,
            to: { kind: 'player', playerId },
        });
        this.cancel();
        return true;
    }

    completeTargetOnCard(cardId: CardId, ownerId: PlayerId): boolean {
        if (this.mode.kind !== 'target') return false;
        const myId = this.store.getMyPlayerId();
        if (ownerId === myId && cardId === this.mode.fromCardId) {
            return false;
        }
        this.store.dispatch({
            type: 'ADD_TARGET_ARROW',
            arrowId: `arr-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            fromCardId: this.mode.fromCardId,
            to: { kind: 'card', cardId, ownerId },
        });
        this.cancel();
        return true;
    }

    private bindGlobalPointerTracking(): void {
        // Alt+MouseDown on an owned battlefield/stack card initiates quick Alt-Drag target arrow
        document.addEventListener(
            'mousedown',
            (e) => {
                if (!e.altKey || e.button !== 0) return;
                const target = e.target as HTMLElement | null;
                const cardEl = target?.closest('.card') as HTMLElement | null;
                if (!cardEl?.dataset.id) return;

                const me = this.store.getMyPlayer();
                const cid = cardEl.dataset.id;
                const owned = me?.cards[cid];
                if (
                    owned &&
                    (owned.zone === 'battlefield' || owned.zone === 'stack')
                ) {
                    e.preventDefault();
                    e.stopPropagation();
                    this.pointer = { x: e.clientX, y: e.clientY };
                    this.startTargetMode(cid, true);
                }
            },
            true
        );

        document.addEventListener('mousemove', (e) => {
            if (this.mode.kind === 'idle') return;
            this.pointer = { x: e.clientX, y: e.clientY };
            this.emit('pointer');
        });

        document.addEventListener(
            'mouseup',
            (e) => {
                if (!this.isAltDragging || this.mode.kind !== 'target') return;
                this.isAltDragging = false;

                const hit = document.elementFromPoint(
                    e.clientX,
                    e.clientY
                ) as HTMLElement | null;
                if (!hit) {
                    this.cancel();
                    return;
                }

                const tabEl = hit.closest(
                    '[data-player-tab-id]'
                ) as HTMLElement | null;
                if (tabEl?.dataset.playerTabId) {
                    this.completeTargetOnPlayer(tabEl.dataset.playerTabId);
                    return;
                }

                const cardEl = hit.closest('.card') as HTMLElement | null;
                if (cardEl?.dataset.id) {
                    const found = this.store.findCardGlobal(cardEl.dataset.id);
                    if (
                        found &&
                        !(
                            found.ownerId === this.store.getMyPlayerId() &&
                            found.card.id === this.mode.fromCardId
                        )
                    ) {
                        this.completeTargetOnCard(found.card.id, found.ownerId);
                        return;
                    }
                }

                // Released on empty space during Alt+drag -> cancel cleanly
                this.cancel();
            },
            true
        );
    }

    private renderBanner(): void {
        if (!this.bannerEl) return;
        if (this.mode.kind === 'idle') {
            this.bannerEl.classList.add('hidden');
            this.bannerEl.innerHTML = '';
            return;
        }

        this.bannerEl.classList.remove('hidden');
        this.bannerEl.innerHTML = '';

        const pill = document.createElement('div');
        pill.className =
            'flex items-center gap-3 px-4 py-2 rounded-full shadow-2xl border text-xs font-medium backdrop-blur-md ';

        const me = this.store.getMyPlayer();

        if (this.mode.kind === 'attack') {
            pill.className +=
                'bg-red-950/90 border-red-400/70 text-red-100';
            const count = this.mode.attackerIds.length;
            const txt = document.createElement('span');
            txt.textContent = `⚔ Attacking with ${count} creature${count === 1 ? '' : 's'} — Click an opponent's Tab (or Planeswalker) · Shift+Click for Vigilance`;
            pill.appendChild(txt);
        } else if (this.mode.kind === 'block') {
            pill.className +=
                'bg-cyan-950/90 border-cyan-400/70 text-cyan-100';
            const count = this.mode.blockerIds.length;
            const txt = document.createElement('span');
            txt.textContent = `🛡 Blocking with ${count} creature${count === 1 ? '' : 's'} — Click an Incoming Attacker card (Shift+Click to multi-block)`;
            pill.appendChild(txt);
        } else if (this.mode.kind === 'target') {
            pill.className +=
                'bg-amber-950/90 border-amber-400/70 text-amber-100';
            const cardName =
                me?.cards[this.mode.fromCardId]?.displayName ||
                me?.cards[this.mode.fromCardId]?.name ||
                'Card';
            const txt = document.createElement('span');
            txt.textContent = `🎯 Targeting from ${cardName} — Click any card or 🎯 Player pill on a tab`;
            pill.appendChild(txt);
        }

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className =
            'px-2 py-0.5 rounded-full bg-black/40 hover:bg-black/70 text-white font-semibold border border-white/20 transition-colors';
        cancelBtn.textContent = 'Cancel (Esc)';
        cancelBtn.addEventListener('click', () => this.cancel());
        pill.appendChild(cancelBtn);

        this.bannerEl.appendChild(pill);
    }
}
