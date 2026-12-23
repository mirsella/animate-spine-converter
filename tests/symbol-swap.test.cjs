const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Converter } = require('../.scratch/tests/core/Converter.js');
const { SpineImage } = require('../.scratch/tests/spine/SpineImage.js');
const { SpineFormatV4_2_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_2_00.js');
const { ImageUtil } = require('../.scratch/tests/utils/ImageUtil.js');

const idle = 'asset_octopus_tower_tentacle_2_idle';
const attack = 'asset_octopus_tower_tentacle_2_attack';
const boneName = `${idle}2`;
const fps = 30;

function instance(libraryItem, matrix = {}) {
    const pose = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0, ...matrix };
    return {
        elementType: 'instance', instanceType: 'symbol', libraryItem, matrix: pose,
        x: pose.tx, y: pose.ty, transformX: pose.tx, transformY: pose.ty,
        transformationPoint: { x: 0, y: 0 }, visible: true,
        colorAlphaPercent: 100, colorRedPercent: 100, colorGreenPercent: 100, colorBluePercent: 100,
        colorAlphaAmount: 0, colorRedAmount: 0, colorGreenAmount: 0, colorBlueAmount: 0
    };
}

function exportAnimation(t, ...layerSamples) {
    const oldFileApi = global.FLfile;
    global.FLfile = { exists: () => true };
    t.after(() => { global.FLfile = oldFileApi; });
    t.mock.method(ImageUtil, 'exportLibraryItem', (path) => new SpineImage(path, 100, 100, 1, 0, 0, 0, 0));

    const names = new Set(layerSamples.flatMap((samples) => samples.map(({ symbol }) => symbol)));
    const items = Array.from(names, (name) => ({
        name, itemType: 'graphic',
        timeline: { layers: [{ layerType: 'normal', frames: [{ elements: [{ elementType: 'shape' }] }] }] }
    }));
    const layers = layerSamples.map((samples) => {
        const layer = { name: boneName, layerType: 'normal', visible: true, frames: [] };
        for (const { frame, symbol, matrix, tweenType = 'motion', tweenEasing = 0, duration = 1 } of samples) {
            const element = instance(items.find((item) => item.name === symbol), matrix);
            element.layer = layer;
            const key = { startFrame: frame, duration, tweenType, tweenEasing, elements: [element] };
            for (let i = frame; i < frame + duration; i++) {
                layer.frames[i] = key;
            }
        }
        return layer;
    });
    const frameCount = Math.max(...layers.map(({ frames }) => frames.length));
    const timeline = { name: 'octopus_tower_attack', frameCount, layers, currentFrame: 0 };
    const root = instance({ name: timeline.name, itemType: 'graphic', timeline });
    const document = { pathURI: 'file:///area_tower.fla', frameRate: fps, getTimeline: () => timeline, selection: [root] };
    const format = new SpineFormatV4_2_00();
    const converter = new Converter(document, { imagesExportPath: './images/', mergeShapes: true });
    const [skeleton] = converter.convertSelection();
    return format.convert(skeleton).animations.default;
}

// Matrices and library items at the two pose changes in the original Area Tower FLA.
const beforeStrike = { a: 0.908203125, b: -0.0352020263671875, c: 0.003265380859375, d: 0.94879150390625, tx: -26.8, ty: 8.25 };
const strike = { a: 1.12918090820312, b: -0.0809173583984375, tx: -56.7, ty: 36.8 };
const beforeRecovery = { a: 0.796585083007812, b: 0.268539428710938, d: 1.0955810546875, tx: -42.7, ty: 24.6 };
const recovery = { a: 0.671340942382812, b: -0.649139404296875, c: 0.632781982421875, d: 0.729476928710938, tx: -36.25, ty: 9 };

test('the Area Tower artwork and pose swap together at strike and recovery', (t) => {
    const samples = Array.from({ length: 22 }, (_, frame) => {
        if (frame < 7) return { frame, symbol: idle, matrix: beforeStrike };
        if (frame < 20) return { frame, symbol: attack, matrix: frame === 7 ? strike : beforeRecovery };
        return { frame, symbol: idle, matrix: recovery };
    });
    // Different poses on the same symbol still blend into the last folded key.
    samples[5].matrix = { ...beforeStrike, tx: -23.7, ty: 7.25 };
    const animation = exportAnimation(t, samples);
    assert.deepEqual(Object.keys(animation.bones), [boneName]);
    for (const type of ['rotate', 'translate', 'scale', 'shear']) {
        const keys = animation.bones[boneName][type];
        assert.deepEqual(keys.filter(({ curve }) => curve === 'stepped').map(({ time }) => Math.round(time * fps)), [6, 19], type);
    }

    const attachments = animation.slots[`${boneName}_slot`].attachment;
    for (const { frame, symbol } of samples) {
        const key = attachments.findLast(({ time }) => Math.round(time * fps) <= frame);
        assert.equal(key.name, symbol, `visible artwork at frame ${frame}`);
    }

    const translation = animation.bones[boneName].translate;
    const folded = translation.find(({ time }) => Math.round(time * fps) === 6);
    const extended = translation.find(({ time }) => Math.round(time * fps) === 7);
    const halfwayY = folded.curve === 'stepped' ? folded.y : (folded.y + extended.y) / 2;
    assert.equal(halfwayY, 0, 'the old artwork must still use the folded transform at 60 fps');
    assert.equal(extended.y, -28.55, 'the strike still reaches its authored pose');
});

test('a sparse classic tween retains its ease up to the next sampled pose', (t) => {
    const animation = exportAnimation(t, [
        { frame: 0, symbol: idle, matrix: beforeStrike, tweenType: 'classic', tweenEasing: 60, duration: 6 },
        { frame: 6, symbol: attack, matrix: strike, tweenType: 'none' }
    ]);
    const [outgoing] = animation.bones[boneName].translate;
    assert.ok(Array.isArray(outgoing.curve), 'do not replace a multi-frame ease with a held pose');
});

for (const [finalSymbol, earlierSymbol, expectedCurve] of [
    [idle, attack, undefined],
    [attack, idle, 'stepped']
]) {
    test(`a same-named top layer ${finalSymbol === attack ? 'adds' : 'cancels'} the swap`, (t) => {
        const samples = (symbol) => [
            { frame: 0, symbol: idle, matrix: beforeStrike },
            { frame: 1, symbol, matrix: strike }
        ];
        const animation = exportAnimation(t, samples(finalSymbol), samples(earlierSymbol));
        assert.deepEqual(Object.keys(animation.bones), [boneName], 'both layers write the same bone');
        const [outgoing] = animation.bones[boneName].translate;
        assert.equal(outgoing.curve, expectedCurve);
    });
}

const clipFrames = (animation) => Math.max(0, ...[...Object.values(animation.bones ?? {}), ...Object.values(animation.slots ?? {})]
    .flatMap((group) => Object.values(group)).flat().map(({ time = 0 }) => time * fps));

test('a loop shows its last frame for a full frame, as Animate does', (t) => {
    const animation = exportAnimation(t, Array.from({ length: 16 }, (_, frame) => (
        { frame, symbol: idle, matrix: { tx: frame * 10 } }
    )));
    assert.equal(Math.round(clipFrames(animation) * 1000) / 1000, 16);
    const keys = animation.bones[boneName].translate;
    const [last, hold] = keys.slice(-2);
    assert.equal(Math.round(last.time * fps), 15);
    assert.deepEqual([hold.x, hold.y], [last.x, last.y], 'the added frame holds the last pose');
});

test('a single still frame stays a zero-length pose', (t) => {
    assert.equal(clipFrames(exportAnimation(t, [{ frame: 0, symbol: idle, matrix: { tx: 10 } }])), 0);
});
