import assert from 'node:assert/strict';
import test from 'node:test';

import {
    clearGithubToken,
    clearLegacyTokenSetting,
    getSecretAttributes,
    hasLegacyTokenForDifferentHost,
    loadGithubToken,
    lookupWithSecretTool,
    lookupWithFallbackRecovery,
    lookupWithSessionRecovery,
    normalizeSecretHost,
    secretToolArguments,
    storeGithubToken,
} from '../secret-store.js';

function makeSettings({host = 'api.github.com', token = ''} = {}) {
    const strings = {'github-host': host, 'github-token': token, 'legacy-token-host': ''};
    const integers = {'token-generation': 0};
    return {
        get_string(key) { return strings[key] ?? ''; },
        set_string(key, value) { strings[key] = value; return true; },
        get_int(key) { return integers[key] ?? 0; },
        set_int(key, value) { integers[key] = value; return true; },
        strings,
        integers,
    };
}

test('normalizes API host lookup identity without including a token', () => {
    assert.equal(normalizeSecretHost(' API.GITHUB.COM/// '), 'api.github.com');
    assert.equal(normalizeSecretHost('GIT.EXAMPLE.COM/enterprise/api/v3/'), 'git.example.com/enterprise/api/v3');
    assert.deepEqual(getSecretAttributes('API.GITHUB.COM'), {
        application: 'github-notifier@SakibShahariar',
        'api-host': 'api.github.com',
    });
    assert.equal(JSON.stringify(getSecretAttributes('api.github.com')).includes('ghp_'), false);
});

test('migrates a legacy token and clears plaintext only after successful storage', async () => {
    const settings = makeSettings({token: 'legacy-token'});
    const events = [];
    const api = {
        async lookup(host) { events.push(['lookup', host]); return ''; },
        async store(host, token) { events.push(['store', host, token]); },
    };
    const result = await loadGithubToken(settings, api);
    assert.equal(result.token, 'legacy-token');
    assert.equal(result.source, 'secret-service');
    assert.equal(result.migrated, true);
    assert.equal(settings.get_string('github-token'), '');
    assert.deepEqual(events, [['lookup', 'api.github.com'], ['store', 'api.github.com', 'legacy-token']]);
});

test('preserves the legacy token when migration storage fails', async () => {
    const settings = makeSettings({token: 'legacy-token'});
    const api = {async lookup() { return ''; }, async store() { throw new Error('locked'); }};
    const result = await loadGithubToken(settings, api);
    assert.equal(result.token, 'legacy-token');
    assert.equal(result.source, 'legacy');
    assert.match(result.warning, /retained/);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});

test('preserves and uses the legacy token when Secret Service lookup is unavailable', async () => {
    const settings = makeSettings({token: 'legacy-token'});
    const result = await loadGithubToken(settings, {async lookup() { throw new Error('service unavailable'); }});
    assert.equal(result.token, 'legacy-token');
    assert.equal(result.source, 'legacy');
    assert.match(result.warning, /unavailable/);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});

test('uses an existing Secret Service token and repairs interrupted migration cleanup', async () => {
    const settings = makeSettings({token: 'legacy-token'});
    const api = {
        async lookup(host) { assert.equal(host, 'api.github.com'); return 'secret-token'; },
        async store() { assert.fail('must not overwrite an existing secret'); },
    };
    const result = await loadGithubToken(settings, api);
    assert.equal(result.token, 'secret-token');
    assert.equal(result.source, 'secret-service');
    assert.equal(settings.get_string('github-token'), '');
});

test('does not bind a legacy token to an invalid configured API host', async () => {
    const settings = makeSettings({host: 'https://evil.example', token: 'legacy-token'});
    let lookedUp = false;
    const api = {
        async lookup() { lookedUp = true; return ''; },
        async store() { assert.fail('must not store a token for an invalid host'); },
    };
    await assert.rejects(loadGithubToken(settings, api), /Enter a hostname|Invalid API host/);
    assert.equal(lookedUp, false);
    assert.equal(settings.get_string('legacy-token-host'), '');
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});

test('does not pretend a missing secret service means a credential exists', async () => {
    await assert.rejects(loadGithubToken(makeSettings(), {
        async lookup() { throw new Error('missing service'); },
    }), /Secret Service is unavailable/);
});

test('reports no credential when Secret Service has no saved token', async () => {
    // An empty result is also what a locked collection or a stale libsecret
    // session produces; it carries no warning, so callers must not treat
    // "no warning" as "never retry the lookup" (see poll-controller).
    const result = await loadGithubToken(makeSettings(), {
        async lookup() { return ''; },
    });
    assert.equal(result.token, '');
    assert.equal(result.source, 'none');
    assert.equal(result.warning, '');
});

test('new tokens are never stored through the legacy settings key', async () => {
    const calls = [];
    const api = {async store(host, token) { calls.push([host, token]); }};
    await storeGithubToken('GIT.EXAMPLE.COM/api/v3/', 'new-token', api);
    assert.deepEqual(calls, [['GIT.EXAMPLE.COM/api/v3/', 'new-token']]);
    await assert.rejects(storeGithubToken('api.github.com', '   ', api), /non-empty/);
    await assert.rejects(storeGithubToken('https://evil.example', 'token', api), /Enter a hostname|Invalid API host/);
    assert.deepEqual(calls, [['GIT.EXAMPLE.COM/api/v3/', 'new-token']]);
});

test('removal is scoped to the selected API host', async () => {
    const calls = [];
    const api = {async clear(host) { calls.push(host); return true; }};
    assert.equal(await clearGithubToken('git.example.com/api/v3', api), true);
    assert.deepEqual(calls, ['git.example.com/api/v3']);
});

test('reports when legacy plaintext cleanup is not writable', () => {
    const settings = makeSettings({token: 'legacy-token'});
    settings.set_string = () => false;
    assert.equal(clearLegacyTokenSetting(settings), false);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});

test('treats an already-empty legacy setting as successfully cleared', () => {
    const settings = makeSettings();
    settings.set_string = () => assert.fail('must not write when no legacy token exists');
    assert.equal(clearLegacyTokenSetting(settings), true);
});


test('uses the stored token and reports failed cleanup after an interrupted migration', async () => {
    const settings = makeSettings({token: 'legacy-token'});
    settings.set_string = (key, value) => {
        if (key === 'github-token' && value === '')
            return false;
        settings.strings[key] = value;
        return true;
    };
    const api = {
        async lookup() { return 'secret-token'; },
        async store() { assert.fail('must not rewrite an existing secret'); },
    };

    const result = await loadGithubToken(settings, api);
    assert.equal(result.token, 'secret-token');
    assert.equal(result.source, 'secret-service');
    assert.match(result.warning, /legacy setting could not be cleared/);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});

test('reports successful storage but preserves the legacy token when migration cleanup fails', async () => {
    const settings = makeSettings({token: 'legacy-token'});
    settings.set_string = (key, value) => {
        if (key === 'github-token' && value === '')
            return false;
        settings.strings[key] = value;
        return true;
    };
    const api = {
        async lookup() { return ''; },
        async store(host, token) {
            assert.equal(host, 'api.github.com');
            assert.equal(token, 'legacy-token');
        },
    };

    const result = await loadGithubToken(settings, api);
    assert.equal(result.token, 'legacy-token');
    assert.equal(result.source, 'legacy');
    assert.match(result.warning, /stored, but the legacy setting could not be cleared/);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});


test('binds a legacy token to its first configured host and refuses cross-host fallback', async () => {
    const settings = makeSettings({host: 'api.github.com', token: 'legacy-token'});
    const api = {async lookup() { throw new Error('keyring locked'); }, async store() { assert.fail('must not migrate while lookup failed'); }};
    const first = await loadGithubToken(settings, api);
    assert.equal(first.token, 'legacy-token');
    assert.equal(settings.get_string('legacy-token-host'), 'api.github.com');

    settings.set_string('github-host', 'git.example.com/api/v3');
    await assert.rejects(loadGithubToken(settings, api), /refusing to send it to git\.example\.com\/api\/v3/);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
    assert.equal(settings.get_string('legacy-token-host'), 'api.github.com');
});

test('refuses to migrate a legacy token to a different host even when Secret Service is available', async () => {
    const settings = makeSettings({host: 'git.example.com/api/v3', token: 'legacy-token'});
    settings.set_string('legacy-token-host', 'api.github.com');
    let stored = false;
    const api = {async lookup() { return ''; }, async store() { stored = true; }};
    await assert.rejects(loadGithubToken(settings, api), /bound to api\.github\.com, not git\.example\.com\/api\/v3/);
    assert.equal(stored, false);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});


test('does not clear a legacy token when removing a different host credential', () => {
    const settings = makeSettings({host: 'git.example.com/api/v3', token: 'old-host-token'});
    settings.set_string('legacy-token-host', 'api.github.com');
    assert.equal(clearLegacyTokenSetting(settings, 'git.example.com/api/v3'), false);
    assert.equal(settings.get_string('github-token'), 'old-host-token');
    assert.equal(settings.get_string('legacy-token-host'), 'api.github.com');
});


test('refuses to use an unscoped legacy token if host binding cannot be persisted', async () => {
    const settings = makeSettings({host: 'git.example.com/api/v3', token: 'legacy-token'});
    const originalSet = settings.set_string;
    settings.set_string = (key, value) => key === 'legacy-token-host' ? false : originalSet(key, value);
    let lookedUp = false;
    const api = {async lookup() { lookedUp = true; return ''; }, async store() { assert.fail('must not store an unbound token'); }};
    await assert.rejects(loadGithubToken(settings, api), /Could not safely bind the existing legacy token/);
    assert.equal(lookedUp, false);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
});

test('clears the host-binding marker after clearing a same-host legacy token', () => {
    const settings = makeSettings({host: 'api.github.com', token: 'legacy-token'});
    settings.set_string('legacy-token-host', 'API.GITHUB.COM/');
    assert.equal(clearLegacyTokenSetting(settings, 'api.github.com'), true);
    assert.equal(settings.get_string('github-token'), '');
    assert.equal(settings.get_string('legacy-token-host'), '');
});


test('does not clear an unscoped legacy token from a host-specific removal/save action', () => {
    const settings = makeSettings({host: 'git.example.com/api/v3', token: 'legacy-token'});
    assert.equal(clearLegacyTokenSetting(settings, 'git.example.com/api/v3'), false);
    assert.equal(settings.get_string('github-token'), 'legacy-token');
    assert.equal(settings.get_string('legacy-token-host'), '');
});


test('does not report a stale host marker as a retained legacy token after plaintext cleanup', () => {
    const settings = makeSettings({host: 'git.example.com/api/v3'});
    settings.set_string('legacy-token-host', 'api.github.com');
    assert.equal(hasLegacyTokenForDifferentHost(settings, 'git.example.com/api/v3'), false);
    settings.set_string('github-token', 'legacy-token');
    assert.equal(hasLegacyTokenForDifferentHost(settings, 'git.example.com/api/v3'), true);
    assert.equal(hasLegacyTokenForDifferentHost(settings, 'API.GITHUB.COM/'), false);
});


test('retries a Secret Service lookup once after disconnecting the cached proxy', async () => {
    const calls = [];
    let disconnects = 0;
    const lookup = async host => {
        calls.push(host);
        if (calls.length === 1)
            throw new Error('The session /org/freedesktop/secrets/session/s0 does not exist');
        return 'secret-token';
    };
    const result = await lookupWithSessionRecovery(lookup, () => { disconnects += 1; }, 'api.github.com');
    assert.equal(result, 'secret-token');
    assert.deepEqual(calls, ['api.github.com', 'api.github.com']);
    assert.equal(disconnects, 1);
});


test('reports the original lookup error when the retry after disconnect also fails', async () => {
    const failure = new Error('keyring offline');
    let disconnects = 0;
    await assert.rejects(
        lookupWithSessionRecovery(async () => { throw failure; }, () => { disconnects += 1; }, 'api.github.com'),
        error => error === failure,
    );
    assert.equal(disconnects, 1);
});


test('secret-tool arguments are shell-free, host-scoped, and carry no token', () => {
    assert.deepEqual(secretToolArguments('API.GITHUB.COM///'), [
        'secret-tool', 'lookup',
        'application', 'github-notifier@SakibShahariar',
        'api-host', 'api.github.com',
    ]);
});


function makeSubprocessEnv({successful = true, stdout = 'fallback-token\n', stderr = ''} = {}) {
    const GLib = {
        PRIORITY_DEFAULT: 0,
        SOURCE_REMOVE: false,
        timeout_add_seconds() { return 1; },
        source_remove() {},
    };
    const Gio = {
        SubprocessFlags: {STDOUT_PIPE: 1, STDERR_PIPE: 2},
        Subprocess: {
            new(argv, flags) {
                assert.deepEqual(argv, secretToolArguments('api.github.com'));
                assert.equal(flags, 3);
                return {
                    communicate_async(_stdin, _cancellable, callback) {
                        callback(this, 'result');
                    },
                    communicate_finish() {
                        const bytes = text => ({toArray: () => new TextEncoder().encode(text)});
                        return [true, bytes(stdout), bytes(stderr)];
                    },
                    get_successful() { return successful; },
                };
            },
        },
    };
    return {GLib, Gio};
}


test('secret-tool fallback returns the trimmed credential from stdout', async () => {
    const {GLib, Gio} = makeSubprocessEnv();
    assert.equal(await lookupWithSecretTool('api.github.com', GLib, Gio), 'fallback-token');
});


test('secret-tool fallback reports failure details from stderr', async () => {
    const {GLib, Gio} = makeSubprocessEnv({successful: false, stderr: 'No such secret\n'});
    await assert.rejects(lookupWithSecretTool('api.github.com', GLib, Gio), /No such secret/);
});


test('secret-tool fallback rejects when the helper binary is missing', async () => {
    const {GLib} = makeSubprocessEnv();
    const Gio = {SubprocessFlags: {STDOUT_PIPE: 1, STDERR_PIPE: 2}, Subprocess: {new() { throw new Error('not found'); }}};
    await assert.rejects(lookupWithSecretTool('api.github.com', GLib, Gio), /not found/);
});


test('fallback recovery returns a primary token without calling the fallback', async () => {
    let fallbackCalls = 0;
    const result = await lookupWithFallbackRecovery(
        async () => 'primary-token',
        async () => { fallbackCalls += 1; return 'fallback-token'; },
        'api.github.com',
    );
    assert.equal(result, 'primary-token');
    assert.equal(fallbackCalls, 0);
});


test('fallback recovery cross-checks an empty primary result', async () => {
    // A stale libsecret proxy can resolve empty without contacting the
    // current Secret Service daemon; the fresh-process fallback must be
    // consulted even though the primary lookup did not throw.
    const result = await lookupWithFallbackRecovery(
        async () => '',
        async host => {
            assert.equal(host, 'api.github.com');
            return 'fallback-token';
        },
        'api.github.com',
    );
    assert.equal(result, 'fallback-token');
});


test('fallback recovery stays empty when the fallback also finds nothing', async () => {
    const result = await lookupWithFallbackRecovery(
        async () => '',
        async () => { throw new Error('No such secret'); },
        'api.github.com',
    );
    assert.equal(result, '');
});


test('fallback recovery uses the fallback when the primary lookup throws', async () => {
    const result = await lookupWithFallbackRecovery(
        async () => { throw new Error('session does not exist'); },
        async () => 'fallback-token',
        'api.github.com',
    );
    assert.equal(result, 'fallback-token');

    const fallbackFailure = new Error('helper unavailable');
    await assert.rejects(
        lookupWithFallbackRecovery(
            async () => { throw new Error('session does not exist'); },
            async () => { throw fallbackFailure; },
            'api.github.com',
        ),
        error => error === fallbackFailure,
    );
});


test('does not disconnect after success or retry without a disconnect hook', async () => {
    let calls = 0;
    assert.equal(
        await lookupWithSessionRecovery(
            async () => { calls += 1; return 'token'; },
            () => assert.fail('must not disconnect after a successful lookup'),
            'api.github.com',
        ),
        'token',
    );
    assert.equal(calls, 1);

    await assert.rejects(
        lookupWithSessionRecovery(async () => { calls += 1; throw new Error('offline'); }, undefined, 'api.github.com'),
        /offline/,
    );
    assert.equal(calls, 2);
});
