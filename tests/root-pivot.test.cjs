const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Converter } = require('../.scratch/tests/core/Converter.js');
const { SpineImage } = require('../.scratch/tests/spine/SpineImage.js');
const { SpineFormatV4_2_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_2_00.js');
const { ImageUtil } = require('../.scratch/tests/utils/ImageUtil.js');

function instance(libraryItem, matrix, pivot = { x: 0, y: 0 }) {
    const pose = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0, ...matrix };
    return {
        elementType: 'instance', instanceType: 'symbol', libraryItem, matrix: pose,
        x: pose.tx, y: pose.ty,
        transformX: pose.tx + pose.a * pivot.x + pose.c * pivot.y,
        transformY: pose.ty + pose.b * pivot.x + pose.d * pivot.y,
        transformationPoint: pivot, visible: true,
        colorAlphaPercent: 100, colorRedPercent: 100, colorGreenPercent: 100, colorBluePercent: 100,
        colorAlphaAmount: 0, colorRedAmount: 0, colorGreenAmount: 0, colorBlueAmount: 0
    };
}

function symbol(name, element) {
    const layer = { name, layerType: 'normal', visible: true };
    element.layer = layer;
    layer.frames = [{ startFrame: 0, duration: 1, tweenType: 'none', elements: [element] }];
    return { name, itemType: 'graphic', timeline: { name, frameCount: 1, layers: [layer], currentFrame: 0 } };
}

const drawing = symbol('drawing', { elementType: 'shape' });
const barrel = symbol('barrel', instance(drawing, { tx: 5, ty: 8 }));

// Where the drawing's centre ends up in the exported skeleton.
function exportedCentre(t, item, pivot, config) {
    const oldFileApi = global.FLfile;
    global.FLfile = { exists: () => true };
    t.after(() => { global.FLfile = oldFileApi; });
    t.mock.method(ImageUtil, 'exportLibraryItem', (path) => new SpineImage(path, 40, 40, 1, 0, 0, 3, 4));

    const root = instance(item, { a: 2, d: 2, tx: 300, ty: 200 }, pivot);
    const document = { pathURI: 'file:///barrel.fla', frameRate: 30, getTimeline: () => item.timeline, selection: [root] };
    const [skeleton] = new Converter(document, { imagesExportPath: './images/', mergeShapes: true, ...config }).convertSelection();
    const { bones, skins } = new SpineFormatV4_2_00().convert(skeleton);
    const [image] = Object.values(Object.values(skins[0].attachments)[0]);
    return bones.reduceRight(
        ([x, y], bone) => [(bone.x ?? 0) + x * (bone.scaleX ?? 1), (bone.y ?? 0) + y * (bone.scaleY ?? 1)],
        [image.x, image.y]
    );
}

for (const [kind, item, centre, onStage] of [
    ['an animated symbol', barrel, [8, -12], [316, -224]],
    ['a single drawing', drawing, [3, -4], [306, -208]]
]) {
    test(`${kind} keeps its + at the root wherever its Stage pivot is`, (t) => {
        assert.deepEqual(exportedCentre(t, item, { x: 0, y: 0 }), centre);
        assert.deepEqual(exportedCentre(t, item, { x: 21.25, y: -10 }), centre);
    });

    test(`${kind} keeps its Stage position wherever its pivot is when that is exported`, (t) => {
        const config = { transformRootBone: true };
        assert.deepEqual(exportedCentre(t, item, { x: 0, y: 0 }, config), onStage);
        assert.deepEqual(exportedCentre(t, item, { x: 21.25, y: -10 }, config), onStage);
    });
}
