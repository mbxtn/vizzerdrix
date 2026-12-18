import type { ClientStore } from '@client-core/clientStore';
import { snapPointUnits } from '../../services/grid';
import type { SettingsManager } from './settingsManager';

export class PlaceholderModal {
    private readonly store: ClientStore;
    private readonly settings: SettingsManager;

    private modal: HTMLElement | null;
    private input: HTMLTextAreaElement | null;
    private confirmBtn: HTMLElement | null;
    private cancelBtn: HTMLElement | null;

    constructor(store: ClientStore, settings: SettingsManager) {
        this.store = store;
        this.settings = settings;

        this.modal = document.getElementById('placeholder-modal');
        this.input = document.getElementById(
            'placeholder-text-input'
        ) as HTMLTextAreaElement | null;
        this.confirmBtn = document.getElementById('confirm-placeholder-btn');
        this.cancelBtn = document.getElementById('cancel-placeholder-btn');

        this.confirmBtn?.addEventListener('click', () =>
            void this.submitPlaceholder()
        );
        this.cancelBtn?.addEventListener('click', () => this.hide());

        this.input?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void this.submitPlaceholder();
            } else if (e.key === 'Escape') {
                this.hide();
            }
        });
    }

    show(): void {
        const myId = this.store.getMyPlayerId();
        if (myId) {
            this.store.setViewedPlayerId(myId);
        }
        this.modal?.classList.remove('hidden');
        if (this.input) {
            this.input.value = '';
            this.input.focus();
        }
    }

    hide(): void {
        this.modal?.classList.add('hidden');
        if (this.input) this.input.value = '';
    }

    private async submitPlaceholder(): Promise<void> {
        const text = this.input?.value.trim() ?? '';
        if (!text) return;
        this.hide();

        const pos = snapPointUnits(
            { x: 0.75, y: 0.75 },
            this.settings.get('isSnapToGridEnabled')
        );
        const tokenId =
            typeof crypto !== 'undefined' && crypto.randomUUID
                ? `tok-${crypto.randomUUID()}`
                : `tok-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

        // Pre-check if cached in Scryfall
        let cached = this.store.scryfall.get(text);
        if (!cached) {
            // Spawn immediately so UI feels instant, then background-resolve art
            this.store.dispatch({
                type: 'SPAWN_CARDS',
                specs: [
                    {
                        id: tokenId,
                        name: text,
                        displayName: text,
                        scryfallId: '',
                        tokenKind: 'placeholder',
                        x: pos.x,
                        y: pos.y,
                    },
                ],
            });
            await this.store.scryfall.loadByNames([text]);
            cached = this.store.scryfall.get(text);
            if (cached) {
                // Trigger re-render via view switch no-op / store listener
                const myId = this.store.getMyPlayerId();
                if (myId) this.store.setViewedPlayerId(myId);
            }
            return;
        }

        this.store.dispatch({
            type: 'SPAWN_CARDS',
            specs: [
                {
                    id: tokenId,
                    name: cached.name,
                    displayName: text,
                    scryfallId: cached.id,
                    tokenKind: 'placeholder',
                    x: pos.x,
                    y: pos.y,
                },
            ],
        });
    }
}
