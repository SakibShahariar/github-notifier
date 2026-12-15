import {notificationSubjectNumber} from './repo-utils.js';

function isValidEtag(value) {
    return typeof value === 'string' &&
        value.length <= 512 &&
        /^(?:W\/)?"[^"\u0000-\u001f\u007f]*"$/.test(value);
}

function isValidLastModified(value) {
    return typeof value === 'string' &&
        Number.isFinite(Date.parse(value)) &&
        new Date(value).toUTCString() === value;
}

// Fetch the GitHub inbox while keeping pagination, cache metadata, and toast baselines together.
export async function pollNotifications(indicator, state, maxPages = 3) {
    const isInitialBaseline = state.notificationBaselineEstablished !== true;
    const previousToastedIds = Array.isArray(state.toastedNotificationIds)
        ? state.toastedNotificationIds.slice(-500)
        : [];
    const toasted = new Set(previousToastedIds.map(String).filter(id => /^\d{1,20}$/.test(id)));
    const items = [];

    let path = '/notifications?per_page=50&participating=false';
    let pagesFetched = 0;
    const conditionalLastModified = state.notificationsLastModified;
    const conditionalEtag = state.notificationsEtag;
    const hasValidLastModified = isValidLastModified(conditionalLastModified);
    const hasValidEtag = isValidEtag(conditionalEtag);
    if (conditionalLastModified && !hasValidLastModified)
        state.notificationsLastModified = null;
    if (conditionalEtag && !hasValidEtag)
        state.notificationsEtag = null;

    while (path && pagesFetched < maxPages) {
        const headers = {};
        if (pagesFetched === 0) {
            if (hasValidLastModified)
                headers['If-Modified-Since'] = conditionalLastModified;
            if (hasValidEtag)
                headers['If-None-Match'] = conditionalEtag;
        }
        const response = await indicator._apiRequest('GET', path, {headers});
        if (pagesFetched === 0 && response.notModified) {
            // A 304 cannot repair a missing/corrupt toast baseline by itself.
            // Rebuild it from the cached inbox when possible; otherwise drop the
            // conditional validator so the next poll can establish a full baseline.
            if (isValidEtag(response.etag))
                state.notificationsEtag = response.etag;
            for (const item of indicator._notificationItems) {
                const cachedId = String(item?.rawId ?? '');
                if (/^\d{1,20}$/.test(cachedId))
                    toasted.add(cachedId);
            }
            state.toastedNotificationIds = Array.from(toasted).slice(-500);
            if (indicator._notificationItems.length > 0) {
                state.notificationBaselineEstablished = true;
            } else {
                // No cached inbox in memory to fall back on. A 304 here does
                // not prove the inbox is empty: the in-memory cache can have
                // been discarded while no credential was available (the
                // persisted state's scope fingerprint cannot match without a
                // token), even though the saved validators survived. Keeping
                // the validators would cement that empty inbox, since every
                // later poll would revalidate to another 304. Drop both
                // validators so the next poll fetches the full inbox; the
                // toasted baseline above still suppresses duplicate toasts.
                state.notificationsLastModified = null;
                state.notificationsEtag = null;
                state.notificationBaselineEstablished = false;
            }
            return indicator._notificationItems.slice();
        }

        const {data, linkHeader, lastModified, etag} = response;
        if (pagesFetched === 0) {
            state.notificationsLastModified = isValidLastModified(lastModified) ? lastModified : null;
            state.notificationsEtag = isValidEtag(etag) ? etag : null;
        }
        pagesFetched += 1;

        for (const notification of Array.isArray(data) ? data : []) {
            const rawId = String(notification?.id ?? '');
            if (!/^\d{1,20}$/.test(rawId))
                continue;

            const subject = notification.subject && typeof notification.subject === 'object'
                ? notification.subject
                : {};
            const repository = typeof notification.repository?.full_name === 'string'
                ? notification.repository.full_name
                : '';
            const subjectType = typeof subject.type === 'string' ? subject.type : '';
            const kind = indicator._reasonToKind(notification.reason, subjectType);
            items.push({
                id: `notif-${rawId}`,
                rawId,
                title: `${kind}: ${subject.title || 'Notification'}`,
                subtitle: repository,
                url: indicator._subjectHtmlUrl(subject, repository),
                kind: 'notification',
                ts: notification.updated_at,
                // Establish a quiet baseline on first run; existing unread
                // notifications should not all generate desktop toasts.
                isNewToast: !isInitialBaseline && !toasted.has(rawId),
                reasonLabel: kind,
                subjectType,
                // Fields already in the notification payload, kept for the
                // opt-in details view. No extra API request is made.
                detailNumber: notificationSubjectNumber(subject.url),
                detailSubjectType: subjectType,
            });
            toasted.add(rawId);
        }

        const nextUrl = Array.isArray(data) && data.length === 50
            ? indicator._nextPageUrl(linkHeader)
            : null;
        path = nextUrl ? indicator._pathFromAbsoluteUrl(nextUrl) : null;
    }

    state.toastedNotificationIds = Array.from(toasted).slice(-500);
    state.notificationBaselineEstablished = true;
    if (pagesFetched === maxPages && path && items.length === maxPages * 50) {
        const inboxUrl = `${indicator._webBase()}/notifications`;
        items.push({
            id: `notif-more-${Date.now()}`,
            title: 'More notifications than shown — check GitHub inbox directly',
            subtitle: inboxUrl,
            url: inboxUrl,
            kind: 'notification',
            ts: new Date().toISOString(),
            isNewToast: false,
            reasonLabel: 'more',
            subjectType: '',
        });
    }
    return items;
}
