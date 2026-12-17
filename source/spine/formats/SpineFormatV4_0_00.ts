import { JsonFormatUtil } from '../../utils/JsonFormatUtil';
import { NumberUtil } from '../../utils/NumberUtil';
import { SpineTimeline } from '../timeline/SpineTimeline';
import { SpineTimelineFrame } from '../timeline/SpineTimelineFrame';
import { SpineTimelineType } from '../types/SpineTimelineType';
import { SpineFormatV3_8_99 } from './SpineFormatV3_8_99';

export class SpineFormatV4_0_00 extends SpineFormatV3_8_99 {
    public override readonly version:string = '4.0.64';

    public override convertTimelineFrameCurve(frame:SpineTimelineFrame):any {
        const curve = frame.curve;

        if (curve === 'stepped') {
            return { curve: 'stepped' };
        }

        if (curve != null) {
            return {
                curve: [curve.cx1, curve.cy1, curve.cx2, curve.cy2]
            };
        }

        // IMPORTANT: this return value is spread into an object literal.
        // Returning null/undefined can crash older JS engines when using the TS __assign helper.
        return {};
    }

    public override convertTimeline(timeline:SpineTimeline):any[] {
        const length = timeline.frames.length;
        const result:any[] = [];

        for (let index = 0; index < length; index++) {
            const frameData = timeline.frames[index];
            const curve = this.convertTimelineFrameCurve(frameData);
            const isRotate = timeline.type === SpineTimelineType.ROTATE;
            const isTranslate = timeline.type === SpineTimelineType.TRANSLATE;
            const isScale = timeline.type === SpineTimelineType.SCALE;
            const isShear = timeline.type === SpineTimelineType.SHEAR;
            const isAttachment = timeline.type === SpineTimelineType.ATTACHMENT;

            const frame:any = {
                time: frameData.time,
                ...curve
            };

            if (isRotate) {
                // Spine 4.x JSON uses "value" for single-value timelines (rotate).
                frame.value = frameData.angle;
            } else if (isTranslate) {
                frame.x = frameData.x;
                frame.y = frameData.y != null ? frameData.y * SpineFormatV4_0_00.Y_FLIP : undefined;
            } else if (isScale || isShear) {
                frame.x = frameData.x;
                frame.y = frameData.y;
            } else if (isAttachment) {
                frame.name = frameData.name;
            }

            if (index === (length - 1)) {
                delete frame.curve;
            }

            result.push(JsonFormatUtil.cleanObject(frame));
        }

        return result;
    }

    protected override colorTimelineName(twoColor:boolean):string {
        return twoColor ? 'rgba2' : 'rgba';
    }

    protected override colorCurve(frame:SpineTimelineFrame, next:SpineTimelineFrame, twoColor:boolean):any {
        const ease = frame.curve;
        if (ease == null || ease === 'stepped') return this.convertTimelineFrameCurve(frame);

        // Spine 4 expects absolute time/value controls per channel, not one normalized ease.
        const from = frame.tint.light + (twoColor ? frame.tint.dark : '');
        const to = next.tint.light + (twoColor ? next.tint.dark : '');
        const duration = next.time - frame.time;
        const x1 = NumberUtil.normalizeJsonNumber(frame.time + duration * ease.cx1);
        const x2 = NumberUtil.normalizeJsonNumber(frame.time + duration * ease.cx2);
        const curve:number[] = [];
        for (let i = 0; i < from.length; i += 2) {
            const start = parseInt(from.substr(i, 2), 16) / 255;
            const delta = parseInt(to.substr(i, 2), 16) / 255 - start;
            curve.push(x1, NumberUtil.normalizeJsonNumber(start + delta * ease.cy1),
                       x2, NumberUtil.normalizeJsonNumber(start + delta * ease.cy2));
        }
        return { curve };
    }
}
