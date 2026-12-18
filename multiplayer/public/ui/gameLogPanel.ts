import type { ClientStore } from '@client-core/clientStore';
import type { LogEntry } from '@shared/types';
import type { SettingsManager } from './modals/settingsManager';

export class GameLogPanel {
    private readonly store: ClientStore;
    private readonly settings: SettingsManager;

    private readonly toggleWrapperEl: HTMLElement | null;
    private readonly toggleBtn: HTMLElement | null;
    private readonly actionsBadgeEl: HTMLElement | null;
    private readonly actionsCountEl: HTMLElement | null;
    private readonly chatBadgeEl: HTMLElement | null;
    private readonly chatCountEl: HTMLElement | null;
    private readonly panelEl: HTMLElement | null;
    private readonly closeBtn: HTMLElement | null;
    private readonly entriesEl: HTMLElement | null;
    private readonly chatFormEl: HTMLFormElement | null;
    private readonly chatInputEl: HTMLInputElement | null;

    private lastRoomName: string | null = null;
    private lastSeenEntryId: string | null = null;
    private lastRenderedHash = '';
    private wasOpen = false;

    constructor(store: ClientStore, settings: SettingsManager) {
        this.store = store;
        this.settings = settings;

        this.toggleWrapperEl = document.getElementById(
            'game-log-toggle-wrapper'
        );
        this.toggleBtn = document.getElementById('game-log-toggle-btn');
        this.actionsBadgeEl = document.getElementById('game-log-actions-badge');
        this.actionsCountEl = document.getElementById('game-log-actions-count');
        this.chatBadgeEl = document.getElementById('game-log-chat-badge');
        this.chatCountEl = document.getElementById('game-log-chat-count');
        this.panelEl = document.getElementById('game-log-panel');
        this.closeBtn = document.getElementById('close-game-log-btn');
        this.entriesEl = document.getElementById('game-log-entries');
        this.chatFormEl = document.getElementById(
            'game-log-chat-form'
        ) as HTMLFormElement | null;
        this.chatInputEl = document.getElementById(
            'game-log-chat-input'
        ) as HTMLInputElement | null;

        this.bindEvents();
        this.syncOpenState();
    }

    private bindEvents(): void {
        this.toggleBtn?.addEventListener('click', () => {
            this.settings.toggle('isGameLogOpen');
            this.syncOpenState();
            this.render();
        });

        this.closeBtn?.addEventListener('click', () => {
            this.settings.set('isGameLogOpen', false);
            this.syncOpenState();
        });

        this.chatFormEl?.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = this.chatInputEl?.value.trim() ?? '';
            if (!text) return;
            this.store.dispatch({ type: 'SEND_CHAT', message: text });
            if (this.chatInputEl) this.chatInputEl.value = '';
            this.scrollToBottom();
        });

        this.panelEl?.addEventListener('transitionend', () => {
            if (this.settings.get('isGameLogOpen')) {
                this.scrollToBottom();
            }
        });
    }

    private scrollToBottom(): void {
        if (!this.entriesEl) return;
        this.entriesEl.scrollTop = this.entriesEl.scrollHeight;
        requestAnimationFrame(() => {
            if (this.entriesEl) {
                this.entriesEl.scrollTop = this.entriesEl.scrollHeight;
            }
        });
    }

    syncOpenState(): void {
        const isOpen = this.settings.get('isGameLogOpen');
        const justOpened = isOpen && !this.wasOpen;
        this.wasOpen = isOpen;

        if (this.panelEl) {
            this.panelEl.style.width = isOpen ? '20rem' : '0px';
            this.panelEl.style.maxWidth = isOpen ? '42vw' : '0px';
            this.panelEl.style.minWidth = '0px';
            this.panelEl.style.borderRightWidth = isOpen ? '1px' : '0px';
            this.panelEl.style.opacity = isOpen ? '1' : '0';
            this.panelEl.style.pointerEvents = isOpen ? 'auto' : 'none';
        }
        if (this.toggleWrapperEl) {
            this.toggleWrapperEl.style.display = isOpen ? 'none' : '';
            this.toggleWrapperEl.classList.toggle('hidden', isOpen);
        }
        if (isOpen) {
            this.actionsBadgeEl?.classList.add('hidden');
            this.chatBadgeEl?.classList.add('hidden');
            const log = this.store.getGame()?.log ?? [];
            if (log.length > 0) {
                this.lastSeenEntryId = log[log.length - 1].id;
            }
            if (justOpened) {
                this.scrollToBottom();
            }
        }
    }

    render(): void {
        const game = this.store.getGame();
        const entriesContainer = this.entriesEl;
        if (!game || !entriesContainer) return;

        if (this.lastRoomName !== game.roomName) {
            this.lastRoomName = game.roomName;
            this.lastSeenEntryId = null;
            this.lastRenderedHash = '';
        }

        const log = game.log;
        const isOpen = this.settings.get('isGameLogOpen');

        // Update separate unread badges (game actions vs player chats) when closed
        if (!isOpen) {
            const unseen = this.countUnseenByCategory(log);
            this.syncSingleBadge(
                this.actionsBadgeEl,
                this.actionsCountEl,
                unseen.actions
            );
            this.syncSingleBadge(
                this.chatBadgeEl,
                this.chatCountEl,
                unseen.chats
            );
        } else {
            if (log.length > 0) {
                this.lastSeenEntryId = log[log.length - 1].id;
            }
            this.actionsBadgeEl?.classList.add('hidden');
            this.chatBadgeEl?.classList.add('hidden');
        }

        const lastEntry = log[log.length - 1];
        const hash = `${log.length}:${lastEntry?.id ?? ''}:${lastEntry?.text ?? ''}`;
        if (hash === this.lastRenderedHash) return;
        this.lastRenderedHash = hash;

        entriesContainer.innerHTML = '';

        if (log.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'text-xs text-gray-400 text-center py-6';
            empty.textContent = 'Game actions and chat will appear here.';
            entriesContainer.appendChild(empty);
            return;
        }

        for (const entry of log) {
            entriesContainer.appendChild(this.renderEntry(entry));
        }

        this.scrollToBottom();
    }

    private syncSingleBadge(
        badgeEl: HTMLElement | null,
        countEl: HTMLElement | null,
        count: number
    ): void {
        if (!badgeEl) return;
        if (count > 0) {
            const formatted = count > 99 ? '99+' : String(count);
            if (countEl) {
                countEl.textContent = formatted;
            } else {
                badgeEl.textContent = formatted;
            }
            badgeEl.classList.remove('hidden');
        } else {
            badgeEl.classList.add('hidden');
        }
    }

    private countUnseenByCategory(log: LogEntry[]): {
        actions: number;
        chats: number;
    } {
        if (log.length === 0) return { actions: 0, chats: 0 };
        let startIdx = 0;
        if (this.lastSeenEntryId) {
            const foundIdx = log.findIndex(
                (e) => e.id === this.lastSeenEntryId
            );
            if (foundIdx !== -1) {
                startIdx = foundIdx + 1;
            }
        }

        let actions = 0;
        let chats = 0;
        for (let i = startIdx; i < log.length; i++) {
            if (log[i].kind === 'chat') {
                chats++;
            } else {
                actions++;
            }
        }
        return { actions, chats };
    }

    private renderEntry(entry: LogEntry): HTMLElement {
        const row = document.createElement('div');
        const timeStr = new Date(entry.timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
        });

        if (entry.kind === 'turn') {
            row.className =
                'py-1.5 px-2 my-1 rounded bg-yellow-500/15 border border-yellow-500/30 text-yellow-200 text-xs font-semibold flex justify-between items-center gap-2';
            const txt = document.createElement('span');
            txt.textContent = entry.text;
            const time = document.createElement('span');
            time.className = 'text-[10px] text-yellow-300/70 flex-shrink-0';
            time.textContent = timeStr;
            row.appendChild(txt);
            row.appendChild(time);
            return row;
        }

        if (entry.kind === 'chat') {
            row.className =
                'py-1.5 px-2.5 my-0.5 rounded-md bg-gray-700/80 border border-gray-600 text-xs break-words';
            const top = document.createElement('div');
            top.className = 'flex justify-between items-baseline gap-2 mb-0.5';

            const author = document.createElement('span');
            author.className = 'font-bold';
            author.style.color = entry.playerColor ?? '#60a5fa';
            author.textContent = entry.playerName ?? 'Player';

            const time = document.createElement('span');
            time.className = 'text-[10px] text-gray-400 flex-shrink-0';
            time.textContent = timeStr;

            top.appendChild(author);
            top.appendChild(time);

            const body = document.createElement('div');
            body.className = 'text-gray-100';
            body.textContent = entry.text;

            row.appendChild(top);
            row.appendChild(body);
            return row;
        }

        // System or coalesced game action
        row.className =
            'py-1 px-2 text-xs flex justify-between items-start gap-2 rounded hover:bg-gray-700/40 ' +
            (entry.kind === 'system' ? 'text-gray-400 italic' : 'text-gray-200');

        const content = document.createElement('div');
        content.className = 'min-w-0 break-words';

        if (
            entry.kind === 'action' &&
            entry.playerName &&
            entry.text.startsWith(entry.playerName)
        ) {
            const nameBadge = document.createElement('span');
            nameBadge.className = 'font-semibold';
            nameBadge.style.color = entry.playerColor ?? '#93c5fd';
            nameBadge.textContent = entry.playerName;

            const rest = document.createElement('span');
            rest.textContent = entry.text.slice(entry.playerName.length);

            content.appendChild(nameBadge);
            content.appendChild(rest);
        } else {
            content.textContent = entry.text;
        }

        const time = document.createElement('span');
        time.className = 'text-[10px] text-gray-500 flex-shrink-0 mt-0.5';
        time.textContent = timeStr;

        row.appendChild(content);
        row.appendChild(time);
        return row;
    }
}
