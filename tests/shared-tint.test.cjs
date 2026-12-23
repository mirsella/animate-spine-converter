const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Converter } = require('../.scratch/tests/core/Converter.js');
const { ConverterColor } = require('../.scratch/tests/core/ConverterColor.js');
const { SpineAnimation } = require('../.scratch/tests/spine/SpineAnimation.js');
const { SpineAnimationHelper } = require('../.scratch/tests/spine/SpineAnimationHelper.js');
const { SpineImage } = require('../.scratch/tests/spine/SpineImage.js');
const { SpineFormatV3_8_99 } = require('../.scratch/tests/spine/formats/SpineFormatV3_8_99.js');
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
    const green = { name: 'green', layerType: 'normal', visible: true };
    const frame = (layer, startFrame, duration, tweenType, color) => ({
        startFrame, duration, tweenType, elements: [{ ...instance(art, color), layer }]
    });
    const pink = frame(still, 0, 3, 'none', { colorMode: 'advanced', colorGreenPercent: 50 });
    still.frames = [pink, pink, pink];
    // Animate Tint: 60% #33ff00 on shaded art.
    const tinted = frame(green, 0, 3, 'none', {
        colorMode: 'tint', colorRedPercent: 40, colorGreenPercent: 40, colorBluePercent: 40,
        colorRedAmount: 31, colorGreenAmount: 153
    });
    green.frames = [tinted, tinted, tinted];
    const start = frame(pulse, 0, 2, 'motion', { colorMode: 'advanced', colorBluePercent: 0 });
    pulse.frames = [start, start, frame(pulse, 2, 1, 'none', {})];
    const timeline = {
        name: 'sparks', layers: [still, pulse, green], frameCount: 3, currentFrame: 0,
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
    assert.equal(slots.still_slot.dark, undefined);
    assert.equal(slots.green_slot.attachment, 'spark');
    assert.equal(slots.green_slot.color, '85ff66ff');
    assert.equal(slots.green_slot.dark, '1f9900');
    assert.equal(data.animations.default.slots.green_slot.rgba2, undefined);
    assert.equal(slots.pulse_slot.dark, '000000');
    const keys = data.animations.default.slots.pulse_slot.rgba2;
    assert.deepEqual(keys.map(k => [k.light, k.dark]), [
        ['ffff00ff', '000000'], ['2075dc89', '2000dc'], ['ffffffff', '000000'], ['ffffffff', '000000']
    ], 'the last color is held for its own frame');
    assert.deepEqual(new SpineFormatV3_8_99().convert(skeleton).animations.default.slots.pulse_slot.twoColor, keys);
});

test('a brightness effect inside a nested symbol dims red, green and blue alike', (t) => {
    const oldFileApi = global.FLfile;
    global.FLfile = { exists: () => true };
    t.after(() => { global.FLfile = oldFileApi; });
    t.mock.method(ImageUtil, 'exportLibraryItem', (path) => new SpineImage(path, 64, 64, 1, 0, 0, 0, 0));
    const held = (name, element) => {
        const layer = { name, layerType: 'normal', visible: true };
        const frame = { startFrame: 0, duration: 2, tweenType: 'none', elements: [{ ...element, layer }] };
        layer.frames = [frame, frame];
        return { name, layers: [layer], frameCount: 2, currentFrame: 0, setSelectedLayers() {}, setSelectedFrames() {} };
    };
    const art = { name: 'dust_art', itemType: 'graphic', timeline: {
        layers: [{ layerType: 'normal', frames: [{ elements: [{ elementType: 'shape' }] }] }]
    } };
    // Animate reports Brightness -34% as a 66% multiplier on every color channel.
    const puff = { name: 'puff', itemType: 'graphic', timeline: held('puff', instance(art, {
        colorMode: 'brightness', colorRedPercent: 66, colorGreenPercent: 66, colorBluePercent: 66
    })) };
    const death = { name: 'death', itemType: 'graphic', timeline: held('death', instance(puff)) };
    let timeline = death.timeline;
    const document = {
        pathURI: 'file:///death.fla', frameRate: 30, getTimeline: () => timeline, selection: [instance(death)],
        library: {
            itemExists: (name) => name === puff.name,
            editItem() { timeline = puff.timeline; }
        },
        exitEditMode() { timeline = death.timeline; }, selectNone() {}
    };
    const [skeleton] = new Converter(document, { imagesExportPath: './images/', mergeShapes: true }).convertSelection();
    const data = new SpineFormatV4_2_00().convert(skeleton);
    const colors = [
        ...data.slots.map(slot => slot.color),
        ...Object.values(data.animations.default.slots).flatMap(slot => (slot.rgba ?? []).map(key => key.color))
    ].filter(color => color && color !== 'ffffffff');
    assert.ok(colors.length > 0);
    assert.deepEqual([...new Set(colors)], ['a8a8a8ff']);
});

test('a nested tint transforms the child black point before applying the parent effect', () => {
    const outer = instance({}, { colorRedPercent: 50, colorRedAmount: 20, colorAlphaPercent: 50 });
    const inner = instance({}, { colorRedPercent: 0, colorRedAmount: 100 });
    const color = new ConverterColor().blend(outer).blend(inner);
    assert.deepEqual(color.merge(), { light: '46ffff7f', dark: '460000' });
});

test('a fade to white keeps its changing black point, channel curves and final hold', () => {
    const animation = new SpineAnimation();
    const slot = { name: 'white', color: 'ffffffff' };
    const apply = (time, dark) => SpineAnimationHelper.applySlotAnimation(animation, slot,
        { frame: { tweenType: 'none' } }, { light: 'ffffffff', dark }, time);
    apply(1, '000000');
    apply(3, 'ffffff');
    animation.slots[0].findTimeline('color').frames[0].curve = { cx1: 0.25, cy1: 0, cx2: 0.75, cy2: 1 };
    animation.extendToTime(4);
    const keys = new SpineFormatV4_2_00().convertAnimation(animation).slots.white.rgba2;
    assert.equal(keys[0].curve.length, 28);
    assert.deepEqual(keys[0].curve.slice(0, 4), [1.5, 1, 2.5, 1]);
    assert.deepEqual(keys[0].curve.slice(-4), [1.5, 0, 2.5, 1]);
    assert.equal(keys[1].curve, 'stepped');
    assert.deepEqual(keys[2], { time: 4, light: 'ffffffff', dark: 'ffffff' });
});

test('opacity alone uses ordinary slot color keys', () => {
    const animation = new SpineAnimation();
    const slot = { name: 'fade', color: 'ffffffff' };
    SpineAnimationHelper.applySlotAnimation(animation, slot, { frame: null },
        { light: 'ffffff80', dark: '000000' }, 0);
    assert.deepEqual(new SpineFormatV4_2_00().convertAnimation(animation).slots.fade,
        { rgba: [{ time: 0, color: 'ffffff80' }] });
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
