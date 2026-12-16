# Changelog

## Unreleased

### Added

- Panel position option (**Preferences → Settings → Display**): show the GitHub icon on the left, center, or right of the top panel. The new `panel-position` setting defaults to `right` (the previous behavior), and moving the icon applies immediately without restarting the extension.

### Fixed

- Polling no longer stalls when a Secret Service lookup returns empty (locked keyring collection or a stale libsecret session after the Secret Service provider changes). Empty libsecret results are now cross-checked through a fresh `secret-tool` process, and the credential load is retried on the poll cadence behind the existing cooldown, so the extension recovers on its own once the keyring is available again instead of requiring a Preferences save or a Shell restart. Token recovery also restores the cached inbox that was discarded from memory while no credential was available, and a 304 response with an empty in-memory cache now drops the conditional validators instead of cementing an empty inbox (#83).

## 3 — Initial stable release

First published release. Requires GNOME Shell 45–51.

### Features

- Full unread GitHub inbox in the top-bar menu, with search, pagination, category filters, and per-thread/global mark-read.
- Watched-repository polling for new issues, pull requests, and stars, with mute controls and case-insensitive deduplication.
- Dedicated menu sections for Conversation, Needs your action, Checks, New Releases, Issues & Pull Requests, and New Stars.
- Opt-in per-row details (number, author, state, labels, star/description data) sourced from already-fetched API payloads.
- Quiet hours and GNOME Do Not Disturb support, metered-network pausing, daily statistics, and a companion `notification-summary` GSettings key.
- GitHub Enterprise host/path support, GitHub CLI actions, and Matugen theming with Shell-theme fallback.

### Reliability and security

- Tokens stored in the freedesktop.org Secret Service with host-scoped migration and a `secret-tool` recovery path for stale keyring sessions.
- Bounded concurrency (up to three repositories per poll), non-overlapping poll cycles, conditional requests, rate-limit/backoff handling, and a retry cooldown for credential failures.
- Defensive URL, thread-ID, ETag, and API-response validation; plain-text row rendering with theme-aware tooltips and accessible names.

### Documentation

- User guide, token/data security model (threat model included), installation/troubleshooting, and a reproducible polling benchmark.
