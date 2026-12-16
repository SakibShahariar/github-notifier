import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const extensionSource = await readFile(new URL('../extension.js', import.meta.url), 'utf8');
const prefsSource = await readFile(new URL('../prefs.js', import.meta.url), 'utf8');
const schemaSource = await readFile(new URL('../schemas/org.gnome.shell.extensions.github-notifier.gschema.xml', import.meta.url), 'utf8');

test('extension places the indicator in the configured panel box on enable', () => {
    assert.match(extensionSource, /Main\.panel\.addToStatusArea\(this\.uuid, this\._indicator, 0,\s+normalizePanelPosition\(this\._settings\.get_string\('panel-position'\)\)\)/);
});

test('extension moves the live indicator when panel-position changes and disconnects on disable', () => {
    assert.match(extensionSource, /changed::panel-position', \(\) => \{\s+moveIndicatorToPanelPosition\(this\._indicator,\s+this\._settings\.get_string\('panel-position'\), Main\.panel\);/);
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
