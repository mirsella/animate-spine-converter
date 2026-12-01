import { SpineAnimation } from '../spine/SpineAnimation';
import { Logger } from '../logger/Logger';
import { SpineAnimationHelper } from '../spine/SpineAnimationHelper';
import { SpineBone } from '../spine/SpineBone';
import { SpineImage } from '../spine/SpineImage';
import { SpineSkeleton } from '../spine/SpineSkeleton';
import { SpineSlot } from '../spine/SpineSlot';
import { SpineTransformMatrix } from '../spine/transform/SpineTransformMatrix';
import { SpineBlendMode } from '../spine/types/SpineBlendMode';
import { ConvertUtil } from '../utils/ConvertUtil';
import { PathUtil } from '../utils/PathUtil';
import { StringUtil } from '../utils/StringUtil';
import { ConverterColor } from './ConverterColor';
import { ConverterConfig } from './ConverterConfig';
import { ConverterContext } from './ConverterContext';
import { ConverterFrameLabel } from './ConverterFrameLabel';
import { ConverterMap } from './ConverterMap';
import { ConverterStageType } from './ConverterStageType';

export interface CanonicalBoneTransform {
    rotation:number;
    scaleX:number;
    scaleY:number;
    shearX:number;
    shearY:number;
    x:number;
    y:number;
}

export class ConverterContextGlobal extends ConverterContext {
    public imagesCache:ConverterMap<string, SpineImage>;
    public shapesCache:ConverterMap<FlashElement | FlashItem, string>;
    public layersCache:ConverterMap<FlashLayer, SpineSlot[]>;
    public layerBonesCache:ConverterMap<FlashLayer, any[]>; // Cache for bones associated with a layer (e.g. nested symbols)
    // Slots a layer's own frames have keyed, so its stale-slot cleanup leaves slots that
    // same-named sibling layers (sharing its bones) hold untouched.
    public layerKeyedSlotsCache:ConverterMap<FlashLayer, SpineSlot[]>;
    public assetTransforms:ConverterMap<string, SpineTransformMatrix>;
    public attachmentVariants:ConverterMap<string, Array<{x:number, y:number, name:string}>>;
    public processedSymbols:ConverterMap<string, boolean>;
    // Increments on every attachment key. A layer compares it before and after a frame
    // to find slots that frame's content did not key.
    public attachmentKeySerial:number;

    // Ensure stable, unique bone names when multiple instances share the same name.
    // Key: element signature (parentBone|layerName|elementIndex-or-name)
    // Val: resolved unique bone name
    public boneNameBySignature:ConverterMap<string, string>;
    // Key: base bone name (before suffix), Val: next numeric suffix to try
    public boneNameSuffixCounter:ConverterMap<string, number>;
    // Same-named sibling layers share bones through their name. A layer listed here
    // poses differently from such a sibling and signs its bones with this identity instead.
    public layerBoneIdentities:ConverterMap<FlashLayer, string>;

    public labels:ConverterFrameLabel[];
    public stageType:ConverterStageType;
    public animation:SpineAnimation;
    public label:ConverterFrameLabel;
    public skeleton:SpineSkeleton;
    public frameRate:number;
    public config:ConverterConfig;
    public setupPoseFamilyKey:string;
    public canonicalBoneTransformsByFamily:ConverterMap<string, ConverterMap<string, CanonicalBoneTransform>>;

    private static getScaleMultiplier(config:ConverterConfig):number {
        const value = config.rootScaleMultiplier;
        return typeof value === 'number' && isFinite(value) && value > 0 ? value : 1;
    }

    private static applyRootScaleMultiplier(bone:SpineBone, multiplier:number):void {
        if (multiplier === 1) {
            return;
        }

        const baseScaleX = typeof bone.scaleX === 'number' && isFinite(bone.scaleX) ? bone.scaleX : 1;
        const baseScaleY = typeof bone.scaleY === 'number' && isFinite(bone.scaleY) ? bone.scaleY : 1;
        bone.scaleX = baseScaleX * multiplier;
        bone.scaleY = baseScaleY * multiplier;
    }

    public static initializeGlobal(element:FlashElement, config:ConverterConfig, frameRate:number, skeleton:SpineSkeleton = null, cache:ConverterContextGlobal = null):ConverterContextGlobal {
        const transform = new SpineTransformMatrix(element);
        const rootScaleMultiplier = ConverterContextGlobal.getScaleMultiplier(config);
        const libraryItem = (element as any).libraryItem;
        Logger.assert(libraryItem || element.name || element.layer?.name, 
            `Root element must have a libraryItem, name, or layer name. Got elementType=${element.elementType}`);
        const name = libraryItem ? StringUtil.simplify(libraryItem.name) : (element.name ? StringUtil.simplify(element.name) : StringUtil.simplify(element.layer.name));
        const context = (cache == null) ? ConverterContextGlobal.initializeCache() : cache;

        context.global = context;
        context.stageType = ConverterStageType.ANIMATION;
        context.parent = null;

        context.labels = ConvertUtil.obtainElementLabels(element);
        context.animation = null;
        context.frameRate = frameRate;
        context.label = null;
        context.config = config;

        context.skeleton = (skeleton == null) ? new SpineSkeleton() : skeleton;
        context.skeleton.imagesPath = (config.appendSkeletonToImagesPath ? PathUtil.joinPath(config.imagesExportPath, name) : config.imagesExportPath);
        context.skeleton.name = name;

        context.bone = context.skeleton.createBone('root');
        context.clipping = null;
        context.slot = null;

        context.blendMode = SpineBlendMode.NORMAL;
        context.color = new ConverterColor(ConverterColor.fromElement(element));
        context.layer = null;
        context.element = element;
        context.frame = null;
        context.time = 0;

        if (config.mergeSkeletons && config.mergeSkeletonsRootBone !== true) {
            context.bone = context.skeleton.createBone(context.skeleton.name, context.bone);
        }

        // To center the skeleton at (0,0), shift children by the ASSET's local anchor
        // Both axes are negated symmetrically (Y flip happens at Spine output layer)
        context.parentOffset = {
            x: -element.transformationPoint.x,
            y: -element.transformationPoint.y
        };

        if (Logger.isTraceEnabled()) {
            Logger.trace(`[Global] Root: ${context.skeleton.name} anchor=(${element.transformationPoint.x.toFixed(2)}, ${element.transformationPoint.y.toFixed(2)})`);
        }

        if (config.transformRootBone) {
            SpineAnimationHelper.applyBoneTransform(context.bone, transform);
        } else if (transform.scaleX !== 1 || transform.scaleY !== 1) {
            SpineAnimationHelper.applyBoneTransform(context.bone, {
                rotation: 0,
                scaleX: transform.scaleX,
                scaleY: transform.scaleY,
                shearX: 0,
                shearY: 0,
                x: 0,
                y: 0,
            });
        }

        ConverterContextGlobal.applyRootScaleMultiplier(context.bone, rootScaleMultiplier);

        return context;
    }

    public static initializeCache():ConverterContextGlobal {
        const context = new ConverterContextGlobal();
        context.imagesCache = new ConverterMap<string, SpineImage>();
        context.shapesCache = new ConverterMap<FlashElement | FlashItem, string>();
        context.layersCache = new ConverterMap<FlashLayer, SpineSlot[]>();
        context.layerBonesCache = new ConverterMap<FlashLayer, any[]>();
        context.layerKeyedSlotsCache = new ConverterMap<FlashLayer, SpineSlot[]>();
        context.assetTransforms = new ConverterMap<string, SpineTransformMatrix>();
        context.attachmentVariants = new ConverterMap<string, Array<{x:number, y:number, name:string}>>();
        context.processedSymbols = new ConverterMap<string, boolean>();
        context.attachmentKeySerial = 0;

        context.boneNameBySignature = new ConverterMap<string, string>();
        context.boneNameSuffixCounter = new ConverterMap<string, number>();
        context.layerBoneIdentities = new ConverterMap<FlashLayer, string>();
        context.canonicalBoneTransformsByFamily = new ConverterMap<string, ConverterMap<string, CanonicalBoneTransform>>();
        return context;
    }

    public constructor() {
        super();
    }
}
