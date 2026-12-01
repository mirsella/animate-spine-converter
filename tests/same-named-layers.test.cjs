const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Converter } = require('../.scratch/tests/core/Converter.js');
const { SpineImage } = require('../.scratch/tests/spine/SpineImage.js');
const { SpineFormatV4_2_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_2_00.js');
const { ImageUtil } = require('../.scratch/tests/utils/ImageUtil.js');

// The Area Tower single-target ground ring: two layers named alike, each holding one
// half of the ring, the second mirrored (a < 0) beside the first.
const layerName = 'asset_octopus_tower_attack_fx_6';
const half = 'anim_octopus_tower_attack_fx2';
const right = { a: 0.8175, d: 2.3598, tx: 1.75, ty: 138.65 };
const left = { a: -0.8175, d: 2.3598, tx: 1.95, ty: 138.65 };

function instance(libraryItem, matrix) {
    const pose = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0, ...matrix };
    return {
        elementType: 'instance', instanceType: 'symbol', libraryItem, matrix: pose,
        x: pose.tx, y: pose.ty, transformX: pose.tx, transformY: pose.ty,
        transformationPoint: { x: 0, y: 0 }, visible: true,
        colorAlphaPercent: 100, colorRedPercent: 100, colorGreenPercent: 100, colorBluePercent: 100,
        colorAlphaAmount: 0, colorRedAmount: 0, colorGreenAmount: 0, colorBlueAmount: 0
    };
}

function exportSkeleton(t, poses) {
    const oldFileApi = global.FLfile;
    global.FLfile = { exists: () => true };
    t.after(() => { global.FLfile = oldFileApi; });
    t.mock.method(ImageUtil, 'exportLibraryItem', (path) => new SpineImage(path, 50, 148, 1, 0, 0, 0, 0));

    const item = {
        name: half, itemType: 'graphic',
        timeline: { layers: [{ layerType: 'normal', frames: [{ elements: [{ elementType: 'shape' }] }] }] }
    };
    const frameCount = 3;
    const layers = poses.map((matrix) => {
        const layer = { name: layerName, layerType: 'normal', visible: true, frames: [] };
        const element = instance(item, matrix);
        element.layer = layer;
        const key = { startFrame: 0, duration: frameCount, tweenType: 'none', elements: [element] };
        for (let i = 0; i < frameCount; i++) layer.frames[i] = key;
        return layer;
    });
    const timeline = { name: 'octopus_tower_attack_fx_single', frameCount, layers, currentFrame: 0 };
    const root = instance({ name: timeline.name, itemType: 'graphic', timeline });
    const document = { pathURI: 'file:///area_tower.fla', frameRate: 30, getTimeline: () => timeline, selection: [root] };
    const converter = new Converter(document, { imagesExportPath: './images/', mergeShapes: true });
    const [skeleton] = converter.convertSelection();
    return new SpineFormatV4_2_00().convert(skeleton);
}

const ringHalves = (json) => json.slots.filter(({ attachment }) => attachment === half);

test('same-named layers posed apart keep both drawings', (t) => {
    const json = exportSkeleton(t, [right, left]);
    const halves = ringHalves(json);
    assert.equal(halves.length, 2, 'each half of the ring needs its own slot');
    const bones = halves.map(({ bone }) => json.bones.find(({ name }) => name === bone));
    assert.notEqual(bones[0].name, bones[1].name);
    const handedness = bones.map(({ scaleX = 1, scaleY = 1 }) => Math.sign(scaleX * scaleY));
    assert.deepEqual(handedness.sort(), [-1, 1], 'one half is the mirror of the other');
});

test('same-named layers in one pose still share their bone around a split sibling', (t) => {
    const json = exportSkeleton(t, [right, left, right]);
    assert.equal(ringHalves(json).length, 2, 'the two right halves share one slot beside the mirrored half');
});

// Two instances of one symbol in an untweened span, as in the north-east lash: Animate's
// selection can hand back the first instance when the converter asks for the second.
test('an untweened span reads each instance\'s own pose without selecting it', () => {
    const layer = { name: 'octopus_tower_attack_fx_single', layerType: 'normal', visible: true, locked: false, frames: [] };
    const item = { name: half, timeline: { frameCount: 7 } };
    const first = instance(item, { a: 0.316, b: 0.754, c: 2.176, d: -0.913, tx: 100.25, ty: -33.25 });
    const second = instance(item, { a: -0.316, b: -0.754, c: 2.176, d: -0.913, tx: 100.35, ty: -33.05 });
    const span = { startFrame: 7, duration: 8, tweenType: 'none', elements: [first, second] };
    for (const element of span.elements) element.layer = layer;
    for (let i = 7; i < 15; i++) layer.frames[i] = span;
    const timeline = { name: 'octopus_tower_attack_ne_tentacle', layers: [layer], currentFrame: 7 };
    const document = {
        getTimeline: () => timeline,
        selection: [],
        selectNone() { this.selection = []; }
    };
    for (const element of span.elements) {
        Object.defineProperty(element, 'selected', { set() { document.selection = [first]; } });
    }

    const converter = Object.create(Converter.prototype);
    converter._document = document;
    const context = { element: second, frame: span, symbolPath: '', recursionDepth: 1 };
    const live = converter.getLiveTransform(context, 8);
    assert.equal(live.matrix, second.matrix);
});
