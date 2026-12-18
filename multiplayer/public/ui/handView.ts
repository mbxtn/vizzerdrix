import type { ClientStore } from '@client-core/clientStore';
import type { CardState, Zone } from '@shared/types';
import type { BattlefieldView } from './battlefieldView';
import {
    type CardRenderer,
    DRAG_MIME,
    type DragPayload,
} from './cardRenderer';
import type { SettingsManager } from './modals/settingsManager';

export class HandView {
    private readonly store: ClientStore;
    private readonly cardRenderer: CardRenderer;
    private readonly battlefield: BattlefieldView;
    private readonly settings: SettingsManager;
    private readonly showMessage: (msg: string) => void;
    private readonly onCardSelectionClick: (
        e: MouseEvent | TouchEvent,
        card: CardState
    ) => void;
    private readonly onTouchDropCard: (
        cardId: string,
        sourceZone: Zone,
        clientX: number,
        clientY: number
    ) => void;

    private readonly handZoneEl: HTMLElement | null;
    private readonly handCountEl: HTMLElement | null;
    private readonly lifeTotalEl: HTMLElement | null;
    private readonly incLifeBtn: HTMLElement | null;
    private readonly decLifeBtn: HTMLElement | null;

    constructor(params: {
        store: ClientStore;
        cardRenderer: CardRenderer;
        battlefield: BattlefieldView;
        settings: SettingsManager;
        showMessage: (msg: string) => void;
        onCardSelectionClick: (
            e: MouseEvent | TouchEvent,
            card: CardState
        ) => void;
        onTouchDropCard: (
            cardId: string,
            sourceZone: Zone,
            clientX: number,
            clientY: number
        ) => void;
    }) {
        this.store = params.store;
        this.cardRenderer = params.cardRenderer;
        this.battlefield = params.battlefield;
        this.settings = params.settings;
        this.showMessage = params.showMessage;
        this.onCardSelectionClick = params.onCardSelectionClick;
        this.onTouchDropCard = params.onTouchDropCard;

        this.handZoneEl = document.getElementById('hand-zone');
        this.handCountEl = document.getElementById('hand-count');
        this.lifeTotalEl = document.getElementById('life-total');
        this.incLifeBtn = document.getElementById('increase-life-btn');
        this.decLifeBtn = document.getElementById('decrease-life-btn');

        this.bindEvents();
        this.applyCardWidthCss();
    }

    applyCardWidthCss(): void {
        const width = this.settings.get('currentCardWidth');
        document.documentElement.style.setProperty('--card-width', `${width}px`);
        this.handZoneEl?.style.setProperty('--hand-card-width', `${width}px`);
    }

    applySpacingLayout(): void {
        const handZone = this.handZoneEl;
        if (!handZone) return;

        const spacing = this.settings.get('currentCardSpacing');
        const cardWidth = this.settings.get('currentCardWidth');

        let sevenCardWidth: number;
        if (spacing >= 0) {
            sevenCardWidth = 7 * cardWidth + 6 * spacing * 4;
        } else {
            const overlapPerGap = Math.abs(spacing) * 0.75 * 16;
            sevenCardWidth = 7 * cardWidth - 6 * overlapPerGap;
        }

        document.documentElement.style.setProperty(
            '--seven-card-width',
            `${sevenCardWidth + 12}px`
        );

        const rect = handZone.getBoundingClientRect();
        if (rect.width > 0) {
            const styles = window.getComputedStyle(handZone);
            const usable =
                rect.width -
                (parseFloat(styles.paddingLeft) || 0) -
                (parseFloat(styles.paddingRight) || 0) -
                (parseFloat(styles.borderLeftWidth) || 0) -
                (parseFloat(styles.borderRightWidth) || 0);
            const guide = document.getElementById('hand-limit-guide');
            if (guide) {
                guide.style.visibility =
                    Math.abs(sevenCardWidth - usable) < 10
                        ? 'hidden'
                        : 'visible';
            }
        }

        const cards = handZone.querySelectorAll<HTMLElement>('.card');
        if (spacing >= 0) {
            handZone.style.gap = `${spacing * 0.25}rem`;
            cards.forEach((c) => {
                c.style.marginLeft = '';
                c.style.zIndex = '';
            });
        } else {
            handZone.style.gap = '0';
            cards.forEach((c, idx) => {
                c.style.marginLeft =
                    idx > 0 ? `-${Math.abs(spacing) * 0.75}rem` : '';
                c.style.zIndex = String(idx + 1);
            });
        }
    }

    autoFitSevenCards(notify = false): void {
        const handZone = this.handZoneEl;
        if (!handZone) return;

        const rect = handZone.getBoundingClientRect();
        if (rect.width <= 0) return;

        const styles = window.getComputedStyle(handZone);
        const usableWidth =
            rect.width -
            (parseFloat(styles.paddingLeft) || 0) -
            (parseFloat(styles.paddingRight) || 0) -
            (parseFloat(styles.borderLeftWidth) || 0) -
            (parseFloat(styles.borderRightWidth) || 0);

        const cardWidth = this.settings.get('currentCardWidth');
        const unoverlapped = 7 * cardWidth;

        let targetSpacing = 0;
        if (unoverlapped > usableWidth) {
            const neededOverlapPerGap = (unoverlapped - usableWidth) / 6;
            const rawSpacing = -(neededOverlapPerGap / (0.75 * 16));
            targetSpacing = Math.max(
                -15,
                Math.min(0, Math.round(rawSpacing * 2) / 2)
            );
        }

        this.settings.set('currentCardSpacing', targetSpacing);
        this.applySpacingLayout();

        if (notify) {
            const msg =
                targetSpacing === 0
                    ? 'Hand spacing set to fit 7 cards without overlap'
                    : `Hand spacing adjusted to fit 7 cards (overlap: ${Math.abs(targetSpacing).toFixed(1)})`;
            this.showMessage(msg);
        }
    }

    render(): void {
        const handZone = this.handZoneEl;
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        const viewedId = this.store.getViewedPlayerId();
        if (!handZone || !game || !myId) return;

        const me = game.players[myId];
        if (!me) return;

        // Life display always reflects OUR life total; hand count badge reflects viewed player
        if (this.lifeTotalEl) {
            this.lifeTotalEl.textContent = String(me.life);
        }
        if (this.handCountEl) {
            const viewedHandLen =
                (viewedId && game.players[viewedId]?.zones.hand.length) ??
                me.zones.hand.length;
            this.handCountEl.textContent = String(viewedHandLen);
        }

        const allowInteractions = this.store.isViewingOwnZones();
        const mySelected = new Set(me.selectedCardIds);
        const handCards = this.store.getZoneCards(myId, 'hand');

        handZone.innerHTML = '';

        const guide = document.createElement('div');
        guide.id = 'hand-limit-guide';
        guide.className = 'hand-limit-guide';
        handZone.appendChild(guide);

        for (const card of handCards) {
            const cardEl = this.cardRenderer.createCardElement(card, {
                location: 'hand',
                isInteractable: allowInteractions,
                isSelected: mySelected.has(card.id),
                onClick: (e, c) => this.onCardSelectionClick(e, c),
                onDoubleClick: (_e, c) => {
                    if (!allowInteractions) return;
                    const pt = this.battlefield.computeNextHandCascadePoint();
                    this.store.dispatch({
                        type: 'MOVE_CARDS',
                        cardIds: [c.id],
                        toZone: 'battlefield',
                        coords: { [c.id]: pt },
                        fromHandCascade: true,
                    });
                },
                onDragStart: (e, c) => {
                    if (!e.dataTransfer) return;
                    const liveMe = this.store.getMyPlayer();
                    const selected = liveMe?.selectedCardIds ?? [];
                    const dragIds =
                        selected.length > 1 && selected.includes(c.id)
                            ? selected.filter(
                                  (id) => liveMe?.cards[id]?.zone === 'hand'
                              )
                            : [c.id];
                    const payload: DragPayload = {
                        cardIds: dragIds.length > 0 ? dragIds : [c.id],
                        sourceZone: 'hand',
                        leadCardId: c.id,
                    };
                    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
                    e.dataTransfer.setData('text/plain', c.id);
                    e.dataTransfer.effectAllowed = 'move';
                },
                onTouchDrop: (c, src, cx, cy) => {
                    this.onTouchDropCard(c.id, src, cx, cy);
                },
            });
            handZone.appendChild(cardEl);
        }

        this.applySpacingLayout();
    }

    private bindEvents(): void {
        this.incLifeBtn?.addEventListener('click', () => {
            this.store.dispatch({ type: 'ADJUST_LIFE', delta: 1 });
        });
        this.decLifeBtn?.addEventListener('click', () => {
            this.store.dispatch({ type: 'ADJUST_LIFE', delta: -1 });
        });

        const handZone = this.handZoneEl;
        if (handZone) {
            handZone.addEventListener('dragover', (e) => {
                if (!this.store.isViewingOwnZones()) return;
                e.preventDefault();
                handZone.classList.add('zone-active');
            });
            handZone.addEventListener('dragleave', () => {
                handZone.classList.remove('zone-active');
            });
            handZone.addEventListener('drop', (e) => {
                handZone.classList.remove('zone-active');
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
                                toZone: 'hand',
                            });
                        }
                        return;
                    } catch {
                        // Fallback below
                    }
                }
                const cardId = e.dataTransfer?.getData('text/plain');
                if (cardId) {
                    this.store.dispatch({
                        type: 'MOVE_CARDS',
                        cardIds: [cardId],
                        toZone: 'hand',
                    });
                }
            });
        }

        // Window resize listener for Auto-Fit 7 Cards
        let resizeTimer: ReturnType<typeof setTimeout> | null = null;
        window.addEventListener('resize', () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (this.settings.get('isAutoFitEnabled')) {
                    this.autoFitSevenCards(false);
                } else {
                    this.applySpacingLayout();
                }
            }, 200);
        });
    }
}
