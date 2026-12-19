import type { ClientStore } from '@client-core/clientStore';
import type { RelatedCardInfo } from '@client-core/scryfallClient';
import { ZONE_LABELS, type CardState, type Zone } from '@shared/types';
import type { InteractionModeController } from './interactionMode';
import type { TokenSpawner } from './tokenSpawner';
import type { ZonePileView } from './zonePileView';

export class ContextMenuController {
    private readonly store: ClientStore;
    private readonly tokenSpawner: TokenSpawner;
    private readonly interactionMode: InteractionModeController;
    private readonly showMessage: (msg: string) => void;

    private activePopupEl: HTMLElement | null = null;
    private readonly bottomBarMenuEl: HTMLElement | null;
    private justOpenedAt = 0;

    constructor(params: {
        store: ClientStore;
        tokenSpawner: TokenSpawner;
        interactionMode: InteractionModeController;
        showMessage: (msg: string) => void;
    }) {
        this.store = params.store;
        this.tokenSpawner = params.tokenSpawner;
        this.interactionMode = params.interactionMode;
        this.showMessage = params.showMessage;
        this.bottomBarMenuEl = document.getElementById(
            'bottom-bar-context-menu'
        );

        this.bindGlobalContextListeners();
    }

    hideAll(): void {
        if (this.activePopupEl) {
            this.activePopupEl.remove();
            this.activePopupEl = null;
        }
        this.bottomBarMenuEl?.classList.add('hidden');
    }

    openBottomBarMenuAt(clientX: number, clientY: number): void {
        if (!this.bottomBarMenuEl) return;
        this.hideAll();
        this.justOpenedAt = Date.now();

        this.bottomBarMenuEl.style.left = `${clientX}px`;
        this.bottomBarMenuEl.style.top = `${clientY}px`;
        this.bottomBarMenuEl.classList.remove('hidden');
        this.clampToViewport(this.bottomBarMenuEl, clientX, clientY);
    }

    openZonePileMenu(
        clientX: number,
        clientY: number,
        pile: ZonePileView
    ): void {
        const viewedId = this.store.getViewedPlayerId();
        if (!viewedId) return;
        const zone = pile.getZone();
        const cards = this.store.getZoneCards(viewedId, zone);
        if (cards.length === 0) return;

        const isOwn = this.store.isViewingOwnZones();
        this.hideAll();
        this.justOpenedAt = Date.now();

        const menu = document.createElement('div');
        menu.className =
            'card-zone-context-menu fixed z-50 bg-gray-800 border border-gray-600 rounded-md shadow-lg py-1';

        if (!isOwn) {
            const header = document.createElement('div');
            header.className =
                'px-4 py-2 border-b border-gray-600 text-gray-300 text-xs font-semibold';
            header.textContent = `Viewing ${ZONE_LABELS[zone]} (View Only)`;
            menu.appendChild(header);
        }

        if (isOwn && pile.canShuffle()) {
            this.appendMenuItem(menu, `Shuffle ${ZONE_LABELS[zone]}`, () => {
                pile.shuffleZone();
            });
        }

        const viewLabel =
            cards.length === 1
                ? isOwn
                    ? 'View this card'
                    : `View ${ZONE_LABELS[zone]} card`
                : isOwn
                  ? `View all cards (${cards.length})`
                  : `View all ${ZONE_LABELS[zone]} cards (${cards.length})`;

        this.appendMenuItem(menu, viewLabel, () => {
            pile.openBrowser();
        });

        if (isOwn && zone === 'library') {
            this.appendMenuItem(menu, 'Draw multiple cards...', () => {
                pile.promptDrawMultiple();
            });
        }

        if (isOwn && zone === 'command' && cards.length > 0) {
            const topCmd = cards[cards.length - 1];
            this.appendMenuItem(
                menu,
                `⚡ Cast "${topCmd.displayName || topCmd.name}" to Stack`,
                () => {
                    this.store.dispatch({
                        type: 'MOVE_CARDS',
                        cardIds: [topCmd.id],
                        toZone: 'stack',
                    });
                }
            );
            this.appendMenuItem(
                menu,
                `Put "${topCmd.displayName || topCmd.name}" Trigger on Stack`,
                () => {
                    this.store.dispatch({
                        type: 'PUSH_ABILITY_TO_STACK',
                        sourceCardId: topCmd.id,
                        abilityCardId: `${topCmd.id}-trig-${Date.now()}`,
                    });
                }
            );
        }

        // Show Top Card toggle
        const topBtn = document.createElement('button');
        topBtn.className =
            'w-full px-4 py-2 text-left text-sm text-white hover:bg-gray-700 transition-colors flex items-center justify-between gap-4';
        const label = document.createElement('span');
        label.textContent = 'Show Top Card';
        const pill = document.createElement('span');
        const on = pile.isShowingTopCard();
        pill.className = `px-2 py-0.5 rounded-full text-xs font-semibold ${
            on ? 'bg-green-600' : 'bg-red-600'
        }`;
        pill.textContent = on ? 'On' : 'Off';
        topBtn.appendChild(label);
        topBtn.appendChild(pill);
        topBtn.addEventListener('click', () => {
            pile.toggleShowTopCard();
            this.hideAll();
        });
        menu.appendChild(topBtn);

        document.body.appendChild(menu);
        this.activePopupEl = menu;
        this.clampToViewport(menu, clientX, clientY);
    }

    openCardMenu(
        clientX: number,
        clientY: number,
        ownedCards: CardState[]
    ): void {
        if (ownedCards.length === 0) return;
        this.hideAll();
        this.justOpenedAt = Date.now();

        const cardIds = ownedCards.map((c) => c.id);
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        const bfCards = ownedCards.filter((c) => c.zone === 'battlefield');
        const handCards = ownedCards.filter((c) => c.zone === 'hand');
        const stackCards = ownedCards.filter((c) => c.zone === 'stack');

        const menu = document.createElement('div');
        menu.className =
            'card-context-menu fixed z-50 bg-gray-800 border border-gray-600 rounded-md shadow-lg py-1 text-sm';

        const header = document.createElement('div');
        header.className =
            'px-4 py-2 border-b border-gray-600 text-gray-300 text-xs font-semibold';
        header.textContent = `${ownedCards.length} card${
            ownedCards.length > 1 ? 's' : ''
        } selected`;
        menu.appendChild(header);

        // Combat, Targeting, Hand Reveal & Stack Quick Actions
        if (handCards.length > 0) {
            this.appendMenuItem(menu, '⚡ Cast / Put on Stack (S)', () => {
                this.store.dispatch({
                    type: 'MOVE_CARDS',
                    cardIds: handCards.map((c) => c.id),
                    toZone: 'stack',
                });
            });

            this.appendHandRevealItems(menu, handCards);
            this.appendSeparator(menu);
        }

        if (bfCards.length > 0) {
            const bfIds = bfCards.map((c) => c.id);
            this.appendMenuItem(menu, '⚔ Declare Attackers... (A)', () => {
                this.interactionMode.startAttackMode(bfIds);
            });

            if (game && Object.keys(game.combat ?? {}).length > 0) {
                this.appendMenuItem(menu, '🛡 Assign as Blocker... (B)', () => {
                    this.interactionMode.startBlockMode(bfIds);
                });
            }

            const isInCombat =
                game &&
                (bfIds.some((id) => Boolean(game.combat[id])) ||
                    Object.values(game.combat ?? {}).some((c) =>
                        c.blockerRefs.some(
                            (b) =>
                                b.ownerId === myId && bfIds.includes(b.cardId)
                        )
                    ));
            if (isInCombat) {
                this.appendMenuItem(menu, 'Remove from Combat', () => {
                    this.store.dispatch({
                        type: 'REMOVE_ATTACKERS',
                        attackerCardIds: bfIds,
                    });
                    this.store.dispatch({
                        type: 'REMOVE_BLOCKERS',
                        blockerCardIds: bfIds,
                    });
                });
            }

            this.appendMenuItem(
                menu,
                '⚡ Put Trigger / Ability on Stack (S)',
                () => {
                    for (const c of bfCards) {
                        this.store.dispatch({
                            type: 'PUSH_ABILITY_TO_STACK',
                            sourceCardId: c.id,
                            abilityCardId: `${c.id}-trig-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
                        });
                    }
                }
            );
            if (bfCards.length === 1) {
                this.appendMenuItem(
                    menu,
                    'Put Labeled Ability on Stack...',
                    () => {
                        const label = prompt(
                            `Optional label for ${bfCards[0].displayName || bfCards[0].name} ability (e.g. "ETB", "Tap", "Ward"):`,
                            ''
                        );
                        if (label === null) return;
                        this.store.dispatch({
                            type: 'PUSH_ABILITY_TO_STACK',
                            sourceCardId: bfCards[0].id,
                            abilityCardId: `${bfCards[0].id}-trig-${Date.now()}`,
                            label: label.trim() || undefined,
                        });
                    }
                );
            }
        }

        if (bfCards.length === 1 || stackCards.length === 1) {
            const srcCard = stackCards[0] ?? bfCards[0];
            this.appendMenuItem(menu, '🎯 Point Target Arrow... (T)', () => {
                this.interactionMode.startTargetMode(srcCard.id);
            });
        }

        const hasOutgoingArrows =
            game &&
            (game.arrows ?? []).some(
                (a) => a.fromOwnerId === myId && cardIds.includes(a.fromCardId)
            );
        if (hasOutgoingArrows) {
            this.appendMenuItem(menu, 'Clear Target Arrows', () => {
                this.store.dispatch({
                    type: 'CLEAR_TARGET_ARROWS',
                    fromCardIds: cardIds,
                });
            });
        }

        if (bfCards.length > 0 || stackCards.length > 0) {
            this.appendSeparator(menu);
        }

        const moveTargets: Array<{
            label: string;
            zone: Zone;
            position?: 'top' | 'bottom';
        }> = [
            ...(handCards.length === 0 && stackCards.length === 0
                ? [{ label: 'Send to Stack', zone: 'stack' as Zone }]
                : []),
            { label: 'Send to Library (Top)', zone: 'library', position: 'top' },
            {
                label: 'Send to Library (Bottom)',
                zone: 'library',
                position: 'bottom',
            },
            { label: 'Send to Hand', zone: 'hand' },
            { label: 'Send to Graveyard', zone: 'graveyard' },
            { label: 'Send to Exile', zone: 'exile' },
            { label: 'Send to Command Zone', zone: 'command' },
        ];

        for (const target of moveTargets) {
            this.appendMenuItem(menu, target.label, () => {
                this.store.dispatch({
                    type: 'MOVE_CARDS',
                    cardIds,
                    toZone: target.zone,
                    position: target.position,
                });
            });
        }

        this.appendSeparator(menu);

        this.appendMenuItem(menu, 'Copy Card(s)', () => {
            this.tokenSpawner.cloneOwnedCards(ownedCards);
        });

        this.appendMenuItem(menu, 'Flip Card(s)', () => {
            this.store.dispatch({
                type: 'FLIP_CARDS',
                cardIds,
            });
        });

        this.appendMenuItem(menu, 'Add Counter', () => {
            this.store.dispatch({
                type: 'SET_COUNTERS',
                cardIds,
                mode: 'delta',
                value: 1,
            });
        });

        this.appendMenuItem(menu, 'Set Counters...', () => {
            this.promptSetCounters(ownedCards);
        });

        if (ownedCards.some((c) => c.counters !== 0)) {
            this.appendMenuItem(menu, 'Remove Counter', () => {
                this.store.dispatch({
                    type: 'SET_COUNTERS',
                    cardIds,
                    mode: 'delta',
                    value: -1,
                });
            });
        }

        // Related Scryfall tokens / meld parts
        const related = this.collectRelatedParts(ownedCards);
        if (related.length > 0) {
            this.appendSeparator(menu);
            const relHeader = document.createElement('div');
            relHeader.className =
                'px-4 py-1 text-gray-400 text-[11px] font-semibold uppercase';
            relHeader.textContent = `Create Related Cards (${related.length})`;
            menu.appendChild(relHeader);

            const listParent =
                related.length > 3 ? document.createElement('div') : menu;
            if (related.length > 3) {
                listParent.className =
                    'max-h-32 overflow-y-auto border border-gray-600 rounded mx-2 mb-1';
                menu.appendChild(listParent);
            }

            for (const part of related) {
                let label = `Create "${part.name}"`;
                if (part.type && part.type !== 'related') {
                    const pretty = part.type
                        .replace(/_/g, ' ')
                        .replace(/\b\w/g, (ch) => ch.toUpperCase());
                    label += ` (${pretty})`;
                }
                this.appendMenuItem(listParent, label, () => {
                    void this.tokenSpawner.spawnRelatedToken(part);
                });
            }
        }

        document.body.appendChild(menu);
        this.activePopupEl = menu;
        this.clampToViewport(menu, clientX, clientY);
    }

    openOpponentCardMenu(
        clientX: number,
        clientY: number,
        opponentCards: CardState[]
    ): void {
        if (opponentCards.length === 0) return;
        this.hideAll();
        this.justOpenedAt = Date.now();

        const menu = document.createElement('div');
        menu.className =
            'card-context-menu fixed z-50 bg-gray-800 border border-gray-600 rounded-md shadow-lg py-1 text-sm';

        const header = document.createElement('div');
        header.className =
            'px-4 py-2 border-b border-gray-600 text-gray-300 text-xs font-semibold';
        header.textContent =
            opponentCards.length === 1
                ? `${opponentCards[0].displayName || opponentCards[0].name} (Opponent)`
                : `${opponentCards.length} opponent cards selected`;
        menu.appendChild(header);

        this.appendMenuItem(menu, 'Copy to Your Battlefield (X)', () => {
            this.tokenSpawner.copyCardsToMyBattlefield(opponentCards);
        });

        const related = this.collectRelatedParts(opponentCards);
        if (related.length > 0) {
            this.appendSeparator(menu);
            const relHeader = document.createElement('div');
            relHeader.className =
                'px-4 py-1 text-gray-400 text-[11px] font-semibold uppercase';
            relHeader.textContent = `Create Related Cards (${related.length})`;
            menu.appendChild(relHeader);

            const listParent =
                related.length > 3 ? document.createElement('div') : menu;
            if (related.length > 3) {
                listParent.className =
                    'max-h-32 overflow-y-auto border border-gray-600 rounded mx-2 mb-1';
                menu.appendChild(listParent);
            }

            for (const part of related) {
                let label = `Create "${part.name}"`;
                if (part.type && part.type !== 'related') {
                    const pretty = part.type
                        .replace(/_/g, ' ')
                        .replace(/\b\w/g, (ch) => ch.toUpperCase());
                    label += ` (${pretty})`;
                }
                this.appendMenuItem(listParent, label, () => {
                    void this.tokenSpawner.spawnRelatedToken(part);
                });
            }
        }

        document.body.appendChild(menu);
        this.activePopupEl = menu;
        this.clampToViewport(menu, clientX, clientY);
    }

    openHandRevealPicker(handCards: CardState[]): void {
        const realHandCards = handCards.filter(
            (c) => c.zone === 'hand' && !c.isToken
        );
        if (realHandCards.length === 0) return;

        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        if (!game || !myId) return;

        const connectedOpponents = Object.values(game.players)
            .filter((p) => p.id !== myId && p.isConnected)
            .sort((a, b) => a.seatIndex - b.seatIndex);

        if (connectedOpponents.length === 0) {
            this.showMessage(
                'No connected opponents are currently in the room to reveal cards to.'
            );
            return;
        }

        // Anchor popup right above the first selected/hovered hand card in `#hand-zone`
        const firstEl = document.querySelector(
            `#hand-zone .card[data-id="${CSS.escape(realHandCards[0].id)}"]`
        );
        const rect = firstEl?.getBoundingClientRect();
        const cx = rect
            ? Math.round(rect.left + rect.width / 2)
            : Math.round(window.innerWidth / 2);
        const cy = rect
            ? Math.max(40, Math.round(rect.top - 12))
            : Math.round(window.innerHeight - 180);

        this.hideAll();
        this.justOpenedAt = Date.now();

        const menu = document.createElement('div');
        menu.className =
            'card-context-menu fixed z-50 bg-gray-800 border border-gray-600 rounded-md shadow-xl py-1 text-sm';

        const header = document.createElement('div');
        header.className =
            'px-4 py-2 border-b border-gray-600 text-gray-300 text-xs font-semibold';
        header.textContent =
            realHandCards.length === 1
                ? `Reveal "${realHandCards[0].displayName || realHandCards[0].name}"`
                : `Reveal ${realHandCards.length} hand cards`;
        menu.appendChild(header);

        this.appendHandRevealItems(menu, realHandCards);

        document.body.appendChild(menu);
        this.activePopupEl = menu;
        const menuRect = menu.getBoundingClientRect();
        this.clampToViewport(
            menu,
            Math.max(8, Math.round(cx - menuRect.width / 2)),
            Math.max(8, Math.round(cy - menuRect.height))
        );
    }

    private appendHandRevealItems(
        parent: HTMLElement,
        handCards: CardState[]
    ): void {
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        if (!game || !myId) return;

        const realIds = handCards
            .filter((c) => c.zone === 'hand' && !c.isToken)
            .map((c) => c.id);
        if (realIds.length === 0) return;

        const connectedOpponents = Object.values(game.players)
            .filter((p) => p.id !== myId && p.isConnected)
            .sort((a, b) => a.seatIndex - b.seatIndex);

        if (connectedOpponents.length === 0) return;

        const subHeader = document.createElement('div');
        subHeader.className =
            'px-4 pt-1.5 pb-0.5 text-gray-400 text-[11px] font-semibold uppercase tracking-wide';
        subHeader.textContent = 'Show from Hand (R)';
        parent.appendChild(subHeader);

        for (const opp of connectedOpponents) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
                'w-full px-4 py-1.5 text-left text-white hover:bg-gray-700 transition-colors text-sm flex items-center gap-2';

            const dot = document.createElement('span');
            dot.className = 'w-2 h-2 rounded-full flex-shrink-0';
            dot.style.backgroundColor = opp.color;
            btn.appendChild(dot);

            const txt = document.createElement('span');
            txt.className = 'truncate';
            txt.textContent = `Privately show ${opp.name}`;
            btn.appendChild(txt);

            btn.addEventListener('click', () => {
                this.hideAll();
                void this.store
                    .revealHandCards(realIds, opp.id)
                    .catch((err) => {
                        this.showMessage(
                            err instanceof Error
                                ? err.message
                                : 'Could not reveal card(s)'
                        );
                    });
            });
            parent.appendChild(btn);
        }

        if (connectedOpponents.length > 0) {
            this.appendMenuItem(parent, '👁 Reveal to Everyone', () => {
                void this.store
                    .revealHandCards(realIds, 'all')
                    .catch((err) => {
                        this.showMessage(
                            err instanceof Error
                                ? err.message
                                : 'Could not reveal card(s)'
                        );
                    });
            });
        }
    }

    private promptSetCounters(cards: CardState[]): void {
        const vals = cards.map((c) => c.counters ?? 0);
        const min = Math.min(...vals);
        const max = Math.max(...vals);
        const rangeLabel =
            min === max ? `Current: ${max}` : `Range: ${min} to ${max}`;
        const raw = prompt(
            `Set counters for ${cards.length} card${
                cards.length > 1 ? 's' : ''
            } (${rangeLabel}).\nNegative values allowed; 0 clears counters:`,
            String(max)
        );
        if (raw === null) return;
        const parsed = parseInt(raw, 10);
        if (Number.isNaN(parsed)) {
            this.showMessage('Please enter a valid integer.');
            return;
        }
        this.store.dispatch({
            type: 'SET_COUNTERS',
            cardIds: cards.map((c) => c.id),
            mode: 'set',
            value: parsed,
        });
    }

    private collectRelatedParts(cards: CardState[]): RelatedCardInfo[] {
        const seen = new Set<string>();
        const all: RelatedCardInfo[] = [];
        for (const card of cards) {
            const parts = this.store.scryfall.getRelatedParts(card);
            for (const p of parts) {
                if (!seen.has(p.scryfallId)) {
                    seen.add(p.scryfallId);
                    all.push(p);
                }
            }
        }
        return all;
    }

    private appendMenuItem(
        parent: HTMLElement,
        text: string,
        onClick: () => void
    ): void {
        const btn = document.createElement('button');
        btn.className =
            'w-full px-4 py-2 text-left text-white hover:bg-gray-700 transition-colors text-sm';
        btn.textContent = text;
        btn.addEventListener('click', () => {
            this.hideAll();
            onClick();
        });
        parent.appendChild(btn);
    }

    private appendSeparator(parent: HTMLElement): void {
        const sep = document.createElement('div');
        sep.className = 'border-t border-gray-600 my-1';
        parent.appendChild(sep);
    }

    private clampToViewport(
        el: HTMLElement,
        clientX: number,
        clientY: number
    ): void {
        el.style.left = `${clientX}px`;
        el.style.top = `${clientY}px`;
        const rect = el.getBoundingClientRect();

        let left = clientX;
        let top = clientY;

        if (rect.right > window.innerWidth - 8) {
            left = Math.max(8, clientX - rect.width);
        }
        if (rect.bottom > window.innerHeight - 8) {
            top = Math.max(8, clientY - rect.height);
            if (rect.height > window.innerHeight - 16) {
                el.style.maxHeight = `${window.innerHeight - 16}px`;
                el.style.overflowY = 'auto';
            }
        }

        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
    }

    private bindGlobalContextListeners(): void {
        document.addEventListener('click', (e) => {
            if (Date.now() - this.justOpenedAt < 80) return;
            const target = e.target as HTMLElement | null;
            if (
                target?.closest('.card-context-menu') ||
                target?.closest('.card-zone-context-menu') ||
                target?.closest('#bottom-bar-context-menu')
            ) {
                return;
            }
            this.hideAll();
        });

        document.addEventListener('contextmenu', (e) => {
            const target = e.target as HTMLElement | null;
            if (!target) return;

            // Allow standard browser context menu inside text inputs / textareas
            if (
                target.tagName === 'INPUT' ||
                target.tagName === 'TEXTAREA' ||
                target.isContentEditable
            ) {
                return;
            }

            e.preventDefault();
            this.triggerAtElement(target, e.clientX, e.clientY);
        });

        // Two-finger tap support for touch devices
        let twoFingerTimer: ReturnType<typeof setTimeout> | null = null;
        document.addEventListener(
            'touchstart',
            (e) => {
                if (e.touches.length !== 2) return;
                if (twoFingerTimer) clearTimeout(twoFingerTimer);
                const cx = Math.round(
                    (e.touches[0].clientX + e.touches[1].clientX) / 2
                );
                const cy = Math.round(
                    (e.touches[0].clientY + e.touches[1].clientY) / 2
                );
                twoFingerTimer = setTimeout(() => {
                    const hit = document.elementFromPoint(
                        cx,
                        cy
                    ) as HTMLElement | null;
                    if (!hit) return;
                    const pileEl = hit.closest(
                        '#library, #graveyard-pile, #exile-pile, #command-pile'
                    );
                    if (pileEl) {
                        pileEl.dispatchEvent(
                            new MouseEvent('contextmenu', {
                                bubbles: true,
                                cancelable: true,
                                clientX: cx,
                                clientY: cy,
                            })
                        );
                        return;
                    }
                    this.triggerAtElement(hit, cx, cy);
                }, 120);
            },
            { passive: true }
        );
    }

    private triggerAtElement(
        target: HTMLElement,
        clientX: number,
        clientY: number
    ): void {
        const me = this.store.getMyPlayer();
        if (!me) return;

        const cardEl = target.closest('.card') as HTMLElement | null;
        const inStackDock = Boolean(target.closest('#stack-dock'));
        const inPlayOrHand = Boolean(
            target.closest('.play-zone') || target.closest('#hand-zone')
        );

        if (inStackDock && cardEl?.dataset.id) {
            const stackCard = me.cards[cardEl.dataset.id];
            if (stackCard && stackCard.zone === 'stack') {
                this.openCardMenu(clientX, clientY, [stackCard]);
                return;
            }
            const foundStack = this.store.findCardGlobal(cardEl.dataset.id);
            if (foundStack && foundStack.ownerId !== me.id) {
                this.openOpponentCardMenu(clientX, clientY, [foundStack.card]);
                return;
            }
        }

        if ((cardEl || inPlayOrHand) && this.store.isViewingOwnZones()) {
            let selectedIds = [...me.selectedCardIds];

            if (cardEl?.dataset.id) {
                const cid = cardEl.dataset.id;
                if (
                    me.cards[cid] &&
                    (selectedIds.length <= 1 || !selectedIds.includes(cid))
                ) {
                    if (!selectedIds.includes(cid)) {
                        selectedIds = [cid];
                        this.store.dispatch({
                            type: 'SET_SELECTION',
                            cardIds: selectedIds,
                        });
                    }
                }
            }

            const ownedSelected = selectedIds
                .map((id) => me.cards[id])
                .filter(
                    (c): c is CardState =>
                        Boolean(c) &&
                        (c.zone === 'battlefield' || c.zone === 'hand')
                );

            if (ownedSelected.length > 0) {
                this.openCardMenu(clientX, clientY, ownedSelected);
                return;
            }
        }

        // Right-clicking opponent card(s) on an opponent's battlefield (for copying / creating related tokens)
        if (
            (cardEl || target.closest('.play-zone')) &&
            !this.store.isViewingOwnZones()
        ) {
            let selectedIds = [...me.selectedCardIds];
            if (cardEl?.dataset.id) {
                const cid = cardEl.dataset.id;
                const found = this.store.findCardGlobal(cid);
                if (
                    found &&
                    found.ownerId !== me.id &&
                    (selectedIds.length <= 1 || !selectedIds.includes(cid))
                ) {
                    if (!selectedIds.includes(cid)) {
                        selectedIds = [cid];
                        this.store.dispatch({
                            type: 'SET_SELECTION',
                            cardIds: selectedIds,
                        });
                    }
                }
            }

            const oppSelected = selectedIds
                .map((id) => this.store.findCardGlobal(id))
                .filter(
                    (
                        item
                    ): item is { card: CardState; ownerId: string } =>
                        Boolean(
                            item &&
                                item.ownerId !== me.id &&
                                item.card.zone === 'battlefield'
                        )
                )
                .map((item) => item.card);

            if (oppSelected.length > 0) {
                this.openOpponentCardMenu(clientX, clientY, oppSelected);
                return;
            }
        }

        if (
            target.closest('#bottom-bar') &&
            !target.closest(
                '#library, #graveyard-pile, #exile-pile, #command-pile, #hand-zone'
            )
        ) {
            this.openBottomBarMenuAt(clientX, clientY);
        }
    }
}
