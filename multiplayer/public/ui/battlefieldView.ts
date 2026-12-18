import type { ClientStore } from '@client-core/clientStore';
import type { CardId, CardState, PlayerId, Point, Zone } from '@shared/types';
import {
    cardHeightPx,
    getGridStepPx,
    GRID_STEP_UNITS,
    pxToUnits,
    snapPointUnits,
    unitsToPx,
} from '../services/grid';
import {
    type CardRenderer,
    DRAG_MIME,
    type DragPayload,
} from './cardRenderer';
import type { MagnifyPreview } from './magnifyPreview';
import type { SettingsManager } from './modals/settingsManager';

export class BattlefieldView {
    private readonly store: ClientStore;
    private readonly cardRenderer: CardRenderer;
    private readonly magnifier: MagnifyPreview;
    private readonly settings: SettingsManager;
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

    private readonly container: HTMLElement | null;

    // Marquee selection state
    private isMouseDownForMarquee = false;
    private isMarqueeSelecting = false;
    private marqueeStartX = 0;
    private marqueeStartY = 0;
    private marqueeMatchedIds: string[] = [];
    private lastLiveSelectionSyncAt = 0;
    private selectionBoxEl: HTMLElement | null = null;
    public justFinishedMarquee = false;

    constructor(params: {
        store: ClientStore;
        cardRenderer: CardRenderer;
        magnifier: MagnifyPreview;
        settings: SettingsManager;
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
        this.magnifier = params.magnifier;
        this.settings = params.settings;
        this.onCardSelectionClick = params.onCardSelectionClick;
        this.onTouchDropCard = params.onTouchDropCard;

        this.container = document.getElementById('play-zones-container');
        this.bindGlobalMarqueeHandlers();
        this.syncGridVisuals();
    }

    syncGridVisuals(): void {
        const cardWidth = this.settings.get('currentCardWidth');
        const snapEnabled = this.settings.get('isSnapToGridEnabled');
        const gridPx = getGridStepPx(cardWidth);

        document.documentElement.style.setProperty('--grid-size', `${gridPx}px`);
        document.documentElement.style.setProperty(
            '--major-grid-size',
            `${gridPx * 5}px`
        );

        if (this.container) {
            this.container.classList.toggle('snap-grid-enabled', snapEnabled);
            if (snapEnabled) {
                this.container.style.backgroundSize = `${gridPx}px ${gridPx}px`;
            } else {
                this.container.style.backgroundSize = '';
            }
        }
    }

    /**
     * Computes next open cascade position (in normalized card-width units) for double-clicking a card from hand.
     */
    computeNextHandCascadePoint(): Point {
        const myPlayer = this.store.getMyPlayer();
        const snapEnabled = this.settings.get('isSnapToGridEnabled');
        const stepUnits = Math.max(0.25, GRID_STEP_UNITS);
        const startUnits = 0.25;
        const maxCols = 5;

        let occupiedCascadeCount = 0;
        if (myPlayer) {
            const bfCards = myPlayer.zones.battlefield
                .map((id) => myPlayer.cards[id])
                .filter((c): c is CardState => Boolean(c && c.fromHandCascade));

            for (let i = 0; i < bfCards.length; i++) {
                const row = Math.floor(occupiedCascadeCount / maxCols);
                const col = occupiedCascadeCount % maxCols;
                const expected = snapPointUnits(
                    {
                        x: startUnits + col * stepUnits,
                        y: startUnits + row * stepUnits,
                    },
                    snapEnabled
                );
                const card = bfCards[i];
                if (
                    Math.abs(card.x - expected.x) < 0.15 &&
                    Math.abs(card.y - expected.y) < 0.15
                ) {
                    occupiedCascadeCount++;
                }
            }
        }

        const row = Math.floor(occupiedCascadeCount / maxCols);
        const col = occupiedCascadeCount % maxCols;
        return snapPointUnits(
            {
                x: startUnits + col * stepUnits,
                y: startUnits + row * stepUnits,
            },
            snapEnabled
        );
    }

    /**
     * Converts a screen (clientX, clientY) point to normalized card-width coordinates on the active battlefield.
     */
    screenPointToBattlefieldUnits(clientX: number, clientY: number): Point {
        const cardWidth = this.settings.get('currentCardWidth');
        const cardHeight = cardHeightPx(cardWidth);
        const activeZone = this.container?.querySelector(
            '.play-zone'
        ) as HTMLElement | null;
        if (!activeZone) {
            return { x: 0.25, y: 0.25 };
        }
        const rect = activeZone.getBoundingClientRect();
        const rawPxX = clientX - rect.left - cardWidth / 2;
        const rawPxY = clientY - rect.top - cardHeight / 2;

        return snapPointUnits(
            {
                x: pxToUnits(rawPxX, cardWidth),
                y: pxToUnits(rawPxY, cardWidth),
            },
            this.settings.get('isSnapToGridEnabled')
        );
    }

    dropCardsOnBattlefield(
        cardIds: CardId[],
        clientX: number,
        clientY: number,
        leadCardId?: CardId
    ): void {
        if (!this.store.isViewingOwnZones()) return;
        const base = this.screenPointToBattlefieldUnits(clientX, clientY);
        const snapEnabled = this.settings.get('isSnapToGridEnabled');
        const me = this.store.getMyPlayer();
        const coords: Record<CardId, Point> = {};

        const leadCard = leadCardId ? me?.cards[leadCardId] : undefined;
        const allFromBattlefield =
            Boolean(leadCard && leadCard.zone === 'battlefield') &&
            cardIds.every((id) => me?.cards[id]?.zone === 'battlefield');

        if (allFromBattlefield && leadCard) {
            const dx = base.x - leadCard.x;
            const dy = base.y - leadCard.y;
            for (const id of cardIds) {
                const c = me!.cards[id]!;
                coords[id] = snapPointUnits(
                    {
                        x: Math.max(0, c.x + dx),
                        y: Math.max(0, c.y + dy),
                    },
                    snapEnabled
                );
            }
        } else {
            const cascadeStep = GRID_STEP_UNITS;
            cardIds.forEach((id, idx) => {
                coords[id] = {
                    x: Number((base.x + idx * cascadeStep).toFixed(4)),
                    y: Number((base.y + idx * cascadeStep).toFixed(4)),
                };
            });
        }

        this.store.dispatch({
            type: 'MOVE_CARDS',
            cardIds,
            toZone: 'battlefield',
            coords,
        });
    }

    render(): void {
        // Never wipe the battlefield DOM while the user is actively dragging a marquee box
        if (this.isMarqueeSelecting) return;

        const container = this.container;
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        const viewedId = this.store.getViewedPlayerId();
        if (!container || !game || !myId || !viewedId) return;

        const viewedPlayer = game.players[viewedId];
        if (!viewedPlayer) return;

        const cardWidth = this.settings.get('currentCardWidth');
        const cardHeight = cardHeightPx(cardWidth);
        const isOwn = viewedId === myId;
        const mySelected = new Set(
            game.players[myId]?.selectedCardIds ?? []
        );

        container.innerHTML = '';

        // Battlefield owner watermark label
        const labelEl = document.createElement('div');
        labelEl.id = 'battlefield-label-overlay';
        labelEl.className = 'battlefield-label-overlay';
        labelEl.textContent = `${viewedPlayer.name}'s Battlefield`;
        container.appendChild(labelEl);

        // Active play zone surface
        const zoneEl = document.createElement('div');
        zoneEl.id = `play-zone-${viewedId}`;
        zoneEl.className = 'play-zone relative';
        zoneEl.setAttribute('data-room-name', game.roomName);

        const cards = this.store.getZoneCards(viewedId, 'battlefield');

        // Compute scrollable bounds from card positions
        let maxPxX = 100;
        let maxPxY = 100;
        for (const c of cards) {
            maxPxX = Math.max(maxPxX, unitsToPx(c.x, cardWidth) + cardWidth + 60);
            maxPxY = Math.max(
                maxPxY,
                unitsToPx(c.y, cardWidth) + cardHeight + 60
            );
        }
        zoneEl.style.width = `${maxPxX}px`;
        zoneEl.style.height = `${maxPxY}px`;
        zoneEl.style.minWidth = '100%';
        zoneEl.style.minHeight = '100%';

        // Render regular battlefield cards
        for (const card of cards) {
            const cardEl = this.cardRenderer.createCardElement(card, {
                location: 'battlefield',
                isInteractable: isOwn,
                isSelected: mySelected.has(card.id),
                onClick: (e, c) => this.onCardSelectionClick(e, c),
                onDoubleClick: (_e, c) => {
                    if (!isOwn) return;
                    this.store.dispatch({
                        type: 'TAP_CARDS',
                        cardIds: [c.id],
                        tapped: !c.tapped,
                    });
                },
                onDragStart: (e, c) => {
                    if (!e.dataTransfer) return;
                    const liveMe = this.store.getMyPlayer();
                    const selected = liveMe?.selectedCardIds ?? [];
                    const dragIds =
                        selected.length > 1 && selected.includes(c.id)
                            ? selected.filter(
                                  (id) =>
                                      liveMe?.cards[id]?.zone === 'battlefield'
                              )
                            : [c.id];
                    const payload: DragPayload = {
                        cardIds: dragIds.length > 0 ? dragIds : [c.id],
                        sourceZone: 'battlefield',
                        leadCardId: c.id,
                    };
                    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
                    e.dataTransfer.setData('text/plain', c.id);
                    e.dataTransfer.effectAllowed = 'move';
                },
                onCounterClick: (c, delta) => {
                    this.store.dispatch({
                        type: 'SET_COUNTERS',
                        cardIds: [c.id],
                        mode: 'delta',
                        value: delta,
                    });
                },
                onTouchDrop: (c, src, cx, cy) => {
                    this.onTouchDropCard(c.id, src, cx, cy);
                },
            });

            cardEl.style.position = 'absolute';
            cardEl.style.left = `${unitsToPx(card.x, cardWidth)}px`;
            cardEl.style.top = `${unitsToPx(card.y, cardWidth)}px`;
            cardEl.style.transform = card.tapped ? 'rotate(90deg)' : 'rotate(0deg)';
            cardEl.style.zIndex = '10';
            this.appendCombatAndTargetBadges(cardEl, card, viewedId, isOwn);
            zoneEl.appendChild(cardEl);
        }

        // Ghost Mode: show semi-transparent overlay of OUR battlefield when viewing an opponent
        if (!isOwn && this.settings.get('isGhostModeEnabled')) {
            const myCards = this.store.getZoneCards(myId, 'battlefield');
            this.renderGhostOverlayCards(zoneEl, myCards, cardWidth, {
                borderColor: '#48bb78',
                glowColor: 'rgba(72, 187, 120, 0.3)',
                opacity: '0.4',
                badgeIcon: '👤',
                badgeTitle: 'Your card (Ghost Mode)',
                zIndex: '1',
                mySelected,
            });
        }

        // Reverse Ghost Mode: show active turn player's cards on OUR battlefield
        if (
            isOwn &&
            this.settings.get('isReverseGhostModeEnabled') &&
            game.turnOrderSet
        ) {
            const activeTurnId = game.turnOrder[game.currentTurnIndex];
            if (
                activeTurnId &&
                activeTurnId !== myId &&
                game.players[activeTurnId]
            ) {
                const activeCards = this.store.getZoneCards(
                    activeTurnId,
                    'battlefield'
                );
                this.renderGhostOverlayCards(zoneEl, activeCards, cardWidth, {
                    borderColor: '#f59e0b',
                    glowColor: 'rgba(245, 158, 11, 0.4)',
                    opacity: '0.32',
                    badgeIcon: '⚡',
                    badgeTitle: `${game.players[activeTurnId].name}'s card (Reverse Ghost Mode)`,
                    zIndex: '2',
                    mySelected,
                });
            }
        }

        if (isOwn) {
            this.attachDropListeners(zoneEl);
        }

        container.appendChild(zoneEl);
    }

    private appendCombatAndTargetBadges(
        cardEl: HTMLElement,
        card: CardState,
        ownerId: PlayerId,
        isOwn: boolean
    ): void {
        const game = this.store.getGame();
        if (!game) return;

        const attackAssignment = game.combat?.[card.id];
        const blockingAgainst = Object.values(game.combat ?? {}).filter((c) =>
            c.blockerRefs.some(
                (b) => b.ownerId === ownerId && b.cardId === card.id
            )
        );
        const outgoingArrows = (game.arrows ?? []).filter(
            (a) => a.fromOwnerId === ownerId && a.fromCardId === card.id
        );

        if (
            !attackAssignment &&
            blockingAgainst.length === 0 &&
            outgoingArrows.length === 0
        ) {
            return;
        }

        // Counter-rotate when card is tapped so labels stay upright and easy to read!
        const stackWrap = document.createElement('div');
        stackWrap.className =
            'absolute left-1/2 bottom-1 z-30 flex flex-col items-center gap-0.5 pointer-events-auto';
        stackWrap.style.transform = card.tapped
            ? 'translateX(-50%) rotate(-90deg)'
            : 'translateX(-50%)';
        stackWrap.style.maxWidth = '145px';

        // 1. Attacking badge + live blocker feedback
        if (attackAssignment) {
            const defPlayer = game.players[attackAssignment.defenderPlayerId];
            const defCard =
                attackAssignment.defenderCardId && defPlayer
                    ? defPlayer.cards[attackAssignment.defenderCardId]
                    : undefined;
            const targetName = defCard
                ? defCard.displayName || defCard.name
                : (defPlayer?.name ?? 'Opponent');

            const atkBadge = document.createElement('div');
            atkBadge.className =
                'px-1.5 py-0.5 rounded text-[10px] font-bold text-white shadow-md whitespace-nowrap truncate max-w-full border border-white/25 flex items-center gap-1';
            atkBadge.style.backgroundColor = defPlayer?.color ?? '#dc2626';
            atkBadge.textContent = `⚔ → ${targetName}`;
            if (isOwn) {
                atkBadge.title = 'Click × to remove attacker from combat';
                const xBtn = document.createElement('button');
                xBtn.type = 'button';
                xBtn.className =
                    'ml-0.5 text-white/80 hover:text-white font-bold leading-none';
                xBtn.textContent = '×';
                xBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.store.dispatch({
                        type: 'REMOVE_ATTACKERS',
                        attackerCardIds: [card.id],
                    });
                });
                atkBadge.appendChild(xBtn);
            }
            stackWrap.appendChild(atkBadge);

            // Show live blockers right on the attacker so all 4 players see what's blocked vs unblocked!
            if (attackAssignment.blockerRefs.length === 0) {
                const unb = document.createElement('div');
                unb.className =
                    'px-1.5 py-0.2 rounded bg-gray-950/85 text-amber-300 border border-amber-400/40 text-[9px] font-semibold whitespace-nowrap shadow';
                unb.textContent = 'Unblocked';
                stackWrap.appendChild(unb);
            } else {
                for (const bRef of attackAssignment.blockerRefs) {
                    const bOwner = game.players[bRef.ownerId];
                    const bCard = bOwner?.cards[bRef.cardId];
                    if (!bCard) continue;
                    const blkPill = document.createElement('div');
                    blkPill.className =
                        'px-1.5 py-0.2 rounded bg-cyan-950/90 text-cyan-200 border border-cyan-400/50 text-[9px] font-semibold whitespace-nowrap truncate max-w-full shadow';
                    blkPill.textContent = `🛡 ${bCard.displayName || bCard.name}`;
                    blkPill.addEventListener('mouseenter', (e) => {
                        e.stopPropagation();
                        this.magnifier.show(bCard, false, {
                            anchorEl: blkPill,
                            forceShow: true,
                        });
                    });
                    blkPill.addEventListener('mouseleave', () => {
                        this.magnifier.hide();
                    });
                    stackWrap.appendChild(blkPill);
                }
            }
        }

        // 2. Blocking badge on defender's battlefield creature
        for (const blockedAtk of blockingAgainst) {
            const atkOwner = game.players[blockedAtk.attackerOwnerId];
            const atkCard = atkOwner?.cards[blockedAtk.attackerCardId];
            if (!atkCard) continue;

            const blkBadge = document.createElement('div');
            blkBadge.className =
                'px-1.5 py-0.5 rounded bg-cyan-900/95 text-cyan-100 border border-cyan-400/60 text-[9px] font-bold whitespace-nowrap truncate max-w-full shadow flex items-center gap-1';
            blkBadge.textContent = `🛡 ${atkCard.displayName || atkCard.name}`;
            blkBadge.addEventListener('mouseenter', (e) => {
                e.stopPropagation();
                this.magnifier.show(atkCard, false, {
                    anchorEl: blkBadge,
                    forceShow: true,
                });
            });
            blkBadge.addEventListener('mouseleave', () => {
                this.magnifier.hide();
            });

            if (isOwn) {
                const xBtn = document.createElement('button');
                xBtn.type = 'button';
                xBtn.className =
                    'text-cyan-300 hover:text-white font-bold leading-none';
                xBtn.textContent = '×';
                xBtn.title = 'Remove block';
                xBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.store.dispatch({
                        type: 'REMOVE_BLOCKERS',
                        blockerCardIds: [card.id],
                        attackerCardId: blockedAtk.attackerCardId,
                    });
                });
                blkBadge.appendChild(xBtn);
            }
            stackWrap.appendChild(blkBadge);
        }

        // 3. Outgoing target chips (`🎯 → Target`)
        for (const arrow of outgoingArrows) {
            let targetLabel = '';
            let previewCard: CardState | null = null;
            if (arrow.to.kind === 'player') {
                targetLabel =
                    game.players[arrow.to.playerId]?.name ?? 'Player';
            } else {
                const tOwner = game.players[arrow.to.ownerId];
                const tCard = tOwner?.cards[arrow.to.cardId] ?? null;
                previewCard = tCard;
                targetLabel = tCard?.displayName || tCard?.name || 'Card';
            }

            const tBadge = document.createElement('div');
            tBadge.className =
                'px-1.5 py-0.2 rounded bg-amber-950/90 text-amber-200 border border-amber-400/50 text-[9px] font-semibold whitespace-nowrap truncate max-w-full shadow flex items-center gap-1';
            tBadge.textContent = `🎯 ${targetLabel}`;

            if (previewCard) {
                const cardRef = previewCard;
                tBadge.addEventListener('mouseenter', (e) => {
                    e.stopPropagation();
                    this.magnifier.show(cardRef, false, {
                        anchorEl: tBadge,
                        forceShow: true,
                    });
                });
                tBadge.addEventListener('mouseleave', () => {
                    this.magnifier.hide();
                });
            }

            if (isOwn) {
                const xBtn = document.createElement('button');
                xBtn.type = 'button';
                xBtn.className =
                    'text-amber-300 hover:text-white font-bold leading-none';
                xBtn.textContent = '×';
                xBtn.title = 'Remove target';
                xBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.store.dispatch({
                        type: 'CLEAR_TARGET_ARROWS',
                        arrowId: arrow.id,
                    });
                });
                tBadge.appendChild(xBtn);
            }
            stackWrap.appendChild(tBadge);
        }

        cardEl.appendChild(stackWrap);
    }

    private renderGhostOverlayCards(
        zoneEl: HTMLElement,
        ghostCards: CardState[],
        cardWidth: number,
        style: {
            borderColor: string;
            glowColor: string;
            opacity: string;
            badgeIcon: string;
            badgeTitle: string;
            zIndex: string;
            mySelected: Set<string>;
        }
    ): void {
        for (const card of ghostCards) {
            const ghostEl = this.cardRenderer.createCardElement(card, {
                location: 'battlefield',
                isInteractable: false,
                isGhost: true,
                isSelected: style.mySelected.has(card.id),
                onClick: (e, c) => this.onCardSelectionClick(e, c),
            });

            ghostEl.style.position = 'absolute';
            ghostEl.style.left = `${unitsToPx(card.x, cardWidth)}px`;
            ghostEl.style.top = `${unitsToPx(card.y, cardWidth)}px`;
            ghostEl.style.transform = card.tapped
                ? 'rotate(90deg)'
                : 'rotate(0deg)';
            ghostEl.style.opacity = style.opacity;
            ghostEl.style.border = `2px dashed ${style.borderColor}`;
            ghostEl.style.boxShadow = `0 0 8px ${style.glowColor}`;
            ghostEl.style.zIndex = style.zIndex;

            const indicator = document.createElement('div');
            indicator.className =
                'absolute -top-2 -right-2 w-4 h-4 rounded-full border-2 border-white text-[10px] text-white flex items-center justify-center font-bold pointer-events-none';
            indicator.style.backgroundColor = style.borderColor;
            indicator.textContent = style.badgeIcon;
            indicator.title = style.badgeTitle;

            ghostEl.appendChild(indicator);
            zoneEl.appendChild(ghostEl);
        }
    }

    private attachDropListeners(zoneEl: HTMLElement): void {
        zoneEl.addEventListener('dragover', (e) => {
            if (!this.store.isViewingOwnZones()) return;
            e.preventDefault();
            zoneEl.classList.add('zone-active');
        });
        zoneEl.addEventListener('dragleave', () => {
            zoneEl.classList.remove('zone-active');
        });
        zoneEl.addEventListener('drop', (e) => {
            zoneEl.classList.remove('zone-active');
            if (!this.store.isViewingOwnZones()) return;
            e.preventDefault();
            e.stopPropagation();

            const raw = e.dataTransfer?.getData(DRAG_MIME);
            if (raw) {
                try {
                    const payload = JSON.parse(raw) as DragPayload;
                    if (payload.cardIds.length > 0) {
                        this.dropCardsOnBattlefield(
                            payload.cardIds,
                            e.clientX,
                            e.clientY,
                            payload.leadCardId
                        );
                    }
                    return;
                } catch {
                    // Fallback below
                }
            }
            const cardId = e.dataTransfer?.getData('text/plain');
            if (cardId) {
                this.dropCardsOnBattlefield([cardId], e.clientX, e.clientY);
            }
        });
    }

    private bindGlobalMarqueeHandlers(): void {
        const container = this.container;
        if (!container) return;

        // Mouse marquee start anywhere on empty battlefield container (not on a card)
        container.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            const target = e.target as HTMLElement | null;
            if (!target || target.closest('.card')) return;

            // Ignore clicks on container scrollbars
            const cRect = container.getBoundingClientRect();
            if (
                e.clientX > cRect.left + container.clientWidth ||
                e.clientY > cRect.top + container.clientHeight
            ) {
                return;
            }

            e.preventDefault();
            this.isMouseDownForMarquee = true;
            this.marqueeStartX = e.clientX;
            this.marqueeStartY = e.clientY;
            this.marqueeMatchedIds = [];
        });

        // Touch long-press (400ms) marquee start on empty battlefield
        let longTapTimer: ReturnType<typeof setTimeout> | null = null;
        container.addEventListener(
            'touchstart',
            (e) => {
                if (e.touches.length !== 1) return;
                const target = e.target as HTMLElement | null;
                if (!target || target.closest('.card')) return;
                const tx = e.touches[0].clientX;
                const ty = e.touches[0].clientY;
                longTapTimer = setTimeout(() => {
                    this.startActiveMarquee(tx, ty);
                }, 400);
            },
            { passive: true }
        );

        container.addEventListener(
            'touchmove',
            (e) => {
                if (this.isMarqueeSelecting && e.touches.length === 1) {
                    e.preventDefault();
                    this.updateMarquee(
                        e.touches[0].clientX,
                        e.touches[0].clientY
                    );
                } else if (longTapTimer) {
                    clearTimeout(longTapTimer);
                    longTapTimer = null;
                }
            },
            { passive: false }
        );

        container.addEventListener('touchend', () => {
            if (longTapTimer) {
                clearTimeout(longTapTimer);
                longTapTimer = null;
            }
            if (this.isMarqueeSelecting) {
                this.finishMarquee();
            }
        });

        document.addEventListener('mousemove', (e) => {
            if (this.isMouseDownForMarquee && !this.isMarqueeSelecting) {
                const dist = Math.hypot(
                    e.clientX - this.marqueeStartX,
                    e.clientY - this.marqueeStartY
                );
                if (dist >= 4) {
                    this.startActiveMarquee(
                        this.marqueeStartX,
                        this.marqueeStartY
                    );
                }
            }
            if (this.isMarqueeSelecting) {
                this.updateMarquee(e.clientX, e.clientY);
            }
        });

        document.addEventListener('mouseup', () => {
            this.isMouseDownForMarquee = false;
            if (this.isMarqueeSelecting) {
                this.finishMarquee();
            }
        });
    }

    private startActiveMarquee(startX: number, startY: number): void {
        this.isMarqueeSelecting = true;
        this.marqueeStartX = startX;
        this.marqueeStartY = startY;
        this.marqueeMatchedIds = [];

        // Clear existing visual selection classes immediately without wiping DOM
        this.container
            ?.querySelectorAll<HTMLElement>('.card.selected-card')
            .forEach((el) => el.classList.remove('selected-card'));

        const box = document.createElement('div');
        box.className = 'selection-box';
        box.style.position = 'fixed';
        box.style.left = `${startX}px`;
        box.style.top = `${startY}px`;
        box.style.width = '0px';
        box.style.height = '0px';
        box.style.zIndex = '99999';
        // Append to document.body so fixed viewport coords are 100% accurate and immune to container re-renders
        document.body.appendChild(box);
        this.selectionBoxEl = box;
    }

    private updateMarquee(clientX: number, clientY: number): void {
        if (!this.selectionBoxEl) return;
        const left = Math.min(this.marqueeStartX, clientX);
        const top = Math.min(this.marqueeStartY, clientY);
        const width = Math.abs(this.marqueeStartX - clientX);
        const height = Math.abs(this.marqueeStartY - clientY);

        this.selectionBoxEl.style.left = `${left}px`;
        this.selectionBoxEl.style.top = `${top}px`;
        this.selectionBoxEl.style.width = `${width}px`;
        this.selectionBoxEl.style.height = `${height}px`;

        const selRect = this.selectionBoxEl.getBoundingClientRect();
        const zoneEl = this.container?.querySelector('.play-zone');
        if (!zoneEl) return;

        const matchedIds: string[] = [];
        zoneEl
            .querySelectorAll<HTMLElement>('.card:not([data-ghost="true"])')
            .forEach((cardEl) => {
                const cRect = cardEl.getBoundingClientRect();
                const intersects =
                    selRect.left < cRect.right &&
                    selRect.right > cRect.left &&
                    selRect.top < cRect.bottom &&
                    selRect.bottom > cRect.top;
                cardEl.classList.toggle('selected-card', intersects);
                if (intersects && cardEl.dataset.id) {
                    matchedIds.push(cardEl.dataset.id);
                }
            });

        this.marqueeMatchedIds = matchedIds;

        // Throttle live multiplayer selection broadcasts during drag (render() is paused while isMarqueeSelecting)
        const now = Date.now();
        if (now - this.lastLiveSelectionSyncAt >= 80) {
            const current = this.store.getMyPlayer()?.selectedCardIds ?? [];
            if (current.join(',') !== matchedIds.join(',')) {
                this.lastLiveSelectionSyncAt = now;
                this.store.dispatch({
                    type: 'SET_SELECTION',
                    cardIds: matchedIds,
                });
            }
        }
    }

    private finishMarquee(): void {
        if (!this.isMarqueeSelecting) return;
        this.isMarqueeSelecting = false;
        this.isMouseDownForMarquee = false;

        if (this.selectionBoxEl) {
            this.selectionBoxEl.remove();
            this.selectionBoxEl = null;
        }

        const finalIds = [...this.marqueeMatchedIds];
        this.marqueeMatchedIds = [];

        // Block the browser's synthetic trailing click event from clearing the new selection
        this.justFinishedMarquee = true;
        setTimeout(() => {
            this.justFinishedMarquee = false;
        }, 160);

        const current = this.store.getMyPlayer()?.selectedCardIds ?? [];
        if (current.join(',') !== finalIds.join(',')) {
            this.store.dispatch({
                type: 'SET_SELECTION',
                cardIds: finalIds,
            });
        }
        this.render();
    }
}
