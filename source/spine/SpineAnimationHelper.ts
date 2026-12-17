import { ConverterContext } from '../core/ConverterContext';
import { SlotTint } from '../core/ConverterColor';
import { Logger } from '../logger/Logger';
import { SpineAttachment } from './attachment/SpineAttachment';
import { SpineAnimation } from './SpineAnimation';
import { SpineBone } from './SpineBone';
import { SpineSlot } from './SpineSlot';
import { SpineCurveType } from './timeline/SpineCurveType';
import { SpineTransform } from './transform/SpineTransform';
import { SpineTimelineType } from './types/SpineTimelineType';

// Tolerate the six-decimal timestamps used in exported Spine JSON.
const FRAME_TIME_EPSILON = 0.000001;

export class SpineAnimationHelper {
    private static isDebugName(name: string | null | undefined): boolean {
        if (!name) return false;
        const n = String(name).toLowerCase();
        return (n.indexOf('yellow') !== -1 && n.indexOf('glow') !== -1) || (n.indexOf('yellow_glow') !== -1);
    }

    private static isOrderAliasName(name: string | null | undefined): boolean {
        return !!name && (name.indexOf('__ord__') !== -1 || name.indexOf('_ord_') !== -1);
    }

    private static aliasSafeCurve(name: string | null | undefined, curve: SpineCurveType): SpineCurveType {
        return SpineAnimationHelper.isOrderAliasName(name) ? 'stepped' : curve;
    }

    public static applyBoneAnimation(animation:SpineAnimation, bone:SpineBone, context:ConverterContext, transform:SpineTransform, time:number):void {
        const timeline = animation.createBoneTimeline(bone);
        const curve = SpineAnimationHelper.aliasSafeCurve(bone.name, SpineAnimationHelper.obtainFrameCurve(context));
        timeline.libraryItemByTime[time] = context.element?.libraryItem?.name;

        const rotateTimeline = timeline.createTimeline(SpineTimelineType.ROTATE);
        const previousRotation = rotateTimeline.frames[rotateTimeline.frames.length - 1];

        // Unwrap rotation only when advancing to a new keyframe.
        let angle = transform.rotation - bone.rotation;

        if (previousRotation && time > previousRotation.time) {
            const prevAngle = previousRotation.angle;
            const originalAngle = angle;
            while (angle - prevAngle > 180) angle -= 360;
            while (angle - prevAngle < -180) angle += 360;

            if (Math.abs(angle - originalAngle) > 0.1) {
                Logger.debug(`[UNWRAP] Bone '${bone.name}' T=${time.toFixed(3)}: ${originalAngle.toFixed(2)} -> ${angle.toFixed(2)} (diff ${Math.abs(angle - originalAngle).toFixed(2)})`);
            }

            if (Math.abs(angle - prevAngle) > 170) {
                Logger.debug(`[DEBUG] RotJump: ${prevAngle.toFixed(1)} -> ${angle.toFixed(1)} (Bone: ${bone.name}, T=${time.toFixed(3)})`);
            }
        }

        const rotateFrame = rotateTimeline.createFrame(time, curve);
        rotateFrame.angle = angle;
        
        const translateTimeline = timeline.createTimeline(SpineTimelineType.TRANSLATE);
        const translateFrame = translateTimeline.createFrame(time, curve);
        translateFrame.x = transform.x - bone.x;
        translateFrame.y = transform.y - bone.y;

        const scaleTimeline = timeline.createTimeline(SpineTimelineType.SCALE);
        const scaleFrame = scaleTimeline.createFrame(time, curve);
        scaleFrame.x = transform.scaleX / bone.scaleX;
        scaleFrame.y = transform.scaleY / bone.scaleY;

        // A mirror between adjacent Animate poses is a discrete flip. Linear or
        // eased interpolation would invent a zero-width/height pose at higher FPS.
        // Keep ordinary scale tweens and explicitly authored zero-scale keys intact.
        if (scaleTimeline.frames.length > 1) {
            const previous = scaleTimeline.frames[scaleTimeline.frames.length - 2];
            const duration = scaleFrame.time - previous.time;
            const mirrors = previous.x * scaleFrame.x < 0 || previous.y * scaleFrame.y < 0;
            if (mirrors && duration > 0 && duration <= 1 / context.global.frameRate + FRAME_TIME_EPSILON) {
                previous.curve = 'stepped';
                Logger.debug(`[SCALE_FLIP] Bone '${bone.name}' ${previous.time.toFixed(6)} -> ${time.toFixed(6)}: preserving adjacent-frame mirror.`);
            }
        }

        const shearTimeline = timeline.createTimeline(SpineTimelineType.SHEAR);
        const shearFrame = shearTimeline.createFrame(time, curve);
        shearFrame.x = transform.shearX - bone.shearX;
        shearFrame.y = transform.shearY - bone.shearY;

        const curveStr = (typeof curve === 'string') ? curve : (curve ? 'bezier' : 'linear');
        Logger.debug(`[KEY] Bone '${bone.name}' at T=${time.toFixed(3)} [${curveStr}]: rot=${angle.toFixed(2)} pos=(${translateFrame.x.toFixed(2)}, ${translateFrame.y.toFixed(2)}) scale=(${scaleFrame.x.toFixed(2)}, ${scaleFrame.y.toFixed(2)}) shearY=${shearFrame.y.toFixed(2)}`);

        if (SpineAnimationHelper.isDebugName(bone.name)) {
            Logger.debug(`[KEY_DBG] Bone '${bone.name}' raw: rot=${transform.rotation.toFixed(2)} x=${transform.x.toFixed(2)} y=${transform.y.toFixed(2)} sx=${transform.scaleX.toFixed(4)} sy=${transform.scaleY.toFixed(4)} shY=${transform.shearY.toFixed(2)} base: rot=${bone.rotation.toFixed(2)} x=${bone.x.toFixed(2)} y=${bone.y.toFixed(2)} sx=${bone.scaleX.toFixed(4)} sy=${bone.scaleY.toFixed(4)} curve=${curveStr}`);
        }
    }

    public static stepSymbolSwaps(animation:SpineAnimation, frameRate:number):void {
        const frameInterval = 1 / frameRate + FRAME_TIME_EPSILON;
        // Use the final keys: several layers can write the same bone at the same time.
        for (const group of animation.bones) {
            for (const track of group.timelines) {
                for (let i = 1; i < track.frames.length; i++) {
                    const previous = track.frames[i - 1];
                    const current = track.frames[i];
                    const from = group.libraryItemByTime[previous.time];
                    const to = group.libraryItemByTime[current.time];
                    const duration = current.time - previous.time;
                    if (from && to && from !== to && duration > 0 && duration <= frameInterval) {
                        // Keep the old artwork in its pose until the attachment switches.
                        previous.curve = 'stepped';
                    }
                }
            }
        }
    }

    public static applyBoneTransform(bone:SpineBone, transform:SpineTransform):void {
        bone.x = transform.x;
        bone.y = transform.y;
        bone.rotation = transform.rotation;
        bone.scaleX = transform.scaleX;
        bone.scaleY = transform.scaleY;
        bone.shearX = transform.shearX;
        bone.shearY = transform.shearY;
    }

    public static applySlotAttachment(animation:SpineAnimation, slot:SpineSlot, context:ConverterContext, attachment:SpineAttachment, time:number):void {
        const timeline = animation.createSlotTimeline(slot);
        const curve = SpineAnimationHelper.aliasSafeCurve(slot.name, SpineAnimationHelper.obtainFrameCurve(context));

        const attachmentTimeline = timeline.createTimeline(SpineTimelineType.ATTACHMENT);
        const frameStart = context && context.frame ? context.frame.startFrame : -1;
        const previousTail = attachmentTimeline.frames.length > 0 ? attachmentTimeline.frames[attachmentTimeline.frames.length - 1] : null;

        if (previousTail != null && time < previousTail.time && previousTail.time !== time) {
            Logger.warning(`[VISIBILITY_ORDER] Slot '${slot.name}' out-of-order key: new=${time.toFixed(3)} prevTail=${previousTail.time.toFixed(3)} frame.start=${frameStart} ctx.time=${context.time.toFixed(3)} ctx.offset=${context.timeOffset.toFixed(3)} path='${context.symbolPath}'`);
        }
        
        // VISIBILITY FIX: Start of Animation
        if (attachmentTimeline.frames.length === 0 && time > 0) {
            Logger.debug(`[VISIBILITY] Auto-hiding slot '${slot.name}' at frame 0 (First key is at ${time.toFixed(3)})`);
            const hiddenFrame = attachmentTimeline.createFrame(0, 'stepped');
            hiddenFrame.name = null;
        }

        const attachmentFrame = attachmentTimeline.createFrame(time, curve);
        attachmentFrame.name = (attachment != null) ? attachment.name : null;
        if (context && context.global && typeof context.global.attachmentKeySerial === 'number') {
            slot.attachmentKeySerial = ++context.global.attachmentKeySerial;
        }

        let prevSummary = '<none>';
        if (attachmentTimeline.frames.length > 1) {
            const prevFrame = attachmentTimeline.frames[attachmentTimeline.frames.length - 2];
            prevSummary = `t=${prevFrame.time.toFixed(3)} name=${prevFrame.name ? prevFrame.name : 'HIDDEN'}`;
        }
        
        Logger.debug(`[VISIBILITY] Slot '${slot.name}' -> ${attachmentFrame.name ? attachmentFrame.name : 'HIDDEN'} at Time ${time.toFixed(3)} (Frame: ${frameStart}) Keys=${attachmentTimeline.frames.length} Prev=${prevSummary}`);

        if (Logger.isTraceEnabled()) {
            const parentBoneName = (context.parent && context.parent.bone) ? context.parent.bone.name : '<none>';
            Logger.trace(`[VISIBILITY_TL] slot='${slot.name}' keyTime=${time.toFixed(3)} frame.start=${frameStart} keys=${attachmentTimeline.frames.length} ctx.time=${context.time.toFixed(3)} ctx.offset=${context.timeOffset.toFixed(3)} parentBone='${parentBoneName}' path='${context.symbolPath}'`);
        }

        if (SpineAnimationHelper.isDebugName(slot.name) || SpineAnimationHelper.isDebugName(attachmentFrame.name || '')) {
            const color = context && context.color ? context.color.merge().light : '<no-color>';
            Logger.debug(`[VIS_DBG] Slot '${slot.name}' T=${time.toFixed(3)} frame.start=${frameStart} attachment='${attachmentFrame.name ? attachmentFrame.name : 'HIDDEN'}' color=${color} blend=${context.blendMode}`);
        }

        if (context.frame != null && context.frame.startFrame === 0) {
            slot.attachment = attachment;
        }
    }

    public static applySlotAnimation(animation:SpineAnimation, slot:SpineSlot, context:ConverterContext, tint:SlotTint, time:number):void {
        const timeline = animation.createSlotTimeline(slot);
        const curve = SpineAnimationHelper.obtainFrameCurve(context);

        const colorTimeline = timeline.createTimeline(SpineTimelineType.COLOR);
        colorTimeline.createFrame(time, curve).tint = tint;
        // Spine allocates the second color in setup, even for a tint that starts mid-clip.
        if (slot.dark == null && tint.dark !== '000000') slot.dark = '000000';

        if (SpineAnimationHelper.isDebugName(slot.name)) {
            const curveStr = (typeof curve === 'string') ? curve : (curve ? 'bezier' : 'linear');
            Logger.debug(`[COLOR_DBG] Slot '${slot.name}' T=${time.toFixed(3)} [${curveStr}] light=${tint.light} dark=${tint.dark}`);
        }
    }

    public static obtainFrameCurve(context:ConverterContext):SpineCurveType {
        const frame = context.frame;

        if (frame != null) {
            if (frame.tweenType === 'none') {
                if (frame.elements && frame.elements.length > 0 && (frame.elements[0].name?.indexOf('yellow')!==-1 || frame.elements[0].name?.indexOf('glow')!==-1)) {
                    Logger.debug(`[Curve] Frame ${frame.startFrame}: TweenType is NONE -> Forced Stepped. (Element: ${frame.elements[0].name})`);
                }
                return 'stepped';
            }

            // If it's not a Classic Tween, we assume baking is required (Linear)
            if (frame.tweenType !== 'classic') {
                if (frame.elements && frame.elements.length > 0 && (frame.elements[0].name?.indexOf('yellow')!==-1 || frame.elements[0].name?.indexOf('glow')!==-1)) {
                     Logger.debug(`[Curve] Frame ${frame.startFrame}: TweenType '${frame.tweenType}' != 'classic' -> Linear (Baking expected).`);
                }
                return null;
            }

            // 1. Check Custom Ease
        if (frame.hasCustomEase) {
            let points = null;
            try { points = frame.getCustomEase(); } catch (e) {
                Logger.warning(`[Curve] Frame ${frame.startFrame}: getCustomEase failed: ${e}`);
            }
            
            // Spine only supports 1 cubic bezier segment (4 points: P0, C1, C2, P3)
            // If points > 4, it's a complex curve -> requires baking -> Linear
            if (points && points.length === 4) {
                Logger.debug(`[Curve] Frame ${frame.startFrame}: Custom Ease applied. P0=(${points[0].x}, ${points[0].y}) P1=(${points[1].x.toFixed(3)}, ${points[1].y.toFixed(3)}) P2=(${points[2].x.toFixed(3)}, ${points[2].y.toFixed(3)}) P3=(${points[3].x}, ${points[3].y})`);
                return {
                    cx1: points[1].x,
                    cy1: points[1].y,
                    cx2: points[2].x,
                    cy2: points[2].y
                };
            }
            if (points) {
                Logger.debug(`[Curve] Frame ${frame.startFrame}: Custom Ease Rejected (Points: ${points.length}). Logic: Spine 4.2 only supports single-segment beziers via JSON. Multi-segment requires sampling.`);
            }
            return null; // Force bake for complex custom ease
        }


            // 2. Check Standard Easing (-100 to 100)
            if (frame.tweenEasing !== 0) {
                const intensity = frame.tweenEasing; // -100 to 100
                const k = Math.abs(intensity) / 100;
                
                // Animate uses a Quadratic Bezier (1 control point Q1)
                // We must elevate it to Cubic Bezier (2 control points C1, C2)
                
                let q1y = 0.5;
                if (intensity < 0) { // Ease In
                    q1y = 0.5 * (1 - k);
                } else { // Ease Out
                    q1y = 0.5 + 0.5 * k;
                }
                
                // Degree Elevation: Quadratic to Cubic
                const c1x = (2/3) * 0.5; // 0.333...
                const c1y = (2/3) * q1y;
                
                const c2x = 1 - (1/3); // 0.666...
                const c2y = 1 + (2/3) * (q1y - 1);
                
                if (Logger.isTraceEnabled()) {
                    Logger.trace(`[Curve] Frame ${frame.startFrame}: Standard Ease ${intensity} -> Q1y=${q1y.toFixed(3)} -> C1=(${c1x.toFixed(3)}, ${c1y.toFixed(3)}) C2=(${c2x.toFixed(3)}, ${c2y.toFixed(3)})`);
                }

                return {
                    cx1: c1x,
                    cy1: c1y,
                    cx2: c2x,
                    cy2: c2y
                };
            }

            // Default Linear
            Logger.debug(`[Curve] Frame ${frame.startFrame}: No Easing (Linear).`);
            return null; 
        }

        //-----------------------------------

        return null;
    }

    public static applyEventAnimation(animation:SpineAnimation, event:string, time:number):void {
        animation.createEvent(event, time);
    }
}
