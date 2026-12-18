import type { ClientStore } from '@client-core/clientStore';
import { ZONE_LABELS, type PlayerId, type Zone } from '@shared/types';
import {
    type CardRenderer,
    DRAG_MIME,
    type DragPayload,
} from './cardRenderer';
import type { InteractionModeController } from './interactionMode';

export class ZoneBrowserPanel {
    private readonly store: ClientStore;
    private readonly cardRenderer: CardRenderer;
    private readonly interactionMode?: InteractionModeController;
    private readonly onTouchDropCard: (
        cardId: string,
        sourceZone: Zone,
        clientX: number,
        clientY: number
    ) => void;

    private panelEl: HTMLElement | null = null;
    private activeZone: Zone | null = null;
    private activePlayerId: PlayerId | null = null;

    constructor(params: {
        store: ClientStore;
        cardRenderer: CardRenderer;
        interactionMode?: InteractionModeController;
        onTouchDropCard: (
            cardId: string,
            sourceZone: Zone,
            clientX: number,
            clientY: number
        ) => void;
    }) {
        this.store = params.store;
        this.cardRenderer = params.cardRenderer;
        this.interactionMode = params.interactionMode;
        this.onTouchDropCard = params.onTouchDropCard;
    }

    isOpen(): boolean {
        return this.panelEl !== null;
    }

    open(zone: Zone, playerId: PlayerId): void {
        this.activeZone = zone;
        this.activePlayerId = playerId;

        if (!this.panelEl) {
            const panel = document.createElement('div');
            panel.className =
                'card-zone-side-panel fixed top-0 right-0 h-full w-80 bg-gray-800 border-l border-gray-600 z-50 flex flex-col shadow-2xl';
            panel.style.transform = 'translateX(100%)';
            panel.style.transition = 'transform 0.25s ease-in-out';
            document.body.appendChild(panel);
            this.panelEl = panel;
            requestAnimationFrame(() => {
                if (this.panelEl) this.panelEl.style.transform = 'translateX(0)';
            });
        }

        this.renderContents();
    }

    refreshIfOpen(): void {
        if (!this.panelEl || !this.activeZone || !this.activePlayerId) return;
        const game = this.store.getGame();
        if (!game || !game.players[this.activePlayerId]) {
            this.close();
            return;
        }
        this.renderContents();
    }

    close(): void {
        if (!this.panelEl) return;
        const el = this.panelEl;
        this.panelEl = null;
        this.activeZone = null;
        this.activePlayerId = null;
        el.style.transform = 'translateX(100%)';
        setTimeout(() => el.remove(), 260);
    }

    private renderContents(): void {
        if (!this.panelEl || !this.activeZone || !this.activePlayerId) return;
        const zone = this.activeZone;
        const playerId = this.activePlayerId;
        const isOwn = playerId === this.store.getMyPlayerId();
        const cards = this.store.getZoneCards(playerId, zone);
        // Display top-of-pile cards first so top of library/graveyard is at top of list
        const displayCards = [...cards].reverse();

        this.panelEl.innerHTML = '';

        // Header
        const header = document.createElement('div');
        header.className =
            'p-4 border-b border-gray-600 flex justify-between items-center';

        const title = document.createElement('h3');
        title.className = 'text-white text-lg font-semibold';
        title.textContent = isOwn
            ? `${ZONE_LABELS[zone]} (${cards.length})`
            : `${ZONE_LABELS[zone]} (${cards.length}) - View Only`;

        const closeBtn = document.createElement('button');
        closeBtn.className =
            'text-gray-400 hover:text-white text-xl font-bold w-8 h-8 flex items-center justify-center rounded hover:bg-gray-700';
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', () => this.close());

        header.appendChild(title);
        header.appendChild(closeBtn);
        this.panelEl.appendChild(header);

        // Shuffle & Close action for own library
        if (isOwn && zone === 'library') {
            const actions = document.createElement('div');
            actions.className = 'px-4 py-3 border-b border-gray-600';
            const shuffleBtn = document.createElement('button');
            shuffleBtn.className =
                'w-full px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors font-medium text-sm';
            shuffleBtn.textContent = 'Shuffle and Close';
            shuffleBtn.addEventListener('click', () => {
                this.close();
                setTimeout(() => {
                    this.store.dispatch({
                        type: 'SHUFFLE_ZONE',
                        zone: 'library',
                    });
                }, 260);
            });
            actions.appendChild(shuffleBtn);
            this.panelEl.appendChild(actions);
        }

        const hint = document.createElement('p');
        hint.className =
            'text-gray-300 text-xs px-4 py-2 bg-gray-700 border-b border-gray-600';
        hint.textContent = isOwn
            ? 'Drag cards out of this panel to move them to another zone (top card listed first).'
            : "View only — inspecting another player's zone.";
        this.panelEl.appendChild(hint);

        const listContainer = document.createElement('div');
        listContainer.className =
            'flex-1 overflow-y-auto p-4 flex flex-col gap-2';

        displayCards.forEach((card, idx) => {
            const row = document.createElement('div');
            row.className =
                'card-item flex items-center gap-3 p-2 bg-gray-700 rounded-md border border-gray-600';

            const thumbWrap = document.createElement('div');
            thumbWrap.style.setProperty('--card-width', '56px');

            const cardEl = this.cardRenderer.createCardElement(card, {
                location: 'panel',
                isInteractable: isOwn,
                showBack: !isOwn && zone === 'library',
                onClick: () => {
                    if (
                        zone !== 'library' &&
                        this.interactionMode?.getMode().kind === 'target'
                    ) {
                        this.interactionMode.completeTargetOnCard(
                            card.id,
                            playerId
                        );
                    }
                },
                onDragStart: (e) => {
                    if (!e.dataTransfer) return;
                    const payload: DragPayload = {
                        cardIds: [card.id],
                        sourceZone: zone,
                    };
                    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
                    e.dataTransfer.setData('text/plain', card.id);
                    e.dataTransfer.effectAllowed = 'move';
                },
                onTouchDrop: (c, src, cx, cy) => {
                    this.onTouchDropCard(c.id, src, cx, cy);
                },
            });
            thumbWrap.appendChild(cardEl);

            const info = document.createElement('div');
            info.className = 'flex-1 min-w-0';
            const nameEl = document.createElement('div');
            nameEl.className = 'text-sm font-medium text-gray-100 truncate';
            nameEl.textContent =
                !isOwn && zone === 'library'
                    ? `Hidden Card #${idx + 1}`
                    : card.displayName || card.name;

            const posEl = document.createElement('div');
            posEl.className = 'text-xs text-gray-400';
            posEl.textContent =
                idx === 0
                    ? 'Top of pile'
                    : idx === displayCards.length - 1
                      ? 'Bottom of pile'
                      : `#${idx + 1} from top`;

            info.appendChild(nameEl);
            info.appendChild(posEl);

            row.appendChild(thumbWrap);
            row.appendChild(info);
            listContainer.appendChild(row);
        });

        this.panelEl.appendChild(listContainer);
    }
}
