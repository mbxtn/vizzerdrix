import type { ClientStore } from '@client-core/clientStore';
import type { ScryfallCard } from '@scryfall/api-types';
import type { CardId, CardState, Point, Zone } from '@shared/types';
import {
    type CardRenderer,
    DRAG_MIME,
    type DragPayload,
} from './cardRenderer';
import type { InteractionModeController } from './interactionMode';
import type { MagnifyPreview } from './magnifyPreview';

function isInstantOrSorcery(cardData: ScryfallCard.Any | null): boolean {
    if (!cardData) return false;
    let typeLine = '';
    if ('type_line' in cardData && typeof cardData.type_line === 'string') {
        typeLine = cardData.type_line;
    } else if (
        'card_faces' in cardData &&
        Array.isArray(cardData.card_faces) &&
        cardData.card_faces[0] &&
        'type_line' in cardData.card_faces[0]
    ) {
        typeLine = String(cardData.card_faces[0].type_line ?? '');
    }
    return typeLine.includes('Instant') || typeLine.includes('Sorcery');
}

export class StackDockView {
    private readonly store: ClientStore;
    private readonly cardRenderer: CardRenderer;
    private readonly magnifier: MagnifyPreview;
    private readonly interactionMode: InteractionModeController;
    private readonly computeNextBattlefieldPoint: () => Point;
    private readonly onTouchDropCard: (
        cardId: string,
        sourceZone: Zone,
        clientX: number,
        clientY: number
    ) => void;

    private readonly dockEl: HTMLElement | null;
    private readonly onVisibilityChange?: () => void;
    private isDraggingAnyCard = false;
    private isCollapsed = false;

    constructor(params: {
        store: ClientStore;
        cardRenderer: CardRenderer;
        magnifier: MagnifyPreview;
        interactionMode: InteractionModeController;
        computeNextBattlefieldPoint: () => Point;
        onVisibilityChange?: () => void;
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
        this.interactionMode = params.interactionMode;
        this.computeNextBattlefieldPoint = params.computeNextBattlefieldPoint;
        this.onVisibilityChange = params.onVisibilityChange;
        this.onTouchDropCard = params.onTouchDropCard;

        this.dockEl = document.getElementById('stack-dock');
        this.bindEvents();
    }

    isMinimized(): boolean {
        return this.isCollapsed;
    }

    private bindEvents(): void {
        document.addEventListener('dragstart', (e) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest('.card')) {
                this.isDraggingAnyCard = true;
                this.render();
            }
        });

        document.addEventListener('dragend', () => {
            if (this.isDraggingAnyCard) {
                this.isDraggingAnyCard = false;
                this.render();
            }
        });

        if (!this.dockEl) return;

        this.dockEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            this.dockEl?.classList.add('ring-2', 'ring-amber-400');
        });

        this.dockEl.addEventListener('dragleave', () => {
            this.dockEl?.classList.remove('ring-2', 'ring-amber-400');
        });

        this.dockEl.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.isDraggingAnyCard = false;
            this.dockEl?.classList.remove('ring-2', 'ring-amber-400');

            const raw = e.dataTransfer?.getData(DRAG_MIME);
            if (!raw) return;
            try {
                const payload = JSON.parse(raw) as DragPayload;
                if (
                    Array.isArray(payload.cardIds) &&
                    payload.cardIds.length > 0
                ) {
                    this.store.dispatch({
                        type: 'MOVE_CARDS',
                        cardIds: payload.cardIds,
                        toZone: 'stack',
                    });
                }
            } catch {
                // Ignore malformed payload
            }
        });
    }

    private resolveSmartStackItem(card: CardState): void {
        if (card.tokenKind === 'trigger') {
            this.store.dispatch({
                type: 'MOVE_CARDS',
                cardIds: [card.id],
                toZone: 'graveyard',
            });
            return;
        }

        const scryfallData = this.store.scryfall.resolveCard(card);
        if (isInstantOrSorcery(scryfallData)) {
            this.store.dispatch({
                type: 'MOVE_CARDS',
                cardIds: [card.id],
                toZone: 'graveyard',
            });
            return;
        }

        const pt = this.computeNextBattlefieldPoint();
        this.store.dispatch({
            type: 'MOVE_CARDS',
            cardIds: [card.id],
            toZone: 'battlefield',
            coords: { [card.id]: pt },
            fromHandCascade: true,
        });
    }

    render(): void {
        const dock = this.dockEl;
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        if (!dock || !game || !myId) return;

        const stackItems = game.stack ?? [];

        if (stackItems.length === 0) {
            this.isCollapsed = false;
            if (!this.isDraggingAnyCard) {
                dock.classList.add('hidden');
                dock.innerHTML = '';
                return;
            }

            // Show subtle drop target while dragging a card so players can drag-cast to the Stack
            dock.classList.remove('hidden');
            dock.innerHTML = '';
            const dropBox = document.createElement('div');
            dropBox.className =
                'w-64 rounded-xl border-2 border-dashed border-amber-400/70 bg-gray-900/90 px-4 py-4 text-center shadow-2xl backdrop-blur-sm';
            dropBox.innerHTML =
                '<div class="text-xs font-bold text-amber-300 uppercase tracking-wide">⚡ Cast to Stack</div>' +
                '<div class="text-[11px] text-gray-400 mt-0.5">Drop card here (or press S)</div>';
            dock.appendChild(dropBox);
            return;
        }

        dock.classList.remove('hidden');
        dock.innerHTML = '';

        const panel = document.createElement('div');
        panel.className =
            'w-72 sm:w-80 rounded-xl border border-amber-500/50 bg-gray-900/95 shadow-2xl backdrop-blur-md overflow-hidden flex flex-col max-h-[62vh]';

        // Header
        const header = document.createElement('div');
        header.className =
            'px-3 py-2 bg-amber-950/50 border-b border-amber-500/30 flex items-center justify-between gap-2';

        const titleWrap = document.createElement('div');
        titleWrap.className = 'flex items-center gap-2';

        const titleBadge = document.createElement('span');
        titleBadge.className =
            'px-1.5 py-0.5 text-[10px] font-bold rounded bg-amber-500 text-gray-950';
        titleBadge.textContent = String(stackItems.length);
        titleWrap.appendChild(titleBadge);

        const titleText = document.createElement('span');
        titleText.className =
            'text-xs font-bold uppercase tracking-wider text-amber-200';
        titleText.textContent = 'The Stack (LIFO)';
        titleWrap.appendChild(titleText);

        header.appendChild(titleWrap);

        const collapseBtn = document.createElement('button');
        collapseBtn.type = 'button';
        collapseBtn.className =
            'px-2 py-0.5 text-[11px] rounded bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 transition-colors';
        collapseBtn.textContent = this.isCollapsed ? 'Expand' : 'Minimize';
        collapseBtn.addEventListener('click', () => {
            this.isCollapsed = !this.isCollapsed;
            this.render();
            this.onVisibilityChange?.();
        });
        header.appendChild(collapseBtn);
        panel.appendChild(header);

        if (this.isCollapsed) {
            dock.appendChild(panel);
            return;
        }

        // Items list (top of stack first = last index down to 0)
        const listEl = document.createElement('div');
        listEl.className =
            'p-2.5 overflow-y-auto flex flex-col gap-2';

        const mode = this.interactionMode.getMode();
        const isTargeting = mode.kind === 'target';

        for (let i = stackItems.length - 1; i >= 0; i--) {
            const ref = stackItems[i];
            const owner = game.players[ref.ownerId];
            const card = owner?.cards[ref.cardId];
            if (!owner || !card) continue;

            const isTop = i === stackItems.length - 1;
            const isMine = ref.ownerId === myId;
            const stepNum = i + 1;

            const itemEl = document.createElement('div');
            itemEl.className =
                'rounded-lg border p-2 flex gap-2.5 items-start transition-colors ' +
                (isTop
                    ? 'bg-gray-800/95 border-amber-400/70 shadow-md'
                    : 'bg-gray-800/60 border-gray-700/80') +
                (isTargeting ? ' hover:border-amber-300 cursor-crosshair' : '');

            // Miniature interactive card thumbnail
            const thumbWrap = document.createElement('div');
            thumbWrap.className = 'flex-shrink-0';

            const cardEl = this.cardRenderer.createCardElement(card, {
                location: 'stack',
                isInteractable: isMine,
                onClick: (e) => {
                    if (this.interactionMode.getMode().kind === 'target') {
                        e.preventDefault();
                        e.stopPropagation();
                        this.interactionMode.completeTargetOnCard(
                            card.id,
                            ref.ownerId
                        );
                    }
                },
                onDragStart: (e, c) => {
                    if (!isMine || !e.dataTransfer) return;
                    const payload: DragPayload = {
                        cardIds: [c.id],
                        sourceZone: 'stack',
                        leadCardId: c.id,
                    };
                    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
                    e.dataTransfer.setData('text/plain', c.id);
                    e.dataTransfer.effectAllowed = 'move';
                },
                onTouchDrop: (c, src, cx, cy) => {
                    if (isMine) {
                        this.onTouchDropCard(c.id, src, cx, cy);
                    }
                },
            });
            cardEl.style.width = '54px';
            cardEl.style.borderColor = owner.color || '#f59e0b';
            cardEl.dataset.stackCardId = card.id;
            cardEl.dataset.ownerId = ref.ownerId;
            thumbWrap.appendChild(cardEl);
            itemEl.appendChild(thumbWrap);

            // Right metadata & actions
            const infoCol = document.createElement('div');
            infoCol.className = 'flex-1 min-w-0 flex flex-col gap-1';

            // Top meta line: #N + Top badge + Owner pill
            const metaLine = document.createElement('div');
            metaLine.className = 'flex items-center flex-wrap gap-1';

            const orderBadge = document.createElement('span');
            orderBadge.className = isTop
                ? 'px-1.5 py-0.2 text-[10px] font-bold rounded bg-amber-500/25 text-amber-300 border border-amber-400/40'
                : 'px-1.5 py-0.2 text-[10px] font-mono rounded bg-gray-700 text-gray-300';
            orderBadge.textContent = isTop ? `#${stepNum} · NEXT` : `#${stepNum}`;
            metaLine.appendChild(orderBadge);

            const ownerBadge = document.createElement('span');
            ownerBadge.className =
                'inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-gray-900/80 text-[10px] text-gray-200 border border-gray-700 truncate max-w-[8rem]';
            const dot = document.createElement('span');
            dot.className = 'w-1.5 h-1.5 rounded-full flex-shrink-0';
            dot.style.backgroundColor = owner.color;
            ownerBadge.appendChild(dot);
            const ownerName = document.createElement('span');
            ownerName.className = 'truncate';
            ownerName.textContent = isMine ? 'You' : owner.name;
            ownerBadge.appendChild(ownerName);
            metaLine.appendChild(ownerBadge);

            if (card.tokenKind === 'trigger') {
                const trigBadge = document.createElement('span');
                trigBadge.className =
                    'px-1 py-0.2 text-[9px] font-bold uppercase rounded bg-purple-500/30 text-purple-200 border border-purple-400/40';
                trigBadge.textContent = 'Ability';
                metaLine.appendChild(trigBadge);
            }

            infoCol.appendChild(metaLine);

            // Card Name
            const nameEl = document.createElement('div');
            nameEl.className = 'text-xs font-semibold text-white truncate';
            nameEl.textContent = card.displayName || card.name;
            nameEl.title = card.displayName || card.name;
            infoCol.appendChild(nameEl);

            // Outgoing target chips for this stack item
            const outgoingArrows = (game.arrows ?? []).filter(
                (a) => a.fromOwnerId === ref.ownerId && a.fromCardId === card.id
            );
            if (outgoingArrows.length > 0) {
                const targetsWrap = document.createElement('div');
                targetsWrap.className = 'flex flex-wrap gap-1';
                for (const arrow of outgoingArrows) {
                    targetsWrap.appendChild(
                        this.buildTargetChip(arrow.id, arrow.to, isMine)
                    );
                }
                infoCol.appendChild(targetsWrap);
            }

            // Action buttons for owner
            if (isMine) {
                const btnRow = document.createElement('div');
                btnRow.className = 'flex flex-wrap items-center gap-1 mt-1';

                const resolveBtn = document.createElement('button');
                resolveBtn.type = 'button';
                resolveBtn.className =
                    'px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors';
                resolveBtn.textContent = 'Resolve';
                resolveBtn.title =
                    card.tokenKind === 'trigger'
                        ? 'Resolve and remove ability'
                        : 'Resolve (Instants/Sorceries → Graveyard, Permanents → Battlefield)';
                resolveBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.resolveSmartStackItem(card);
                });
                btnRow.appendChild(resolveBtn);

                const targetBtn = document.createElement('button');
                targetBtn.type = 'button';
                targetBtn.className =
                    'px-1.5 py-0.5 rounded text-[11px] font-medium bg-amber-600/30 hover:bg-amber-600/50 text-amber-200 border border-amber-500/40 transition-colors';
                targetBtn.textContent = '🎯 Target';
                targetBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.interactionMode.startTargetMode(card.id);
                });
                btnRow.appendChild(targetBtn);

                if (card.tokenKind !== 'trigger') {
                    const graveBtn = document.createElement('button');
                    graveBtn.type = 'button';
                    graveBtn.className =
                        'px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-700 hover:bg-gray-600 text-gray-300 transition-colors';
                    graveBtn.textContent = '→ Grave';
                    graveBtn.title = 'Counter / put into Graveyard';
                    graveBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this.store.dispatch({
                            type: 'MOVE_CARDS',
                            cardIds: [card.id],
                            toZone: 'graveyard',
                        });
                    });
                    btnRow.appendChild(graveBtn);

                    const handBtn = document.createElement('button');
                    handBtn.type = 'button';
                    handBtn.className =
                        'px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-700 hover:bg-gray-600 text-gray-300 transition-colors';
                    handBtn.textContent = '→ Hand';
                    handBtn.title = 'Return spell to Hand';
                    handBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this.store.dispatch({
                            type: 'MOVE_CARDS',
                            cardIds: [card.id],
                            toZone: 'hand',
                        });
                    });
                    btnRow.appendChild(handBtn);
                }

                infoCol.appendChild(btnRow);
            } else if (isTargeting) {
                const hint = document.createElement('div');
                hint.className = 'text-[10px] text-amber-300 font-medium';
                hint.textContent = 'Click to target this spell/ability';
                infoCol.appendChild(hint);
            }

            itemEl.addEventListener('click', () => {
                if (this.interactionMode.getMode().kind === 'target') {
                    this.interactionMode.completeTargetOnCard(
                        card.id,
                        ref.ownerId
                    );
                }
            });

            itemEl.appendChild(infoCol);
            listEl.appendChild(itemEl);
        }

        panel.appendChild(listEl);
        dock.appendChild(panel);
    }

    private buildTargetChip(
        arrowId: string,
        to:
            | { kind: 'card'; cardId: CardId; ownerId: string }
            | { kind: 'player'; playerId: string },
        canRemove: boolean
    ): HTMLElement {
        const game = this.store.getGame()!;
        const chip = document.createElement('span');
        chip.className =
            'inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-200 border border-amber-400/30 text-[10px] max-w-full';

        let labelText = '🎯 → ';
        let hoverCard: CardState | null = null;

        if (to.kind === 'player') {
            labelText += game.players[to.playerId]?.name ?? 'Player';
        } else {
            const targetOwner = game.players[to.ownerId];
            const targetCard = targetOwner?.cards[to.cardId] ?? null;
            hoverCard = targetCard;
            const cName =
                targetCard?.displayName || targetCard?.name || 'Card';
            labelText += cName;
        }

        const txt = document.createElement('span');
        txt.className = 'truncate';
        txt.textContent = labelText;
        chip.appendChild(txt);

        if (hoverCard) {
            const cardToPreview = hoverCard;
            chip.addEventListener('mouseenter', () => {
                this.magnifier.show(cardToPreview, false, {
                    anchorEl: chip,
                    forceShow: true,
                });
            });
            chip.addEventListener('mouseleave', () => {
                this.magnifier.hide();
            });
        }

        if (canRemove) {
            const xBtn = document.createElement('button');
            xBtn.type = 'button';
            xBtn.className =
                'text-amber-300 hover:text-white font-bold leading-none ml-0.5';
            xBtn.textContent = '×';
            xBtn.title = 'Remove target';
            xBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.store.dispatch({
                    type: 'CLEAR_TARGET_ARROWS',
                    arrowId,
                });
            });
            chip.appendChild(xBtn);
        }

        return chip;
    }
}
