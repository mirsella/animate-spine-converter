import { SpineClippingAttachment } from '../spine/attachment/SpineClippingAttachment';
import { SpineAnimationHelper } from '../spine/SpineAnimationHelper';
import { SpineBone } from '../spine/SpineBone';
import { SpineSlot } from '../spine/SpineSlot';
import { SpineTransformMatrix } from '../spine/transform/SpineTransformMatrix';
import { SpineBlendMode } from '../spine/types/SpineBlendMode';
import { ConvertUtil } from '../utils/ConvertUtil';
import { Logger } from '../logger/Logger';
import { ConverterColor, IColorData } from './ConverterColor';
import { ConverterMap } from './ConverterMap';
import { CanonicalBoneTransform, ConverterContextGlobal } from './ConverterContextGlobal';
import { ConverterFrameLabel } from './ConverterFrameLabel';
import { ConverterStageType } from './ConverterStageType';

export class ConverterContext {
    public global:ConverterContextGlobal;
    public parent:ConverterContext;

    public color:ConverterColor;
    public blendMode:SpineBlendMode;
    public layer:FlashLayer;
    public element:FlashElement;
    public frame:FlashFrame;

    public bone:SpineBone;
    public clipping:SpineClippingAttachment;
    public slot:SpineSlot;
    public time:number;
    public timeOffset:number = 0;
    public matrixOverride:FlashMatrix = null;
    public positionOverride:{x:number, y:number} = null;
    public colorOverride:IColorData = null;
    public recursionDepth:number = 0;
    public symbolPath:string = "";
    public internalFrame:number = 0;

    /**
     * Offset to shift children from Parent Registration Point to Parent Anchor Point.
     * Calculated as: -Parent.transformationPoint, or 0 for a root exported without its Stage transform.
     */
    public parentOffset:{ x:number, y:number } = { x: 0, y: 0 };

    public constructor() {
        // empty
    }

    private getCanonicalBoneTransforms():ConverterMap<string, CanonicalBoneTransform> {
        const familyKey = this.global.setupPoseFamilyKey || this.global.skeleton.name;
        let familyTransforms = this.global.canonicalBoneTransformsByFamily.get(familyKey);
        if (familyTransforms == null) {
            familyTransforms = new ConverterMap<string, CanonicalBoneTransform>();
            this.global.canonicalBoneTransformsByFamily.set(familyKey, familyTransforms);
        }
        return familyTransforms;
    }

    public switchContextFrame(frame:FlashFrame):ConverterContext {
        this.frame = frame;
        return this;
    }

    public switchContextElement(element:FlashElement):ConverterContext {
        this.element = element;
        return this;
    }

    public switchContextAnimation(label:ConverterFrameLabel):ConverterContext {
        const { skeleton, labels } = this.global;
        if (labels.indexOf(label) !== -1) {
            this.global.animation = skeleton.createAnimation(label.name);
            this.global.label = label;
            // Slot ownership is per animation: a slot a layer keyed in another label may
            // belong to a same-named sibling layer in this one.
            this.global.layerKeyedSlotsCache.clear();
        }
        return this;
    }

    public switchContextLayer(layer:FlashLayer):ConverterContext {
        this.layer = layer;
        if (this.global.layersCache.get(layer) == null) {
            this.global.layersCache.set(layer, []);
        }
        return this;
    }

    public createBone(element:FlashElement, time:number, matrixOverride:FlashMatrix = null, positionOverride:{x:number, y:number} = null, colorOverride:IColorData = null):ConverterContext {
        const boneName = ConvertUtil.createBoneName(element, this);
        const referenceTransform = this.global.assetTransforms.get(boneName);
        
        // Pass isTween flag to constructor to handle flipping continuity correctly
        const isTween = this.frame && this.frame.tweenType === 'classic';
        const transform = new SpineTransformMatrix(element, referenceTransform, matrixOverride, positionOverride, isTween);
        
        // Update the cache with the current transform for the next frame
        this.global.assetTransforms.set(boneName, transform);

        const context = new ConverterContext();
        
        // Propagate overrides to children context if needed, or store for Slot creation
        context.matrixOverride = matrixOverride;
        context.positionOverride = positionOverride;
        context.colorOverride = colorOverride;

        context.bone = this.global.skeleton.createBone(boneName, this.bone);
        context.clipping = this.clipping;
        context.slot = null;
        context.time = this.time + time;

        context.global = this.global;
        context.parent = this;
        context.recursionDepth = this.recursionDepth + 1;
        const name = element.name || element.libraryItem?.name || '<anon>';
        context.symbolPath = this.symbolPath ? this.symbolPath + " > " + name : name;

        context.blendMode = ConvertUtil.obtainElementBlendMode(element);
        
        // Use the override color data if provided, otherwise fallback to element
        context.color = this.color.blend(element, colorOverride);
        
        const elName = element.name || element.libraryItem?.name || '';
        if (elName.indexOf('yellow') !== -1 || elName.indexOf('glow') !== -1) {
             Logger.debug(`[DEBUG_CTX] Created Bone Context for '${elName}': Color=${context.color.merge().light} Time=${context.time.toFixed(3)} ParentTime=${this.time.toFixed(3)}`);
        }

        context.layer = this.layer;
        context.element = element;
        context.frame = this.frame;

        if (this.blendMode !== SpineBlendMode.NORMAL && context.blendMode === SpineBlendMode.NORMAL) {
            context.blendMode = this.blendMode;
        }

        if (context.bone.initialized === false) {
            context.bone.initialized = true;

            // Shift position from Parent Registration Point to Parent Anchor Point
            const boneTransform = {
                rotation: transform.rotation,
                scaleX: transform.scaleX,
                scaleY: transform.scaleY,
                shearX: transform.shearX,
                shearY: transform.shearY,
                x: transform.x + this.parentOffset.x,
                y: transform.y + this.parentOffset.y
            };

            const canonicalTransforms = this.getCanonicalBoneTransforms();
            let setupTransform = canonicalTransforms.get(boneName);
            if (setupTransform == null) {
                setupTransform = {
                    rotation: boneTransform.rotation,
                    scaleX: boneTransform.scaleX,
                    scaleY: boneTransform.scaleY,
                    shearX: boneTransform.shearX,
                    shearY: boneTransform.shearY,
                    x: boneTransform.x,
                    y: boneTransform.y
                };
                canonicalTransforms.set(boneName, setupTransform);
            }

            SpineAnimationHelper.applyBoneTransform(context.bone, setupTransform);
        }

        // Set parentOffset for children of this bone: shift from this bone's RP to this bone's Anchor
        // Both axes are negated symmetrically (Y flip happens at Spine output layer)
        context.parentOffset = {
            x: -element.transformationPoint.x,
            y: -element.transformationPoint.y
        };

        if (context.global.stageType === ConverterStageType.ANIMATION) {
            const boneTransform = {
                rotation: transform.rotation,
                scaleX: transform.scaleX,
                scaleY: transform.scaleY,
                shearX: transform.shearX,
                shearY: transform.shearY,
                x: transform.x + this.parentOffset.x,
                y: transform.y + this.parentOffset.y
            };

            SpineAnimationHelper.applyBoneAnimation(
                context.global.animation,
                context.bone,
                context,
                boneTransform,
                context.time
            );
        }

        return context;
    }

    public createSlot(element:FlashElement):ConverterContext {
        const context = new ConverterContext();

        context.bone = this.bone;
        context.clipping = this.clipping;
        context.slot = this.global.skeleton.createSlot(ConvertUtil.createSlotName(this), this.bone);
        context.time = this.time;

        context.global = this.global;
        context.parent = this;

        context.blendMode = ConvertUtil.obtainElementBlendMode(element);
        context.color = this.color;
        context.layer = this.layer;
        context.element = element;
        context.frame = this.frame;

        if (this.blendMode !== SpineBlendMode.NORMAL && context.blendMode === SpineBlendMode.NORMAL) {
            context.blendMode = this.blendMode;
        }

        const tint = context.color.merge();
        if (context.slot.initialized === false) {
            context.slot.initialized = true;
            context.slot.color = tint.light;
            if (tint.dark !== '000000') context.slot.dark = tint.dark;
            context.slot.blend = context.blendMode;

            if (context.layer != null) {
                let layerSlots = context.global.layersCache.get(context.layer);
                if (layerSlots == null) {
                    Logger.warning(`[ConverterContext] Missing layersCache entry for layer '${context.layer.name}' while creating slot '${context.slot.name}'. Initializing late.`);
                    layerSlots = [];
                    context.global.layersCache.set(context.layer, layerSlots);
                }
                layerSlots.push(context.slot);
            }
        }

        if (context.global.stageType === ConverterStageType.ANIMATION) {
            SpineAnimationHelper.applySlotAnimation(
                context.global.animation,
                context.slot,
                context,
                tint,
                context.time
            );
        }

        return context;
    }
}
