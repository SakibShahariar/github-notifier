import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const extensionSource = await readFile(new URL('../extension.js', import.meta.url), 'utf8');
const prefsSource = await readFile(new URL('../prefs.js', import.meta.url), 'utf8');
const schemaSource = await readFile(new URL('../schemas/org.gnome.shell.extensions.github-notifier.gschema.xml', import.meta.url), 'utf8');

test('extension places the indicator in the configured panel box on enable', () => {
    assert.match(extensionSource, /const position = normalizePanelPosition\(this\._settings\.get_string\('panel-position'\)\);\s+Main\.panel\.addToStatusArea\(this\.uuid, this\._indicator, 0, position\)/);
});

test('extension moves the live indicator when panel-position changes and disconnects on disable', () => {
    assert.match(extensionSource, /changed::panel-position', \(\) => \{\s+const newPosition = normalizePanelPosition\(this\._settings\.get_string\('panel-position'\)\);[\s\S]*?moveIndicatorToPanelPosition\(this\._indicator, newPosition, Main\.panel,\s+topBarOrganizerIndex > 0 \? topBarOrganizerIndex : 0\);/);
    assert.match(extensionSource, /this\._settings\?\.disconnect\(this\._panelPositionChangedId\)/);
    assert.ok(extensionSource.indexOf('this._settings?.disconnect(this._panelPositionChangedId)') <
        extensionSource.indexOf('this._indicator?.destroy()'),
    'panel-position handler must be disconnected before the indicator is destroyed');
});

test('preferences expose a Left/Center/Right selector bound to panel-position', () => {
    assert.match(prefsSource, /new Adw\.ComboRow\(\{\s+title: 'Panel position',/);
    assert.match(prefsSource, /model: Gtk\.StringList\.new\(\['Left', 'Center', 'Right'\]\)/);
    assert.match(prefsSource, /selected: PANEL_POSITIONS\.indexOf\(normalizePanelPosition\(settings\.get_string\('panel-position'\)\)\)/);
    assert.match(prefsSource, /const value = PANEL_POSITIONS\[panelPositionRow\.selected\];[\s\S]*?settings\.set_string\('panel-position', value\)/);
    assert.match(prefsSource, /settings\.connect\('changed::panel-position', \(\) => \{[\s\S]*?panelPositionRow\.selected = selected;/);
});

test('panel-position schema key defaults to right', () => {
    assert.match(schemaSource, /<key name="panel-position" type="s">\s*<default>'right'<\/default>/);
});

test('Top Bar Organizer box orders are kept in sync with panel-position', () => {
    assert.match(extensionSource, /Extension\.lookupByUUID\(TOP_BAR_ORGANIZER_UUID\)\?\.\getSettings\(\)/);
    assert.match(extensionSource, /syncTopBarOrganizerBoxOrder\(this\._topBarOrganizerSettings, this\.uuid, newPosition\)/);
    assert.match(extensionSource, /ensureTopBarOrganizerSync\(this\)/);
    assert.match(extensionSource, /syncTopBarOrganizerBoxOrder\(topBarOrganizerSettings, extensionObject\.uuid,/);
    assert.match(extensionSource, /`changed::\$\{box\}-box-order`/);
    assert.match(extensionSource, /getBoxOrderPositionForRole\([\s\S]*?extensionObject\.uuid\)/);
    assert.match(extensionSource, /extensionObject\._settings\.set_string\('panel-position', box\)/);
    // Reverse derivation waits for box-order writes to settle.
    assert.match(extensionSource, /_topBarOrganizerDebounceId = GLib\.timeout_add\(GLib\.PRIORITY_DEFAULT, 500,/);
    assert.match(extensionSource, /GLib\.source_remove\(this\._topBarOrganizerDebounceId\)/);
    // Load-order retry: Top Bar Organizer may enable after this extension.
    assert.match(extensionSource, /_topBarOrganizerRetryId = GLib\.timeout_add_seconds\(GLib\.PRIORITY_DEFAULT, 2,[\s\S]*?ensureTopBarOrganizerSync\(this\)/);
    assert.match(extensionSource, /GLib\.source_remove\(this\._topBarOrganizerRetryId\)/);
});

test('Top Bar Organizer handlers are disconnected on disable before teardown', () => {
    const disconnectIndex = extensionSource.indexOf('this._topBarOrganizerSettings?.disconnect(id)');
    assert.ok(disconnectIndex > 0, 'disable must disconnect Top Bar Organizer handlers');
    assert.ok(disconnectIndex < extensionSource.indexOf('this._indicator?.destroy()'),
        'Top Bar Organizer handlers must be disconnected before the indicator is destroyed');
});
