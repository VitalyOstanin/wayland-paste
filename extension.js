// SPDX-License-Identifier: GPL-2.0-or-later

import GLib from "gi://GLib";
import Meta from "gi://Meta";
import Shell from "gi://Shell";

import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js";

import { HistoryStore } from "./lib/historyStore.js";
import { ClipboardMonitor } from "./lib/clipboardMonitor.js";
import { PasteController } from "./lib/pasteController.js";
import { HistoryPersistence } from "./lib/historyPersistence.js";
import { ClipboardIndicator } from "./lib/indicator.js";

const KEYBINDING = "toggle-menu";

export default class WaylandPasteExtension extends Extension {
  enable() {
    this._settings = this.getSettings();
    const dataDir = GLib.build_filenamev([
      GLib.get_user_data_dir(),
      "wayland-paste",
    ]);
    const store = new HistoryStore(dataDir);
    this._persistence = new HistoryPersistence(this._settings, store, () =>
      this._indicator?.refresh(),
    );

    this._monitor = new ClipboardMonitor(this._settings, store, () => {
      this._indicator?.refresh();
      this._persistence.scheduleSave();
    });
    this._paste = new PasteController(
      this._settings,
      store,
      this._monitor,
      () => this._persistence.scheduleSave(),
    );
    this._monitor.start();

    this._indicator = new ClipboardIndicator(store, this._settings, {
      onActivate: (entry) => this._paste?.activate(entry),
      onClear: () => {
        this._paste?.cancelActivation();
        this._persistence?.clear();
        this._indicator?.refresh();
      },
      onOpen: () => this._paste?.onMenuOpen(),
      onClose: () => this._paste?.onMenuClosed(),
      onSettings: () => this.openPreferences(),
    });
    Main.panel.addToStatusArea(this.uuid, this._indicator);
    this._applyIndicatorVisibility();

    this._store = store;
    store.onThumbReady = (entry) => {
      this._indicator?.updateThumbnail(entry);
      this._persistence.scheduleSave();
    };

    this._bindShortcut();
    this._settings.connectObject(
      "changed",
      (_s, key) => this._onSettingChanged(key),
      this,
    );

    // Shell may exit without calling disable(), so flush synchronously.
    global.connectObject("shutdown", () => this._persistence.saveNow(), this);
  }

  disable() {
    this._settings?.disconnectObject(this);
    global.disconnectObject(this);
    this._unbindShortcut();

    this._paste?.destroy();
    this._paste = null;
    this._monitor?.stop();
    this._monitor = null;
    this._persistence?.destroy();
    this._persistence = null;
    if (this._store) this._store.onThumbReady = null;
    this._store = null;
    this._indicator?.destroy();
    this._indicator = null;
    this._settings = null;
  }

  _onSettingChanged(key) {
    switch (key) {
      case "filter-pattern":
        this._monitor?.refreshFilter();
        break;
      case "show-indicator":
        this._applyIndicatorVisibility();
        break;
      case "menu-max-rows":
        // An open menu re-measures on its next open.
        this._indicator?.refresh();
        break;
      case KEYBINDING:
        this._rebindShortcut();
        break;
      default:
        break;
    }
  }

  _applyIndicatorVisibility() {
    const show = this._settings.get_boolean("show-indicator");
    if (this._indicator?.container) this._indicator.container.visible = show;
  }

  _bindShortcut() {
    Main.wm.addKeybinding(
      KEYBINDING,
      this._settings,
      Meta.KeyBindingFlags.NONE,
      // POPUP so the same shortcut closes the menu while it is open: an open
      // PopupMenu pushes the action mode to POPUP, and a binding not allowed in
      // that mode is filtered out (mirrors the shell's own toggle bindings).
      Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
      () => this._indicator?.menu.toggle(),
    );
  }

  _unbindShortcut() {
    Main.wm.removeKeybinding(KEYBINDING);
  }

  _rebindShortcut() {
    // addKeybinding reads the accelerator once; re-register to pick up changes.
    this._unbindShortcut();
    this._bindShortcut();
  }
}
