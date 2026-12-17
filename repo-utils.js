// Shared repository-name validation for preferences and runtime code.
const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;

// Panel positions accepted by Main.panel.addToStatusArea()'s box argument.
// Unknown values (e.g. a hand-edited dconf value) fall back to 'right', which
// was the only position before this setting existed.
export const PANEL_POSITIONS = Object.freeze(['left', 'center', 'right']);

export function normalizePanelPosition(value) {
    return PANEL_POSITIONS.includes(value) ? value : 'right';
}

// Top Bar Organizer (top-bar-organizer@julian.gse.jsts.xyz) keeps its own
// left/center/right box-order lists and re-applies them after every panel
// addition. These helpers keep a role's entry in those lists in sync with
// our panel-position setting so the two extensions do not fight over the
// indicator's box.
export function getBoxOrderPositionForRole(boxOrders, role) {
    if (!boxOrders || typeof role !== 'string' || !role)
        return null;
    for (const box of PANEL_POSITIONS) {
        const order = boxOrders[box];
        if (Array.isArray(order) && order.includes(role))
            return box;
    }
    return null;
}

export function moveRoleInBoxOrders(boxOrders, role, targetPosition) {
    const target = normalizePanelPosition(targetPosition);
    const orders = {};
    let changed = false;
    for (const box of PANEL_POSITIONS) {
        const current = Array.isArray(boxOrders?.[box]) ? boxOrders[box] : [];
        let next;
        if (box === target && current.includes(role)) {
            // Already in the target box: keep the existing position within
            // the box (the user may have arranged it there in Top Bar
            // Organizer) and only drop later duplicates. Moving it to the
            // front on every startup would reset the intra-box order.
            const firstIndex = current.indexOf(role);
            next = current.filter((id, index) => id !== role || index === firstIndex);
        } else {
            const filtered = current.filter(id => id !== role);
            next = box === target ? [role, ...filtered] : filtered;
        }
        orders[box] = next;
        if (JSON.stringify(next) !== JSON.stringify(current))
            changed = true;
    }
    return {orders, changed};
}

export function getPanelBoxForPosition(panel, position) {
    if (!panel)
        return null;
    const boxes = {
        left: panel._leftBox,
        center: panel._centerBox,
        right: panel._rightBox,
    };
    return boxes[normalizePanelPosition(position)] ?? null;
}

// Move a PanelMenu.Button between panel boxes without destroying it, so the
// position can change live. addToStatusArea() cannot be called again for the
// same role, and the panel box holds the button's container actor.
export function moveIndicatorToPanelPosition(indicator, position, panel, index = 0) {
    if (!indicator || !panel)
        return false;
    const container = indicator.container ?? indicator;
    const box = getPanelBoxForPosition(panel, position);
    if (!box || typeof container.get_parent !== 'function' ||
        typeof box.insert_child_at_index !== 'function')
        return false;
    if (container.get_parent() === box)
        return false;
    try {
        indicator.menu?.close();
    } catch (_error) {
        // A menu that fails to close should not block repositioning.
    }
    const parent = container.get_parent();
    if (parent)
        parent.remove_child(container);
    const targetIndex = Number.isSafeInteger(index) && index > 0 ? index : 0;
    box.insert_child_at_index(container, targetIndex);
    return true;
}


/**
 * Build a safe HTTPS API base from the user-configured host.
 * Accept a bare hostname (GitHub.com or Enterprise) and optional deployment
 * path, but never credentials, a scheme, query, or fragment.
 */
/** Parse GitHub's Unix-epoch rate-limit reset header without accepting partial numbers. */
export function parseRateLimitResetEpoch(value) {
    if (typeof value !== 'string')
        return null;
    const normalized = value.trim();
    if (!/^\d+$/.test(normalized))
        return null;
    const epoch = Number(normalized);
    return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}

/** Parse Retry-After delta-seconds or an HTTP date into a Unix epoch. */
export function parseRetryAfterEpoch(value, nowMs = Date.now()) {
    if (typeof value !== 'string')
        return null;
    const normalized = value.trim();
    if (!normalized)
        return null;
    if (/^\d+$/.test(normalized)) {
        const seconds = Number(normalized);
        const epoch = Math.ceil(nowMs / 1000) + seconds;
        return Number.isSafeInteger(seconds) && Number.isSafeInteger(epoch) ? epoch : null;
    }
    const timestamp = Date.parse(normalized);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toUTCString() !== normalized)
        return null;
    const epoch = Math.ceil(timestamp / 1000);
    return Number.isSafeInteger(epoch) ? epoch : null;
}

/** Accept only complete integer X-Poll-Interval values at GitHub's 60-second minimum. */
export function parseGitHubPollInterval(value) {
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim()))
        return null;
    const seconds = Number(value.trim());
    return Number.isSafeInteger(seconds) && seconds >= 60 ? seconds : null;
}

export function getApiBase(host) {
    if (typeof host !== 'string')
        throw new TypeError('API host must be a hostname, optionally followed by an Enterprise API path');
    let value = host.trim();
    while (value.endsWith('/'))
        value = value.slice(0, -1);
    if (!value || value.includes('://') ||
        /[\s?#\\]/.test(value))
        throw new TypeError('Enter a hostname such as api.github.com or git.example.com/enterprise/api/v3');

    const slash = value.indexOf('/');
    const authority = slash < 0 ? value : value.slice(0, slash);
    let path = slash < 0 ? '' : value.slice(slash);
    const authorityMatch = authority.match(/^([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([0-9]{1,5}))?$/i);
    if (!authorityMatch)
        throw new TypeError('Invalid API host; use a hostname with an optional Enterprise API path');

    const hostname = authorityMatch[1].toLowerCase();
    const port = authorityMatch[2] || '';
    const labels = hostname.split('.');
    if (labels.some(label => !label || label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) ||
        (port && (Number(port) < 1 || Number(port) > 65535)))
        throw new TypeError('Invalid API host; use a hostname with an optional Enterprise API path');

    if (path.split('/').some(part => {
        if (/%(?:2f|5c)/i.test(part))
            return true;
        try {
            let decoded = part;
            for (let i = 0; i < 4; i++) {
                const next = decodeURIComponent(decoded);
                    if (next === '.' || next === '..' || next.includes('/') || next.includes(String.fromCharCode(92)))
                    return true;
                if (next === decoded)
                    return false;
                decoded = next;
            }
            return /%[0-9a-f]{2}/i.test(decoded);
        } catch (_error) {
            return true;
        }
    }))
        throw new TypeError('Invalid API host path; use a normal Enterprise API path');

    if (hostname === 'api.github.com' || hostname === 'github.com')
        return 'https://api.github.com';
    if (!path)
        path = '/api/v3';
    return 'https://' + authority + path;
}

// GJS does not provide the global `URL` constructor that Node does, so link
// validation uses a self-contained parser that behaves identically in both.
// It accepts only absolute http(s) URLs and rejects embedded credentials.
function parseWebUrl(value) {
    if (typeof value !== 'string')
        return null;
    const match = value.match(/^(https?):\/\/([^/?#]*)([^?#]*)(?:[?#].*)?$/i);
    if (!match)
        return null;
    const scheme = match[1].toLowerCase();
    const authority = match[2];
    // JSON-stringified or whitespace-wrapped values must not be parsed.
    if (authority !== authority.trim() || !authority || authority.includes('@') || authority.includes('['))
        return null;
    let hostname = authority;
    let port = '';
    const colon = authority.lastIndexOf(':');
    if (colon !== -1) {
        hostname = authority.slice(0, colon);
        port = authority.slice(colon + 1);
        if (!/^\d{1,5}$/.test(port) || !hostname)
            return null;
    }
    if (!hostname)
        return null;
    let pathname = match[3] || '';
    if (!pathname.startsWith('/'))
        pathname = `/${pathname}`;
    const origin = `${scheme}://${hostname.toLowerCase()}${port ? `:${port}` : ''}`;
    const search = value.includes('?') ? value.slice(value.indexOf('?')) : '';
    const host = `${hostname.toLowerCase()}${port ? `:${port}` : ''}`;
    return {protocol: `${scheme}:`, hostname: hostname.toLowerCase(), host, port, pathname, origin, search};
}

/** Accept only absolute HTTPS links without embedded credentials. */
export function isSafeHttpsUrl(value) {
    const url = parseWebUrl(value);
    return Boolean(url && url.protocol === 'https:' && url.hostname);
}

/** Accept browser links only from the configured GitHub/GHES web base. */
export function isSafeWebUrl(value, configuredWebBase) {
    const url = parseWebUrl(value);
    const base = parseWebUrl(configuredWebBase);
    if (!url || !base || url.protocol !== 'https:' || base.protocol !== 'https:')
        return false;
    if (url.origin !== base.origin)
        return false;
    let basePath = base.pathname;
    while (basePath.endsWith('/'))
        basePath = basePath.slice(0, -1);
    return !basePath || basePath === '/' || url.pathname === basePath ||
        url.pathname.startsWith(basePath + '/');
}

export function isValidRepository(value) {
    return typeof value === 'string' && REPO_RE.test(value);
}

export function getNotificationCategory(item) {
    const reason = String(item?.notificationReason || item?.reasonLabel || '')
        .trim().toLowerCase().replaceAll(' ', '_');
    if (reason === 'mention' || reason === 'team_mention')
        return 'mentions';
    if (['review_requested', 'requested_reviewer', 'approval_requested', 'review_request_removed'].includes(reason))
        return 'reviews';
    if (reason === 'assign' || reason === 'assigned')
        return 'assignments';
    if (reason === 'ci_activity' || ['CheckSuite', 'WorkflowRun'].includes(item?.subjectType))
        return 'checks';
    if (['author', 'comment', 'manual', 'state_change', 'subscribed', 'new_comment',
        'update_on_your_thread', 'state_changed', 'activity'].includes(reason))
        return 'conversation';
    return 'other';
}

/**
 * Map a notification to the menu section it belongs to. Display-only: filtering
 * and muting still use getNotificationCategory() and the filter keys.
 */
export function getNotificationSection(item) {
    const category = getNotificationCategory(item);
    if (category === 'conversation')
        return 'conversation';
    if (category === 'reviews' || category === 'assignments')
        return 'action';
    if (category === 'checks')
        return 'checks';
    const label = String(item?.reasonLabel || '').trim().toLowerCase().replaceAll(' ', '_');
    if (item?.subjectType === 'Release' || label === 'new_release')
        return 'releases';
    return 'inbox';
}

export function parseRepositoryList(value) {
    if (typeof value !== 'string')
        return [];
    return Array.from(new Set(
        value.split(',').map(repository => repository.trim())
            .filter(repository => isValidRepository(repository))
            .map(repository => repository.toLowerCase())
    ));
}

/**
 * Deduplicate watched entries case-insensitively while preserving invalid values
 * so the poller can report them to the user instead of silently dropping them.
 */
export function deduplicateRepositoryEntries(value) {
    if (typeof value !== 'string')
        return [];
    const seen = new Set();
    const repositories = [];
    for (const entry of value.split(',')) {
        const repository = entry.trim();
        if (!repository)
            continue;
        const key = repository.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        repositories.push(repository);
    }
    return repositories;
}

export function isRepositoryMuted(repository, mutedRepositories) {
    return typeof repository === 'string' &&
        mutedRepositories.has(repository.trim().toLowerCase());
}

export function getGitHubCliArguments(item, configuredWebBase = null) {
    if (!item || typeof item.url !== 'string' || typeof item.subtitle !== 'string')
        return null;

    const repository = item.subtitle.trim();
    if (!isValidRepository(repository))
        return null;

    const url = parseWebUrl(item.url);
    if (!url || url.protocol !== 'https:' || !url.hostname)
        return null;

    const [owner, name] = repository.split('/');
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length < 4)
        return null;
    const number = segments[segments.length - 1];
    const resource = segments[segments.length - 2];
    const urlName = segments[segments.length - 3];
    const urlOwner = segments[segments.length - 4];
    if (!/^\d+$/.test(number) || urlOwner.toLowerCase() !== owner.toLowerCase() || urlName.toLowerCase() !== name.toLowerCase() ||
        !['issues', 'pull'].includes(resource.toLowerCase()))
        return null;

    if (configuredWebBase) {
        const base = parseWebUrl(configuredWebBase);
        if (!base || base.protocol !== 'https:' || url.origin !== base.origin)
            return null;
        let basePath = base.pathname;
        while (basePath.endsWith('/'))
            basePath = basePath.slice(0, -1);
        if (basePath && basePath !== '/' && url.pathname !== basePath &&
            !url.pathname.startsWith(basePath + '/'))
            return null;
    }

    const command = resource.toLowerCase() === 'pull' || item.kind === 'pr'
        ? 'pr'
        : 'issue';
    // GitHub CLI accepts [HOST/]OWNER/REPO for Enterprise instances.
    const repoTarget = url.hostname.toLowerCase() === 'github.com'
        ? repository
        : url.host + '/' + repository;
    return [command, 'view', number, '--repo', repoTarget];
}


function clockTimeToMinutes(value) {
    if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))

        return null;
    const parts = value.split(':').map(Number);
    return parts[0] * 60 + parts[1];
}


function isValidDateKey(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
        return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Track only local, daily event counts; retain the current day and previous six days. */
export function updateDailyStats(stats, dateKey, notifications = 0, activity = 0) {
    if (!isValidDateKey(dateKey))
        throw new TypeError('dateKey must be a valid YYYY-MM-DD date');
    const validCount = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const cutoffDate = new Date(`${dateKey}T00:00:00Z`);
    cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 6);
    const cutoff = cutoffDate.toISOString().slice(0, 10);
    const result = {};
    if (stats && typeof stats === 'object' && !Array.isArray(stats)) {
        for (const [key, value] of Object.entries(stats)) {
            if (!isValidDateKey(key) || key < cutoff || key > dateKey ||
                !value || typeof value !== 'object' || Array.isArray(value))
                continue;
            result[key] = {
                notifications: validCount(value.notifications),
                activity: validCount(value.activity),
            };
        }
    }
    const today = result[dateKey] || {notifications: 0, activity: 0};
    today.notifications += validCount(notifications);
    today.activity += validCount(activity);
    result[dateKey] = today;
    return result;
}

export function getDailyStatsTotals(stats, dateKey) {
    if (!isValidDateKey(dateKey))
        return {todayNotifications: 0, todayActivity: 0, weekNotifications: 0, weekActivity: 0};
    const normalized = updateDailyStats(stats, dateKey);
    let weekNotifications = 0;
    let weekActivity = 0;
    for (const value of Object.values(normalized)) {
        weekNotifications += value.notifications;
        weekActivity += value.activity;
    }
    const today = normalized[dateKey] || {notifications: 0, activity: 0};
    return {todayNotifications: today.notifications, todayActivity: today.activity,
        weekNotifications, weekActivity};
}

export function createNotificationSummary(unreadNotifications, activityItems, enabled = true, updatedAt = new Date().toISOString()) {
    const unread = Number.isSafeInteger(unreadNotifications) && unreadNotifications >= 0 ? unreadNotifications : 0;
    const activity = Number.isSafeInteger(activityItems) && activityItems >= 0 ? activityItems : 0;
    return {
        version: 1,
        enabled: enabled === true,
        unreadNotifications: unread,
        activityItems: activity,
        totalCount: unread + activity,
        updatedAt: typeof updatedAt === 'string' ? updatedAt : new Date().toISOString(),
    };
}

/** Calculate the idle polling interval without shortening the configured cadence. */
export function getIdlePollInterval(configuredInterval, idlePollCount) {
    const baseInterval = Math.max(60, Number.isFinite(configuredInterval) ? configuredInterval : 60);
    const count = Number.isInteger(idlePollCount) ? Math.max(0, idlePollCount) : 0;
    const multiplier = count < 3 ? 1 : Math.min(8, 2 ** (count - 2));
    return Math.max(baseInterval, Math.min(1800, baseInterval * multiplier));
}

export function isValidClockTime(value) {
    return clockTimeToMinutes(value) !== null;
}

/** Start is inclusive and end is exclusive. Equal endpoints disable the interval. */
export function shouldSuppressDesktopNotifications(quietHoursActive, showBanners) {
    return quietHoursActive === true || showBanners === false;
}

export function isWithinQuietHours(now, start, end) {
    const startMinutes = clockTimeToMinutes(start);
    const endMinutes = clockTimeToMinutes(end);
    if (startMinutes === null || endMinutes === null || startMinutes === endMinutes ||
        !(now instanceof Date) || Number.isNaN(now.getTime()))
        return false;
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    if (startMinutes < endMinutes)
        return currentMinutes >= startMinutes && currentMinutes < endMinutes;
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

/**
 * Convert an absolute pagination URL into a path relative to the configured
 * API base. Enterprise Link headers include the deployment prefix (for
 * example /api/v3), which must not be appended twice by _apiRequest().
 * Reject links outside the configured HTTPS origin/base path.
 */
export function getApiPathFromAbsoluteUrl(apiBase, absoluteUrl) {
    if (typeof apiBase !== 'string' || typeof absoluteUrl !== 'string')
        return null;

    {
        const base = parseWebUrl(apiBase);
        const link = parseWebUrl(absoluteUrl);
        if (!base || !link || base.protocol !== 'https:' || link.protocol !== base.protocol ||
            link.origin !== base.origin)
            return null;

        const basePath = base.pathname.replace(/\/+$/, '');
        const linkPath = link.pathname;
        let path;
        if (!basePath || basePath === '/') {
            path = linkPath;
        } else if (linkPath === basePath) {
            path = '/';
        } else if (linkPath.startsWith(basePath + '/')) {
            path = linkPath.slice(basePath.length);
        } else {
            return null;
        }

        return (path || '/') + link.search;
    }
}


/** Return a GNOME/Adwaita symbolic icon for a notification or activity item. */
export function getNotificationIconName(item) {
    if (item?.kind === 'notification') {
        const type = item.subjectType || '';
        if (type === 'PullRequest') return 'insert-link-symbolic';
        if (type === 'Issue') return 'chat-message-new-symbolic';
        if (type === 'Commit') return 'document-edit-symbolic';
        if (type === 'Release') return 'package-x-generic-symbolic';
        if (type === 'CheckSuite') return 'object-select-symbolic';
        if (type === 'WorkflowRun') return 'media-playback-start-symbolic';
        if (type === 'Discussion') return 'chat-message-new-symbolic';
        return 'mail-unread-symbolic';
    }
    if (item?.kind === 'pr') return 'insert-link-symbolic';
    if (item?.kind === 'issue') return 'chat-message-new-symbolic';
    if (item?.kind === 'star') return 'starred-symbolic';
    return 'mail-unread-symbolic';
}


/** Format a timestamp as a compact relative age, using an injectable clock for tests. */
export function formatRelativeTime(value, now = Date.now()) {
    const then = new Date(String(value || '')).getTime();
    if (!Number.isFinite(then)) return '';
    const seconds = Math.max(0, Math.floor((now - then) / 1000));
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    if (seconds < 2592000) return `${Math.floor(seconds / 86400)}d ago`;
    if (seconds >= 31536000) return `${Math.floor(seconds / 31536000)}y ago`;
    return `${Math.floor(seconds / 2592000)}mo ago`;
}


/** Compose the secondary text shown under a notification/activity title. */
export function getItemDetail(item, relativeTime = '') {
    const repository = typeof item?.subtitle === 'string' ? item.subtitle.trim() : '';
    const time = typeof relativeTime === 'string' ? relativeTime.trim() : '';
    const parts = [];
    if (repository)
        parts.push(repository);
    if (item?.kind === 'notification')
        parts.push(item.reasonLabel || getNotificationReasonLabel(item.notificationReason, item.subjectType));
    else if (item?.kind === 'pr')
        parts.push('PR');
    else if (item?.kind === 'issue')
        parts.push('issue');
    else if (item?.kind === 'star')
        parts.push('star');
    if (time)
        parts.push(time);
    return parts.join(' · ');
}


/**
 * Extract an issue/PR number from a GitHub notification subject API URL.
 * Numbers are only reported when they come from an actual API-provided URL;
 * notification text is never parsed or guessed.
 */
export function notificationSubjectNumber(subjectUrl) {
    if (typeof subjectUrl !== 'string')
        return null;
    const match = subjectUrl.match(/\/repos\/[^/]+\/[^/]+\/(?:issues|pulls)\/(\d{1,10})(?:\?|$)/);
    return match ? Number(match[1]) : null;
}


/**
 * Build opt-in expanded details from fields GitHub already returned in the
 * payload that produced the row. This makes no network request and never
 * infers metadata from notification text. Returns {fields, unavailable} where
 * fields are {label, value} pairs and unavailable names fields the source API
 * does not provide, so the UI can say so instead of guessing.
 */
export function buildItemDetails(item) {
    if (!item || typeof item !== 'object')
        return {fields: [], unavailable: []};
    const fields = [];
    const unavailable = [];
    const add = (label, value) => {
        if (typeof value === 'string' && value.trim())
            fields.push({label, value: value.trim()});
    };

    if (typeof item.subtitle === 'string' && isValidRepository(item.subtitle.trim()))
        add('Repository', item.subtitle.trim());
    if (Number.isSafeInteger(item.detailNumber) && item.detailNumber > 0)
        add('Number', `#${item.detailNumber}`);
    if (typeof item.detailSubjectType === 'string' && item.detailSubjectType.trim())
        add('Type', item.detailSubjectType.trim());
    add('Author', item.detailAuthor);
    add('State', item.detailState);
    if (Array.isArray(item.detailLabels) && item.detailLabels.length) {
        const labels = item.detailLabels.filter(v => typeof v === 'string' && v.trim());
        if (labels.length)
            add('Labels', labels.join(', '));
    }
    if (typeof item.detailDescription === 'string' && item.detailDescription.trim())
        add('About', item.detailDescription);

    // The notifications API does not include issue/PR author, state or labels.
    // Say so explicitly rather than leaving users to assume they are empty.
    // Star events have no such fields, so do not report them as missing there.
    if (item.kind === 'notification' || item.kind === 'issue' || item.kind === 'pr') {
        if (!item.detailAuthor)
            unavailable.push('author');
        if (!item.detailState)
            unavailable.push('state');
        if (!Array.isArray(item.detailLabels) || item.detailLabels.length === 0)
            unavailable.push('labels');
    }

    return {fields, unavailable};
}


/** Map GitHub notification reasons and subject types to concise display labels. */
export function getNotificationReasonLabel(reason, subjectType) {
    const typeLabels = {
        Release: 'New release',
        Commit: 'New commit',
        CheckSuite: 'CI run',
        WorkflowRun: 'CI run',
    };
    if (typeLabels[subjectType])
        return typeLabels[subjectType];

    const labels = {
        mention: 'Mention',
        review_requested: 'Review requested',
        assign: 'Assigned',
        author: 'Update on your thread',
        comment: 'New comment',
        state_change: 'State changed',
        subscribed: 'Activity',
        team_mention: 'Team mention',
    };
    return labels[reason] || 'Notification';
}


/** Format a Date as a local-calendar YYYY-MM-DD key (not a UTC date). */
export function formatLocalDateKey(date = new Date()) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}


/** Update a comma-separated repository setting without duplicates or invalid names. */
export function setRepositoryMembership(settings, settingKey, repository, shouldContain) {
    if (!isValidRepository(repository))
        return false;

    const normalized = repository.trim().toLowerCase();
    const next = [];
    const seen = new Set();
    // Preserve malformed entries so polling can report them; changing one valid
    // repository's membership must not silently erase unrelated user input.
    for (const entry of String(settings.get_string(settingKey) || '').split(',')) {
        const value = entry.trim();
        if (!value)
            continue;
        const key = value.toLowerCase();
        if (key === normalized) {
            if (shouldContain && !seen.has(normalized)) {
                next.push(normalized);
                seen.add(normalized);
            }
            continue;
        }
        if (seen.has(key))
            continue;
        seen.add(key);
        next.push(isValidRepository(value) ? key : value);
    }
    if (shouldContain && !seen.has(normalized))
        next.push(normalized);
    const serialized = next.join(', ');
    if (settings.get_string(settingKey) !== serialized && !settings.set_string(settingKey, serialized))
        return false;
    return true;
}


/** Resolve a GitHub Enterprise API host to its browser-facing base URL. */
export function getWebBase(configuredHost = '') {
    let webHost = String(configuredHost || '').trim() || 'api.github.com';
    webHost = webHost.replace(/\/+$/, '');
    if (webHost.toLowerCase() === 'api.github.com')
        return 'https://github.com';
    if (webHost.toLowerCase().endsWith('/api/v3'))
        webHost = webHost.slice(0, -'/api/v3'.length);
    return `https://${webHost}`;
}

/** Convert API subject URLs into browser URLs for GitHub.com and GHES deployments. */
export function getSubjectHtmlUrl(subject, repoFullName, apiBase, webBase) {
    const repoUrl = `${webBase}/${repoFullName}`;
    if (!subject?.url || !isSafeHttpsUrl(apiBase) || !isSafeHttpsUrl(webBase))
        return repoUrl;

    {
        const source = parseWebUrl(subject.url);
        const api = parseWebUrl(apiBase);
        const web = parseWebUrl(webBase);
        if (!source || !api || !web || source.protocol !== 'https:' ||
            source.origin !== api.origin || web.protocol !== 'https:')
            return repoUrl;

        let apiPath = api.pathname;
        while (apiPath.endsWith('/'))
            apiPath = apiPath.slice(0, -1);
        const apiReposPrefix = `${apiPath}/repos/`;
        if (!source.pathname.startsWith(apiReposPrefix))
            return repoUrl;

        const resourcePath = source.pathname.slice(apiReposPrefix.length);
        const [urlOwner, urlRepository] = resourcePath.split('/');
        const [expectedOwner, expectedRepository] = repoFullName.split('/');
        if (!urlOwner || !urlRepository ||
            urlOwner.toLowerCase() !== expectedOwner?.toLowerCase() ||
            urlRepository.toLowerCase() !== expectedRepository?.toLowerCase())
            return repoUrl;
        let webPath = web.pathname;
        while (webPath.endsWith('/'))
            webPath = webPath.slice(0, -1);
        let browserPath = `${webPath}/${resourcePath}`;
        switch (subject.type) {
            case 'Issue':
            case 'Discussion':
                break;
            case 'PullRequest':
                browserPath = browserPath.replace('/pulls/', '/pull/');
                break;
            case 'Commit':
                browserPath = browserPath.replace('/commits/', '/commit/');
                break;
            case 'Release':
                browserPath = `${webPath}/${repoFullName}/releases`;
                break;
            case 'CheckSuite':
            case 'WorkflowRun':
                browserPath = `${webPath}/${repoFullName}/actions`;
                break;
            default:
                return repoUrl;
        }
        return `${web.origin}${browserPath}`;
    }
}


/** Map actionable status messages to one primary follow-up action. */
export function getStatusAction(message) {
    const text = typeof message === 'string' ? message : '';
    if (/add a github token|token unavailable|invalid token|check settings|check token permissions|secret service/i.test(text))
        return 'settings';
    if (/quiet hours|metered connection/i.test(text))
        return 'refresh';
    return null;
}


/** Filter cached notifications by enabled categories and muted repository names. */
export function filterVisibleNotificationItems(items, enabledCategories, mutedRepositories) {
    if (!Array.isArray(items))
        return [];
    const enabled = enabledCategories instanceof Set
        ? enabledCategories
        : new Set(Array.isArray(enabledCategories) ? enabledCategories : []);
    return items.filter(item => item && enabled.has(getNotificationCategory(item)) &&
        !isRepositoryMuted(item.subtitle, mutedRepositories));
}

/** Filter cached inbox notifications by title, repository, reason, or detail text. */
export function filterNotificationsByQuery(items, query) {
    if (!Array.isArray(items))
        return [];
    const normalizedQuery = typeof query === 'string' ? query.trim().toLocaleLowerCase() : '';
    if (!normalizedQuery)
        return items.filter(Boolean);
    return items.filter(item => {
        if (!item || typeof item !== 'object')
            return false;
        const searchableText = [
            item.title, item.subtitle, item.reasonLabel,
            item.notificationReason, item.subjectType, item.detail,
        ].filter(value => typeof value === 'string').join(' ').toLocaleLowerCase();
        return searchableText.includes(normalizedQuery);
    });
}

/** Filter cached activity rows using the same repository mute policy as notifications. */
export function filterVisibleActivityItems(items, mutedRepositories) {
    if (!Array.isArray(items))
        return [];
    return items.filter(item => item && !isRepositoryMuted(item.subtitle, mutedRepositories));
}

/**
 * Drop replayed issue/PR/star records by id, keeping the first (newest)
 * occurrence. Polls can observe the same Star event again when a baseline
 * could not be persisted, which must not duplicate menu rows or notifications.
 */
export function deduplicateActivityItems(items) {
    if (!Array.isArray(items))
        return [];
    const seen = new Set();
    return items.filter(item => {
        if (!item || typeof item.id !== 'string' || seen.has(item.id))
            return false;
        seen.add(item.id);
        return true;
    });
}

/** Encode owner/repository segments without encoding their separator. */
export function encodeRepositoryPath(repository) {
    const [owner, name] = String(repository || '').split('/');
    return encodeURIComponent(owner || '') + '/' + encodeURIComponent(name || '');
}

/** Truncate by Unicode code point rather than UTF-16 code unit. */
export function truncateText(text, maxLength) {
    if (!text)
        return text;
    const characters = Array.from(String(text));
    if (characters.length <= maxLength)
        return text;
    return characters.slice(0, Math.max(0, maxLength - 1)).join('') + '…';
}


/** Describe an empty inbox without confusing initial loading, missing credentials, and a caught-up account. */
export function getNotificationEmptyState({
    watchEnabled = true,
    tokenLoading = false,
    hasToken = true,
    tokenWarning = '',
    statusIsError = false,
    hasFetched = false,
    hasCachedNotifications = false,
} = {}) {
    if (!watchEnabled)
        return 'Inbox monitoring is disabled.';
    if (tokenLoading)
        return 'Checking GitHub…';
    if (!hasToken)
        return tokenWarning
            ? 'GitHub token unavailable — check Settings.'
            : 'Add a GitHub token in Settings to start.';
    if (statusIsError)
        return hasCachedNotifications
            ? 'Could not refresh notifications. See the message above for details.'
            : 'No notifications loaded. See the message above for details.';
    if (hasCachedNotifications)
        return 'No notifications match your filters or muted repositories.';
    if (!hasFetched)
        return 'Checking GitHub for notifications…';
    return "You're all caught up.";
}

/** Extract GitHub's next-page URL from a Link response header. */
export function getNextPageUrl(linkHeader) {
    if (typeof linkHeader !== 'string' || !linkHeader)
        return null;
    for (const part of linkHeader.split(',')) {
        const match = part.match(/<([^>]+)>;\s*rel="next"/);
        if (match)
            return match[1];
    }
    return null;
}
