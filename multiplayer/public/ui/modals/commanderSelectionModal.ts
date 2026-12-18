import type { ClientStore } from '@client-core/clientStore';
import type { ParsedDecklist } from '@client-core/deckParser';

export class CommanderSelectionModal {
    private readonly store: ClientStore;
    private readonly showMessage: (msg: string) => void;
    private readonly onJoined: (roomName: string) => void;

    private modal: HTMLElement | null;
    private listEl: HTMLElement | null;
    private countEl: HTMLElement | null;
    private confirmBtn: HTMLButtonElement | null;
    private cancelBtn: HTMLElement | null;
    private skipBtn: HTMLElement | null;

    private parsedDeck: ParsedDecklist | null = null;
    private pendingRoomName = '';
    private pendingDisplayName = '';
    private selectedQueries = new Set<string>();
    private isSubmitting = false;

    constructor(params: {
        store: ClientStore;
        showMessage: (msg: string) => void;
        onJoined: (roomName: string) => void;
    }) {
        this.store = params.store;
        this.showMessage = params.showMessage;
        this.onJoined = params.onJoined;

        this.modal = document.getElementById('commander-selection-modal');
        this.listEl = document.getElementById('commander-selection-list');
        this.countEl = document.getElementById('selected-commanders-count');
        this.confirmBtn = document.getElementById(
            'confirm-commander-selection-btn'
        ) as HTMLButtonElement | null;
        this.cancelBtn = document.getElementById(
            'cancel-commander-selection-btn'
        );
        this.skipBtn = document.getElementById('skip-commander-selection-btn');

        this.confirmBtn?.addEventListener('click', () => {
            if (this.selectedQueries.size > 0 && !this.isSubmitting) {
                void this.submitJoin(false);
            }
        });
        this.skipBtn?.addEventListener('click', () => {
            if (!this.isSubmitting) {
                void this.submitJoin(true);
            }
        });
        this.cancelBtn?.addEventListener('click', () => this.hide());
    }

    show(
        parsedDeck: ParsedDecklist,
        roomName: string,
        displayName: string
    ): void {
        if (!this.modal || !this.listEl) return;

        this.parsedDeck = parsedDeck;
        this.pendingRoomName = roomName;
        this.pendingDisplayName = displayName;
        this.selectedQueries = new Set(parsedDeck.detectedCommanders);

        this.renderList();
        this.updateButtonState();
        this.modal.classList.remove('hidden');
    }

    hide(): void {
        this.modal?.classList.add('hidden');
        this.selectedQueries.clear();
        this.isSubmitting = false;
    }

    private renderList(): void {
        if (!this.listEl || !this.parsedDeck) return;
        this.listEl.innerHTML = '';

        this.parsedDeck.entries.forEach((entry, index) => {
            const row = document.createElement('div');
            const isChecked = this.selectedQueries.has(entry.queryName);

            row.className =
                'flex items-center justify-between p-3 border rounded-md mb-2 cursor-pointer transition-colors ' +
                (isChecked
                    ? 'bg-blue-600 border-blue-400'
                    : 'border-gray-600 hover:bg-gray-600');

            const left = document.createElement('div');
            left.className = 'flex items-center flex-1';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = isChecked;
            checkbox.id = `commander-checkbox-${index}`;
            checkbox.className = 'mr-3 pointer-events-none';

            const label = document.createElement('span');
            label.className = 'flex-1 select-none';
            const resolvedName =
                this.store.scryfall.get(entry.queryName)?.name ??
                entry.cleanName;
            label.textContent =
                entry.count > 1
                    ? `${resolvedName} (${entry.count}x)`
                    : resolvedName;

            left.appendChild(checkbox);
            left.appendChild(label);
            row.appendChild(left);

            row.addEventListener('click', (e) => {
                e.preventDefault();
                checkbox.checked = !checkbox.checked;
                if (checkbox.checked) {
                    this.selectedQueries.add(entry.queryName);
                    row.classList.add('bg-blue-600', 'border-blue-400');
                    row.classList.remove('border-gray-600', 'hover:bg-gray-600');
                } else {
                    this.selectedQueries.delete(entry.queryName);
                    row.classList.remove('bg-blue-600', 'border-blue-400');
                    row.classList.add('border-gray-600', 'hover:bg-gray-600');
                }
                this.updateButtonState();
            });

            this.listEl!.appendChild(row);
        });
    }

    private updateButtonState(): void {
        if (this.countEl) {
            this.countEl.textContent = String(this.selectedQueries.size);
        }
        if (this.confirmBtn) {
            const enabled = this.selectedQueries.size > 0 && !this.isSubmitting;
            this.confirmBtn.disabled = !enabled;
            this.confirmBtn.classList.toggle('opacity-50', !enabled);
            this.confirmBtn.classList.toggle('cursor-not-allowed', !enabled);
        }
    }

    private async submitJoin(skipCommanders: boolean): Promise<void> {
        if (!this.parsedDeck) return;
        this.isSubmitting = true;
        this.updateButtonState();

        const commanderNames: string[] = [];
        const libraryNames: string[] = [];

        for (const entry of this.parsedDeck.entries) {
            const isCmd =
                !skipCommanders && this.selectedQueries.has(entry.queryName);
            for (let i = 0; i < entry.count; i++) {
                if (isCmd) {
                    commanderNames.push(entry.queryName);
                } else {
                    libraryNames.push(entry.queryName);
                }
            }
        }

        try {
            const roomName = this.pendingRoomName;
            await this.store.joinGame({
                roomName,
                displayName: this.pendingDisplayName,
                commanderNames,
                libraryNames,
            });
            this.hide();
            this.onJoined(roomName);
            this.showMessage(`Welcome to Vizzerdrix! Joined room: ${roomName}`);
        } catch (err) {
            this.isSubmitting = false;
            this.updateButtonState();
            const message =
                err instanceof Error ? err.message : 'Failed to join game';
            this.showMessage(`Error joining game: ${message}`);
        }
    }
}
