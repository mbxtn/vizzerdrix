import type { ClientStore } from '@client-core/clientStore';
import type { CardState } from '@shared/types';
import type { ContextMenuController } from './contextMenu';
import type { TokenSpawner } from './tokenSpawner';
import type { ZoneBrowserPanel } from './zoneBrowserPanel';

export class KeyboardShortcuts {
    private readonly store: ClientStore;
    private readonly tokenSpawner: TokenSpawner;
    private readonly contextMenu: ContextMenuController;
    private readonly zoneBrowser: ZoneBrowserPanel;

    constructor(params: {
        store: ClientStore;
        tokenSpawner: TokenSpawner;
        contextMenu: ContextMenuController;
        zoneBrowser: ZoneBrowserPanel;
    }) {
        this.store = params.store;
        this.tokenSpawner = params.tokenSpawner;
        this.contextMenu = params.contextMenu;
        this.zoneBrowser = params.zoneBrowser;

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
            if (c.zone === 'battlefield' || c.zone === 'hand') {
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
            if (this.zoneBrowser.isOpen()) {
                this.zoneBrowser.close();
                return;
            }
            if ((this.store.getMyPlayer()?.selectedCardIds.length ?? 0) > 0) {
                this.store.dispatch({ type: 'SET_SELECTION', cardIds: [] });
            }
            return;
        }

        const targets = this.resolveOwnedTargets();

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
            const flippable = targets.filter(
                (c) => !c.isToken && this.store.scryfall.hasBackFace(c)
            );
            if (flippable.length === 0) return;
            e.preventDefault();
            this.store.dispatch({
                type: 'FLIP_CARDS',
                cardIds: flippable.map((c) => c.id),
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
