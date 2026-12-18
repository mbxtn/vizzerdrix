import type { ClientStore } from '@client-core/clientStore';
import type { LogEntry } from '@shared/types';
import type { SettingsManager } from './modals/settingsManager';

export class GameLogPanel {
    private readonly store: ClientStore;
    private readonly settings: SettingsManager;

    private readonly toggleWrapperEl: HTMLElement | null;
    private readonly toggleBtn: HTMLElement | null;
    private readonly unreadBadgeEl: HTMLElement | null;
    private readonly panelEl: HTMLElement | null;
    private readonly closeBtn: HTMLElement | null;
    private readonly entriesEl: HTMLElement | null;
    private readonly chatFormEl: HTMLFormElement | null;
    private readonly chatInputEl: HTMLInputElement | null;

    private lastSeenEntryId: string | null = null;
    private lastRenderedHash = '';

    constructor(store: ClientStore, settings: SettingsManager) {
        this.store = store;
        this.settings = settings;

        this.toggleWrapperEl = document.getElementById(
            'game-log-toggle-wrapper'
        );
        this.toggleBtn = document.getElementById('game-log-toggle-btn');
        this.unreadBadgeEl = document.getElementById('game-log-unread-badge');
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
        });
    }

    syncOpenState(): void {
        const isOpen = this.settings.get('isGameLogOpen');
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
        if (isOpen && this.unreadBadgeEl) {
            this.unreadBadgeEl.classList.add('hidden');
            const log = this.store.getGame()?.log ?? [];
            if (log.length > 0) {
                this.lastSeenEntryId = log[log.length - 1].id;
            }
        }
    }

    render(): void {
        const game = this.store.getGame();
        const entriesContainer = this.entriesEl;
        if (!game || !entriesContainer) return;

        const log = game.log;
        const isOpen = this.settings.get('isGameLogOpen');

        // Update unread badge when closed
        if (!isOpen) {
            const unseenCount = this.countUnseenEntries(log);
            if (this.unreadBadgeEl) {
                if (unseenCount > 0) {
                    this.unreadBadgeEl.textContent =
                        unseenCount > 99 ? '99+' : String(unseenCount);
                    this.unreadBadgeEl.classList.remove('hidden');
                } else {
                    this.unreadBadgeEl.classList.add('hidden');
                }
            }
        } else if (log.length > 0) {
            this.lastSeenEntryId = log[log.length - 1].id;
            this.unreadBadgeEl?.classList.add('hidden');
        }

        const lastEntry = log[log.length - 1];
        const hash = `${log.length}:${lastEntry?.id ?? ''}:${lastEntry?.text ?? ''}`;
        if (hash === this.lastRenderedHash) return;
        this.lastRenderedHash = hash;

        const wasNearBottom =
            entriesContainer.scrollHeight -
                entriesContainer.scrollTop -
                entriesContainer.clientHeight <
            60;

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

        if (wasNearBottom || log.length <= 5) {
            entriesContainer.scrollTop = entriesContainer.scrollHeight;
        }
    }

    private countUnseenEntries(log: LogEntry[]): number {
        if (log.length === 0) return 0;
        if (!this.lastSeenEntryId) return log.length;
        const idx = log.findIndex((e) => e.id === this.lastSeenEntryId);
        if (idx === -1) return log.length;
        return Math.max(0, log.length - 1 - idx);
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
