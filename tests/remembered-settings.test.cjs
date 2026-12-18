const assert = require('node:assert/strict');
const { test } = require('node:test');
const { SettingsFile } = require('../.scratch/tests/utils/SettingsFile.js');

const CONFIG_URI = 'file:///config/';
const SETTINGS_URI = CONFIG_URI + SettingsFile.FILE_NAME;

// Runs the exporter's entry script against a stubbed Animate. The document has nothing
// selected, so an accepted dialog ends the run right after the settings are applied.
function runExport(files, dialog) {
    const panels = [];
    global.FLfile = {
        exists: (uri) => files.has(uri),
        read: (uri) => files.get(uri),
        write: (uri, text) => { files.set(uri, text); return true; }
    };
    global.fl = {
        configURI: CONFIG_URI,
        showIdleMessage() {},
        trace() {},
        outputPanel: { clear() {}, trace() {} },
        getDocumentDOM: () => ({
            pathURI: 'file:///work/clip.fla',
            selection: [],
            getTimeline: () => ({ currentFrame: 0, layers: [] })
        }),
        xmlPanelFromString(xml) {
            panels.push(xml);
            return dialog;
        }
    };
    const entry = require.resolve('../.scratch/tests/index.js');
    delete require.cache[entry];
    require(entry);
    return panels;
}

const accepted = (fields) => Object.assign({
    dismiss: 'accept',
    rasterExportScale: '1',
    rootScaleMultiplier: '1',
    exportImages: 'true',
    exportShapes: 'true',
    mergeImages: 'true',
    mergeShapes: 'true',
    transformRootBone: 'false',
    mergeSkeletons: 'false',
    mergeSkeletonsRootBone: 'false',
    verboseDebugLogs: 'false'
}, fields);

const cancelled = { dismiss: 'cancel' };

test('the first export offers the defaults', () => {
    const [panel] = runExport(new Map(), cancelled);
    assert.match(panel, /id="rootScaleMultiplier" value="1"/);
});

test('the next export offers the settings of the last accepted one', () => {
    const files = new Map();
    runExport(files, accepted({ rootScaleMultiplier: '2', mergeImages: 'false', verboseDebugLogs: 'true' }));

    const saved = SettingsFile.parse(files.get(SETTINGS_URI));
    assert.equal(saved.rootScaleMultiplier, '2');
    assert.equal(saved.mergeImages, 'false');
    assert.ok(!('verboseDebugLogs' in saved), 'slow debug logs are opted into per run');

    const [panel] = runExport(files, cancelled);
    assert.match(panel, /id="rootScaleMultiplier" value="2"/);
    assert.match(panel, /id="mergeImages" label="[^"]*" checked="false"/);
    assert.match(panel, /id="verboseDebugLogs" label="[^"]*" checked="false"/);
});

test('a cancelled dialog keeps the saved settings', () => {
    const files = new Map([[SETTINGS_URI, 'rootScaleMultiplier=2\n']]);
    runExport(files, cancelled);
    assert.equal(files.get(SETTINGS_URI), 'rootScaleMultiplier=2\n');
});

test('an invalid saved value falls back to the default', () => {
    const files = new Map([[SETTINGS_URI, 'rootScaleMultiplier=abc\nmergeImages=maybe\n']]);
    const [panel] = runExport(files, cancelled);
    assert.match(panel, /id="rootScaleMultiplier" value="1"/);
    assert.match(panel, /id="mergeImages" label="[^"]*" checked="true"/);
});

test('the settings file survives Windows line endings', () => {
    assert.deepEqual(
        SettingsFile.parse('rootScaleMultiplier=2\r\nmergeImages=false\r\n'),
        { rootScaleMultiplier: '2', mergeImages: 'false' }
    );
});
