// SPDX-License-Identifier: GPL-2.0-or-later

import GLib from "gi://GLib";
import Gio from "gi://Gio";
import St from "gi://St";

import * as Main from "resource:///org/gnome/shell/ui/main.js";

import { Paster } from "./paster.js";

// Wait for the modal grab to release, then let focus settle before typing.
const PASTE_DELAY_MS = 120;
const ACTIVATE_SETTLE_MS = 80;

export class PasteController {
  constructor(settings, store, monitor, scheduleSave) {
    this._settings = settings;
    this._store = store;
    this._monitor = monitor;
    this._scheduleSave = scheduleSave;
    this._clipboard = St.Clipboard.get_default();
    this._paster = new Paster();
    this._pasteDelayId = 0;
    this._injectDelayId = 0;
    this._activation = null;
    this._target = null;
  }

  cancelActivation() {
    this._activation = null;
  }

  destroy() {
    this.cancelActivation();
    if (this._pasteDelayId) {
      GLib.source_remove(this._pasteDelayId);
      this._pasteDelayId = 0;
    }
    if (this._injectDelayId) {
      GLib.source_remove(this._injectDelayId);
      this._injectDelayId = 0;
    }
    this._paster.destroy();
  }

  onMenuOpen() {
    this._activation = null;
    // The modal grab does not change the Meta focus window, so this captures
    // the real paste target.
    this._target = global.display.focus_window ?? null;
  }

  activate(entry) {
    const activation = {
      target: this._target,
      instant: this._settings.get_boolean("instant-paste"),
      imageReady: null,
    };
    this._activation = activation;
    // If the clipboard write fails, do not arm a paste: it would type stale
    // content and leave history and clipboard out of sync.
    try {
      if (entry.type === "text") {
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, entry.text);
        this._monitor?.markSeen(St.ClipboardType.CLIPBOARD, entry.text);
        this._store.addText(entry.text, this._settings.get_int("history-size"));
        this._scheduleSave();
      } else if (entry.type === "image") {
        activation.imageReady = this._setImageClipboard(entry, activation);
      }
    } catch (err) {
      this._activation = null;
      logError(err, `[wayland-paste] failed to set clipboard for entry ${entry.id}`);
    }
  }

  onMenuClosed() {
    const activation = this._activation;
    if (!activation?.instant) {
      // Closed without pasting (Escape, click-away). open-state-changed fires
      // synchronously inside PopupMenu.close(), where PopupMenuManager restores
      // focus from its own handler of the same signal and would override a focus
      // change made here; an idle callback runs after that emission completes.
      if (this._pasteDelayId) GLib.source_remove(this._pasteDelayId);
      this._pasteDelayId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        this._pasteDelayId = 0;
        this._focusTarget(this._target);
        return GLib.SOURCE_REMOVE;
      });
      return;
    }

    // Wait for the modal grab to release, then return focus and paste.
    if (this._pasteDelayId) GLib.source_remove(this._pasteDelayId);
    this._pasteDelayId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      PASTE_DELAY_MS,
      () => {
        this._pasteDelayId = 0;
        this._focusAndInject(activation).catch((err) =>
          logError(err, "[wayland-paste] failed to prepare paste"),
        );
        return GLib.SOURCE_REMOVE;
      },
    );
  }

  // Return keyboard focus to the target window. Re-activating an already-focused
  // window forces a focus-out/in cycle that some apps treat as a swallowed
  // keypress, so only activate if focus differs.
  _focusTarget(target) {
    global.stage.set_key_focus(null);
    if (target && target !== global.display.focus_window) {
      try {
        Main.activateWindow(target);
      } catch (err) {
        logError(err, "[wayland-paste] failed to activate paste target");
      }
    }
  }

  async _focusAndInject(activation) {
    if (activation.imageReady && !(await activation.imageReady)) return;
    if (this._activation !== activation) return;

    this._focusTarget(activation.target);

    if (this._injectDelayId) GLib.source_remove(this._injectDelayId);
    this._injectDelayId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      ACTIVATE_SETTLE_MS,
      () => {
        this._injectDelayId = 0;
        if (this._activation === activation)
          this._injectPaste(activation.target);
        return GLib.SOURCE_REMOVE;
      },
    );
  }

  _injectPaste(target) {
    const wmClasses = target
      ? [target.get_wm_class?.(), target.get_wm_class_instance?.()].filter(
          Boolean,
        )
      : [];
    const accel = Paster.resolveAccelerator(
      this._settings.get_strv("paste-keybindings"),
      wmClasses,
      this._settings.get_string("default-paste-keybinding"),
    );
    this._paster.injectAccelerator(accel);
  }

  async _setImageClipboard(entry, activation) {
    try {
      const [contents] = await Gio.File.new_for_path(
        entry.file,
      ).load_contents_async(null);
      // Ignore reads superseded by another menu interaction or disable().
      if (this._activation !== activation) return false;
      this._clipboard.set_content(
        St.ClipboardType.CLIPBOARD,
        entry.mimetype,
        GLib.Bytes.new(contents),
      );
      // Mark our own write as seen so the next read does not re-record it.
      this._monitor?.markSeenImage(
        St.ClipboardType.CLIPBOARD,
        entry.mimetype,
        contents,
      );
      this._store.addImage(
        contents,
        entry.mimetype,
        this._settings.get_int("history-size"),
      );
      this._scheduleSave();
      return true;
    } catch (err) {
      logError(
        err,
        `[wayland-paste] failed to set image clipboard for entry ${entry.id}`,
      );
      return false;
    }
  }
}
