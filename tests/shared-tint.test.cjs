const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Converter } = require('../.scratch/tests/core/Converter.js');
const { SpineImage } = require('../.scratch/tests/spine/SpineImage.js');
const { SpineFormatV4_2_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_2_00.js');
const { ImageUtil } = require('../.scratch/tests/utils/ImageUtil.js');

function instance(libraryItem, color = {}) {
    return {
        elementType: 'instance', instanceType: 'symbol', libraryItem, visible: true,
        matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        x: 0, y: 0, transformX: 0, transformY: 0, transformationPoint: { x: 0, y: 0 },
        colorMode: 'none',
        colorAlphaPercent: 100, colorRedPercent: 100, colorGreenPercent: 100, colorBluePercent: 100,
        colorAlphaAmount: 0, colorRedAmount: 0, colorGreenAmount: 0, colorBlueAmount: 0,
        ...color
    };
}

test('one Library drawing keeps distinct instance colors and the sampled tint during a tween', (t) => {
    const oldFileApi = global.FLfile;
    global.FLfile = { exists: () => true };
    t.after(() => { global.FLfile = oldFileApi; });
    const images = t.mock.method(ImageUtil, 'exportLibraryItem',
        (path) => new SpineImage(path, 64, 64, 1, 0, 0, 0, 0));
    const art = { name: 'spark', itemType: 'graphic', timeline: {
        layers: [{ layerType: 'normal', frames: [{ elements: [{ elementType: 'shape' }] }] }]
    } };
    const still = { name: 'still', layerType: 'normal', visible: true };
    const pulse = { name: 'pulse', layerType: 'normal', visible: true };
    const frame = (layer, startFrame, duration, tweenType, color) => ({
        startFrame, duration, tweenType, elements: [{ ...instance(art, color), layer }]
    });
    const pink = frame(still, 0, 3, 'none', { colorMode: 'advanced', colorGreenPercent: 50 });
    still.frames = [pink, pink, pink];
    const start = frame(pulse, 0, 2, 'motion', { colorMode: 'advanced', colorBluePercent: 0 });
    pulse.frames = [start, start, frame(pulse, 2, 1, 'none', {})];
    const timeline = {
        name: 'spark_pair', layers: [still, pulse], frameCount: 3, currentFrame: 0,
        setSelectedLayers() {}, setSelectedFrames() {},
        convertToKeyframes() {
            pulse.frames[1] = frame(pulse, 1, 1, 'none', {
                colorMode: 'advanced', colorRedPercent: 0, colorRedAmount: 32,
                colorGreenPercent: 50, colorGreenAmount: -10, colorBluePercent: 0, colorBlueAmount: 220,
                colorAlphaPercent: 50, colorAlphaAmount: 10
            });
        }
    };
    const root = instance({ name: timeline.name, itemType: 'graphic', timeline });
    const document = { pathURI: 'file:///spark.fla', frameRate: 30, getTimeline: () => timeline, selection: [root] };
    const converter = new Converter(document, { imagesExportPath: './images/', mergeShapes: true });
    const [skeleton] = converter.convertSelection();
    const data = new SpineFormatV4_2_00().convert(skeleton);
    assert.equal(images.mock.callCount(), 1);
    const slots = Object.fromEntries(data.slots.map(slot => [slot.name, slot]));
    assert.equal(slots.still_slot.attachment, 'spark');
    assert.equal(slots.pulse_slot.attachment, 'spark');
    assert.equal(slots.still_slot.color, 'ff7fffff');
    assert.deepEqual(data.animations.default.slots.pulse_slot.rgba.map(k => k.color),
        ['ffff00ff', '2075dc89', 'ffffffff']);
});

test('a nested tween keeps the second tint when the two instances have the same Library name', () => {
    const art = { name: 'spark' };
    const layer = { name: 'pair', visible: true, locked: false };
    const second = { ...instance(art), layer };
    const span = { startFrame: 0, duration: 2, tweenType: 'motion', elements: [instance(art), second] };
    layer.frames = [span, span];
    const timeline = {
        name: 'nested', layers: [layer], setSelectedLayers() {}, setSelectedFrames() {},
        convertToKeyframes() {
            layer.frames[1] = { startFrame: 1, elements: [
                instance(art, { colorMode: 'advanced', colorBluePercent: 0 }),
                instance(art, { colorMode: 'advanced', colorBluePercent: 40, colorGreenAmount: -90 })
            ] };
        }
    };
    const document = {
        pathURI: 'file:///spark.fla', getTimeline: () => timeline, selectNone() {},
        // Force Animate's keyframe sampling path when direct selection fails.
        get selection() { return []; }, set selection(_) {}
    };
    const converter = new Converter(document, {});
    const sample = converter.getLiveTransform({ element: second, frame: span, symbolPath: 'nested' }, 1);
    assert.equal(sample.color.bluePercent, 40);
    assert.equal(sample.color.greenAmount, -90);
});
