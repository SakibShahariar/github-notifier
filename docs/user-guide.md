# User guide

## Install from source

Requires GNOME Shell 45–51.

```bash
git clone https://github.com/SakibShahariar/github-notifier.git
cd github-notifier
UUID="github-notifier@SakibShahariar"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
mkdir -p "$DEST/schemas" "$DEST/icons"
cp ./*.js metadata.json stylesheet.css "$DEST/"
cp icons/* "$DEST/icons/"
cp schemas/*.xml "$DEST/schemas/"
glib-compile-schemas "$DEST/schemas"
gnome-extensions enable "$UUID"
```

Open Preferences from the panel menu, or run `gnome-extensions prefs github-notifier@SakibShahariar`.

This guide covers setup, permissions, settings, optional integrations, and common problems. For a quick overview and installation steps, see the [README](../README.md).

## Requirements and installation notes

- GNOME Shell **45–51**. These are the versions declared in `metadata.json`; the code targets Shell 51 APIs with compatibility paths for earlier releases.
- A GitHub personal access token for inbox access.
- A Secret Service provider (usually GNOME Keyring) and the `Secret-1.0` GObject introspection namespace for protected token storage.
- An internet connection.

**Session type:** the extension uses only GNOME Shell's public JavaScript APIs and has no X11-specific dependencies, so it is expected to work on both Wayland and X11 sessions. Development and validation have been performed on a Wayland session. On Wayland, a Shell restart means logging out and back in; on X11 it can be done with **Alt+F2**, `r`.

**Installation sources:** only installation from source is currently documented below. No release archive or listing on extensions.gnome.org is available yet; those will be documented here when published (see #65).

After installing, open preferences from the panel menu or run:

```bash
gnome-extensions prefs github-notifier@SakibShahariar
```

If upgrading an installation that used `github-notifier@local`, disable the old extension and install this version under `github-notifier@SakibShahariar`. The settings schema and path are unchanged, so existing preferences are preserved. **Do not reset dconf during the upgrade.**

On X11, restart GNOME Shell with **Alt+F2**, then enter `r`. On Wayland, log out and back in if needed.

## GitHub token permissions and storage

- The inbox requires a **classic personal access token** with the `notifications` scope. GitHub's notifications endpoints do not currently support fine-grained tokens.
- Repository watching needs access to the issues, pull requests, and repository endpoints. Use the `repo` scope for private repositories; avoid granting it if you only watch public repositories and your setup works without it.
- Marking notifications read requires the relevant write access. If GitHub rejects the request, the item remains visible.
- Tokens are stored in Secret Service (typically GNOME Keyring). Legacy tokens in GSettings/dconf are migrated on first access and cleared from the plaintext setting only after Secret Service confirms the write.
- If Secret Service is unavailable during migration, the existing token is retained and may continue to be used. New tokens are never silently written back to plaintext settings.
- Each API host has a separate credential. Changing the username does not switch credentials; replace the token when changing GitHub accounts. **Remove saved token** deletes the credential for the currently configured API host.

See the [token storage security review](security-model.md) for implementation and recovery details.

## Preferences

Settings are grouped into **Account**, **Watching**, and **Settings**.

| Setting | Purpose |
|---|---|
| Token | GitHub personal access token. Create one in [GitHub settings](https://github.com/settings/personal-access-tokens). |
| Username | Your GitHub username. |
| API host | Hostname such as `api.github.com` or `github.example.com`. Enterprise paths such as `github.example.com/enterprise/api/v3` are supported. Enter a hostname/path only—no scheme, credentials, query, or fragment. HTTPS is added automatically. |
| Repositories | Comma-separated `owner/repo` names to watch. |
| Muted repositories | Excludes repositories from issue/star polling, inbox display, badges, and desktop banners. Muting does not mark notifications as read. |
| Poll interval | 60–3600 seconds; default is 120 seconds. |
| Notification filters | Choose which inbox categories appear and contribute to the badge and desktop alerts. All categories are enabled by default. |
| Mark read on open | Choose whether opening an item also marks it read on GitHub. |
| Quiet hours | Suppress desktop alerts during a local-time window; optionally pause polling during that window. |
| Daily statistics | Optional local counts for newly observed notifications and repository activity today and over the last seven days. Off by default. |
| Panel position | Where the icon appears in the top panel: `left`, `center`, or `right`. Default is `right`; changes apply immediately without restarting the extension. If Top Bar Organizer is enabled, the position is kept in sync with its box orders — moving the icon in either extension's preferences updates the other. |
| GitHub CLI action | Adds an issue/PR terminal action when `gh` and a supported terminal are installed. |

Muted repository names are validated and matched case-insensitively. Unmuting re-establishes the issue/star baseline so activity accumulated while muted is not replayed. Notification filters only affect local display and alerting; hidden items are not unsubscribed or marked as read.

## Advanced features

### Quiet hours and Do Not Disturb

Quiet hours use local 24-hour `HH:MM` times. The start is included and the end is excluded; overnight windows such as `22:00`–`07:00` work. Equal start and end times disable the interval.

During quiet hours, the inbox and badge continue updating while desktop alerts are suppressed. GNOME Do Not Disturb is also respected: when `org.gnome.desktop.notifications show-banners` is `false`, no new desktop alerts are enqueued. GitHub Notifier never changes the system DND setting.

Enable **Pause polling during quiet hours** to avoid API requests during that interval; the badge may be stale until polling resumes.

### Notification categories

| Category | GitHub notification reasons |
|---|---|
| Mentions | `mention`, `team_mention` |
| Reviews | `review_requested`, `requested_reviewer`, `approval_requested`, `review_request_removed` |
| Assignments | `assign` |
| Conversation | `author`, `comment`, `manual`, `state_change`, `subscribed` |
| CI and checks | `ci_activity`, `CheckSuite` / `WorkflowRun` subjects |
| Other notifications | Security alerts, invitations, unknown reasons, and reasons not listed above |

Changing a filter does not permanently discard inbox items.

### Row details

Each notification or activity row can show an opt-in details panel via the **Show details** button (info icon) in the row's action strip. It displays metadata GitHub already returned when the row was fetched — repository, issue/PR number, author, state, labels, or a star/README description where available. It never infers values from notification text and makes no additional API requests. Fields the notifications API does not provide (author, state, labels) are called out as unavailable rather than shown as empty. Details reflect the data from the last poll, not live state; open the item on GitHub for current information. The expanded state is local to the running session and does not alter anything on GitHub.

### GitHub CLI integration

When `gh` and a supported terminal (`kgx`, Ptyxis, GNOME Terminal, or `x-terminal-emulator`) are available, issue and pull-request rows offer an action that runs `gh issue view` or `gh pr view` in a new terminal. Authenticate the CLI separately with `gh auth login`. Browser opening remains available, and the CLI action is omitted when a dependency or issue/PR number is unavailable.

### Companion integration API

The GSettings key `notification-summary` exposes a versioned JSON snapshot containing only `version`, `enabled`, `unreadNotifications`, `activityItems`, `totalCount`, and `updatedAt`. It never includes tokens, usernames, repository names, notification text, or URLs. Counts represent the currently visible/filtered lists; `enabled: false` means the extension is disabled and the counts are the last observed values.

The key is in schema `org.gnome.shell.extensions.github-notifier` at `/org/gnome/shell/extensions/github-notifier/`. Consumers should handle missing or invalid JSON and ignore unknown fields. A companion extension can load the schema from this extension's `schemas` directory with `Gio.SettingsSchemaSource.new_from_directory()` and monitor `changed::notification-summary`.

### GitHub Enterprise Server

Set **API host** to your Enterprise host and any required path prefix. Browser-link conversion preserves the configured path prefix and removes the API `/api/v3` suffix. URL helpers have automated coverage for issues, discussions, pull requests, commits, releases, and workflow links; verify links with your own proxy layout if it differs from the usual format.

## Desktop state read and personal data

At runtime the extension reads only:

- **Network status:** connectivity (`Gio.NetworkMonitor`) and whether the connection is metered, to pause automatic polling when appropriate.
- **Do Not Disturb:** the `org.gnome.desktop.notifications show-banners` setting, to suppress desktop alerts. The extension never changes it.
- **Motion and theme settings:** GNOME's reduced-motion / animation settings, the active system theme, and an optional local Matugen palette at `~/.config/matugen/matugen-colors.css`.
- **Local time:** for quiet-hours windows and relative timestamps.
- **`gh` CLI availability:** to decide whether to show the optional issue/PR terminal action.

Personal data stored locally is limited to the credential and the caches described in [Data stored locally](security-model.md#data-stored-locally). No notification content, repository data, or credential is sent anywhere except the configured GitHub API host.

## Troubleshooting

- **No notifications:** Check the token and its permissions, and that **Unread notifications** is enabled and no category filter is turned off. Muted repositories are hidden from the inbox.
- **Repository watching fails:** Confirm each repository uses `owner/repo` and the token can access it.
- **Rate-limit errors:** Increase the polling interval or wait for the applicable limit to reset. The panel banner shows the approximate retry time.
- **Connection errors:** Check that the network is fully connected. Automatic polling pauses on metered or limited connections; use **Refresh** to override that once.
- **Indicator icon or count looks wrong / menu does not appear:** the icon and count are theme-aware and may look dim when there is nothing unread (especially with **Keep icon unlit** or **Hide when empty** enabled). If the panel item is missing after an update, restart GNOME Shell — log out and back in on Wayland, or **Alt+F2**, `r` on X11 — since the shell caches extension modules.
- **GNOME version mismatch:** check `gnome-shell --version` against the supported range (45–51 in `metadata.json`). Extensions may be disabled automatically after a Shell upgrade until you re-enable them with `gnome-extensions enable github-notifier@SakibShahariar`.
- **GNOME Shell logs:** `journalctl -f /usr/bin/gnome-shell`
- **Looking Glass:** On X11, press **Alt+F2** and enter `lg`.

## Uninstall

```bash
gnome-extensions disable github-notifier@SakibShahariar
rm -rf ~/.local/share/gnome-shell/extensions/github-notifier@SakibShahariar
dconf reset -f /org/gnome/shell/extensions/github-notifier/
```

## Development notes

GitHub Actions runs source-level validation on pushes to `main`, including JavaScript syntax checks, unit tests for pure helpers and polling/security paths, metadata JSON parsing, and strict GSettings schema validation.

These checks do **not** replace testing in a real GNOME Shell session; runtime behavior and compatibility still need verification there. Polling is non-overlapping, with up to three watched repositories checked concurrently. Inbox and watched-repository requests use conditional validators where supported, and repeated unchanged successful polls gradually back off (without shortening the configured interval or GitHub's retry guidance).

Two standalone benchmarks for the concurrent repository pool are available (neither runs in CI):

- `tests/benchmark-parallel-polling.mjs` (`node tests/benchmark-parallel-polling.mjs`) uses simulated latency and needs no credentials.
- `tests/benchmark-live-github.mjs` (`gjs --module tests/benchmark-live-github.mjs`) issues real read-only GETs to public repositories through the same `runBoundedWorkers()` scheduler. It requires the saved token in Secret Service and compares a 3-repo and 30-repo watch list, serial vs the 3-worker pool. It is bound by GitHub's rate limit (a full run uses well under 200 of the 5000 available requests).

For contribution workflow and commit conventions, see [CONTRIBUTING.md](../CONTRIBUTING.md).
