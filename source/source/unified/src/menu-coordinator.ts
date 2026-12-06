// «Одно меню на экране»: меню «Фасады» (по одному на маркер) и панели
// «Солнце» и «Информация» делят одно место. Пока панель открыта, меню прячется
// и возвращается при закрытии. Панели взаимоисключающие: открытие одной
// закрывает другую. Вынесено из ar-scene.ts.
//
// Модуль не знает об appUi/подсветке кнопок — это стык композиции
// (syncDockActive): подсветка = pinned ? 'pin' : (sunOpen ? 'sun' : null),
// кнопки шапки — infoOpen ? 'info' : null.

import type { MarkerHandler } from './types.js'

type ModelMenu = NonNullable<MarkerHandler['menu']>

// Панель (достаточно show/hide): «Солнце» (sun-menu.ts) и «Информация»
// (info-menu.ts); создаются в scene-setup.ts
interface PanelLike {
    show(): void
    hide(): void
}

export const createMenuCoordinator = ({
    sunMenu,
    infoMenu,
}: {
    sunMenu: PanelLike
    infoMenu: PanelLike
}) => {
    // Единственное видимое меню: меню создаются по одному на маркер,
    // но одновременно показывается только одно, иначе они накладываются
    // друг на друга в одном углу экрана.
    let visibleMenu: ModelMenu | null = null

    // Меню «Фасады» прячется, пока открыта панель (Солнце/Информация), и
    // возвращается при закрытии (menuHiddenByPanel).
    let menuHiddenByPanel: ModelMenu | null = null
    let sunMenuOpen = false
    let suspended = false
    let infoMenuOpen = false

    const hide = () => {
        if (visibleMenu) {
            visibleMenu.hide()
            visibleMenu = null
        }
        if (menuHiddenByPanel) {
            menuHiddenByPanel.hide()
            menuHiddenByPanel = null
        }
    }

    // Спрятать видимое меню «Фасады» на время открытия панели
    const captureMenu = () => {
        if (visibleMenu) {
            menuHiddenByPanel = visibleMenu
            visibleMenu = null
            menuHiddenByPanel.hide()
        }
    }

    // Вернуть меню «Фасады», если панелей больше нет
    const restoreMenu = () => {
        const menu = menuHiddenByPanel
        menuHiddenByPanel = null
        if (menu && !sunMenuOpen && !infoMenuOpen && !suspended) present(menu)
    }

    const present = (menu: ModelMenu) => {
        if (sunMenuOpen || infoMenuOpen || suspended) {
            if (visibleMenu) {
                visibleMenu.hide()
                visibleMenu = null
            }
            if (menuHiddenByPanel && menuHiddenByPanel !== menu) menuHiddenByPanel.hide()
            menuHiddenByPanel = menu
            menu.hide()
            return
        }
        if (menuHiddenByPanel) {
            menuHiddenByPanel.hide()
            menuHiddenByPanel = null
        }
        if (visibleMenu && visibleMenu !== menu) visibleMenu.hide()
        visibleMenu = menu
        menu.show()
    }

    const openSun = () => {
        if (sunMenuOpen) return
        // Панели взаимоисключающие: открытие «Солнца» закрывает «Информацию»
        if (infoMenuOpen) {
            infoMenuOpen = false
            infoMenu.hide()
        }
        sunMenuOpen = true
        captureMenu()
        sunMenu.show()
    }

    const closeSun = () => {
        if (!sunMenuOpen) return
        sunMenuOpen = false
        sunMenu.hide()
        restoreMenu()
    }

    const openInfo = () => {
        if (infoMenuOpen) return
        // Панели взаимоисключающие: открытие «Информации» закрывает «Солнце»
        if (sunMenuOpen) {
            sunMenuOpen = false
            sunMenu.hide()
        }
        infoMenuOpen = true
        captureMenu()
        infoMenu.show()
    }

    const closeInfo = () => {
        if (!infoMenuOpen) return
        infoMenuOpen = false
        infoMenu.hide()
        restoreMenu()
    }

    return {
        present,
        hide,
        openSun,
        closeSun,
        isSunOpen: () => sunMenuOpen,
        suspend: () => {
            suspended = true
            captureMenu()
            sunMenuOpen = false
            infoMenuOpen = false
            sunMenu.hide()
            infoMenu.hide()
        },
        resume: () => {
            suspended = false
            restoreMenu()
        },
        openInfo,
        closeInfo,
        isInfoOpen: () => infoMenuOpen,
    }
}
