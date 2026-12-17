import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

// Load the exact helper source as an ES module without requiring a package.json
// change that could affect GNOME Shell's extension module loading.
const helperSource = await readFile(new URL('../repo-utils.js', import.meta.url), 'utf8');
const helperUrl = `data:text/javascript;base64,${Buffer.from(helperSource).toString('base64')}`;
const {PANEL_POSITIONS, createNotificationSummary, getNextPageUrl, getApiBase, getApiPathFromAbsoluteUrl, getBoxOrderPositionForRole, getDailyStatsTotals, getGitHubCliArguments, getNotificationCategory, getNotificationSection, notificationSubjectNumber, buildItemDetails, getPanelBoxForPosition, isSafeHttpsUrl, isSafeWebUrl, getNotificationIconName, encodeRepositoryPath, moveIndicatorToPanelPosition, moveRoleInBoxOrders, normalizePanelPosition, truncateText, filterNotificationsByQuery, deduplicateActivityItems, filterVisibleActivityItems, filterVisibleNotificationItems, getStatusAction, formatRelativeTime, getItemDetail, getNotificationReasonLabel, getNotificationEmptyState, getIdlePollInterval, formatLocalDateKey, getWebBase, getSubjectHtmlUrl, isRepositoryMuted, isValidClockTime, parseRateLimitResetEpoch, parseRetryAfterEpoch, parseGitHubPollInterval, isValidRepository, setRepositoryMembership, isWithinQuietHours, parseRepositoryList, deduplicateRepositoryEntries, shouldSuppressDesktopNotifications, updateDailyStats} = await import(helperUrl);

test('accepts ordinary GitHub owner/repository names', () => {
    for (const value of [
        'owner/repo',
        'gnome/gnome-shell',
        'owner.name/repo_name',
        'A1/B2',
        'owner/repo-name',
        'owner/repo.name',
    ]) {
        assert.equal(isValidRepository(value), true, value);
    }
});

test('rejects malformed repository paths', () => {
    for (const value of [
        '',
        'owner',
        '/repo',
        'owner/',
        'owner/repo/extra',
        ' owner/repo',
        'owner/repo ',
        'owner with space/repo',
        'owner/repo name',
        'owner//repo',
    ]) {
        assert.equal(isValidRepository(value), false, JSON.stringify(value));
    }
});

test('rejects non-string inputs', () => {
    for (const value of [null, undefined, 12, {}, ['owner/repo']]) {
        assert.equal(isValidRepository(value), false);
    }
});

test('maps GitHub notification reasons to filter categories', () => {
    const cases = [
        [{notificationReason: 'mention'}, 'mentions'],
        [{notificationReason: 'team_mention'}, 'mentions'],
        [{notificationReason: 'review_requested'}, 'reviews'],
        [{notificationReason: 'approval_requested'}, 'reviews'],
        [{notificationReason: 'assign'}, 'assignments'],
        [{notificationReason: 'comment'}, 'conversation'],
        [{notificationReason: 'subscribed'}, 'conversation'],
        [{notificationReason: 'ci_activity'}, 'checks'],
        [{subjectType: 'WorkflowRun'}, 'checks'],
        [{subjectType: 'CheckSuite'}, 'checks'],
        [{notificationReason: 'security_alert'}, 'other'],
        [{reasonLabel: 'Review requested'}, 'reviews'],
        [{reasonLabel: 'Team mention'}, 'mentions'],
        [{}, 'other'],
    ];
    for (const [item, expected] of cases) {
        assert.equal(getNotificationCategory(item), expected, JSON.stringify(item));
    }
});

test('notification sections group categories without changing filter categories', () => {
    const cases = [
        [{reasonLabel: 'New comment'}, 'conversation'],
        [{notificationReason: 'author'}, 'conversation'],
        [{reasonLabel: 'Review requested'}, 'action'],
        [{notificationReason: 'assign'}, 'action'],
        [{reasonLabel: 'CI run', subjectType: 'WorkflowRun'}, 'checks'],
        [{notificationReason: 'ci_activity'}, 'checks'],
        [{subjectType: 'CheckSuite'}, 'checks'],
        [{subjectType: 'Release'}, 'releases'],
        [{reasonLabel: 'New release'}, 'releases'],
        [{reasonLabel: 'Mention'}, 'inbox'],
        [{notificationReason: 'security_alert'}, 'inbox'],
    ];
    for (const [item, expected] of cases)
        assert.equal(getNotificationSection(item), expected, JSON.stringify(item));
});

test('extracts issue/PR numbers only from API subject URLs', () => {
    assert.equal(notificationSubjectNumber('https://api.github.com/repos/owner/repo/issues/123'), 123);
    assert.equal(notificationSubjectNumber('https://api.github.com/repos/owner/repo/pulls/7?x=1'), 7);
    assert.equal(notificationSubjectNumber('https://api.github.com/repos/owner/repo/issues/abc'), null);
    assert.equal(notificationSubjectNumber('Fix issue 123 in the title'), null);
    assert.equal(notificationSubjectNumber(undefined), null);
});

test('builds details from actual payload fields and reports missing metadata honestly', () => {
    const issue = buildItemDetails({
        kind: 'issue', subtitle: 'owner/repo', detailNumber: 42,
        detailAuthor: 'alice', detailState: 'open', detailLabels: ['bug', 'help wanted'],
    });
    assert.deepEqual(issue.fields.map(f => f.label), ['Repository', 'Number', 'Author', 'State', 'Labels']);
    assert.equal(issue.fields.find(f => f.label === 'Number').value, '#42');
    assert.equal(issue.fields.find(f => f.label === 'Labels').value, 'bug, help wanted');
    assert.deepEqual(issue.unavailable, []);

    const notification = buildItemDetails({
        kind: 'notification', subtitle: 'owner/repo',
        detailNumber: 7, detailSubjectType: 'PullRequest',
    });
    assert.deepEqual(notification.fields.map(f => f.label), ['Repository', 'Number', 'Type']);
    assert.deepEqual(notification.unavailable, ['author', 'state', 'labels']);

    // Star events have no author/state/labels, so none are reported missing.
    const star = buildItemDetails({kind: 'star', subtitle: 'owner/repo', detailDescription: 'A repo'});
    assert.deepEqual(star.fields.map(f => f.label), ['Repository', 'About']);
    assert.deepEqual(star.unavailable, []);

    assert.deepEqual(buildItemDetails(null), {fields: [], unavailable: []});
});

test('parses and normalizes a comma-separated muted repository list', () => {
    assert.deepEqual(
        parseRepositoryList(' Gnome/gnome-shell, owner/repo, gnome/GNOME-SHELL, invalid, ,owner/repo '),
        ['gnome/gnome-shell', 'owner/repo']
    );
    assert.deepEqual(parseRepositoryList(null), []);
    assert.deepEqual(parseRepositoryList('not-a-repo, owner/'), []);
});

test('deduplicates watched repository entries case-insensitively while preserving invalid entries', () => {
    assert.deepEqual(
        deduplicateRepositoryEntries('GNOME/gnome-shell, gnome/GNOME-SHELL, bad-value, BAD-VALUE, owner/repo, owner/repo'),
        ['GNOME/gnome-shell', 'bad-value', 'owner/repo']
    );
    assert.deepEqual(deduplicateRepositoryEntries(' , , '), []);
    assert.deepEqual(deduplicateRepositoryEntries(null), []);
});

test('matches muted repositories case-insensitively', () => {
    const muted = new Set(parseRepositoryList('GNOME/gnome-shell, owner/repo'));
    assert.equal(isRepositoryMuted('gnome/GNOME-SHELL', muted), true);
    assert.equal(isRepositoryMuted('OWNER/REPO', muted), true);
    assert.equal(isRepositoryMuted('gnome/mutter', muted), false);
    assert.equal(isRepositoryMuted(undefined, muted), false);
});

test('builds GitHub CLI arguments for issue and pull-request links', () => {
    assert.deepEqual(
        getGitHubCliArguments({
            kind: 'issue',
            subtitle: 'owner/repo',
            url: 'https://github.com/owner/repo/issues/123',
        }),
        ['issue', 'view', '123', '--repo', 'owner/repo']
    );
    assert.deepEqual(
        getGitHubCliArguments({
            kind: 'notification',
            subtitle: 'gnome/gnome-shell',
            url: 'https://github.com/gnome/gnome-shell/pull/456',
        }),
        ['pr', 'view', '456', '--repo', 'gnome/gnome-shell']
    );
    assert.deepEqual(
        getGitHubCliArguments({
            kind: 'issue',
            subtitle: 'owner/repo',
            url: 'https://git.example.com/owner/repo/issues/789',
        }),
        ['issue', 'view', '789', '--repo', 'git.example.com/owner/repo']
    );
});

test('validates HTTPS and configured host/path before building CLI targets', () => {
    const item = {kind: 'issue', subtitle: 'owner/repo', url: 'https://github.com/owner/repo/issues/1'};
    assert.deepEqual(getGitHubCliArguments(item, 'https://github.com'), ['issue', 'view', '1', '--repo', 'owner/repo']);
    assert.equal(getGitHubCliArguments({...item, url: 'http://github.com/owner/repo/issues/1'}, 'https://github.com'), null);
    assert.equal(getGitHubCliArguments({...item, url: 'https://evil.example/owner/repo/issues/1'}, 'https://github.com'), null);
    assert.equal(getGitHubCliArguments({...item, url: 'https://github.com/other/repo/issues/1'}, 'https://github.com'), null);
    assert.deepEqual(getGitHubCliArguments({...item, subtitle: 'Owner/Repo', url: 'https://github.com/owner/repo/issues/1'}, 'https://github.com'), ['issue', 'view', '1', '--repo', 'Owner/Repo']);
    const enterprise = {...item, url: 'https://git.example.com/github/owner/repo/issues/8'};
    assert.deepEqual(getGitHubCliArguments(enterprise, 'https://git.example.com/github'), ['issue', 'view', '8', '--repo', 'git.example.com/owner/repo']);
    assert.equal(getGitHubCliArguments({...enterprise, url: 'https://git.example.com/other/owner/repo/issues/8'}, 'https://git.example.com/github'), null);
});

test('does not create GitHub CLI commands for non-issue links or invalid data', () => {
    for (const item of [
        {kind: 'star', subtitle: 'owner/repo', url: 'https://github.com/owner/repo/stargazers'},
        {kind: 'issue', subtitle: 'owner/repo', url: 'https://github.com/owner/repo/issues'},
        {kind: 'issue', subtitle: 'owner/repo', url: 'not a URL'},
        {kind: 'issue', subtitle: 'invalid', url: 'https://github.com/owner/repo/issues/1'},
        null,
    ]) {
        assert.equal(getGitHubCliArguments(item), null);
    }
});

test('converts absolute pagination links to paths relative to the API base', () => {
    assert.equal(getApiPathFromAbsoluteUrl('https://api.github.com', 'https://api.github.com/notifications?page=2'), '/notifications?page=2');
    assert.equal(getApiPathFromAbsoluteUrl('https://git.example.com/api/v3', 'https://git.example.com/api/v3/notifications?page=2'), '/notifications?page=2');
    assert.equal(getApiPathFromAbsoluteUrl('https://git.example.com/github/api/v3', 'https://git.example.com/github/api/v3/notifications?page=2'), '/notifications?page=2');
});

test('rejects pagination links outside the configured API origin or base path', () => {
    assert.equal(getApiPathFromAbsoluteUrl('https://git.example.com/api/v3', 'https://evil.example/api/v3/notifications?page=2'), null);
    assert.equal(getApiPathFromAbsoluteUrl('https://git.example.com/api/v3', 'https://git.example.com/notifications?page=2'), null);
    assert.equal(getApiPathFromAbsoluteUrl('https://git.example.com/api/v3', 'http://git.example.com/api/v3/notifications?page=2'), null);
    assert.equal(getApiPathFromAbsoluteUrl('https://git.example.com/api/v3', 'not a url'), null);
});

test('validates 24-hour clock times strictly', () => {
    assert.equal(isValidClockTime('00:00'), true);
    assert.equal(isValidClockTime('23:59'), true);
    for (const value of ['', '7:00', '24:00', '12:60', '12:3', '12:00 ', null, 1200])
        assert.equal(isValidClockTime(value), false, String(value));
});

test('handles daytime quiet-hours intervals with inclusive start and exclusive end', () => {
    const date = (hour, minute = 0) => new Date(2026, 0, 1, hour, minute);
    assert.equal(isWithinQuietHours(date(21, 59), '22:00', '23:00'), false);
    assert.equal(isWithinQuietHours(date(22, 0), '22:00', '23:00'), true);
    assert.equal(isWithinQuietHours(date(22, 59), '22:00', '23:00'), true);
    assert.equal(isWithinQuietHours(date(23, 0), '22:00', '23:00'), false);
});

test('handles overnight quiet-hours intervals and equal endpoints', () => {
    const date = (hour, minute = 0) => new Date(2026, 0, 1, hour, minute);
    assert.equal(isWithinQuietHours(date(23, 0), '22:00', '07:00'), true);
    assert.equal(isWithinQuietHours(date(6, 59), '22:00', '07:00'), true);
    assert.equal(isWithinQuietHours(date(7, 0), '22:00', '07:00'), false);
    assert.equal(isWithinQuietHours(date(12, 0), '22:00', '07:00'), false);
    assert.equal(isWithinQuietHours(date(12, 0), '12:00', '12:00'), false);
    assert.equal(isWithinQuietHours(date(12, 0), 'invalid', '12:00'), false);
});

test('publishes a versioned non-secret notification summary with consistent totals', () => {
    const summary = createNotificationSummary(4, 3, true, '2026-10-22T10:00:00.000Z');
    assert.deepEqual(summary, {
        version: 1,
        enabled: true,
        unreadNotifications: 4,
        activityItems: 3,
        totalCount: 7,
        updatedAt: '2026-10-22T10:00:00.000Z',
    });
    assert.equal(Object.hasOwn(summary, 'token'), false);
    assert.equal(Object.hasOwn(summary, 'username'), false);
});

test('normalizes invalid public summary counts to zero and reports disabled state', () => {
    assert.deepEqual(createNotificationSummary(-1, Number.NaN, false, 'timestamp'), {
        version: 1,
        enabled: false,
        unreadNotifications: 0,
        activityItems: 0,
        totalCount: 0,
        updatedAt: 'timestamp',
    });
});

test('suppresses desktop alerts for quiet hours or GNOME Do Not Disturb without conflating polling state', () => {
    assert.equal(shouldSuppressDesktopNotifications(true, true), true);
    assert.equal(shouldSuppressDesktopNotifications(false, false), true);
    assert.equal(shouldSuppressDesktopNotifications(false, true), false);
    assert.equal(shouldSuppressDesktopNotifications(false, undefined), false);
});


test('daily statistics accumulate local counts and report today and seven-day totals', () => {
    const yesterday = updateDailyStats({}, '2026-10-21', 9, 1);
    const stats = updateDailyStats(yesterday, '2026-10-22', 3, 2);
    const later = updateDailyStats(stats, '2026-10-22', 1, 4);
    assert.deepEqual(getDailyStatsTotals(later, '2026-10-22'), {
        todayNotifications: 4, todayActivity: 6, weekNotifications: 13, weekActivity: 7,
    });
});

test('daily statistics discard invalid, future, and older-than-seven-day entries', () => {
    const stats = updateDailyStats({
        '2026-10-01': {notifications: 99, activity: 99},
        '2026-10-16': {notifications: 2, activity: 3},
        '2026-10-23': {notifications: 80, activity: 80},
        'bad-date': {notifications: 100, activity: 100},
        '2026-10-20': {notifications: -2, activity: Number.NaN},
    }, '2026-10-22', 1, 2);
    assert.deepEqual(stats, {
        '2026-10-16': {notifications: 2, activity: 3},
        '2026-10-20': {notifications: 0, activity: 0},
        '2026-10-22': {notifications: 1, activity: 2},
    });
    assert.throws(() => updateDailyStats({}, '2026-02-30', 1, 1), /valid YYYY-MM-DD/);
});


test('builds HTTPS API bases for GitHub.com and Enterprise deployments', () => {
    assert.equal(getApiBase('api.github.com'), 'https://api.github.com');
    assert.equal(getApiBase('github.com'), 'https://api.github.com');
    assert.equal(getApiBase('git.example.com'), 'https://git.example.com/api/v3');
    assert.equal(getApiBase('git.example.com/enterprise/api/v3/'), 'https://git.example.com/enterprise/api/v3');
    assert.equal(getApiBase('git.example.com:8443/enterprise/api/v3'), 'https://git.example.com:8443/enterprise/api/v3');
});

test('rejects API host values that could redirect credentials or form malformed URLs', () => {
    for (const value of [
        '', 'https://evil.example', 'http://git.example.com', 'user@evil.example',
        'git.example.com?next=evil.example', 'git.example.com#fragment',
        'git.example.com\\\\evil.example', 'git.example.com/../other',
        'git.example.com/%2e%2e/other', 'git.example.com/%2E./other', 'git.example.com/%2e/other',
        'git.example.com/%252e%252e/other', 'git.example.com/%25252e%25252e/other',
        'git.example.com/%2fadmin', 'git.example.com/%5cadmin',
        'git.example.com/%252fadmin', 'git.example.com/%255cadmin', 'git.example.com/%ZZ/other',
        'git example.com', null, 42,
    ]) {
        assert.throws(() => getApiBase(value), TypeError, String(value));
    }
});


test('maps notification and activity items to installed Adwaita symbolic icons', () => {
    const cases = [
        [{kind: 'notification', subjectType: 'PullRequest'}, 'insert-link-symbolic'],
        [{kind: 'notification', subjectType: 'Issue'}, 'chat-message-new-symbolic'],
        [{kind: 'notification', subjectType: 'Commit'}, 'document-edit-symbolic'],
        [{kind: 'notification', subjectType: 'Release'}, 'package-x-generic-symbolic'],
        [{kind: 'notification', subjectType: 'CheckSuite'}, 'object-select-symbolic'],
        [{kind: 'notification', subjectType: 'WorkflowRun'}, 'media-playback-start-symbolic'],
        [{kind: 'notification', subjectType: 'Discussion'}, 'chat-message-new-symbolic'],
        [{kind: 'notification', subjectType: 'Unknown'}, 'mail-unread-symbolic'],
        [{kind: 'pr'}, 'insert-link-symbolic'],
        [{kind: 'issue'}, 'chat-message-new-symbolic'],
        [{kind: 'star'}, 'starred-symbolic'],
        [{kind: 'other'}, 'mail-unread-symbolic'],
        [null, 'mail-unread-symbolic'],
    ];
    for (const [item, expected] of cases)
        assert.equal(getNotificationIconName(item), expected, JSON.stringify(item));
});


test('formats relative ages at boundaries and handles invalid or future timestamps', () => {
    const now = Date.parse('2026-10-23T00:00:00Z');
    const ago = seconds => new Date(now - seconds * 1000).toISOString();
    for (const [seconds, expected] of [
        [0, 'just now'], [59, 'just now'], [60, '1m ago'], [3599, '59m ago'],
        [3600, '1h ago'], [86399, '23h ago'], [86400, '1d ago'],
        [2591999, '29d ago'], [2592000, '1mo ago'], [31535999, '12mo ago'],
        [31536000, '1y ago'], [63072000, '2y ago'],
    ]) assert.equal(formatRelativeTime(ago(seconds), now), expected, String(seconds));
    assert.equal(formatRelativeTime('not a timestamp', now), '');
    assert.equal(formatRelativeTime('', now), '');
    assert.equal(formatRelativeTime(ago(-300), now), 'just now');
});


test('composes compact secondary detail text for each item kind', () => {
    assert.equal(getItemDetail({kind: 'notification', subtitle: 'owner/repo', reasonLabel: 'Mention'}, '5m ago'), 'owner/repo · Mention · 5m ago');
    assert.equal(getItemDetail({kind: 'notification', subtitle: 'owner/repo'}, '1h ago'), 'owner/repo · Notification · 1h ago');
    assert.equal(getItemDetail({kind: 'notification', subtitle: 'owner/repo', notificationReason: 'review_requested'}, ''),
        'owner/repo · Review requested');
    assert.equal(getItemDetail({kind: 'notification', subtitle: 'owner/repo', notificationReason: 'assign'}, ''),
        'owner/repo · Assigned');
    assert.equal(getItemDetail({kind: 'notification', subtitle: 'owner/repo', notificationReason: 'comment'}, ''),
        'owner/repo · New comment');
    assert.equal(getItemDetail({kind: 'notification', subtitle: 'owner/repo', notificationReason: 'team_mention'}, ''),
        'owner/repo · Team mention');
    assert.equal(getItemDetail({kind: 'notification', subtitle: 'owner/repo', notificationReason: 'unknown_reason'}, ''),
        'owner/repo · Notification');
    assert.equal(getItemDetail({kind: 'pr', subtitle: 'owner/repo'}, '2d ago'), 'owner/repo · PR · 2d ago');
    assert.equal(getItemDetail({kind: 'issue', subtitle: 'owner/repo'}, 'just now'), 'owner/repo · issue · just now');
    assert.equal(getItemDetail({kind: 'star', subtitle: 'owner/repo'}, '3d ago'), 'owner/repo · star · 3d ago');
    assert.equal(getItemDetail({kind: 'other', subtitle: 'owner/repo'}, ''), 'owner/repo');
    assert.equal(getItemDetail({kind: 'other'}, '4m ago'), '4m ago');
    assert.equal(getItemDetail({kind: 'notification', reasonLabel: 'Mention'}, ''), 'Mention');
    assert.equal(getItemDetail({kind: 'pr'}, ''), 'PR');
    assert.equal(getItemDetail(null, ''), '');
    assert.equal(getItemDetail({kind: 'other', subtitle: '  owner/repo  '}, '  '), 'owner/repo');
});


test('labels GitHub notification reasons and subject types consistently', () => {
    for (const [reason, expected] of [
        ['mention', 'Mention'], ['review_requested', 'Review requested'],
        ['assign', 'Assigned'], ['author', 'Update on your thread'],
        ['comment', 'New comment'], ['state_change', 'State changed'],
        ['subscribed', 'Activity'], ['team_mention', 'Team mention'],
        ['unknown', 'Notification'], ['', 'Notification'],
    ]) assert.equal(getNotificationReasonLabel(reason, ''), expected, reason);
    for (const [type, expected] of [
        ['Release', 'New release'], ['Commit', 'New commit'],
        ['CheckSuite', 'CI run'], ['WorkflowRun', 'CI run'],
    ]) assert.equal(getNotificationReasonLabel('mention', type), expected, type);
});


test('formats local calendar dates with stable zero padding', () => {
    assert.equal(formatLocalDateKey(new Date(2026, 0, 2, 23, 59)), '2026-01-02');
    assert.equal(formatLocalDateKey(new Date(2026, 9, 23)), '2026-10-23');
    assert.equal(formatLocalDateKey(new Date(2000, 11, 31)), '2000-12-31');
});


test('updates repository membership safely and handles rejected settings writes', () => {
    const values = new Map([['muted-repos', 'Owner/Repo, other/project']]);
    let rejectWrites = false;
    const settings = {
        get_string(key) { return values.get(key) ?? ''; },
        set_string(key, value) { if (rejectWrites) return false; values.set(key, value); return true; },
    };
    assert.equal(setRepositoryMembership(settings, 'muted-repos', 'OWNER/REPO', true), true);
    assert.equal(values.get('muted-repos'), 'owner/repo, other/project');
    assert.equal(setRepositoryMembership(settings, 'muted-repos', 'New/Repo', true), true);
    assert.equal(values.get('muted-repos'), 'owner/repo, other/project, new/repo');
    assert.equal(setRepositoryMembership(settings, 'muted-repos', 'OTHER/PROJECT', false), true);
    assert.equal(values.get('muted-repos'), 'owner/repo, new/repo');
    assert.equal(setRepositoryMembership(settings, 'muted-repos', 'invalid', true), false);
    rejectWrites = true;
    assert.equal(setRepositoryMembership(settings, 'muted-repos', 'new/another', true), false);
});


test('resolves browser base URLs for GitHub.com and GitHub Enterprise hosts', () => {
    assert.equal(getWebBase(''), 'https://github.com');
    assert.equal(getWebBase('api.github.com'), 'https://github.com');
    assert.equal(getWebBase('git.example.com/api/v3'), 'https://git.example.com');
    assert.equal(getWebBase('git.example.com/github/api/v3/'), 'https://git.example.com/github');
    assert.equal(getWebBase('api.github.com/'), 'https://github.com');
    assert.equal(getWebBase('API.GITHUB.COM///'), 'https://github.com');
});

test('converts GitHub API subject URLs into browser-facing issue, PR, commit and action links', () => {
    const api = 'https://git.example.com/github/api/v3';
    const web = 'https://git.example.com/github';
    const repo = 'owner/project';
    assert.equal(getSubjectHtmlUrl({type: 'Issue', url: `${api}/repos/${repo}/issues/7`}, repo, api, web), `${web}/${repo}/issues/7`);
    assert.equal(getSubjectHtmlUrl({type: 'Discussion', url: `${api}/repos/${repo}/discussions/9`}, repo, api, web), `${web}/${repo}/discussions/9`);
    assert.equal(getSubjectHtmlUrl({type: 'PullRequest', url: `${api}/repos/${repo}/pulls/8`}, repo, api, web), `${web}/${repo}/pull/8`);
    assert.equal(getSubjectHtmlUrl({type: 'Commit', url: `${api}/repos/${repo}/commits/abc`}, repo, api, web), `${web}/${repo}/commit/abc`);
    assert.equal(getSubjectHtmlUrl({type: 'Release', url: `${api}/repos/${repo}/releases/3`}, repo, api, web), `${web}/${repo}/releases`);
    assert.equal(getSubjectHtmlUrl({type: 'WorkflowRun', url: `${api}/repos/${repo}/actions/runs/2`}, repo, api, web), `${web}/${repo}/actions`);
    assert.equal(getSubjectHtmlUrl({type: 'Unknown', url: `${api}/repos/${repo}/x`}, repo, api, web), `${web}/${repo}`);
    assert.equal(getSubjectHtmlUrl({}, repo, api, web), `${web}/${repo}`);
    assert.equal(getSubjectHtmlUrl({type: 'Issue', url: 'https://evil.example/repos/owner/project/issues/7'}, repo, api, web), `${web}/${repo}`);
    assert.equal(getSubjectHtmlUrl({type: 'Issue', url: 'https://git.example.com/githubish/api/v3/repos/owner/project/issues/7'}, repo, api, web), `${web}/${repo}`);
    assert.equal(getSubjectHtmlUrl({type: 'Issue', url: 'http://git.example.com/github/api/v3/repos/owner/project/issues/7'}, repo, api, web), `${web}/${repo}`);
    assert.equal(getSubjectHtmlUrl({type: 'Issue', url: 'https://git.example.com/github/api/v3/repos/owner/project/issues/7'}, repo, api, web), `${web}/${repo}/issues/7`);
    assert.equal(getSubjectHtmlUrl({type: 'Issue', url: 'https://git.example.com/github/api/v3/repos/other/project/issues/7'}, repo, api, web), `${web}/${repo}`);
    assert.equal(getSubjectHtmlUrl({type: 'Issue', url: 'https://git.example.com/github/api/v3/repos/owner/other/issues/7'}, repo, api, web), `${web}/${repo}`);
});


test('maps status banners to at most one actionable follow-up', () => {
    for (const message of [
        'Add a GitHub token in Settings',
        'GitHub token unavailable — check Secret Service and Settings',
        'Invalid token — check Settings',
        'GitHub access denied — check token permissions or organization SSO',
    ]) assert.equal(getStatusAction(message), 'settings', message);
    assert.equal(getStatusAction('Quiet hours — automatic polling paused'), 'refresh');
    assert.equal(getStatusAction('Metered connection — automatic polling paused'), 'refresh');
    for (const message of [null, '', 'GitHub rate limit reached', 'GitHub is unreachable'])
        assert.equal(getStatusAction(message), null, String(message));
});


test('filters notifications by category and muted repositories without mutating cached items', () => {
    const items = [
        {id: '1', kind: 'notification', notificationReason: 'mention', subtitle: 'Owner/Repo'},
        {id: '2', kind: 'notification', notificationReason: 'assign', subtitle: 'owner/other'},
        {id: '3', kind: 'notification', notificationReason: 'comment', subtitle: 'owner/other'},
        {id: '4', kind: 'notification', notificationReason: 'review_requested', subtitle: 'owner/third'},
        null,
    ];
    const enabled = new Set(['mentions', 'reviews']);
    const muted = new Set(['owner/repo']);
    assert.deepEqual(filterVisibleNotificationItems(items, enabled, muted).map(item => item.id), ['4']);
    assert.equal(items.length, 5);
    assert.deepEqual(filterVisibleNotificationItems(items, new Set(), muted), []);
    assert.deepEqual(filterVisibleNotificationItems(null, enabled, muted), []);
});

test('filters activity rows by muted repositories and safely handles malformed collections', () => {
    const items = [
        {id: '1', subtitle: 'Owner/Repo'},
        {id: '2', subtitle: 'owner/other'},
        {id: '3'},
        null,
    ];
    assert.deepEqual(filterVisibleActivityItems(items, new Set(['owner/repo'])).map(item => item.id), ['2', '3']);
    assert.deepEqual(filterVisibleActivityItems(null, new Set()), []);
});

test('deduplicates replayed activity records by id without dropping distinct events', () => {
    const items = [
        {id: 'owner/repo-stars-140', title: '+1 new star (140 total)'},
        {id: 'owner/repo-42', title: 'New issue: duplicate'},
        {id: 'owner/repo-stars-140', title: '+1 new star (140 total)'},
        {id: 'owner/repo-42', title: 'New issue: newer copy'},
        {id: 'owner/repo-stars-141', title: '+1 new star (141 total)'},
        {title: 'missing id'},
        null,
    ];
    assert.deepEqual(deduplicateActivityItems(items).map(item => [item.id, item.title]), [
        ['owner/repo-stars-140', '+1 new star (140 total)'],
        ['owner/repo-42', 'New issue: duplicate'],
        ['owner/repo-stars-141', '+1 new star (141 total)'],
    ]);
    assert.deepEqual(deduplicateActivityItems(null), []);
});

test('encodes repository path segments without encoding the separator', () => {
    assert.equal(encodeRepositoryPath('octo/repo'), 'octo/repo');
    assert.equal(encodeRepositoryPath('owner name/repo name'), 'owner%20name/repo%20name');
    assert.equal(encodeRepositoryPath('owner/repo/subpath'), 'owner/repo');
    assert.equal(encodeRepositoryPath(''), '/');
});

test('truncates text by Unicode code point and preserves short values', () => {
    assert.equal(truncateText('', 3), '');
    assert.equal(truncateText(null, 3), null);
    assert.equal(truncateText('hello', 5), 'hello');
    assert.equal(truncateText('hello', 4), 'hel…');
    assert.equal(truncateText('A😀BC', 3), 'A😀…');
    assert.equal(truncateText('hello', 1), '…');
    assert.equal(truncateText('hello', 0), '…');
});


test('accepts only absolute HTTPS URLs without embedded credentials', () => {
    for (const url of [
        'https://github.com/owner/repo/issues/1',
        'https://git.example.com/github/owner/repo/pull/2',
    ]) assert.equal(isSafeHttpsUrl(url), true, url);
    for (const url of [
        'http://github.com/owner/repo/issues/1',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'https://user:password@github.com/owner/repo/issues/1',
        'not a URL',
        '',
        null,
    ]) assert.equal(isSafeHttpsUrl(url), false, String(url));
});


test('browser links stay within the configured GitHub or Enterprise web base', () => {
    for (const value of [
        'https://github.com/owner/repo/issues/1',
        'https://github.com',
    ]) assert.equal(isSafeWebUrl(value, 'https://github.com'), true, value);

    assert.equal(isSafeWebUrl('https://git.example.com/enterprise/owner/repo/issues/1',
        'https://git.example.com/enterprise'), true);
    assert.equal(isSafeWebUrl('https://git.example.com/enterprise',
        'https://git.example.com/enterprise'), true);
    for (const [value, base] of [
        ['https://evil.example/owner/repo/issues/1', 'https://github.com'],
        ['https://git.example.com/enterprise-evil/owner/repo', 'https://git.example.com/enterprise'],
        ['https://git.example.com/owner/repo', 'https://git.example.com/enterprise'],
        ['http://github.com/owner/repo', 'https://github.com'],
        ['https://user:pass@github.com/owner/repo', 'https://github.com'],
        ['not a URL', 'https://github.com'],
    ]) assert.equal(isSafeWebUrl(value, base), false, value);
});


test('distinguishes inbox loading, missing credentials, errors, filters, and caught-up state', () => {
    assert.equal(getNotificationEmptyState({tokenLoading: true}), 'Checking GitHub…');
    assert.equal(getNotificationEmptyState({hasToken: false}), 'Add a GitHub token in Settings to start.');
    assert.equal(getNotificationEmptyState({hasToken: false, tokenWarning: 'keyring locked'}), 'GitHub token unavailable — check Settings.');
    assert.equal(getNotificationEmptyState({hasToken: true, hasFetched: false}), 'Checking GitHub for notifications…');
    assert.equal(getNotificationEmptyState({hasToken: true, statusIsError: true}), 'No notifications loaded. See the message above for details.');
    assert.equal(getNotificationEmptyState({hasToken: true, statusIsError: true, hasCachedNotifications: true}), 'Could not refresh notifications. See the message above for details.');
    assert.equal(getNotificationEmptyState({hasToken: true, hasCachedNotifications: true}), 'No notifications match your filters or muted repositories.');
    assert.equal(getNotificationEmptyState({watchEnabled: false, hasToken: false}), 'Inbox monitoring is disabled.');
    assert.equal(getNotificationEmptyState({hasToken: true, hasFetched: true}), "You're all caught up.");
});


test('repository membership changes preserve unrelated invalid entries for user-visible reporting', () => {
    const values = new Map([['watched-repos', 'Owner/Repo, invalid path, Other/Project, bad//repo']]);
    const settings = {
        get_string(key) { return values.get(key) ?? ''; },
        set_string(key, value) { values.set(key, value); return true; },
    };
    assert.equal(setRepositoryMembership(settings, 'watched-repos', 'owner/new', true), true);
    assert.equal(values.get('watched-repos'), 'owner/repo, invalid path, other/project, bad//repo, owner/new');
    assert.equal(setRepositoryMembership(settings, 'watched-repos', 'OWNER/REPO', false), true);
    assert.equal(values.get('watched-repos'), 'invalid path, other/project, bad//repo, owner/new');
});

test('extracts only an explicit next-page URL from Link headers', () => {
    assert.equal(getNextPageUrl(null), null);
    assert.equal(getNextPageUrl(''), null);
    assert.equal(getNextPageUrl('<https://api.github.com/notifications?page=1>; rel="first", <https://api.github.com/notifications?page=2>; rel="next", <https://api.github.com/notifications?page=4>; rel="last"'), 'https://api.github.com/notifications?page=2');
    assert.equal(getNextPageUrl('<https://api.github.com/notifications?page=1>; rel="prev"'), null);
    assert.equal(getNextPageUrl('<https://api.github.com/notifications?page=1>; rel="first", <https://api.github.com/notifications?page=2>; rel="last"'), null);
});


test('searches cached notifications case-insensitively across title, repository, and reason', () => {
    const items = [
        {id: '1', title: 'Fix Login Timeout', subtitle: 'octo/app', notificationReason: 'review_requested'},
        {id: '2', title: 'Release v2', subtitle: 'octo/cli', notificationReason: 'mention'},
        {id: '3', title: 'Documentation', subtitle: 'other/project', reasonLabel: 'Review requested'},
        null,
    ];
    assert.deepEqual(filterNotificationsByQuery(items, 'LOGIN').map(item => item.id), ['1']);
    assert.deepEqual(filterNotificationsByQuery(items, 'OCTO/CLI').map(item => item.id), ['2']);
    assert.deepEqual(filterNotificationsByQuery(items, 'review requested').map(item => item.id), ['3']);
    assert.deepEqual(filterNotificationsByQuery(items, '').map(item => item.id), ['1', '2', '3']);
    assert.deepEqual(filterNotificationsByQuery(null, 'anything'), []);
});


test('idle polling interval backs off after unchanged polls without shrinking configured cadence', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(count => getIdlePollInterval(120, count)),
        [120, 120, 120, 240, 480, 960, 960]);
    assert.equal(getIdlePollInterval(300, 5), 1800);
    assert.equal(getIdlePollInterval(3600, 5), 3600);
    assert.equal(getIdlePollInterval(120, -1), 120);
    assert.equal(getIdlePollInterval(120, 2.5), 120);
});

test('parses rate-limit reset headers as complete positive safe Unix timestamps', () => {
    assert.equal(parseRateLimitResetEpoch('1793500000'), 1793500000);
    assert.equal(parseRateLimitResetEpoch(' 1793500000 '), 1793500000);
    for (const value of [null, undefined, 0, '', '0', '-1', '1793500000junk', '1.5', '1e9', '9007199254740992', 'NaN'])
        assert.equal(parseRateLimitResetEpoch(value), null, String(value));
});

test('parses Retry-After delta-seconds and HTTP dates without accepting malformed values', () => {
    const now = Date.UTC(2026, 10, 1, 0, 0, 0);
    assert.equal(parseRetryAfterEpoch('120', now), Math.floor(now / 1000) + 120);
    assert.equal(parseRetryAfterEpoch(' 0 ', now), Math.floor(now / 1000));
    assert.equal(parseRetryAfterEpoch('Sun, 01 Nov 2026 00:02:00 GMT', now), Math.floor(now / 1000) + 120);
    for (const value of [null, undefined, '', '-1', '+10', '1.5', '10junk', '9007199254740992', 'not-a-date'])
        assert.equal(parseRetryAfterEpoch(value, now), null, String(value));
});

test('accepts only complete safe GitHub polling interval values', () => {
    assert.equal(parseGitHubPollInterval('60'), 60);
    assert.equal(parseGitHubPollInterval(' 120 '), 120);
    assert.equal(parseGitHubPollInterval('3600'), 3600);
    for (const value of [null, undefined, '', '59', '-1', '+60', '60junk', '1.5', '9007199254740992'])
        assert.equal(parseGitHubPollInterval(value), null, String(value));
});

test('link validation does not depend on the URL global, which GJS does not provide', () => {
    assert.doesNotMatch(helperSource, /\bnew URL\(/);
    assert.match(helperSource, /function parseWebUrl\(/);
});

test('panel position accepts only left, center, or right and defaults to right', () => {
    assert.deepEqual([...PANEL_POSITIONS], ['left', 'center', 'right']);
    for (const value of PANEL_POSITIONS)
        assert.equal(normalizePanelPosition(value), value);
    for (const value of [null, undefined, '', 'LEFT', 'Right', 'middle', ' right', 0, 1, {}, []])
        assert.equal(normalizePanelPosition(value), 'right', String(value));
});

test('panel boxes are resolved from the panel for each position', () => {
    const panel = {_leftBox: {name: 'left'}, _centerBox: {name: 'center'}, _rightBox: {name: 'right'}};
    assert.equal(getPanelBoxForPosition(panel, 'left'), panel._leftBox);
    assert.equal(getPanelBoxForPosition(panel, 'center'), panel._centerBox);
    assert.equal(getPanelBoxForPosition(panel, 'right'), panel._rightBox);
    assert.equal(getPanelBoxForPosition(panel, 'bogus'), panel._rightBox);
    assert.equal(getPanelBoxForPosition(null, 'left'), null);
    assert.equal(getPanelBoxForPosition({}, 'left'), null);
});

test('moving an indicator reparents its container to the front of the target panel box', () => {
    class FakeBox {
        constructor(name) {
            this.name = name;
            this.children = [];
        }

        insert_child_at_index(child, index) {
            const at = index < 0 ? this.children.length : Math.min(index, this.children.length);
            this.children.splice(at, 0, child);
            child.parent = this;
        }

        remove_child(child) {
            const index = this.children.indexOf(child);
            if (index >= 0) {
                this.children.splice(index, 1);
                child.parent = null;
            }
        }
    }
    class FakeActor {
        constructor() {
            this.parent = null;
        }

        get_parent() {
            return this.parent;
        }
    }

    const panel = {
        _leftBox: new FakeBox('left'),
        _centerBox: new FakeBox('center'),
        _rightBox: new FakeBox('right'),
    };
    const container = new FakeActor();
    const sibling = new FakeActor();
    panel._rightBox.insert_child_at_index(sibling, 0);
    panel._rightBox.insert_child_at_index(container, 1);
    let menuClosed = false;
    const indicator = {container, menu: {close() { menuClosed = true; }}};

    assert.equal(moveIndicatorToPanelPosition(indicator, 'left', panel), true);
    assert.equal(menuClosed, true);
    assert.deepEqual(panel._rightBox.children, [sibling]);
    assert.deepEqual(panel._leftBox.children, [container]);
    assert.equal(container.parent, panel._leftBox);

    // Already in the target box: no duplicate insertion.
    assert.equal(moveIndicatorToPanelPosition(indicator, 'left', panel), false);
    assert.deepEqual(panel._leftBox.children, [container]);

    assert.equal(moveIndicatorToPanelPosition(indicator, 'center', panel), true);
    assert.deepEqual(panel._leftBox.children, []);
    assert.deepEqual(panel._centerBox.children, [container]);

    // Unknown positions fall back to the right box.
    assert.equal(moveIndicatorToPanelPosition(indicator, 'middle', panel), true);
    assert.deepEqual(panel._rightBox.children, [container, sibling]);

    // Indicators without a container actor move themselves.
    const bare = new FakeActor();
    panel._rightBox.insert_child_at_index(bare, 0);
    assert.equal(moveIndicatorToPanelPosition(bare, 'left', panel), true);
    assert.equal(bare.parent, panel._leftBox);

    assert.equal(moveIndicatorToPanelPosition(null, 'left', panel), false);
    assert.equal(moveIndicatorToPanelPosition(indicator, 'left', null), false);
    assert.equal(moveIndicatorToPanelPosition(indicator, 'left', {}), false);
});

test('box-order position lookup finds the single box containing a role', () => {
    const boxOrders = {left: ['activities'], center: ['dateMenu'], right: ['quickSettings', 'github-notifier@SakibShahariar']};
    assert.equal(getBoxOrderPositionForRole(boxOrders, 'github-notifier@SakibShahariar'), 'right');
    assert.equal(getBoxOrderPositionForRole(boxOrders, 'activities'), 'left');
    assert.equal(getBoxOrderPositionForRole(boxOrders, 'missing-role'), null);
    assert.equal(getBoxOrderPositionForRole(boxOrders, ''), null);
    assert.equal(getBoxOrderPositionForRole(boxOrders, null), null);
    assert.equal(getBoxOrderPositionForRole(null, 'activities'), null);
    assert.equal(getBoxOrderPositionForRole({}, 'activities'), null);
});

test('moving a role in box orders puts it first in the target box and removes stale entries', () => {
    const role = 'github-notifier@SakibShahariar';
    const boxOrders = {
        left: ['activities', role],
        center: ['dateMenu'],
        right: ['quickSettings', role],
    };
    const moved = moveRoleInBoxOrders(boxOrders, role, 'center');
    assert.equal(moved.changed, true);
    assert.deepEqual(moved.orders, {
        left: ['activities'],
        center: [role, 'dateMenu'],
        right: ['quickSettings'],
    });
    // Input orders are not mutated.
    assert.deepEqual(boxOrders.left, ['activities', role]);

    // Already first in the target box: no change (avoids settings loops).
    const settled = moveRoleInBoxOrders(moved.orders, role, 'center');
    assert.equal(settled.changed, false);
    assert.deepEqual(settled.orders, moved.orders);

    // Missing role is added; unknown targets fall back to right.
    const added = moveRoleInBoxOrders({left: [], center: [], right: ['quickSettings']}, role, 'bogus');
    assert.equal(added.changed, true);
    assert.deepEqual(added.orders.right, [role, 'quickSettings']);
    assert.equal(getBoxOrderPositionForRole(added.orders, role), 'right');

    // Missing/non-array lists are treated as empty.
    const sparse = moveRoleInBoxOrders({left: null}, role, 'left');
    assert.deepEqual(sparse.orders, {left: [role], center: [], right: []});
});

test('moving a role already in the target box preserves its position within the box', () => {
    const role = 'github-notifier@SakibShahariar';
    const boxOrders = {
        left: ['activities', 'netspeed@alynx.one', role],
        center: ['dateMenu'],
        right: ['quickSettings'],
    };
    const preserved = moveRoleInBoxOrders(boxOrders, role, 'left');
    assert.equal(preserved.changed, false);
    assert.deepEqual(preserved.orders, boxOrders);

    // A stale duplicate in another box is removed without moving the role.
    const withDuplicate = moveRoleInBoxOrders(
        {...boxOrders, center: ['dateMenu', role]}, role, 'left');
    assert.equal(withDuplicate.changed, true);
    assert.deepEqual(withDuplicate.orders.left, ['activities', 'netspeed@alynx.one', role]);
    assert.deepEqual(withDuplicate.orders.center, ['dateMenu']);

    // Later duplicates in the target box are dropped, first position kept.
    const withLaterDuplicate = moveRoleInBoxOrders(
        {left: ['activities', role, 'quickSettings', role], center: [], right: []}, role, 'left');
    assert.deepEqual(withLaterDuplicate.orders.left, ['activities', role, 'quickSettings']);
});

test('moving an indicator can insert it at a given index within the panel box', () => {
    class FakeBox {
        constructor() {
            this.children = [];
        }

        insert_child_at_index(child, index) {
            const at = index < 0 ? this.children.length : Math.min(index, this.children.length);
            this.children.splice(at, 0, child);
            child.parent = this;
        }

        remove_child(child) {
            const index = this.children.indexOf(child);
            if (index >= 0) {
                this.children.splice(index, 1);
                child.parent = null;
            }
        }
    }
    class FakeActor {
        constructor(name) {
            this.name = name;
            this.parent = null;
        }

        get_parent() {
            return this.parent;
        }
    }
    const panel = {_leftBox: new FakeBox(), _centerBox: new FakeBox(), _rightBox: new FakeBox()};
    const first = new FakeActor('first');
    const container = new FakeActor('moved');
    panel._rightBox.insert_child_at_index(first, 0);
    panel._rightBox.insert_child_at_index(container, 1);
    const indicator = {container, menu: null};

    assert.equal(moveIndicatorToPanelPosition(indicator, 'left', panel, 1), true);
    panel._leftBox.insert_child_at_index(first, 0);
    // Re-inserting at the requested index places the container there.
    assert.equal(moveIndicatorToPanelPosition(indicator, 'left', panel, 1), false);
    assert.deepEqual(panel._leftBox.children.map(child => child.name), ['first', 'moved']);

    // Invalid indexes fall back to the front of the box.
    const other = new FakeActor('other');
    panel._rightBox.insert_child_at_index(other, 0);
    assert.equal(moveIndicatorToPanelPosition({container: other, menu: null}, 'left', panel, -1), true);
    assert.equal(panel._leftBox.children[0], other);
});
