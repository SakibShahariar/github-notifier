import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ApiError} from './api.js';
import {deduplicateActivityItems, deduplicateRepositoryEntries, filterVisibleActivityItems, getIdlePollInterval, isRepositoryMuted, isValidRepository, updateDailyStats} from './repo-utils.js';
import {loadGithubToken} from './secret-store.js';
import {runBoundedWorkers} from './bounded-workers.js';
import {restoreCachedState} from './state.js';

// Minimum wait between Secret Service token retries. A failed credential load
// must never re-enter polling immediately: with an unavailable keyring that
// becomes a tight loop that floods the journal and hammers the service.
const TOKEN_RETRY_COOLDOWN_SECONDS = 60;

// Re-render after a background token retry resolved. A successful load queues
// one fresh poll; a failed one leaves scheduling to the normal poll timer so
// the retry cooldown is respected. Mirrors the account-scope refresh in
// settings-controller but lives here so poll cycles can trigger it without a
// settings change.
function refreshAccountScopeForRetry(indicator, {immediate = false} = {}) {
    if (indicator._destroyed)
        return;
    if (indicator._polling)
        indicator._accountRefreshPending = true;
    indicator._idlePollCount = 0;
    indicator._rateLimitResetEpoch = 0;
    indicator._retryAfterEpoch = 0;
    indicator._serverPollIntervalSeconds = 0;
    // A token that was unavailable at startup made the persisted state's
    // scope fingerprint mismatch, so its cached inbox was discarded from
    // memory. Now that a credential is present, restore that cache before
    // the next poll so a conditional 304 returns the cached items instead
    // of cementing an empty inbox. Guarded on _token: without a credential
    // the scope cannot match, and restoring would wipe in-memory items.
    if (indicator._token)
        restoreCachedState(indicator);
    indicator._lastRenderHash = '';
    indicator._updateHero();
    indicator._updatePanel();
    if (immediate) {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!indicator._destroyed)
                indicator._poll();
            return GLib.SOURCE_REMOVE;
        });
    } else {
        indicator._restartTimer();
    }
}

// Poll orchestration extracted from the indicator; the indicator retains state and UI ownership.
export async function pollIndicator(indicator) {
        if (indicator._paused || indicator._destroyed || indicator._polling || indicator._markingAllRead)
            return;

        const manualRefresh = indicator._manualRefreshPending;
        indicator._manualRefreshPending = false;
        if (manualRefresh)
            indicator._idlePollCount = 0;

        if (indicator._shouldPauseForQuietHours() && !manualRefresh) {
            indicator._setStatusBanner('Quiet hours — automatic polling paused', 'info');
            indicator._updateHero();
            indicator._updatePanel();
            return;
        }
        if (indicator._networkMonitor.network_metered && !manualRefresh) {
            indicator._setStatusBanner('Metered connection — automatic polling paused', 'info');
            indicator._updateHero();
            indicator._updatePanel();
            return;
        }

        if (indicator._tokenLoading)
            return;
        const token = indicator._token;
        if (!token) {
            // Secret Service may have been unavailable at startup (keyring not
            // yet unlocked), or a lookup may have returned empty because the
            // collection was locked or the shell's cached libsecret session
            // pointed at a replaced Secret Service daemon. Neither case is
            // distinguishable from a genuinely absent token at lookup time:
            // loadGithubToken resolves with token '' and no warning for an
            // empty result. Re-attempt the lookup on a later poll regardless
            // of the warning text so the token is picked up once the keyring
            // becomes available, without a manual preferences round-trip.
            // Attempts wait at least one poll interval (see
            // _tokenRetryAfterEpoch) so a persistently broken or absent
            // credential cannot spin the poll loop; an empty result logs
            // nothing, and only the exception path below logs (once per
            // cooldown-spaced attempt).
            const retryInterval = Math.max(TOKEN_RETRY_COOLDOWN_SECONDS, indicator._settings.get_int('poll-interval'));
            const nowEpoch = Math.floor(Date.now() / 1000);
            const retryDue = !indicator._tokenRetryAfterEpoch || nowEpoch >= indicator._tokenRetryAfterEpoch;
            if (!indicator._tokenRetryInFlight && retryDue) {
                indicator._tokenRetryAfterEpoch = nowEpoch + retryInterval;
                indicator._tokenRetryInFlight = true;
                indicator._tokenRefreshGeneration = (indicator._tokenRefreshGeneration ?? 0) + 1;
                const generation = indicator._tokenRefreshGeneration;
                indicator._tokenLoading = true;
                if (indicator._polling)
                    indicator._restartPollRequested = true;
                loadGithubToken(indicator._settings).then(credential => {
                    if (indicator._destroyed || generation !== indicator._tokenRefreshGeneration)
                        return;
                    indicator._token = credential.token;
                    indicator._tokenWarning = credential.warning || '';
                    indicator._tokenLoading = false;
                    indicator._tokenRetryInFlight = false;
                    if (!credential.token) {
                        // Still no credential (absent, locked, or stale
                        // session). Keep the cooldown set when the attempt
                        // started and let the timer schedule the next retry;
                        // resetting it here and re-polling immediately would
                        // loop lookups for as long as no token is found.
                        if (indicator._tokenWarning)
                            log('github-notifier: Secret Service credential still needs attention');
                        indicator._setStatusBanner(indicator._tokenWarning
                            ? `GitHub token unavailable — retrying in about ${Math.ceil(retryInterval / 60)} min; check Secret Service and Settings`
                            : 'Add a GitHub token in Settings', 'error');
                        refreshAccountScopeForRetry(indicator);
                        return;
                    }
                    indicator._tokenRetryAfterEpoch = 0;
                    if (indicator._tokenWarning)
                        log('github-notifier: Secret Service credential still needs attention');
                    refreshAccountScopeForRetry(indicator, {immediate: true});
                }).catch(e => {
                    if (indicator._destroyed || generation !== indicator._tokenRefreshGeneration)
                        return;
                    indicator._token = '';
                    indicator._tokenWarning = e.message;
                    indicator._tokenLoading = false;
                    indicator._tokenRetryInFlight = false;
                    logError(e, 'github-notifier: retry to retrieve GitHub token from Secret Service failed');
                    indicator._setStatusBanner(`GitHub token unavailable — retrying in about ${Math.ceil(retryInterval / 60)} min; check Secret Service and Settings`, 'error');
                    refreshAccountScopeForRetry(indicator);
                });
                return;
            }
            const retryIn = Math.max(0, (indicator._tokenRetryAfterEpoch ?? 0) - nowEpoch);
            const retryHint = retryIn > 0 ? ` — retrying in about ${Math.ceil(retryIn / 60)} min` : '';
            indicator._setStatusBanner(indicator._tokenWarning
                ? `GitHub token unavailable${retryHint} — check Secret Service and Settings`
                : 'Add a GitHub token in Settings', 'error');
            indicator._updateHero();
            indicator._updatePanel();
            return;
        }

        const connectivity = indicator._networkMonitor.get_connectivity();
        if (connectivity !== Gio.NetworkConnectivity.FULL) {
            // Distinguish a captive portal from a local-only or limited connection.
            // In every case, existing data may be stale rather than genuinely empty.
            let message = 'No internet connection — data may be out of date';
            if (connectivity === Gio.NetworkConnectivity.PORTAL)
                message = 'Sign in to the Wi-Fi network to connect to GitHub';
            else if (connectivity === Gio.NetworkConnectivity.LIMITED)
                message = 'Connected, but internet access is limited';
            else if (connectivity === Gio.NetworkConnectivity.LOCAL)
                message = 'Connected to a local network only';
            indicator._setStatusBanner(message, 'error');
            indicator._updateHero();
            indicator._updatePanel();
            return;
        }

        const nowEpoch = Math.floor(Date.now() / 1000);
        const networkRetrySeconds = indicator._networkRetryAfterEpoch - nowEpoch;
        if (networkRetrySeconds > 0) {
            const retryIn = networkRetrySeconds < 120
                ? `${networkRetrySeconds} seconds`
                : `${Math.ceil(networkRetrySeconds / 60)} minutes`;
            indicator._setStatusBanner(`GitHub is unreachable — retrying in ${retryIn}`, 'error');
            indicator._updateHero();
            indicator._updatePanel();
            return;
        }
        const retryEpoch = Math.max(indicator._rateLimitResetEpoch, indicator._retryAfterEpoch);
        if (retryEpoch > nowEpoch) {
            const waitMin = Math.ceil((retryEpoch - nowEpoch) / 60);
            indicator._setStatusBanner(`Rate limited — retrying in ~${waitMin} min`, 'error');
            indicator._updateHero();
            indicator._updatePanel();
            return;
        }

        indicator._polling = true;
        const pollScope = indicator._stateScope();
        const pollCancellable = new Gio.Cancellable();
        indicator._pollCancellable = pollCancellable;
        // Bound the total cycle even when many individually slow requests are queued.
        indicator._pollDeadlineId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            indicator._pollDeadlineId = null;
            if (indicator._pollCancellable === pollCancellable && !pollCancellable.is_cancelled())
                pollCancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });
        indicator._updateHero();
        indicator._startRefreshSpin();
        const state = indicator._loadState();
        let notificationItems = [];
        let notificationPollFailed = false;
        let activityItems = [];
        const errors = [];
        const baselineNotes = [];
        let pollSucceeded = false;

        try {
            if (indicator._settings.get_boolean('watch-mentions')) {
                try {
                    notificationItems = await indicator._pollNotifications(state);
                } catch (e) {
                    if (e instanceof ApiError && (e.status === 0 || e.status === 401 || e.status === 403 || e.status === 429))
                        throw e;
                    // Preserve the last known inbox when a refresh fails.
                    // An empty array here would incorrectly erase the badge/list.
                    notificationPollFailed = true;
                    notificationItems = indicator._notificationItems;
                    errors.push(`Notifications: ${e.message}`);
                    logError(e, 'github-notifier: notifications poll failed');
                }
            }

            // Always prune last-state.repos to the current watch list (or empty)
            {
                const reposStr = indicator._settings.get_string('watched-repos');
                const rawRepos = deduplicateRepositoryEntries(reposStr);
                const watched = new Set(Array.from(new Set(rawRepos)));
                const mutedRepositories = indicator._mutedRepositories();
                if (state.repos && typeof state.repos === 'object') {
                    for (const key of Object.keys(state.repos)) {
                        // Reset baselines while muted so unmuting does not replay
                        // every issue/star event that accumulated during the mute.
                        if (!watched.has(key) || isRepositoryMuted(key, mutedRepositories))
                            delete state.repos[key];
                    }
                }
            }

            if (indicator._settings.get_boolean('watch-issues-prs') || indicator._settings.get_boolean('watch-stars')) {
                const reposStr = indicator._settings.get_string('watched-repos');
                const rawRepos = deduplicateRepositoryEntries(reposStr);
                const repos = rawRepos;
                const mutedRepositories = indicator._mutedRepositories();

                // Keep one poll cycle at a time, but overlap a few independent
                // repositories so large watch lists do not spend most of the
                // cycle waiting on serial network round-trips. Requests for a
                // single repo remain ordered, and result merging stays stable.
                let fatalRepoError = null;
                const results = await runBoundedWorkers(
                    repos,
                    3,
                    async repo => {
                        const repoActivity = [];
                        const repoErrors = [];
                        const result = {activity: repoActivity, errors: repoErrors};

                        if (!isValidRepository(repo)) {
                            repoErrors.push(`Skipped invalid repo "${repo}" (expected owner/repo)`);
                            return result;
                        }
                        if (isRepositoryMuted(repo, mutedRepositories))
                            return result;

                        if (indicator._settings.get_boolean('watch-issues-prs')) {
                            try {
                                repoActivity.push(...await indicator._pollRepoIssues(repo, state, baselineNotes));
                            } catch (e) {
                                if (e instanceof ApiError && [0, 401, 403, 429].includes(e.status)) {
                                    fatalRepoError ||= e;
                                    return result;
                                }
                                repoErrors.push(`${repo} issues: ${e.message}`);
                                logError(e, `github-notifier: issues poll failed for ${repo}`);
                            }
                        }
                        if (indicator._destroyed || fatalRepoError)
                            return result;

                        if (indicator._settings.get_boolean('watch-stars')) {
                            try {
                                repoActivity.push(...await indicator._pollRepoStars(repo, state, baselineNotes));
                            } catch (e) {
                                if (e instanceof ApiError && [0, 401, 403, 429].includes(e.status)) {
                                    fatalRepoError ||= e;
                                    return result;
                                }
                                repoErrors.push(`${repo} stars: ${e.message}`);
                                logError(e, `github-notifier: stars poll failed for ${repo}`);
                            }
                        }
                        return result;
                    },
                    () => indicator._destroyed || !!fatalRepoError
                );
                if (indicator._destroyed)
                    return;
                if (fatalRepoError)
                    throw fatalRepoError;

                for (const result of results) {
                    if (!result)
                        continue;
                    activityItems.push(...result.activity);
                    errors.push(...result.errors);
                }
            }

            if (indicator._destroyed)
                return;

            // Host/token may have changed while awaiting network requests. Never
            // commit results fetched under a different account scope.
            if (indicator._stateScope() !== pollScope) {
                indicator._accountRefreshPending = true;
                return;
            }

            if (errors.length === 0 && !notificationPollFailed) {
                indicator._networkFailureCount = 0;
                indicator._networkRetryAfterEpoch = 0;
            }
            indicator._afterPoll(notificationItems, activityItems, {updateFetchedAt: errors.length === 0 && !notificationPollFailed});
            indicator._persistCurrentItems(state);
            pollSucceeded = errors.length === 0 && !notificationPollFailed;
            if (pollSucceeded) {
                const hasNewInboxItems = notificationItems.some(item => item.isNewToast);
                indicator._idlePollCount = hasNewInboxItems || activityItems.length > 0
                    ? 0
                    : Math.min(5, indicator._idlePollCount + 1);
            }

            const currentWatchedRepositories = new Set(
                deduplicateRepositoryEntries(indicator._settings.get_string('watched-repos'))
                    .map(repository => repository.toLowerCase())
            );
            const currentMutedRepositories = indicator._mutedRepositories();
            const visibleBaselineNotes = baselineNotes.filter(note => {
                const separator = note.indexOf(':');
                if (separator <= 0)
                    return false;
                const repository = note.slice(0, separator).trim();
                return currentWatchedRepositories.has(repository.toLowerCase()) &&
                    !isRepositoryMuted(repository, currentMutedRepositories);
            });
            if (visibleBaselineNotes.length > 0)
                indicator._notifyBaseline(visibleBaselineNotes);

            if (errors.length > 0) {
                const errorText = errors.join(' ').toLowerCase();
                const intervalSeconds = Math.max(60, indicator._settings.get_int('poll-interval'));
                const retrySeconds = Math.max(
                    intervalSeconds,
                    indicator._retryAfterEpoch - Math.floor(Date.now() / 1000),
                    indicator._networkRetryAfterEpoch - Math.floor(Date.now() / 1000));
                const retryIn = retrySeconds < 120
                    ? `about ${retrySeconds} seconds`
                    : `about ${Math.ceil(retrySeconds / 60)} minutes`;
                let message = `Some GitHub data could not be refreshed — retrying in ${retryIn}; details in logs`;
                if (/rate limit|rate limited|secondary rate/.test(errorText))
                    message = `GitHub rate limit reached — retrying in ${retryIn}; details in logs`;
                else if (/returned 5[0-9]{2}/.test(errorText))
                    message = `GitHub is temporarily unavailable — retrying in ${retryIn}`;
                else if (/network error|resolve|tls|timed out|connection reset|socket/.test(errorText))
                    message = `GitHub is unreachable — retrying in ${retryIn}; details in logs`;
                indicator._setStatusBanner(message, 'error');
            } else if (visibleBaselineNotes.length > 0) {
                indicator._setStatusBanner(`Started tracking ${visibleBaselineNotes.length} new watch(es)`, 'info');
                // auto-hide after 4s like omarchy banner
                indicator._addTransientTimeout(4, () => {
                    if (indicator._statusItem.label.text.startsWith('Started tracking')) {
                        indicator._setStatusBanner(null);
                        indicator._updatePanel();
                    }
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                indicator._setStatusBanner(null);
                indicator._lastFetchedAt = new Date().toISOString();
                indicator._updateRateFooter();
            }
            indicator._updateHero();
            indicator._updatePanel();
        } catch (e) {
            if (indicator._destroyed || indicator._restartPollRequested)
                return;
            if (indicator._stateScope() !== pollScope) {
                indicator._accountRefreshPending = true;
                return;
            }
            logError(e, 'github-notifier poll failed');
            if (e instanceof ApiError && e.status === 401) {
                indicator._setStatusBanner('Invalid token — check Settings', 'error');
            } else if (e instanceof ApiError && (e.status === 403 || e.status === 429)) {
                if (e.message.toLowerCase().includes('rate limited')) {
                    const retryEpoch = Math.max(indicator._rateLimitResetEpoch, indicator._retryAfterEpoch);
                    const waitMin = retryEpoch > Math.floor(Date.now() / 1000)
                        ? Math.ceil((retryEpoch - Date.now() / 1000) / 60)
                        : null;
                    indicator._setStatusBanner(waitMin
                        ? `Rate limited by GitHub — retrying in ~${waitMin} min`
                        : 'Rate limited by GitHub — will retry later', 'error');
                } else {
                    indicator._setStatusBanner('GitHub access denied — check token permissions or organization SSO', 'error');
                }
            } else if (e instanceof ApiError && e.status === 0) {
                indicator._networkFailureCount = Math.min(indicator._networkFailureCount + 1, 5);
                const backoffSeconds = Math.min(900, 60 * (2 ** (indicator._networkFailureCount - 1)));
                indicator._networkRetryAfterEpoch = Math.floor(Date.now() / 1000) + backoffSeconds;
                const retryLabel = backoffSeconds < 60
                    ? `${backoffSeconds} seconds`
                    : `${Math.ceil(backoffSeconds / 60)} minute${backoffSeconds >= 120 ? 's' : ''}`;
                indicator._setStatusBanner(`GitHub is unreachable — retrying in ${retryLabel}`, 'error');
            } else if (e instanceof ApiError && e.status >= 500) {
                const retryEpoch = Math.max(indicator._retryAfterEpoch, indicator._networkRetryAfterEpoch);
                const retrySeconds = Math.max(
                    Math.max(60, indicator._settings.get_int('poll-interval')),
                    retryEpoch - Math.floor(Date.now() / 1000));
                const retryIn = retrySeconds < 120
                    ? `about ${retrySeconds} seconds`
                    : `about ${Math.ceil(retrySeconds / 60)} minutes`;
                indicator._setStatusBanner(`GitHub is temporarily unavailable — retrying in ${retryIn}`, 'error');
            } else {
                indicator._setStatusBanner('Could not refresh GitHub data — see logs for details', 'error');
            }
            indicator._updateHero();
            indicator._updatePanel();
        } finally {
            if (indicator._pollDeadlineId) {
                GLib.source_remove(indicator._pollDeadlineId);
                indicator._pollDeadlineId = null;
            }
            if (indicator._pollCancellable === pollCancellable)
                indicator._pollCancellable = null;
            indicator._polling = false;
            if (!pollSucceeded)
                indicator._idlePollCount = 0;
            indicator._restartTimer();
            indicator._updateHero();
            indicator._stopRefreshSpin();
            if (pollSucceeded && (indicator._pendingReadItems.length > 0 || indicator._pendingMarkAllRead)) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    indicator._retryPendingReadItems();
                    return GLib.SOURCE_REMOVE;
                });
            }
            const restartAfterRefresh = indicator._restartPollRequested && !indicator._destroyed && !indicator._paused;
            indicator._restartPollRequested = false;
            if ((indicator._accountRefreshPending || restartAfterRefresh) && !indicator._destroyed) {
                indicator._accountRefreshPending = false;
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!indicator._destroyed)
                        indicator._poll();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
}


export function restartPollTimer(indicator) {
        if (indicator._timeoutId) {
            GLib.source_remove(indicator._timeoutId);
            indicator._timeoutId = null;
        }
        const configuredInterval = Math.max(60, indicator._settings.get_int('poll-interval'));
        const nowEpoch = Math.floor(Date.now() / 1000);
        const backoffSeconds = Math.max(0, indicator._networkRetryAfterEpoch - nowEpoch);
        const retryAfterSeconds = Math.max(0, indicator._retryAfterEpoch - nowEpoch);
        const tokenRetrySeconds = Math.max(0, (indicator._tokenRetryAfterEpoch ?? 0) - nowEpoch);
        const idleInterval = getIdlePollInterval(configuredInterval, indicator._idlePollCount);
        const interval = Math.max(idleInterval, indicator._serverPollIntervalSeconds, backoffSeconds, retryAfterSeconds, tokenRetrySeconds);
        indicator._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            indicator._poll();
            return GLib.SOURCE_CONTINUE;
        });
}

export function refreshPollNow(indicator) {
        if (indicator._destroyed)
            return;
        if (indicator._paused) {
            indicator._setStatusBanner('Polling is paused — resume polling to refresh GitHub', 'info');
            indicator._updateHero();
            indicator._updatePanel();
            return;
        }
        // An explicit user request may bypass automatic backoff and metered-network pausing.
        indicator._manualRefreshPending = true;
        indicator._idlePollCount = 0;
        indicator._networkFailureCount = 0;
        indicator._networkRetryAfterEpoch = 0;
        // An explicit refresh may bypass the Secret Service retry cooldown.
        indicator._tokenRetryAfterEpoch = 0;
        if (indicator._polling) {
            // A manual refresh should not be ignored behind a stalled request.
            // Cancel the active cycle and queue exactly one fresh cycle in finally.
            indicator._restartPollRequested = true;
            indicator._pollCancellable?.cancel();
            return;
        }
        indicator._poll();
}


export function afterPoll(indicator, notificationItems, newActivityItems, {updateFetchedAt = true} = {}, maxRecent) {
        indicator._notificationItems = notificationItems.map(({isNewToast, ...rest}) => rest);
        const newNotificationCount = notificationItems.filter(item => item.isNewToast).length;
        const toToast = notificationItems.filter(n => n.isNewToast &&
            indicator._isNotificationTypeEnabled(n) && !indicator._isItemMuted(n));
        // A repository can be muted while its request is in flight. Never
        // cache/toast that activity after the preference has changed.
        const currentWatchedRepositories = new Set(
            deduplicateRepositoryEntries(indicator._settings.get_string('watched-repos'))
                .map(repository => repository.toLowerCase())
        );
        const visibleNewActivityItems = filterVisibleActivityItems(newActivityItems, indicator._mutedRepositories())
            .filter(item => !isValidRepository(item.subtitle) ||
                currentWatchedRepositories.has(item.subtitle.trim().toLowerCase()));
        // A failed state write or a replayed API response can surface the same
        // star/issue id again. Only genuinely new records may enter the list,
        // the daily counters, or desktop notifications.
        const knownActivityIds = new Set(indicator._activityItems.map(item => item.id));
        const freshActivityItems = deduplicateActivityItems(visibleNewActivityItems)
            .filter(item => !knownActivityIds.has(item.id));
        if (indicator._settings.get_boolean('show-daily-stats'))
            indicator._dailyStats = updateDailyStats(indicator._dailyStats, indicator._localDateKey(), newNotificationCount, freshActivityItems.length);

        if (freshActivityItems.length > 0)
            indicator._activityItems = freshActivityItems.concat(indicator._activityItems).slice(0, maxRecent);

        if (updateFetchedAt)
            indicator._lastFetchedAt = new Date().toISOString();
        indicator._renderList();
        indicator._updatePanel();
        indicator._updateHero();
        indicator._updateRateFooter();

        const toNotify = toToast.concat(freshActivityItems.filter(item => !indicator._isItemMuted(item)));
        if (toNotify.length > 0)
            indicator._notify(toNotify);
}


/** Promise-based cancellable sleep used between transient API retries. */
export function sleepIndicator(indicator, ms) {
    return new Promise(resolve => {
        let sourceId = 0;
        const finish = () => {
            if (sourceId) {
                GLib.source_remove(sourceId);
                indicator._sleepTimerIds.delete(sourceId);
                sourceId = 0;
            }
            indicator._pendingSleepResolvers.delete(finish);
            resolve();
        };
        sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            indicator._sleepTimerIds.delete(sourceId);
            sourceId = 0;
            indicator._pendingSleepResolvers.delete(finish);
            resolve();
            return GLib.SOURCE_REMOVE;
        });
        indicator._sleepTimerIds.add(sourceId);
        indicator._pendingSleepResolvers.add(finish);
    });
}

/** Track short-lived UI timers so destroy() can cancel them safely. */
export function addTransientTimeout(indicator, seconds, callback) {
    let sourceId = 0;
    sourceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
        indicator._transientTimeouts.delete(sourceId);
        if (indicator._destroyed)
            return GLib.SOURCE_REMOVE;
        return callback();
    });
    indicator._transientTimeouts.add(sourceId);
    return sourceId;
}

/** Toggle automatic polling and refresh the menu; resuming triggers a fresh poll. */
export function togglePollingPause(indicator) {
    indicator._paused = !indicator._paused;
    indicator._renderList();
    if (!indicator._paused) {
        indicator._idlePollCount = 0;
        indicator._poll();
    }
}
