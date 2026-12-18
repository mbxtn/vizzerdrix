import { ClientStore } from '@client-core/clientStore';
import type { CardState, Zone } from '@shared/types';
import { DeckArtPreloader } from './services/deckArtPreloader';
import { ImageResizer } from './services/imageResizer';
import { BattlefieldView } from './ui/battlefieldView';
import { CardRenderer } from './ui/cardRenderer';
import { ContextMenuController } from './ui/contextMenu';
import { GameLogPanel } from './ui/gameLogPanel';
import { HandView } from './ui/handView';
import { KeyboardShortcuts } from './ui/keyboardShortcuts';
import { MagnifyPreview } from './ui/magnifyPreview';
import { JoinGameUI } from './ui/modals/joinGameUI';
import { MessageModal } from './ui/modals/messageModal';
import { OptionsModal } from './ui/modals/optionsModal';
import { PlaceholderModal } from './ui/modals/placeholderModal';
import { SettingsManager } from './ui/modals/settingsManager';
import { PlayerTabsBar } from './ui/playerTabsBar';
import { TokenSpawner } from './ui/tokenSpawner';
import { ZoneBrowserPanel } from './ui/zoneBrowserPanel';
import { ZonePileView } from './ui/zonePileView';

function bootstrapVizzerdrix(): void {
    const store = new ClientStore();
    const settings = new SettingsManager(store.storage);
    const messageModal = new MessageModal();
    const showMessage = (msg: string) => messageModal.show(msg);

    const preloader = new DeckArtPreloader(store.scryfall);
    const resizer = new ImageResizer();
    resizer.setPreloader(preloader);
    resizer.setEnabled(settings.get('isEnhancedImageQualityEnabled'));

    const magnifier = new MagnifyPreview(store.scryfall, resizer, settings);
    const cardRenderer = new CardRenderer({
        store,
        resizer,
        magnifier,
        settings,
    });

    const tokenSpawner = new TokenSpawner(store, settings);
    const contextMenu = new ContextMenuController({
        store,
        tokenSpawner,
        showMessage,
    });

    settings.setBottomBarGearHandler((rect) => {
        contextMenu.openBottomBarMenuAt(rect.left, rect.top - 8);
    });

    // Shared card click selection logic (single click, Ctrl/Cmd/Shift multi-select)
    const handleCardSelectionClick = (
        e: MouseEvent | TouchEvent,
        card: CardState
    ) => {
        if (battlefieldView?.justFinishedMarquee) return;
        contextMenu.hideAll();
        const me = store.getMyPlayer();
        if (!me) return;

        const isMultiModifier =
            'ctrlKey' in e && (e.ctrlKey || e.metaKey || e.shiftKey);
        const current = me.selectedCardIds;
        const alreadySelected = current.includes(card.id);

        let next: string[];
        if (isMultiModifier) {
            next = alreadySelected
                ? current.filter((id) => id !== card.id)
                : [...current, card.id];
        } else if (alreadySelected && current.length === 1) {
            next = [];
        } else {
            next = [card.id];
        }

        store.dispatch({ type: 'SET_SELECTION', cardIds: next });
    };

    // Unified screen-point drop router (used by long-press pile peek & mobile touch-drag!)
    let battlefieldView!: BattlefieldView;

    const handleDropCardAtScreenPoint = (
        cardId: string,
        _sourceZone: Zone,
        clientX: number,
        clientY: number
    ) => {
        if (!store.isViewingOwnZones()) return;

        const specificTargets: Array<{ id: string; zone: Zone }> = [
            { id: 'library', zone: 'library' },
            { id: 'library-container', zone: 'library' },
            { id: 'command-pile', zone: 'command' },
            { id: 'command-container', zone: 'command' },
            { id: 'graveyard-pile', zone: 'graveyard' },
            { id: 'graveyard-container', zone: 'graveyard' },
            { id: 'exile-pile', zone: 'exile' },
            { id: 'exile-container', zone: 'exile' },
            { id: 'hand-zone', zone: 'hand' },
            { id: 'play-zones-container', zone: 'battlefield' },
        ];

        let matchedZone: Zone | null = null;
        let smallestArea = Infinity;

        for (const candidate of specificTargets) {
            const el = document.getElementById(candidate.id);
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            if (
                rect.width > 0 &&
                clientX >= rect.left &&
                clientX <= rect.right &&
                clientY >= rect.top &&
                clientY <= rect.bottom
            ) {
                const area = rect.width * rect.height;
                if (area < smallestArea) {
                    smallestArea = area;
                    matchedZone = candidate.zone;
                }
            }
        }

        if (!matchedZone) return;

        if (matchedZone === 'battlefield') {
            battlefieldView.dropCardsOnBattlefield([cardId], clientX, clientY);
        } else {
            store.dispatch({
                type: 'MOVE_CARDS',
                cardIds: [cardId],
                toZone: matchedZone,
            });
        }
    };

    battlefieldView = new BattlefieldView({
        store,
        cardRenderer,
        settings,
        onCardSelectionClick: handleCardSelectionClick,
        onTouchDropCard: handleDropCardAtScreenPoint,
    });

    const handView = new HandView({
        store,
        cardRenderer,
        battlefield: battlefieldView,
        settings,
        showMessage,
        onCardSelectionClick: handleCardSelectionClick,
        onTouchDropCard: handleDropCardAtScreenPoint,
    });

    const zoneBrowser = new ZoneBrowserPanel({
        store,
        cardRenderer,
        onTouchDropCard: handleDropCardAtScreenPoint,
    });

    const zonePiles: ZonePileView[] = [
        new ZonePileView({
            config: {
                zone: 'library',
                elementId: 'library',
                countElementId: 'library-count',
                defaultShowTopCard: false,
                allowShuffle: true,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
        new ZonePileView({
            config: {
                zone: 'command',
                elementId: 'command-pile',
                countElementId: 'command-count',
                defaultShowTopCard: true,
                allowShuffle: false,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
        new ZonePileView({
            config: {
                zone: 'graveyard',
                elementId: 'graveyard-pile',
                countElementId: 'graveyard-count',
                defaultShowTopCard: true,
                allowShuffle: false,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
        new ZonePileView({
            config: {
                zone: 'exile',
                elementId: 'exile-pile',
                countElementId: 'exile-count',
                defaultShowTopCard: true,
                allowShuffle: false,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
    ];

    const playerTabsBar = new PlayerTabsBar(store, settings);
    const gameLogPanel = new GameLogPanel(store, settings);

    new KeyboardShortcuts({
        store,
        tokenSpawner,
        contextMenu,
        zoneBrowser,
    });

    const joinGameUI = new JoinGameUI({
        store,
        preloader,
        showMessage,
        onEnteredGame: () => {
            if (settings.get('isAutoFitEnabled')) {
                requestAnimationFrame(() => handView.autoFitSevenCards(false));
            }
        },
    });

    const placeholderModal = new PlaceholderModal(store, settings);
    new OptionsModal({
        store,
        placeholderModal,
        showMessage,
        onLeftGame: () => {
            zoneBrowser.close();
            magnifier.hide();
            joinGameUI.showJoinScreen();
        },
    });

    // Clear selection when clicking empty background outside play-zone / hand-zone / menus
    document.addEventListener('click', (e) => {
        if (battlefieldView.justFinishedMarquee) return;
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (
            target.closest('.card') ||
            target.closest('.card-context-menu') ||
            target.closest('.card-zone-context-menu') ||
            target.closest('#bottom-bar-context-menu')
        ) {
            return;
        }
        if ((store.getMyPlayer()?.selectedCardIds.length ?? 0) > 0) {
            store.dispatch({ type: 'SET_SELECTION', cardIds: [] });
        }
    });

    // Coalesce DOM renders onto animation frames
    let rafPending = false;
    const scheduleRender = () => {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => {
            rafPending = false;
            if (!store.getGame()) return;
            battlefieldView.render();
            handView.render();
            for (const pile of zonePiles) pile.render();
            playerTabsBar.render();
            zoneBrowser.refreshIfOpen();
            gameLogPanel.render();
        });
    };

    // React to store updates
    store.subscribe((game, meta) => {
        if (meta.reason === 'disconnected' && game) {
            showMessage(
                'Disconnected from Vizzerdrix. You can rejoin with the same room and display name.'
            );
            return;
        }
        if (meta.reason === 'left' || !game) {
            return;
        }
        preloader.syncFromGameState(
            game,
            store.getMyPlayerId(),
            settings.get('currentCardWidth'),
            resizer.isEnabled()
        );
        playerTabsBar.handleTurnReactions(meta);
        scheduleRender();
    });

    // React to settings updates
    settings.onChange((key, value) => {
        switch (key) {
            case 'currentCardWidth':
                handView.applyCardWidthCss();
                battlefieldView.syncGridVisuals();
                if (settings.get('isAutoFitEnabled')) {
                    handView.autoFitSevenCards(false);
                }
                scheduleRender();
                break;
            case 'currentCardSpacing':
                handView.applySpacingLayout();
                break;
            case 'isAutoFitEnabled':
                if (value) {
                    handView.autoFitSevenCards(true);
                }
                break;
            case 'isSnapToGridEnabled':
                battlefieldView.syncGridVisuals();
                break;
            case 'isEnhancedImageQualityEnabled':
                resizer.setEnabled(Boolean(value));
                scheduleRender();
                break;
            case 'isMagnifyEnabled':
                if (!value) magnifier.hide();
                break;
            case 'isGhostModeEnabled':
            case 'isReverseGhostModeEnabled':
                scheduleRender();
                break;
            case 'isGameLogOpen':
                gameLogPanel.syncOpenState();
                gameLogPanel.render();
                setTimeout(() => {
                    if (settings.get('isAutoFitEnabled')) {
                        handView.autoFitSevenCards(false);
                    } else {
                        handView.applySpacingLayout();
                    }
                }, 220);
                break;
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapVizzerdrix);
} else {
    bootstrapVizzerdrix();
}
