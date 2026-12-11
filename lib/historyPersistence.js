// SPDX-License-Identifier: GPL-2.0-or-later

import GLib from "gi://GLib";

// Coalesces a burst of clipboard changes into one history.json write.
const SAVE_DELAY_S = 5;

export class HistoryPersistence {
  constructor(settings, store, refresh) {
    this._settings = settings;
    this._store = store;
    this._saveDelayId = 0;
    this._historyLoaded = !settings.get_boolean("keep-clipboard-content");

    // Saving before the load finishes could overwrite the stored history
    // with only the new entries. Ignore a load that finishes after destroy().
    if (!this._historyLoaded)
      store
        .load(settings.get_int("history-size"))
        .then(() => {
          if (!this._store) return;
          this._historyLoaded = true;
          refresh();
        })
        .catch((err) =>
          logError(err, "[wayland-paste] failed to refresh after history load"),
        );
  }

  clear() {
    this._store.clear();
    if (this._settings.get_boolean("keep-clipboard-content"))
      this._store.saveAsync();
  }

  destroy() {
    this.saveNow();
    this._store = null;
  }

  scheduleSave() {
    if (!this._settings.get_boolean("keep-clipboard-content")) return;
    if (this._saveDelayId) GLib.source_remove(this._saveDelayId);
    this._saveDelayId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      SAVE_DELAY_S,
      () => {
        this._saveDelayId = 0;
        if (this._historyLoaded) this._store.saveAsync();
        else this.scheduleSave();
        return GLib.SOURCE_REMOVE;
      },
    );
  }

  saveNow() {
    if (this._saveDelayId) {
      GLib.source_remove(this._saveDelayId);
      this._saveDelayId = 0;
    }
    if (
      this._historyLoaded &&
      this._settings.get_boolean("keep-clipboard-content")
    )
      this._store.save();
  }
}
