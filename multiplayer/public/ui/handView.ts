import type { ClientStore } from '@client-core/clientStore';
import type { CardState, Zone } from '@shared/types';
import type { BattlefieldView } from './battlefieldView';
import {
    type CardRenderer,
    DRAG_MIME,
    type DragPayload,
} from './cardRenderer';
import type { SettingsManager } from './modals/settingsManager';

/** 1 negative spacing unit equals 12px (0.75rem at 16px root) of card overlap. */
const PX_PER_NEGATIVE_SPACING_UNIT = 12;
/** Minimum visible horizontal sliver (in px) per overlapped card when holding huge hands. */
const MIN_VISIBLE_SLIVER_PX = 10;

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
    private readonly fitSevenBtn: HTMLElement | null;
    private readonly spacingSliderEl: HTMLInputElement | null;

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
        this.fitSevenBtn = document.getElementById('fit-seven-cards-btn');
        this.spacingSliderEl = document.getElementById(
            'card-spacing-slider'
        ) as HTMLInputElement | null;

        this.bindEvents();
        this.applyCardWidthCss();
    }

    applyCardWidthCss(): void {
        const width = this.settings.get('currentCardWidth');
        document.documentElement.style.setProperty(
            '--card-width',
            `${width}px`
        );
        this.handZoneEl?.style.setProperty('--hand-card-width', `${width}px`);

        // Ensure slider range can reach full overlap even when cards are zoomed very large
        if (this.spacingSliderEl) {
            const maxOverlapPx = Math.max(0, width - MIN_VISIBLE_SLIVER_PX);
            const minUnit = Math.min(
                -15,
                -Math.ceil(maxOverlapPx / PX_PER_NEGATIVE_SPACING_UNIT)
            );
            this.spacingSliderEl.min = String(minUnit);
        }
    }

    private getUsableHandWidthPx(): number {
        const handZone = this.handZoneEl;
        if (!handZone) return 0;
        const rect = handZone.getBoundingClientRect();
        if (rect.width <= 0) return 0;

        const styles = window.getComputedStyle(handZone);
        const usable =
            rect.width -
            (parseFloat(styles.paddingLeft) || 0) -
            (parseFloat(styles.paddingRight) || 0) -
            (parseFloat(styles.borderLeftWidth) || 0) -
            (parseFloat(styles.borderRightWidth) || 0);
        return Math.max(0, usable);
    }

    /**
     * Computes exact spacing value (<= 0) so `cardCount` cards fit inside `#hand-zone`
     * with zero horizontal overflow/scrolling.
     */
    computeSpacingToFitCount(cardCount: number): number {
        const usableWidth = this.getUsableHandWidthPx();
        if (usableWidth <= 0 || cardCount <= 1) {
            return 0;
        }

        // Leave a 4px safety buffer so subpixel rounding or borders never trigger a scrollbar
        const targetWidth = Math.max(40, usableWidth - 4);
        const cardWidth = this.settings.get('currentCardWidth');
        const unoverlappedWidth = cardCount * cardWidth;

        if (unoverlappedWidth <= targetWidth) {
            return 0;
        }

        const maxAllowedOverlapPx = Math.max(
            0,
            cardWidth - MIN_VISIBLE_SLIVER_PX
        );
        const neededOverlapPerGapPx = Math.min(
            maxAllowedOverlapPx,
            (unoverlappedWidth - targetWidth) / (cardCount - 1)
        );

        // Floor negative spacing to 2 decimal places so overlap is at least neededOverlapPerGapPx
        const rawSpacing = -(
            neededOverlapPerGapPx / PX_PER_NEGATIVE_SPACING_UNIT
        );
        return Math.floor(rawSpacing * 100) / 100;
    }

    /**
     * One-shot button action: sets manual spacing so 7 cards fit cleanly in the hand zone.
     */
    fitSevenCardsPreset(notify = false): void {
        if (this.settings.get('isAutoFitEnabled')) {
            this.settings.set('isAutoFitEnabled', false);
        }
        const targetSpacing = this.computeSpacingToFitCount(7);
        this.settings.set('currentCardSpacing', targetSpacing);
        this.applySpacingLayout();

        if (notify) {
            const msg =
                targetSpacing === 0
                    ? 'Hand spacing set to fit 7 cards without overlap'
                    : `Hand spacing set to fit 7 cards (overlap: ${Math.abs(targetSpacing).toFixed(1)})`;
            this.showMessage(msg);
        }
    }

    /**
     * Applies spacing to all cards currently in `#hand-zone`.
     * When `Auto-fit Cards` is enabled, dynamically computes overlap for the current hand size
     * so the entire hand is always visible without horizontal scrolling!
     */
    applySpacingLayout(): void {
        const handZone = this.handZoneEl;
        if (!handZone) return;

        const cards = handZone.querySelectorAll<HTMLElement>('.card');
        const isAutoFit = this.settings.get('isAutoFitEnabled');
        const cardWidth = this.settings.get('currentCardWidth');
        const usableWidth = this.getUsableHandWidthPx();

        let spacing = this.settings.get('currentCardSpacing');
        if (isAutoFit && usableWidth > 0) {
            spacing = this.computeSpacingToFitCount(cards.length);
            // Sync slider thumb visually to reflect live auto-fitted spacing
            if (this.spacingSliderEl) {
                this.spacingSliderEl.value = String(spacing);
            }
        }

        // Prevent overflow if manual negative spacing exceeds cardWidth - sliver
        const maxOverlapPx = Math.max(0, cardWidth - MIN_VISIBLE_SLIVER_PX);
        const overlapPerGapPx =
            spacing < 0
                ? Math.min(
                      maxOverlapPx,
                      Math.abs(spacing) * PX_PER_NEGATIVE_SPACING_UNIT
                  )
                : 0;

        const sevenCardWidth =
            spacing >= 0
                ? 7 * cardWidth + 6 * spacing * 4
                : 7 * cardWidth - 6 * overlapPerGapPx;

        document.documentElement.style.setProperty(
            '--seven-card-width',
            `${Math.round(sevenCardWidth + 12)}px`
        );

        if (usableWidth > 0) {
            const guide = document.getElementById('hand-limit-guide');
            if (guide) {
                guide.style.visibility =
                    Math.abs(sevenCardWidth - usableWidth) < 10 ||
                    sevenCardWidth > usableWidth
                        ? 'hidden'
                        : 'visible';
            }
        }

        // Suppress accidental 1px horizontal scrollbar while Auto-fit is actively fitting all cards
        handZone.style.overflowX =
            isAutoFit && overlapPerGapPx < maxOverlapPx ? 'hidden' : 'auto';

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
                    idx > 0 ? `-${overlapPerGapPx.toFixed(2)}px` : '';
                c.style.zIndex = String(idx + 1);
            });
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
        this.fitSevenBtn?.addEventListener('click', () => {
            this.fitSevenCardsPreset(false);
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

        // Window resize listener updates Auto-Fit or 7-card guideline
        let resizeTimer: ReturnType<typeof setTimeout> | null = null;
        window.addEventListener('resize', () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                this.applySpacingLayout();
            }, 150);
        });
    }
}
