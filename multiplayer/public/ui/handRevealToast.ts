import type { ClientStore } from '@client-core/clientStore';
import type { CardState, HandRevealPayload } from '@shared/types';
import type { CardRenderer } from './cardRenderer';

interface ActiveRevealItem {
    payload: HandRevealPayload;
    isSentByMe: boolean;
    autoDismissTimer?: ReturnType<typeof setTimeout>;
}

export class HandRevealToastView {
    private readonly store: ClientStore;
    private readonly cardRenderer: CardRenderer;
    private readonly trayEl: HTMLElement | null;
    private items: ActiveRevealItem[] = [];

    constructor(params: { store: ClientStore; cardRenderer: CardRenderer }) {
        this.store = params.store;
        this.cardRenderer = params.cardRenderer;
        this.trayEl = document.getElementById('hand-reveal-tray');

        this.store.onHandReveal((payload, isSentByMe) => {
            this.pushReveal(payload, isSentByMe);
        });

        this.store.subscribe((_game, meta) => {
            if (meta.reason === 'left') {
                this.clearAll();
            } else if (
                meta.reason === 'cards_loaded' &&
                this.items.length > 0
            ) {
                this.render();
            }
        });
    }

    hasOpenReceivedReveals(): boolean {
        return this.items.some((i) => !i.isSentByMe);
    }

    dismissLatestReceived(): boolean {
        for (let i = this.items.length - 1; i >= 0; i--) {
            if (!this.items[i].isSentByMe) {
                this.dismissById(this.items[i].payload.id);
                return true;
            }
        }
        return false;
    }

    clearAll(): void {
        for (const item of this.items) {
            if (item.autoDismissTimer) clearTimeout(item.autoDismissTimer);
        }
        this.items = [];
        this.render();
    }

    private pushReveal(payload: HandRevealPayload, isSentByMe: boolean): void {
        // Merge into an already-open notification from the same player with the same visibility scope (`to`)
        const existing = this.items.find(
            (i) =>
                i.isSentByMe === isSentByMe &&
                i.payload.fromPlayerId === payload.fromPlayerId &&
                i.payload.to === payload.to
        );

        if (existing) {
            const byId = new Map(
                existing.payload.cards.map((c) => [c.id, c])
            );
            for (const incoming of payload.cards) {
                byId.set(incoming.id, incoming);
            }
            existing.payload = {
                ...existing.payload,
                timestamp: payload.timestamp,
                fromPlayerName: payload.fromPlayerName,
                fromPlayerColor: payload.fromPlayerColor,
                toPlayerName:
                    payload.toPlayerName ?? existing.payload.toPlayerName,
                cards: Array.from(byId.values()),
            };

            if (isSentByMe) {
                if (existing.autoDismissTimer) {
                    clearTimeout(existing.autoDismissTimer);
                }
                const targetId = existing.payload.id;
                existing.autoDismissTimer = setTimeout(() => {
                    this.dismissById(targetId);
                }, 4500);
            }

            this.render();
            return;
        }

        const item: ActiveRevealItem = { payload, isSentByMe };

        // Sender confirmation pills auto-dismiss after 4.5s; received flashes stay until dismissed
        if (isSentByMe) {
            item.autoDismissTimer = setTimeout(() => {
                this.dismissById(payload.id);
            }, 4500);
        }

        this.items.push(item);
        if (this.items.length > 4) {
            const oldest = this.items.shift();
            if (oldest?.autoDismissTimer) clearTimeout(oldest.autoDismissTimer);
        }
        this.render();
    }

    private dismissById(id: string): void {
        const idx = this.items.findIndex((i) => i.payload.id === id);
        if (idx === -1) return;
        const [removed] = this.items.splice(idx, 1);
        if (removed.autoDismissTimer) clearTimeout(removed.autoDismissTimer);
        this.render();
    }

    render(): void {
        const tray = this.trayEl;
        if (!tray) return;

        if (this.items.length === 0) {
            tray.classList.add('hidden');
            tray.innerHTML = '';
            return;
        }

        tray.classList.remove('hidden');
        tray.innerHTML = '';

        for (const item of this.items) {
            if (item.isSentByMe) {
                tray.appendChild(this.renderSenderReceipt(item.payload));
            } else {
                tray.appendChild(this.renderReceivedFlash(item.payload));
            }
        }
    }

    private renderSenderReceipt(payload: HandRevealPayload): HTMLElement {
        const pill = document.createElement('div');
        pill.className =
            'rounded-lg border border-emerald-500/40 bg-gray-900/95 px-3 py-2 shadow-xl backdrop-blur-md flex items-center justify-between gap-3 text-xs text-gray-200';

        const names = payload.cards.map((c) => c.displayName).join(', ');
        const recipientLabel =
            payload.to === 'all'
                ? 'everyone'
                : (payload.toPlayerName ?? 'player');

        const txt = document.createElement('span');
        txt.className = 'truncate';
        txt.textContent = `👁 Showed ${names} to ${recipientLabel}`;
        pill.appendChild(txt);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className =
            'text-gray-400 hover:text-white font-bold leading-none';
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', () => {
            this.dismissById(payload.id);
        });
        pill.appendChild(closeBtn);

        return pill;
    }

    private renderReceivedFlash(payload: HandRevealPayload): HTMLElement {
        const box = document.createElement('div');
        box.className =
            'rounded-xl border border-indigo-400/60 bg-gray-900/95 p-3 shadow-2xl backdrop-blur-md flex flex-col gap-2.5';

        // Header
        const header = document.createElement('div');
        header.className = 'flex items-center justify-between gap-3';

        const titleWrap = document.createElement('div');
        titleWrap.className = 'flex items-center gap-1.5 min-w-0';

        const dot = document.createElement('span');
        dot.className = 'w-2.5 h-2.5 rounded-full flex-shrink-0';
        dot.style.backgroundColor = payload.fromPlayerColor;
        titleWrap.appendChild(dot);

        const titleTxt = document.createElement('span');
        titleTxt.className = 'text-xs font-semibold text-white truncate';
        titleTxt.textContent =
            payload.to === 'all'
                ? `${payload.fromPlayerName} revealed from hand`
                : `${payload.fromPlayerName} privately showed you`;
        titleWrap.appendChild(titleTxt);

        if (payload.to !== 'all') {
            const privTag = document.createElement('span');
            privTag.className =
                'px-1.5 py-0.2 rounded text-[10px] font-bold uppercase bg-indigo-500/25 text-indigo-200 border border-indigo-400/40 flex-shrink-0';
            privTag.textContent = 'Only You';
            titleWrap.appendChild(privTag);
        }

        header.appendChild(titleWrap);

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className =
            'px-2 py-0.5 rounded bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white border border-gray-700 text-[11px] font-medium flex-shrink-0 transition-colors';
        dismissBtn.textContent = 'Dismiss';
        dismissBtn.addEventListener('click', () => {
            this.dismissById(payload.id);
        });
        header.appendChild(dismissBtn);
        box.appendChild(header);

        // Revealed cards row (hoverable for full Magnifier preview!)
        const cardsRow = document.createElement('div');
        cardsRow.className =
            'flex items-start gap-2.5 overflow-x-auto pb-1';

        for (const rev of payload.cards) {
            const syntheticCard: CardState = {
                id: rev.id,
                name: rev.name,
                displayName: rev.displayName,
                scryfallId: rev.scryfallId,
                zone: 'hand',
                isCommander: false,
                isToken: false,
                x: 0,
                y: 0,
                tapped: false,
                flipped: rev.flipped,
                counters: 0,
            };

            const itemCol = document.createElement('div');
            itemCol.className =
                'flex flex-col items-center gap-1 flex-shrink-0 w-24';

            const cardWrap = document.createElement('div');
            cardWrap.style.setProperty('--card-width', '92px');
            const cardEl = this.cardRenderer.createCardElement(syntheticCard, {
                location: 'panel',
                isInteractable: false,
            });
            cardEl.style.width = '92px';
            cardEl.style.borderColor = payload.fromPlayerColor;
            cardWrap.appendChild(cardEl);
            itemCol.appendChild(cardWrap);

            const caption = document.createElement('span');
            caption.className =
                'text-[11px] font-medium text-gray-200 truncate w-full text-center';
            caption.textContent = rev.displayName;
            caption.title = rev.displayName;
            itemCol.appendChild(caption);

            cardsRow.appendChild(itemCol);
        }

        box.appendChild(cardsRow);
        return box;
    }
}
