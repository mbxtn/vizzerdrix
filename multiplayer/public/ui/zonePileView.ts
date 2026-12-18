import type { ClientStore } from '@client-core/clientStore';
import {
    CARD_ASPECT_RATIO,
    type CardState,
    ZONE_LABELS,
    type Zone,
} from '@shared/types';
import {
    type CardRenderer,
    DRAG_MIME,
    type DragPayload,
} from './cardRenderer';
import type { InteractionModeController } from './interactionMode';
import type { SettingsManager } from './modals/settingsManager';
import type { ZoneBrowserPanel } from './zoneBrowserPanel';

export interface ZonePileConfig {
    zone: 'library' | 'command' | 'graveyard' | 'exile';
    elementId: string;
    countElementId: string;
    defaultShowTopCard: boolean;
    allowShuffle: boolean;
}

export class ZonePileView {
    private readonly config: ZonePileConfig;
    private readonly store: ClientStore;
    private readonly cardRenderer: CardRenderer;
    private readonly browserPanel: ZoneBrowserPanel;
    private readonly interactionMode?: InteractionModeController;
    private readonly settings: SettingsManager;
    private readonly showMessage: (msg: string) => void;
    private readonly onDropCardAtScreenPoint: (
        cardId: string,
        sourceZone: Zone,
        clientX: number,
        clientY: number
    ) => void;
    private readonly onOpenZoneContextMenu: (
        x: number,
        y: number,
        pile: ZonePileView
    ) => void;

    readonly element: HTMLElement | null;
    private readonly countEl: HTMLElement | null;

    private showTopCard: boolean;
    private isPeeking = false;
    private peekTimer: ReturnType<typeof setTimeout> | null = null;
    private peekGhostEl: HTMLElement | null = null;
    private peekCard: CardState | null = null;

    constructor(params: {
        config: ZonePileConfig;
        store: ClientStore;
        cardRenderer: CardRenderer;
        browserPanel: ZoneBrowserPanel;
        interactionMode?: InteractionModeController;
        settings: SettingsManager;
        showMessage: (msg: string) => void;
        onDropCardAtScreenPoint: (
            cardId: string,
            sourceZone: Zone,
            clientX: number,
            clientY: number
        ) => void;
        onOpenZoneContextMenu: (
            x: number,
            y: number,
            pile: ZonePileView
        ) => void;
    }) {
        this.config = params.config;
        this.store = params.store;
        this.cardRenderer = params.cardRenderer;
        this.browserPanel = params.browserPanel;
        this.interactionMode = params.interactionMode;
        this.settings = params.settings;
        this.showMessage = params.showMessage;
        this.onDropCardAtScreenPoint = params.onDropCardAtScreenPoint;
        this.onOpenZoneContextMenu = params.onOpenZoneContextMenu;

        this.showTopCard = params.config.defaultShowTopCard;
        this.element = document.getElementById(params.config.elementId);
        this.countEl = document.getElementById(params.config.countElementId);

        this.bindPileEvents();
    }

    getZone(): 'library' | 'command' | 'graveyard' | 'exile' {
        return this.config.zone;
    }

    canShuffle(): boolean {
        return this.config.allowShuffle;
    }

    isShowingTopCard(): boolean {
        return this.showTopCard;
    }

    toggleShowTopCard(): void {
        this.showTopCard = !this.showTopCard;
        this.render();
    }

    openBrowser(): void {
        const viewedId = this.store.getViewedPlayerId();
        if (!viewedId) return;
        this.browserPanel.open(this.config.zone, viewedId);
    }

    shuffleZone(): void {
        if (!this.store.isViewingOwnZones()) return;
        this.store.dispatch({ type: 'SHUFFLE_ZONE', zone: this.config.zone });
        this.showMessage(`${ZONE_LABELS[this.config.zone]} shuffled!`);
    }

    promptDrawMultiple(): void {
        if (!this.store.isViewingOwnZones()) return;
        const myId = this.store.getMyPlayerId();
        if (!myId) return;
        const cards = this.store.getZoneCards(myId, 'library');
        if (cards.length === 0) {
            this.showMessage('Library is empty!');
            return;
        }
        const raw = prompt(
            `How many cards would you like to draw? (1–${cards.length})`,
            '7'
        );
        if (!raw) return;
        const count = parseInt(raw, 10);
        if (Number.isNaN(count) || count <= 0) return;

        const actual = Math.min(count, cards.length);
        const topIds = cards
            .slice(cards.length - actual)
            .reverse()
            .map((c) => c.id);

        this.store.dispatch({
            type: 'MOVE_CARDS',
            cardIds: topIds,
            toZone: 'hand',
        });
    }

    drawTopCardToHand(): void {
        if (!this.store.isViewingOwnZones()) return;
        const myId = this.store.getMyPlayerId();
        if (!myId) return;

        const cards = this.store.getZoneCards(myId, this.config.zone);
        if (cards.length === 0) {
            if (this.config.zone === 'library') {
                this.showMessage('Library is empty!');
            }
            return;
        }

        const topCard = cards[cards.length - 1];
        this.store.dispatch({
            type: 'MOVE_CARDS',
            cardIds: [topCard.id],
            toZone: 'hand',
        });
    }

    render(): void {
        if (!this.element) return;
        const viewedId = this.store.getViewedPlayerId();
        if (!viewedId) return;

        const isOwn = this.store.isViewingOwnZones();
        const cards = this.store.getZoneCards(viewedId, this.config.zone);

        this.element.classList.toggle('interaction-disabled', !isOwn);

        // Rebuild pile interior while preserving the count span if it was inside
        this.element.innerHTML = '';

        if (cards.length > 0) {
            const topCard = cards[cards.length - 1];
            const showBack =
                !this.showTopCard || (!isOwn && this.config.zone === 'library');

            const topEl = this.cardRenderer.createCardElement(topCard, {
                location: this.config.zone,
                isInteractable: isOwn,
                showBack,
                onClick: () => {
                    if (
                        this.config.zone !== 'library' &&
                        this.interactionMode?.getMode().kind === 'target'
                    ) {
                        this.interactionMode.completeTargetOnCard(
                            topCard.id,
                            viewedId
                        );
                        return;
                    }
                    if (isOwn && !this.isPeeking) {
                        this.drawTopCardToHand();
                    }
                },
                onDragStart: (e) => {
                    if (!e.dataTransfer) return;
                    const payload: DragPayload = {
                        cardIds: [topCard.id],
                        sourceZone: this.config.zone,
                    };
                    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
                    e.dataTransfer.setData('text/plain', topCard.id);
                    e.dataTransfer.effectAllowed = 'move';
                },
                onTouchDrop: (card, src, cx, cy) => {
                    this.onDropCardAtScreenPoint(card.id, src, cx, cy);
                },
            });

            topEl.style.width = '100%';
            topEl.style.height = '100%';
            topEl.style.position = 'absolute';
            topEl.style.top = '0';
            topEl.style.left = '0';
            this.element.appendChild(topEl);
        }

        // Count badge overlay
        if (this.countEl) {
            const showNumber =
                this.config.zone === 'library'
                    ? true
                    : this.config.zone === 'command'
                      ? cards.length > 1
                      : cards.length > 0;
            this.countEl.textContent = showNumber ? String(cards.length) : '';
            this.countEl.className =
                'relative z-20 pointer-events-none px-1.5 py-0.5 rounded bg-gray-900/75 text-xs font-bold text-gray-100';
            if (!showNumber) {
                this.countEl.classList.add('hidden');
            } else {
                this.countEl.classList.remove('hidden');
            }
            this.element.appendChild(this.countEl);
        }
    }

    private bindPileEvents(): void {
        const el = this.element;
        if (!el) return;

        // Drop target for dragging cards onto this pile
        el.addEventListener('dragover', (e) => {
            if (!this.store.isViewingOwnZones()) return;
            e.preventDefault();
            el.classList.add('zone-active');
        });
        el.addEventListener('dragleave', () => {
            el.classList.remove('zone-active');
        });
        el.addEventListener('drop', (e) => {
            el.classList.remove('zone-active');
            if (!this.store.isViewingOwnZones()) return;
            e.preventDefault();
            e.stopPropagation();

            const raw = e.dataTransfer?.getData(DRAG_MIME);
            if (raw) {
                try {
                    const payload = JSON.parse(raw) as DragPayload;
                    if (payload.cardIds.length > 0) {
                        this.store.dispatch({
                            type: 'MOVE_CARDS',
                            cardIds: payload.cardIds,
                            toZone: this.config.zone,
                        });
                    }
                    return;
                } catch {
                    // Fallback to text/plain
                }
            }
            const cardId = e.dataTransfer?.getData('text/plain');
            if (cardId) {
                this.store.dispatch({
                    type: 'MOVE_CARDS',
                    cardIds: [cardId],
                    toZone: this.config.zone,
                });
            }
        });

        // Right-click context menu on pile
        el.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const viewedId = this.store.getViewedPlayerId();
            if (!viewedId) return;
            const cards = this.store.getZoneCards(viewedId, this.config.zone);
            if (cards.length === 0) return;
            this.onOpenZoneContextMenu(e.clientX, e.clientY, this);
        });

        // Click when empty (for library feedback)
        el.addEventListener('click', () => {
            if (!this.store.isViewingOwnZones()) return;
            const myId = this.store.getMyPlayerId();
            if (!myId) return;
            const cards = this.store.getZoneCards(myId, this.config.zone);
            if (cards.length === 0 && this.config.zone === 'library') {
                this.showMessage('Library is empty!');
            }
        });

        // Long-press peek & drag on pile background
        el.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || !this.store.isViewingOwnZones()) return;
            if ((e.target as HTMLElement | null)?.closest('.card')) return;
            const myId = this.store.getMyPlayerId();
            if (!myId) return;
            const cards = this.store.getZoneCards(myId, this.config.zone);
            if (cards.length === 0) return;

            this.peekTimer = setTimeout(() => {
                this.startPeek(cards[cards.length - 1], e.clientX, e.clientY);
            }, 200);
        });

        document.addEventListener('mousemove', (e) => {
            if (!this.isPeeking || !this.peekGhostEl) return;
            const w = this.settings.get('currentCardWidth');
            const h = w * CARD_ASPECT_RATIO;
            this.peekGhostEl.style.left = `${e.clientX - w / 2}px`;
            this.peekGhostEl.style.top = `${e.clientY - h / 2}px`;
        });

        document.addEventListener('mouseup', (e) => {
            if (this.peekTimer) {
                clearTimeout(this.peekTimer);
                this.peekTimer = null;
            }
            if (this.isPeeking && this.peekCard) {
                const card = this.peekCard;
                this.endPeek();
                this.onDropCardAtScreenPoint(
                    card.id,
                    this.config.zone,
                    e.clientX,
                    e.clientY
                );
            }
        });
    }

    private startPeek(card: CardState, clientX: number, clientY: number): void {
        this.isPeeking = true;
        this.peekCard = card;
        this.element?.classList.add('touch-pop-active');

        const w = this.settings.get('currentCardWidth');
        const h = w * CARD_ASPECT_RATIO;
        const showBack = this.config.zone === 'library';

        const ghost = this.cardRenderer.createCardElement(card, {
            location: 'popped',
            isInteractable: false,
            showBack,
        });
        ghost.classList.add('popped-card');
        ghost.style.setProperty('--card-width', `${w}px`);
        ghost.style.width = `${w}px`;
        ghost.style.left = `${clientX - w / 2}px`;
        ghost.style.top = `${clientY - h / 2}px`;
        document.body.appendChild(ghost);
        this.peekGhostEl = ghost;
    }

    private endPeek(): void {
        this.isPeeking = false;
        this.peekCard = null;
        this.element?.classList.remove('touch-pop-active');
        if (this.peekGhostEl) {
            this.peekGhostEl.remove();
            this.peekGhostEl = null;
        }
    }
}
