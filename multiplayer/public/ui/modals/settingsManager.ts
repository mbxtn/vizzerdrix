import { createDefaultStorage, type StorageAdapter } from '@client-core/storage';

export interface GameSettings {
    isMagnifyEnabled: boolean;
    isAutoFitEnabled: boolean;
    isAutoFocusEnabled: boolean;
    isGhostModeEnabled: boolean;
    isReverseGhostModeEnabled: boolean;
    isAutoUntapEnabled: boolean;
    isSnapToGridEnabled: boolean;
    isTabHoverPreviewEnabled: boolean;
    isEnhancedImageQualityEnabled: boolean;
    magnifyPreviewWidth: number;
    currentCardSpacing: number;
    currentCardWidth: number;
    isSpacingSliderVisible: boolean;
    isGameLogOpen: boolean;
    logShowChat: boolean;
    logShowActions: boolean;
    logShowTaps: boolean;
}

export type SettingsChangeListener = <K extends keyof GameSettings>(
    key: K,
    value: GameSettings[K],
    all: GameSettings
) => void;

const SETTINGS_STORAGE_KEY = 'vizzerdrix-settings';
export const MIN_CARD_WIDTH = 60;
export const MAX_CARD_WIDTH = 400;
export const CARD_SIZE_STEP = 10;

export class SettingsManager {
    private settings: GameSettings;
    private storage: StorageAdapter;
    private listeners = new Set<SettingsChangeListener>();
    private onBottomBarGearClick?: (anchorRect: DOMRect) => void;

    constructor(storage?: StorageAdapter) {
        this.storage = storage ?? createDefaultStorage();
        this.settings = this.loadSettings();
        this.bindControls();
        this.syncAllToggleIndicators();
    }

    private getDefaults(): GameSettings {
        return {
            isMagnifyEnabled: true,
            isAutoFitEnabled: false,
            isAutoFocusEnabled: true,
            isGhostModeEnabled: false,
            isReverseGhostModeEnabled: false,
            isAutoUntapEnabled: false,
            isSnapToGridEnabled: false,
            isTabHoverPreviewEnabled: false,
            isEnhancedImageQualityEnabled: false,
            magnifyPreviewWidth: 320,
            currentCardSpacing: 0,
            currentCardWidth: 80,
            isSpacingSliderVisible: true,
            isGameLogOpen: false,
            logShowChat: true,
            logShowActions: true,
            logShowTaps: true,
        };
    }

    private loadSettings(): GameSettings {
        const defaults = this.getDefaults();
        try {
            const raw = this.storage.getItem(SETTINGS_STORAGE_KEY);
            if (!raw) return defaults;
            const parsed = JSON.parse(raw) as Partial<GameSettings>;
            return { ...defaults, ...parsed };
        } catch {
            return defaults;
        }
    }

    private saveSettings(): void {
        try {
            this.storage.setItem(
                SETTINGS_STORAGE_KEY,
                JSON.stringify(this.settings)
            );
        } catch {
            // Ignore storage errors
        }
    }

    onChange(listener: SettingsChangeListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    setBottomBarGearHandler(handler: (anchorRect: DOMRect) => void): void {
        this.onBottomBarGearClick = handler;
    }

    get<K extends keyof GameSettings>(key: K): GameSettings[K] {
        return this.settings[key];
    }

    getAll(): GameSettings {
        return { ...this.settings };
    }

    set<K extends keyof GameSettings>(key: K, value: GameSettings[K]): void {
        if (this.settings[key] === value) return;
        this.settings[key] = value;
        this.saveSettings();
        this.syncAllToggleIndicators();
        for (const listener of this.listeners) {
            listener(key, value, this.getAll());
        }
    }

    toggle(
        key: {
            [K in keyof GameSettings]: GameSettings[K] extends boolean
                ? K
                : never;
        }[keyof GameSettings]
    ): boolean {
        const next = !this.settings[key];
        this.set(key, next);
        return next;
    }

    increaseCardSize(): void {
        const next = Math.min(
            this.settings.currentCardWidth + CARD_SIZE_STEP,
            MAX_CARD_WIDTH
        );
        this.set('currentCardWidth', next);
    }

    decreaseCardSize(): void {
        const next = Math.max(
            this.settings.currentCardWidth - CARD_SIZE_STEP,
            MIN_CARD_WIDTH
        );
        this.set('currentCardWidth', next);
    }

    private bindControls(): void {
        const bindBooleanBtn = (
            btnId: string,
            key: {
                [K in keyof GameSettings]: GameSettings[K] extends boolean
                    ? K
                    : never;
            }[keyof GameSettings]
        ) => {
            document
                .getElementById(btnId)
                ?.addEventListener('click', () => this.toggle(key));
        };

        bindBooleanBtn('magnify-toggle-btn', 'isMagnifyEnabled');
        bindBooleanBtn('auto-focus-toggle-btn', 'isAutoFocusEnabled');
        bindBooleanBtn('ghost-mode-toggle-btn', 'isGhostModeEnabled');
        bindBooleanBtn(
            'reverse-ghost-mode-toggle-btn',
            'isReverseGhostModeEnabled'
        );
        bindBooleanBtn('auto-untap-toggle-btn', 'isAutoUntapEnabled');
        bindBooleanBtn(
            'enhanced-image-quality-toggle-btn',
            'isEnhancedImageQualityEnabled'
        );
        bindBooleanBtn('snap-to-grid-toggle-btn', 'isSnapToGridEnabled');
        bindBooleanBtn(
            'tab-hover-preview-toggle-btn',
            'isTabHoverPreviewEnabled'
        );
        bindBooleanBtn('toggle-spacing-slider', 'isSpacingSliderVisible');
        bindBooleanBtn('auto-fit-seven-cards-btn', 'isAutoFitEnabled');

        const magnifySlider = document.getElementById(
            'magnify-size-slider'
        ) as HTMLInputElement | null;
        if (magnifySlider) {
            magnifySlider.value = String(this.settings.magnifyPreviewWidth);
            magnifySlider.addEventListener('input', () => {
                const width = parseInt(magnifySlider.value, 10);
                if (!Number.isNaN(width)) {
                    this.set('magnifyPreviewWidth', width);
                }
            });
        }

        const spacingSlider = document.getElementById(
            'card-spacing-slider'
        ) as HTMLInputElement | null;
        if (spacingSlider) {
            spacingSlider.value = String(this.settings.currentCardSpacing);
            spacingSlider.addEventListener('input', () => {
                const val = parseFloat(spacingSlider.value);
                if (!Number.isNaN(val)) {
                    // Manually dragging the spacing slider switches off dynamic Auto-fit so user input wins
                    if (this.settings.isAutoFitEnabled) {
                        this.set('isAutoFitEnabled', false);
                    }
                    this.set('currentCardSpacing', val);
                }
            });
        }

        document
            .getElementById('increase-size-btn')
            ?.addEventListener('click', () => this.increaseCardSize());
        document
            .getElementById('decrease-size-btn')
            ?.addEventListener('click', () => this.decreaseCardSize());

        const gearBtn = document.getElementById('bottom-bar-settings-btn');
        gearBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.onBottomBarGearClick?.(gearBtn.getBoundingClientRect());
        });
    }

    syncAllToggleIndicators(): void {
        const updatePill = (
            btnId: string,
            statusId: string,
            enabled: boolean,
            styleButtonBg = true
        ) => {
            const btn = document.getElementById(btnId);
            const pill = document.getElementById(statusId);
            if (pill) {
                pill.textContent = enabled ? 'On' : 'Off';
                pill.classList.toggle('bg-green-600', enabled);
                pill.classList.toggle('bg-red-600', !enabled);
            }
            if (btn && styleButtonBg) {
                btn.classList.toggle('bg-gray-700', enabled);
                btn.classList.toggle('hover:bg-gray-600', enabled);
                btn.classList.toggle('bg-gray-600', !enabled);
                btn.classList.toggle('hover:bg-gray-700', !enabled);
            }
        };

        updatePill(
            'magnify-toggle-btn',
            'magnify-status',
            this.settings.isMagnifyEnabled,
            false
        );
        updatePill(
            'auto-focus-toggle-btn',
            'auto-focus-status',
            this.settings.isAutoFocusEnabled
        );
        updatePill(
            'ghost-mode-toggle-btn',
            'ghost-mode-status',
            this.settings.isGhostModeEnabled,
            false
        );
        updatePill(
            'reverse-ghost-mode-toggle-btn',
            'reverse-ghost-mode-status',
            this.settings.isReverseGhostModeEnabled,
            false
        );
        updatePill(
            'auto-untap-toggle-btn',
            'auto-untap-status',
            this.settings.isAutoUntapEnabled
        );
        updatePill(
            'enhanced-image-quality-toggle-btn',
            'enhanced-image-quality-status',
            this.settings.isEnhancedImageQualityEnabled
        );
        updatePill(
            'snap-to-grid-toggle-btn',
            'snap-to-grid-status',
            this.settings.isSnapToGridEnabled,
            false
        );
        updatePill(
            'tab-hover-preview-toggle-btn',
            'tab-hover-preview-status',
            this.settings.isTabHoverPreviewEnabled,
            false
        );
        updatePill(
            'toggle-spacing-slider',
            'spacing-slider-status',
            this.settings.isSpacingSliderVisible,
            false
        );
        updatePill(
            'auto-fit-seven-cards-btn',
            'auto-fit-status',
            this.settings.isAutoFitEnabled,
            false
        );

        document
            .getElementById('magnify-size-slider-container')
            ?.classList.toggle('hidden', !this.settings.isMagnifyEnabled);
        document
            .getElementById('card-spacing-slider-container')
            ?.classList.toggle('hidden', !this.settings.isSpacingSliderVisible);

        const spacingSlider = document.getElementById(
            'card-spacing-slider'
        ) as HTMLInputElement | null;
        if (
            spacingSlider &&
            parseFloat(spacingSlider.value) !== this.settings.currentCardSpacing
        ) {
            spacingSlider.value = String(this.settings.currentCardSpacing);
        }
    }
}
