const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ConverterContextGlobal } = require('../.scratch/tests/core/ConverterContextGlobal.js');
const { SpineSkeleton } = require('../.scratch/tests/spine/SpineSkeleton.js');

function root(config, skeleton, name = 'barrel') {
    const element = {
        elementType: 'instance', instanceType: 'symbol',
        libraryItem: { name, itemType: 'graphic', timeline: { layers: [] } },
        matrix: { a: 2, b: 0, c: 0, d: 3, tx: 80, ty: 70 },
        x: 80, y: 70, transformX: 80, transformY: 70,
        transformationPoint: { x: 0, y: 0 },
        colorAlphaPercent: 100, colorRedPercent: 100, colorGreenPercent: 100, colorBluePercent: 100,
        colorAlphaAmount: 0, colorRedAmount: 0, colorGreenAmount: 0, colorBlueAmount: 0
    };
    const bone = ConverterContextGlobal.initializeGlobal(element, config, 30, skeleton).bone;
    return [bone.scaleX ?? 1, bone.scaleY ?? 1, bone.x ?? 0, bone.y ?? 0];
}

test('Stage layout and PNG density do not resize a Library symbol', () => {
    assert.deepEqual(root({ rasterExportScale: 2 }), [1, 1, 0, 0]);
    assert.deepEqual(root({ rootScaleMultiplier: 0.5 }), [0.5, 0.5, 0, 0]);
});

test('an explicit Stage transform still composes with the requested multiplier', () => {
    assert.deepEqual(root({ transformRootBone: true, rootScaleMultiplier: 0.5 }), [1, 1.5, 80, 70]);
});

test('a shared root gets the requested size once across merged symbols', () => {
    const skeleton = new SpineSkeleton();
    const config = { mergeSkeletons: true, mergeSkeletonsRootBone: true, rootScaleMultiplier: 2 };
    root(config, skeleton, 'barrel');
    assert.deepEqual(root(config, skeleton, 'cloud'), [2, 2, 0, 0]);
    assert.equal(skeleton.bones.length, 1);
});
