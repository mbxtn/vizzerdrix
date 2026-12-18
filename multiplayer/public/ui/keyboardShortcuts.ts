import type { ClientStore } from '@client-core/clientStore';
import type { CardState } from '@shared/types';
import type { ContextMenuController } from './contextMenu';
import type { HandRevealToastView } from './handRevealToast';
import type { InteractionModeController } from './interactionMode';
import type { TokenSpawner } from './tokenSpawner';
import type { ZoneBrowserPanel } from './zoneBrowserPanel';

export class KeyboardShortcuts {
    private readonly store: ClientStore;
    private readonly tokenSpawner: TokenSpawner;
    private readonly contextMenu: ContextMenuController;
    private readonly zoneBrowser: ZoneBrowserPanel;
    private readonly interactionMode: InteractionModeController;
    private readonly handRevealToast?: HandRevealToastView;

    constructor(params: {
        store: ClientStore;
        tokenSpawner: TokenSpawner;
        contextMenu: ContextMenuController;
        zoneBrowser: ZoneBrowserPanel;
        interactionMode: InteractionModeController;
        handRevealToast?: HandRevealToastView;
    }) {
        this.store = params.store;
        this.tokenSpawner = params.tokenSpawner;
        this.contextMenu = params.contextMenu;
        this.zoneBrowser = params.zoneBrowser;
        this.interactionMode = params.interactionMode;
        this.handRevealToast = params.handRevealToast;

        document.addEventListener('keydown', (e) => this.handleKeyDown(e));
    }

    private isTypingInInput(target: EventTarget | null): boolean {
        const el = target as HTMLElement | null;
        if (!el) return false;
        return (
            el.tagName === 'INPUT' ||
            el.tagName === 'TEXTAREA' ||
            el.tagName === 'SELECT' ||
            el.isContentEditable
        );
    }

    private resolveOwnedTargets(): CardState[] {
        const me = this.store.getMyPlayer();
        if (!me) return [];

        const ownedSelected = me.selectedCardIds
            .map((id) => me.cards[id])
            .filter(
                (c): c is CardState =>
                    Boolean(c) &&
                    (c.zone === 'battlefield' || c.zone === 'hand')
            );

        if (ownedSelected.length > 0) {
            return ownedSelected;
        }

        const hoveredId = this.store.getHoveredCardId();
        if (hoveredId && me.cards[hoveredId]) {
            const c = me.cards[hoveredId];
            if (
                c.zone === 'battlefield' ||
                c.zone === 'hand' ||
                c.zone === 'stack' ||
                c.zone === 'command'
            ) {
                return [c];
            }
        }

        return [];
    }

    private handleKeyDown(e: KeyboardEvent): void {
        if (this.isTypingInInput(e.target)) return;
        if (!this.store.getGame() || !this.store.getMyPlayerId()) return;

        if (e.code === 'Escape') {
            this.contextMenu.hideAll();
            if (this.interactionMode.isActive()) {
                this.interactionMode.cancel();
                return;
            }
            if (this.zoneBrowser.isOpen()) {
                this.zoneBrowser.close();
                return;
            }
            if (this.handRevealToast?.hasOpenReceivedReveals()) {
                this.handRevealToast.dismissLatestReceived();
                return;
            }
            if ((this.store.getMyPlayer()?.selectedCardIds.length ?? 0) > 0) {
                this.store.dispatch({ type: 'SET_SELECTION', cardIds: [] });
            }
            return;
        }

        const targets = this.resolveOwnedTargets();

        if (e.code === 'KeyR' && targets.length > 0) {
            const handCards = targets.filter((c) => c.zone === 'hand');
            if (handCards.length > 0) {
                e.preventDefault();
                this.contextMenu.openHandRevealPicker(handCards);
            }
            return;
        }

        if (e.code === 'KeyA') {
            if (this.interactionMode.getMode().kind === 'attack') {
                e.preventDefault();
                this.interactionMode.cancel();
                return;
            }
            const bfIds = targets
                .filter((c) => c.zone === 'battlefield')
                .map((c) => c.id);
            if (bfIds.length > 0) {
                e.preventDefault();
                this.interactionMode.startAttackMode(bfIds);
            }
            return;
        }

        if (e.code === 'KeyB') {
            if (this.interactionMode.getMode().kind === 'block') {
                e.preventDefault();
                this.interactionMode.cancel();
                return;
            }
            const bfIds = targets
                .filter((c) => c.zone === 'battlefield')
                .map((c) => c.id);
            if (bfIds.length > 0) {
                e.preventDefault();
                this.interactionMode.startBlockMode(bfIds);
            }
            return;
        }

        if (e.code === 'KeyT') {
            if (this.interactionMode.getMode().kind === 'target') {
                e.preventDefault();
                this.interactionMode.cancel();
                return;
            }
            const source = targets.find(
                (c) => c.zone === 'stack' || c.zone === 'battlefield'
            );
            if (source) {
                e.preventDefault();
                this.interactionMode.startTargetMode(source.id);
            }
            return;
        }

        if (e.code === 'KeyS' && targets.length > 0) {
            const castableIds = targets
                .filter((c) => c.zone === 'hand' || c.zone === 'command')
                .map((c) => c.id);
            if (castableIds.length > 0) {
                e.preventDefault();
                this.store.dispatch({
                    type: 'MOVE_CARDS',
                    cardIds: castableIds,
                    toZone: 'stack',
                });
                return;
            }
            const bfCards = targets.filter((c) => c.zone === 'battlefield');
            if (bfCards.length > 0) {
                e.preventDefault();
                for (const c of bfCards) {
                    this.store.dispatch({
                        type: 'PUSH_ABILITY_TO_STACK',
                        sourceCardId: c.id,
                        abilityCardId: `${c.id}-trig-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
                    });
                }
                return;
            }
        }

        if (e.code === 'Space' && targets.length > 0) {
            const bfTargets = targets.filter((c) => c.zone === 'battlefield');
            if (bfTargets.length === 0) return;
            e.preventDefault();
            const shouldTap = bfTargets.some((c) => !c.tapped);
            this.store.dispatch({
                type: 'TAP_CARDS',
                cardIds: bfTargets.map((c) => c.id),
                tapped: shouldTap,
            });
            return;
        }

        if (e.code === 'KeyF' && targets.length > 0) {
            e.preventDefault();
            this.store.dispatch({
                type: 'FLIP_CARDS',
                cardIds: targets.map((c) => c.id),
            });
            return;
        }

        if (e.code === 'KeyX') {
            e.preventDefault();
            if (targets.length > 0) {
                this.tokenSpawner.cloneOwnedCards(targets);
            } else {
                this.tokenSpawner.copyOpponentSelectedCards();
            }
        }
    }
}
