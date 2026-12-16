const assert = require('node:assert/strict');
const { test } = require('node:test');
const { SpineAnimation } = require('../.scratch/tests/spine/SpineAnimation.js');
const { SpineFormatV3_8_99 } = require('../.scratch/tests/spine/formats/SpineFormatV3_8_99.js');
const { SpineFormatV4_0_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_0_00.js');
const { SpineFormatV4_1_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_1_00.js');
const { SpineFormatV4_2_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_2_00.js');
const { SpineFormatV4_3_00 } = require('../.scratch/tests/spine/formats/SpineFormatV4_3_00.js');

for (const Format of [SpineFormatV3_8_99, SpineFormatV4_0_00, SpineFormatV4_1_00, SpineFormatV4_2_00, SpineFormatV4_3_00]) {
    const format = new Format();
    test(`Spine ${format.version} preserves hidden spans, swaps, events and the final hold`, () => {
        const animation = new SpineAnimation();
        const group = animation.createSlotTimeline({ name: 'effect', attachment: null });
        const timeline = group.createTimeline('attachment');
        const samples = [null, null, 'spark', 'spark', null, null, 'glow', 'spark', 'spark'];
        samples.forEach((name, i) => { timeline.createFrame(i, null).name = name; });
        animation.createEvent('flash', 2);
        animation.createEvent('flash', 3);
        animation.extendToTime(12);
        const output = format.convertAnimation(animation);
        assert.deepEqual(output.slots.effect.attachment.map(key => [key.time, key.name]), [
            [0, null], [2, 'spark'], [4, null], [6, 'glow'], [7, 'spark'], [12, 'spark']
        ]);
        assert.deepEqual(output.events.map(key => key.time), [2, 3]);
        assert.deepEqual(format.convertAnimation(animation), output);
    });
}
