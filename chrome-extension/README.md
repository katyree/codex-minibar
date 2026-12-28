# Connect Muse to Codex Minibar

This Windows companion extension uses your existing Muse sign-in in Chrome. It sends the weekly quota percentage and reset time to Minibar on the same PC.

1. Install Codex Minibar and enable **Muse** under **Settings → Providers**. Keep Minibar running.
2. Extract the Muse Chrome extension ZIP from the same Minibar release. Keep the extracted folder in a permanent location. If you cloned the repo, use its `chrome-extension` folder directly.
3. Open PowerShell in the extension folder and run `.\setup.ps1`. This registers the current user's native messaging host. For a portable Minibar install, run `.\setup.ps1 -MinibarPath 'C:\path\to\codex-minibar.exe'`.
4. In the Chrome profile signed in to Muse, open `chrome://extensions`, enable **Developer mode**, and use **Load unpacked** to select the extension folder.
5. Sign in to [Muse](https://muse.ai/) in that Chrome profile. Click **Codex Minibar for Muse** in Chrome's extensions menu, then click **Connect to Minibar** and grant access to Muse.

The extension updates every 15 minutes while Chrome is running and you're signed in to Muse. If you have no Muse tab open, it briefly opens an inactive tab for the refresh and closes it afterward. Connect in one Chrome profile to keep Minibar tracking that account.

Minibar allows five extra minutes for a delayed update. If the last reading is 20 minutes old, check that you're signed in to Muse and click **Refresh now** in the extension.

Use **Disconnect** in the extension to stop updates. To switch back to a saved manual credential, run `.\setup.ps1 -Remove` and refresh Muse in Minibar. To update the extension, replace its files with the new release's files and click **Reload** in `chrome://extensions`.
