import type { ClientStore } from '@client-core/clientStore';
import { ScryfallClient } from '@client-core/scryfallClient';
import {
    CARD_ASPECT_RATIO,
    type CardState,
    type Zone,
} from '@shared/types';
import type { ImageResizer } from '../services/imageResizer';
import type { MagnifyPreview } from './magnifyPreview';
import type { SettingsManager } from './modals/settingsManager';

export interface DragPayload {
    cardIds: string[];
    sourceZone: Zone;
    leadCardId?: string;
}

export const DRAG_MIME = 'application/json';

export interface CardRenderOptions {
    location: Zone | 'panel' | 'popped';
    isInteractable: boolean;
    showBack?: boolean;
    isSelected?: boolean;
    isGhost?: boolean;
    onClick?: (e: MouseEvent | TouchEvent, card: CardState, el: HTMLElement) => void;
    onDoubleClick?: (e: MouseEvent | TouchEvent, card: CardState, el: HTMLElement) => void;
    onDragStart?: (e: DragEvent, card: CardState, el: HTMLElement) => void;
    onCounterClick?: (card: CardState, delta: number) => void;
    onTouchDrop?: (card: CardState, sourceZone: Zone, clientX: number, clientY: number) => void;
}

export class CardRenderer {
    private readonly store: ClientStore;
    private readonly resizer: ImageResizer;
    private readonly magnifier: MagnifyPreview;
    private readonly settings: SettingsManager;
    /**
     * Reuses visual image elements per (slot, cardId, imageUri) across re-renders so
     * in-flight downloads and gentle retries are never cancelled by taps, moves, or selections.
     */
    private visualSlotCache = new Map<string, HTMLElement>();
    private static readonly MAX_VISUAL_CACHE = 450;

    constructor(params: {
        store: ClientStore;
        resizer: ImageResizer;
        magnifier: MagnifyPreview;
        settings: SettingsManager;
    }) {
        this.store = params.store;
        this.resizer = params.resizer;
        this.magnifier = params.magnifier;
        this.settings = params.settings;
    }

    createCardElement(
        card: CardState,
        options: CardRenderOptions
    ): HTMLElement {
        // Double-faced cards flip to their Scryfall back face (card_faces[1]);
        // single-faced cards flip face-down to the standard Magic cardback!
        const hasDfcBack = this.store.scryfall.hasBackFace(card);
        const showBack =
            Boolean(options.showBack) || (card.flipped && !hasDfcBack);
        const cardWidth = this.settings.get('currentCardWidth');

        const cardEl = document.createElement('div');
        cardEl.className = 'card flex-shrink-0';
        cardEl.dataset.id = card.id;
        cardEl.dataset.name = card.name;
        cardEl.dataset.location = options.location;
        if (options.isGhost) {
            cardEl.dataset.ghost = 'true';
        }
        cardEl.dataset.faceShown = showBack
            ? 'back'
            : card.flipped
              ? 'dfc-back'
              : 'front';

        // If this card is currently magnified on hover and just flipped, refresh preview face immediately
        if (this.magnifier.isShowingCard(card.id)) {
            this.magnifier.show(
                card,
                showBack,
                this.magnifier.getActiveOptions()
            );
        }

        if (options.isSelected) {
            cardEl.classList.add('selected-card');
        }

        // Render face or cardback (reusing existing visual node when imageUri matches)
        if (showBack) {
            const slotKey = `${options.location}:${options.isGhost ? 'g' : 'r'}:${card.id}:cardback:${cardWidth}:${this.resizer.isEnabled()}`;
            const visual = this.getOrCreateVisual(slotKey, () =>
                this.resizer.createCardImageElement(
                    './cardback.png',
                    'Card Back',
                    cardWidth
                )
            );
            cardEl.appendChild(visual);
            cardEl.classList.add('has-image');
        } else {
            const size = ScryfallClient.pickOptimalSizeForWidth(cardWidth);
            const useProxy = this.resizer.isEnabled();
            const imageUri = this.store.scryfall.getCardImageUri(
                card,
                size,
                useProxy
            );
            if (imageUri) {
                const fallbackUri = useProxy
                    ? this.store.scryfall.getDirectCardImageUri(card, size)
                    : this.store.scryfall.getServerProxyImageUri(card, size);
                const slotKey = `${options.location}:${options.isGhost ? 'g' : 'r'}:${card.id}:${imageUri}:${useProxy ? cardWidth : size}`;
                const visual = this.getOrCreateVisual(slotKey, () =>
                    this.resizer.createCardImageElement(
                        imageUri,
                        card.displayName || card.name,
                        cardWidth,
                        {
                            fallbackProxyUri: fallbackUri,
                            showNameWhileLoading: options.location !== 'library',
                        }
                    )
                );
                cardEl.appendChild(visual);
                cardEl.classList.add('has-image');
            } else if (options.location !== 'library') {
                if (card.isToken) {
                    const box = document.createElement('div');
                    box.className =
                        'w-full h-full bg-gray-300 border-2 border-dashed border-gray-400 rounded-md flex items-center justify-center p-2';
                    const txt = document.createElement('div');
                    txt.className =
                        'text-center text-gray-700 text-xs font-medium break-words';
                    txt.textContent = card.displayName || card.name;
                    box.appendChild(txt);
                    cardEl.appendChild(box);
                } else {
                    const txt = document.createElement('div');
                    txt.className = 'p-1 break-words leading-tight';
                    txt.textContent = card.displayName || card.name;
                    cardEl.appendChild(txt);
                }
            }

            if (card.isToken) {
                const isCopy = card.tokenKind === 'copy';
                cardEl.classList.add(
                    isCopy ? 'placeholder-copy' : 'placeholder-card'
                );
                const badge = document.createElement('div');
                badge.className = `absolute top-1 right-1 ${
                    isCopy ? 'bg-blue-500' : 'bg-orange-500'
                } text-white text-[10px] font-bold px-1 rounded opacity-80 pointer-events-none`;
                badge.textContent = isCopy
                    ? 'COPY'
                    : card.tokenKind === 'related'
                      ? 'TOKEN'
                      : 'TEMP';
                cardEl.appendChild(badge);
            }
        }

        // Counters badge
        if (card.counters && card.counters !== 0) {
            const counterEl = document.createElement('div');
            counterEl.className = 'card-counter';
            counterEl.textContent =
                card.counters > 0 ? `+${card.counters}` : String(card.counters);

            if (options.onCounterClick && options.isInteractable) {
                counterEl.style.cursor = 'pointer';
                counterEl.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    options.onCounterClick!(card, e.shiftKey ? -1 : 1);
                });
                counterEl.addEventListener('dblclick', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                });
            } else {
                counterEl.style.pointerEvents = 'none';
            }
            cardEl.appendChild(counterEl);
        }

        // Opponent selection badges (only on full battlefield cards, not inside Stack / Combat / Reveal panels)
        if (options.location === 'battlefield' && !options.isGhost) {
            this.appendOpponentSelectionBadges(cardEl, card.id);
        }

        // Hover magnification + hovered card shortcut tracking
        const isMiniatureCard =
            options.location === 'stack' || options.location === 'panel';
        cardEl.addEventListener('mouseenter', () => {
            if (this.store.getMyPlayer()?.cards[card.id]) {
                this.store.setHoveredCardId(card.id);
            }
            this.magnifier.show(card, showBack, {
                anchorEl: cardEl,
                forceShow: isMiniatureCard,
            });
        });
        cardEl.addEventListener('mouseleave', () => {
            if (this.store.getHoveredCardId() === card.id) {
                this.store.setHoveredCardId(null);
            }
            this.magnifier.hide();
        });

        // Click
        cardEl.addEventListener('click', (e) => {
            e.stopPropagation();
            options.onClick?.(e, card, cardEl);
        });

        if (options.isInteractable) {
            this.attachInteractableHandlers(cardEl, card, options);
        } else {
            cardEl.draggable = false;
            cardEl.style.cursor = 'default';
        }

        return cardEl;
    }

    private getOrCreateVisual(
        slotKey: string,
        factory: () => HTMLElement
    ): HTMLElement {
        const cached = this.visualSlotCache.get(slotKey);
        if (cached && !cached.isConnected) {
            // Refresh LRU order
            this.visualSlotCache.delete(slotKey);
            this.visualSlotCache.set(slotKey, cached);
            return cached;
        }
        const created = factory();
        this.visualSlotCache.set(slotKey, created);
        if (this.visualSlotCache.size > CardRenderer.MAX_VISUAL_CACHE) {
            const oldestKey = this.visualSlotCache.keys().next().value;
            if (oldestKey) this.visualSlotCache.delete(oldestKey);
        }
        return created;
    }

    private appendOpponentSelectionBadges(
        cardEl: HTMLElement,
        cardId: string
    ): void {
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        if (!game) return;

        const selectingOpponents = Object.values(game.players).filter(
            (p) => p.id !== myId && p.selectedCardIds.includes(cardId)
        );
        if (selectingOpponents.length === 0) return;

        const container = document.createElement('div');
        container.className = 'selection-labels absolute pointer-events-none';
        container.style.left = '100%';
        container.style.top = '0';
        container.style.paddingLeft = '4px';
        container.style.display = 'flex';
        container.style.flexDirection = 'column';
        container.style.gap = '2px';

        for (const opp of selectingOpponents) {
            const badge = document.createElement('div');
            badge.className = 'selection-label';
            badge.style.backgroundColor = opp.color;
            badge.textContent = opp.name;
            container.appendChild(badge);
        }

        cardEl.appendChild(container);
    }

    private attachInteractableHandlers(
        cardEl: HTMLElement,
        card: CardState,
        options: CardRenderOptions
    ): void {
        cardEl.draggable = true;
        let doubleClickActive = false;

        cardEl.addEventListener('dragstart', (e) => {
            if (doubleClickActive) {
                e.preventDefault();
                return;
            }
            this.magnifier.hide();
            const width = this.settings.get('currentCardWidth');
            const dragGhost = this.createDragGhost(cardEl, width);
            e.dataTransfer?.setDragImage(
                dragGhost,
                width / 2,
                (width * CARD_ASPECT_RATIO) / 2
            );
            setTimeout(() => dragGhost.remove(), 15);

            if (options.onDragStart) {
                options.onDragStart(e, card, cardEl);
            } else if (e.dataTransfer) {
                const payload: DragPayload = {
                    cardIds: [card.id],
                    sourceZone: card.zone,
                };
                e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
                e.dataTransfer.setData('text/plain', card.id);
                e.dataTransfer.effectAllowed = 'move';
            }
        });

        cardEl.addEventListener('dblclick', (e) => {
            if ((e.target as HTMLElement | null)?.closest('.card-counter')) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            doubleClickActive = true;
            options.onDoubleClick?.(e, card, cardEl);
            setTimeout(() => {
                doubleClickActive = false;
            }, 250);
        });

        // Touch gesture support (tap, double-tap, touch-drag)
        let touchStartX = 0;
        let touchStartY = 0;
        let touchDragging = false;
        let touchGhost: HTMLElement | null = null;
        let tapTimer: ReturnType<typeof setTimeout> | null = null;

        cardEl.addEventListener(
            'touchstart',
            (e) => {
                if (e.touches.length !== 1) return;
                touchStartX = e.touches[0].clientX;
                touchStartY = e.touches[0].clientY;
                touchDragging = false;
            },
            { passive: true }
        );

        cardEl.addEventListener(
            'touchmove',
            (e) => {
                if (e.touches.length !== 1) return;
                const touch = e.touches[0];
                const dist = Math.hypot(
                    touch.clientX - touchStartX,
                    touch.clientY - touchStartY
                );
                if (!touchDragging && dist < 10) return;

                e.preventDefault();
                e.stopPropagation();
                touchDragging = true;
                this.magnifier.hide();

                const width = this.settings.get('currentCardWidth');
                if (!touchGhost) {
                    touchGhost = this.createDragGhost(cardEl, width);
                    touchGhost.style.position = 'fixed';
                    touchGhost.style.opacity = '0.75';
                }
                touchGhost.style.left = `${touch.clientX - width / 2}px`;
                touchGhost.style.top = `${
                    touch.clientY - (width * CARD_ASPECT_RATIO) / 2
                }px`;
            },
            { passive: false }
        );

        cardEl.addEventListener('touchend', (e) => {
            if (touchDragging) {
                e.preventDefault();
                e.stopPropagation();
                if (touchGhost) {
                    touchGhost.remove();
                    touchGhost = null;
                }
                const changed = e.changedTouches[0];
                if (changed && options.onTouchDrop) {
                    options.onTouchDrop(
                        card,
                        card.zone,
                        changed.clientX,
                        changed.clientY
                    );
                }
                touchDragging = false;
                return;
            }

            // Tap vs double-tap
            if (e.changedTouches.length === 1) {
                e.preventDefault();
                e.stopPropagation();
                if (tapTimer) {
                    clearTimeout(tapTimer);
                    tapTimer = null;
                    options.onDoubleClick?.(e, card, cardEl);
                } else {
                    tapTimer = setTimeout(() => {
                        tapTimer = null;
                        options.onClick?.(e, card, cardEl);
                    }, 180);
                }
            }
        });
    }

    private createDragGhost(
        sourceEl: HTMLElement,
        widthPx: number
    ): HTMLElement {
        const ghost = sourceEl.cloneNode(true) as HTMLElement;
        ghost.style.width = `${widthPx}px`;
        ghost.style.height = `${Math.round(widthPx * CARD_ASPECT_RATIO)}px`;
        ghost.style.position = 'fixed';
        ghost.style.top = '-9999px';
        ghost.style.left = '-9999px';
        ghost.style.pointerEvents = 'none';
        ghost.style.opacity = '0.9';
        ghost.style.zIndex = '999999';
        ghost.style.setProperty('--card-width', `${widthPx}px`);
        document.body.appendChild(ghost);
        return ghost;
    }
}
