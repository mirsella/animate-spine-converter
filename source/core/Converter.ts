import { Logger } from '../logger/Logger';
import { SpineClippingAttachment } from '../spine/attachment/SpineClippingAttachment';
import { SpineRegionAttachment } from '../spine/attachment/SpineRegionAttachment';
import { SpineAnimationHelper } from '../spine/SpineAnimationHelper';
import { SpineImage } from '../spine/SpineImage';
import { SpineSkeleton } from '../spine/SpineSkeleton';
import { SpineTransformMatrix } from '../spine/transform/SpineTransformMatrix';
import { SpineAttachmentType } from '../spine/types/SpineAttachmentType';
import { SpineTimelineType } from '../spine/types/SpineTimelineType';
import { ConvertUtil } from '../utils/ConvertUtil';
import { ImageExportFactory } from '../utils/ImageExportFactory';
import { ImageUtil } from '../utils/ImageUtil';
import { JsonEncoder } from '../utils/JsonEncoder';
import { LayerConvertFactory } from '../utils/LayerConvertFactory';
import { LayerMaskUtil } from '../utils/LayerMaskUtil';
import { LibraryUtil } from '../utils/LibraryUtil';
import { PathUtil } from '../utils/PathUtil';
import { ShapeUtil } from '../utils/ShapeUtil';
import { StringUtil } from '../utils/StringUtil';
import { ConverterMap } from './ConverterMap';
import { IColorData } from './ConverterColor';
import { ConverterConfig } from './ConverterConfig';
import { ConverterContext } from './ConverterContext';
import { CanonicalBoneTransform, ConverterContextGlobal } from './ConverterContextGlobal';
import { ConverterFrameLabel } from './ConverterFrameLabel';
import { ConverterStageType } from './ConverterStageType';

export class Converter {
    private readonly _document:FlashDocument;
    private readonly _workingPath:string;
    private readonly _config:ConverterConfig;

    // Cache of spans already baked with convertToKeyframes().
    // Keyed by timeline.name|layerIndex|spanStart -> spanEndExclusive.
    private readonly _bakedSpanEndByKey:Record<string, number> = {};
    private readonly _canonicalBoneTransformsByFamily = new ConverterMap<string, ConverterMap<string, CanonicalBoneTransform>>();
    private readonly _exportedImagesCache = new ConverterMap<string, SpineImage>();

    public constructor(document:FlashDocument, config:ConverterConfig) {
        this._document = document;
        this._workingPath = PathUtil.parentPath(document.pathURI);
        this._config = config;
    }

    private getBakeSpanKey(timeline: FlashTimeline, layerIndex: number, spanStart: number): string {
        const tlName = (timeline as any)?.name || '<unknown>';
        return tlName + '|' + layerIndex + '|' + spanStart;
    }

    private refreshContextFromHints(context: ConverterContext, hints?: { layerIndex: number, frameIndex: number, elementIndex: number }): boolean {
        if (!hints) return false;
        try {
            const tl = this._document.getTimeline();
            try { (tl as any).currentFrame = hints.frameIndex; } catch (e) {}
            const layer = tl.layers && tl.layers[hints.layerIndex];
            if (!layer) return false;
            const frame = layer.frames && layer.frames[hints.frameIndex];
            if (!frame) return false;
            const el = frame.elements && frame.elements[hints.elementIndex];
            if (!el) return false;

            context.switchContextLayer(layer);
            context.frame = frame;
            context.element = el;
            return true;
        } catch (e) {
            return false;
        }
    }

    private resolveElementFallback(preHints: { layerIndex: number, frameIndex: number, elementIndex: number } | undefined, layerName: string, elementName: string, libraryItemName: string): { layer: FlashLayer, frame: FlashFrame, element: FlashElement } | null {
        try {
            const tl = this._document.getTimeline();
            const frameIndex = preHints ? preHints.frameIndex : ((tl as any).currentFrame || 0);

            let layer: FlashLayer | null = null;
            if (preHints && tl.layers && tl.layers[preHints.layerIndex]) {
                layer = tl.layers[preHints.layerIndex];
            } else if (layerName && tl.layers) {
                for (let i = 0; i < tl.layers.length; i++) {
                    if (tl.layers[i] && tl.layers[i].name === layerName) {
                        layer = tl.layers[i];
                        break;
                    }
                }
            }
            if (!layer) return null;

            const frame = layer.frames && layer.frames[frameIndex];
            if (!frame || !frame.elements || frame.elements.length === 0) return null;

            // Try original index first.
            if (preHints && frame.elements[preHints.elementIndex]) {
                const el = frame.elements[preHints.elementIndex];
                const dn = this.getElementDebugName(el);
                const lib = (el as any).libraryItem ? (el as any).libraryItem.name : '';
                if ((elementName && dn === elementName) || (libraryItemName && lib === libraryItemName)) {
                    return { layer: layer, frame: frame, element: el };
                }
            }

            // Search by names.
            for (let i = 0; i < frame.elements.length; i++) {
                const el:any = frame.elements[i];
                const dn = this.getElementDebugName(el);
                const lib = el.libraryItem ? el.libraryItem.name : '';
                if ((libraryItemName && lib === libraryItemName) || (elementName && dn === elementName)) {
                    return { layer: layer, frame: frame, element: el };
                }
            }

            return null;
        } catch (e) {
            return null;
        }
    }

    private isTimelineNameMatchItemName(timelineName: string, itemName: string): boolean {
        if (!timelineName || !itemName) return false;
        return timelineName === itemName || timelineName === PathUtil.fileName(itemName);
    }

    private isTimelineForLibraryItem(timelineName: string, item: FlashItem | null | undefined): boolean {
        if (!item || !(item as any).name) return false;
        return this.isTimelineNameMatchItemName(timelineName, String((item as any).name));
    }

    private resolveLibraryItemPath(name: string): string | null {
        if (!name) return null;

        const library: any = this._document.library;
        try {
            if (library && library.itemExists && library.itemExists(name)) {
                return name;
            }
        } catch (e) {
            // Fall through to item scan.
        }

        const items = library && library.items ? library.items : null;
        if (!items || items.length === 0) return null;

        let match: string | null = null;
        for (let i = 0; i < items.length; i++) {
            const item: any = items[i];
            const itemName = item && item.name ? String(item.name) : '';
            if (!itemName) continue;
            if (!this.isTimelineNameMatchItemName(name, itemName)) continue;

            if (match != null && match !== itemName) {
                Logger.warning(`[Ctx] Multiple library items match timeline '${name}'. Skipping direct restore.`);
                return null;
            }

            match = itemName;
        }

        return match;
    }

    private restoreTimelineContext(targetTimelineName: string): void {
        if (!targetTimelineName) return;

        const dom = this._document;
        const targetItemName = this.resolveLibraryItemPath(targetTimelineName);
        let currentName = '';
        try {
            currentName = dom.getTimeline().name;
        } catch (e) {
            return;
        }

        if (currentName === targetTimelineName || (targetItemName != null && this.isTimelineNameMatchItemName(currentName, targetItemName))) return;

        Logger.status(`[Ctx] restore tl '${currentName}' -> '${targetTimelineName}' item='${targetItemName || '<none>'}'`);

        for (let i = 0; i < 8; i++) {
            try {
                currentName = dom.getTimeline().name;
            } catch (e) {
                break;
            }
            if (currentName === targetTimelineName || (targetItemName != null && this.isTimelineNameMatchItemName(currentName, targetItemName))) break;

            try {
                if (targetItemName != null) {
                    dom.library.editItem(targetItemName);
                } else {
                    dom.exitEditMode();
                }
            } catch (e2) {
                try { dom.exitEditMode(); } catch (e3) { /* ignore */ }
            }
        }

        let finalName = '';
        try {
            finalName = dom.getTimeline().name;
            Logger.status(`[Ctx] now tl='${finalName}' target='${targetTimelineName}' item='${targetItemName || '<none>'}'`);
        } catch (e) {
            // ignore
        }

        if (finalName && finalName !== targetTimelineName && (targetItemName == null || !this.isTimelineNameMatchItemName(finalName, targetItemName))) {
            Logger.warning(`[Ctx] restore mismatch target='${targetTimelineName}' final='${finalName}' item='${targetItemName || '<none>'}'`);
        }
    }

    private isSpanBaked(timeline: FlashTimeline, layerIndex: number, spanStart: number, frameIndex: number): boolean {
        const key = this.getBakeSpanKey(timeline, layerIndex, spanStart);
        const end = this._bakedSpanEndByKey[key];
        return (typeof end === 'number') && frameIndex >= spanStart && frameIndex < end;
    }

    private bakeSpanToKeyframes(timeline: FlashTimeline, layerIndex: number, spanStart: number, spanEndExclusive: number, isDbg: boolean, dbgPrefix: string): void {
        if (!(spanEndExclusive > spanStart)) return;

        const key = this.getBakeSpanKey(timeline, layerIndex, spanStart);
        const cachedEnd = this._bakedSpanEndByKey[key];
        if (typeof cachedEnd === 'number' && cachedEnd >= spanEndExclusive) {
            return;
        }

        const tlName = (timeline as any)?.name || '<unknown>';
        Logger.status(`[Bake] start tl='${tlName}' layerIdx=${layerIndex} span=${spanStart}-${spanEndExclusive - 1}`);

        try {
            try { (timeline as any).setSelectedLayers(layerIndex); } catch (e) {}
            try { (timeline as any).setSelectedFrames(spanStart, spanEndExclusive); } catch (e) {}

            try {
                (timeline as any).convertToKeyframes();
                this._bakedSpanEndByKey[key] = spanEndExclusive;
                if (isDbg) Logger.trace(`${dbgPrefix} convertToKeyframes baked span ${spanStart}-${spanEndExclusive - 1} (layerIdx=${layerIndex})`);
                Logger.status(`[Bake] ok tl='${tlName}' layerIdx=${layerIndex} span=${spanStart}-${spanEndExclusive - 1}`);
            } catch (e) {
                if (isDbg) Logger.trace(`${dbgPrefix} convertToKeyframes failed for span ${spanStart}-${spanEndExclusive - 1} (layerIdx=${layerIndex}): ${e}`);
                Logger.status(`[Bake] fail tl='${tlName}' layerIdx=${layerIndex} span=${spanStart}-${spanEndExclusive - 1} err=${e}`);
            }
        } catch (eOuter) {
            if (isDbg) Logger.trace(`${dbgPrefix} bakeSpanToKeyframes failed: ${eOuter}`);
            Logger.status(`[Bake] error tl='${tlName}' layerIdx=${layerIndex} span=${spanStart}-${spanEndExclusive - 1} err=${eOuter}`);
        }
    }

    private getIndent(depth: number): string {
        let indent = "";
        for (let i = 0; i < depth; i++) indent += "  ";
        return indent;
    }

    // Debug helpers (kept lightweight; logs can get very large in JSFL).
    private isDebugName(name: string | null | undefined): boolean {
        if (!name) return false;
        const n = String(name).toLowerCase();
        // Focus on the current reported issue: yellow glow animation + attachment variants.
        // Keep this conservative to avoid flooding output for unrelated exports.
        return (n.indexOf('yellow') !== -1 && n.indexOf('glow') !== -1) || (n.indexOf('yellow_glow') !== -1);
    }

    private getElementDebugName(el: FlashElement | null | undefined): string {
        if (!el) return '<null>';
        const n = (el as any).name;
        const lib = (el as any).libraryItem ? (el as any).libraryItem.name : '';
        return (n && n.length) ? n : (lib && lib.length ? lib : '<anon>');
    }

    private getRootExportName(element:FlashElement):string {
        const libraryItem = (element as any).libraryItem;
        return libraryItem ? StringUtil.simplify(libraryItem.name) : (element.name ? StringUtil.simplify(element.name) : StringUtil.simplify(element.layer.name));
    }

    private getSetupPoseFamily(name:string):string {
        const parts = name.split('_');
        let skinIndex = -1;
        for (let i = 0; i < parts.length; i++) {
            if (parts[i] === 'blue' || parts[i] === 'red') {
                skinIndex = i;
                break;
            }
        }
        if (skinIndex > 0 && skinIndex + 1 < parts.length) {
            return parts.slice(0, skinIndex).join('_');
        }
        return name;
    }

    private getSetupPosePriority(name:string):number {
        if (name.indexOf('_idle') !== -1) return 0;
        if (name.indexOf('_spawn') !== -1) return 1;
        if (name.indexOf('_run') !== -1) return 2;
        if (name.indexOf('_attack') !== -1) return 3;
        return 10;
    }

    private shouldDebugElement(context: ConverterContext, el: FlashElement, baseImageName?: string): boolean {
        if (this.isDebugName(baseImageName)) return true;
        if (this.isDebugName(this.getElementDebugName(el))) return true;
        if (this.isDebugName((el as any).libraryItem?.name)) return true;
        if (context && this.isDebugName(context.symbolPath)) return true;
        return false;
    }

    private safelyExportImage(context: ConverterContext, exportAction: () => SpineImage): SpineImage {
        let containerItem: FlashItem | null = null;
        let curr = context.parent;
        
        while (curr != null) {
            if (curr.element && curr.element.elementType === 'instance' && curr.element.instanceType === 'symbol') {
                 if (curr.element.libraryItem) {
                     containerItem = curr.element.libraryItem;
                     break;
                 }
            }
            curr = curr.parent;
        }
        
        const dom = this._document;
        const currentTl = dom.getTimeline();
        const startTlName = currentTl ? currentTl.name : '';
        let mustEdit = false;
        
        if (containerItem && !this.isTimelineForLibraryItem(currentTl.name, containerItem)) {
            if (dom.library.itemExists(containerItem.name)) {
                mustEdit = true;
            }
        }

        if (mustEdit) {
            Logger.status(`[Image] editItem '${containerItem.name}' (from tl='${currentTl.name}')`);
            dom.library.editItem(containerItem.name);
            let result: SpineImage;
            try {
                Logger.status(`[Image] exportAction in '${containerItem.name}'`);
                result = exportAction();
            } finally {
                Logger.status(`[Image] exitEditMode '${containerItem.name}'`);
                try { dom.exitEditMode(); } catch (e) {}
                Logger.status(`[Image] exitEditMode done '${containerItem.name}'`);
                this.restoreTimelineContext(startTlName);
            }
            return result;
        }

        Logger.status('[Image] exportAction (no edit mode switch)');
        let result: SpineImage;
        try {
            result = exportAction();
        } finally {
            this.restoreTimelineContext(startTlName);
        }
        return result;
    }

    private convertElementSlot(context: ConverterContext, exportTarget: FlashElement | FlashItem, imageExportFactory: ImageExportFactory): void {
        const beforeElementName = this.getElementDebugName(context.element);
        const beforeLayerName = (context.element && (context.element as any).layer) ? (context.element as any).layer.name : '';
        const beforeLibraryItemName = (context.element as any).libraryItem ? (context.element as any).libraryItem.name : '';
        const preHints = this.createSelectionHints(context);

        let baseImageName = context.global.shapesCache.get(exportTarget);
        if (baseImageName == null) {
            baseImageName = ConvertUtil.createAttachmentName(context.element, context);
            context.global.shapesCache.set(exportTarget, baseImageName);
        }

        Logger.status(`[Slot] start element='${beforeElementName}' image='${baseImageName}' stage=${context.global.stageType} depth=${context.recursionDepth}`);

        const baseImagePath = this.prepareImagesExportPath(context, baseImageName);
        let spineImage = context.global.imagesCache.get(baseImagePath);
        if (spineImage == null) {
            spineImage = this._exportedImagesCache.get(baseImagePath);
            if (spineImage != null) {
                context.global.imagesCache.set(baseImagePath, spineImage);
                Logger.status(`[IMAGE] Reusing '${baseImageName}'`);
            }
        }
        let didExportImage = false;
        if (spineImage == null) {
            try {
                Logger.status(`[IMAGE] Exporting '${baseImageName}'`);
                spineImage = this.safelyExportImage(context, () => {
                    Logger.status(`[IMAGE] imageExportFactory '${baseImageName}'`);
                    return imageExportFactory(context, baseImagePath);
                });
                didExportImage = true;
                Logger.status(`[IMAGE] Exported '${baseImageName}'`);
            } catch (e) {
                Logger.error(`[Converter] Image export error for '${baseImageName}': ${e}. Using placeholder.`);
                spineImage = new SpineImage(baseImagePath, 1, 1, 1, 0, 0, 0, 0);
                didExportImage = true;
                Logger.status(`[IMAGE] Placeholder for '${baseImageName}'`);
            }
            context.global.imagesCache.set(baseImagePath, spineImage);
            if (spineImage.width === 1 && spineImage.height === 1) {
                Logger.warning(`[IMAGE] Not reusing likely failed 1x1 export '${baseImageName}' across root symbols.`);
            } else {
                this._exportedImagesCache.set(baseImagePath, spineImage);
            }
        } else {
            // Logger.trace(`[IMAGE] Cache hit for: ${baseImageName}`);
        }

        // Only refresh after a real export. Cache hits do not switch edit mode and can
        // legitimately run on in-between animation frames where hint-based re-resolution
        // is unreliable.
        let refreshed = true;
        if (didExportImage) {
            refreshed = this.refreshContextFromHints(context, preHints);
            if (!refreshed) {
                const resolved = this.resolveElementFallback(preHints, beforeLayerName, beforeElementName, beforeLibraryItemName);
                if (resolved) {
                    context.switchContextLayer(resolved.layer);
                    context.frame = resolved.frame;
                    context.element = resolved.element;
                    refreshed = true;
                }
            }
        }
        Logger.status(`[Slot] refresh ${didExportImage ? (refreshed ? 'ok' : 'fail') : 'skip'} element='${beforeElementName}'`);
        if (didExportImage && !refreshed) {
            Logger.error(`[Converter] Failed to refresh element after image export. Skipping slot for '${beforeElementName}'.`);
            return;
        }

        const element = context.element;
        const calcMatrix = context.matrixOverride || element.matrix;
        
        let regX = element.x;
        let regY = element.y;
        let transX = element.transformX;
        let transY = element.transformY;

        if (context.matrixOverride && context.positionOverride) {
            regX = calcMatrix.tx;
            regY = calcMatrix.ty;
            transX = context.positionOverride.x;
            transY = context.positionOverride.y;
        }

        const debug = this.shouldDebugElement(context, element, baseImageName);
        const elDebugName = this.getElementDebugName(element);
        if (debug) {
            const cm:any = calcMatrix as any;
            const e:any = element as any;
            Logger.trace(`[ATTACH_DBG] '${elDebugName}' Base='${baseImageName}' Stage=${context.global.stageType} Depth=${context.recursionDepth} T=${context.time.toFixed(3)} Path='${context.symbolPath}'`);
            Logger.trace(`[ATTACH_DBG]   Overrides: matrix=${context.matrixOverride ? 'Y' : 'N'} pos=${context.positionOverride ? 'Y' : 'N'} color=${context.colorOverride ? 'Y' : 'N'}`);
            Logger.trace(`[ATTACH_DBG]   RegUsed=(${regX.toFixed(2)}, ${regY.toFixed(2)}) TransUsed=(${transX.toFixed(2)}, ${transY.toFixed(2)}) TP_Local=(${e.transformationPoint?.x?.toFixed ? e.transformationPoint.x.toFixed(2) : 'NA'}, ${e.transformationPoint?.y?.toFixed ? e.transformationPoint.y.toFixed(2) : 'NA'})`);
            Logger.trace(`[ATTACH_DBG]   ElementReg=(${e.x?.toFixed ? e.x.toFixed(2) : 'NA'}, ${e.y?.toFixed ? e.y.toFixed(2) : 'NA'}) ElementTrans=(${e.transformX?.toFixed ? e.transformX.toFixed(2) : 'NA'}, ${e.transformY?.toFixed ? e.transformY.toFixed(2) : 'NA'})`);
            Logger.trace(`[ATTACH_DBG]   MatUsed: a=${cm.a.toFixed(4)} b=${cm.b.toFixed(4)} c=${cm.c.toFixed(4)} d=${cm.d.toFixed(4)} tx=${cm.tx.toFixed(2)} ty=${cm.ty.toFixed(2)}`);
            Logger.trace(`[ATTACH_DBG]   Image: path='${spineImage.path}' w=${spineImage.width} h=${spineImage.height} scale=${spineImage.scale} center=(${spineImage.imageCenterOffsetX}, ${spineImage.imageCenterOffsetY})`);
        }

        const requiredOffset = ImageUtil.calculateAttachmentOffset(
            calcMatrix,
            regX, regY,
            transX, transY,
            spineImage.imageCenterOffsetX, spineImage.imageCenterOffsetY,
            baseImageName
        );

        Logger.status(`[Slot] offset image='${baseImageName}' x=${requiredOffset.x.toFixed(2)} y=${requiredOffset.y.toFixed(2)}`);

        const spineOffsetX = requiredOffset.x;
        const spineOffsetY = requiredOffset.y;
        
        let finalAttachmentName = baseImageName;
        const TOLERANCE = 2.0; 
        
        let variants = context.global.attachmentVariants.get(baseImageName);
        if (!variants) {
            variants = [];
            // FIX: Initialize with the newly calculated offset, NOT the spineImage defaults.
            // spineImage.x/y are usually 0 unless set elsewhere.
            // We want the first encounter of this asset to define the "canonical" offset.
            variants.push({ x: spineOffsetX, y: spineOffsetY, name: baseImageName });
            context.global.attachmentVariants.set(baseImageName, variants);

            if (debug) {
                Logger.trace(`[VARIANT_DBG] Init '${baseImageName}': canonicalOffset=(${spineOffsetX.toFixed(2)}, ${spineOffsetY.toFixed(2)}) tol=${TOLERANCE}`);
            }
        }
        
        let found = false;
        let bestDx = Number.POSITIVE_INFINITY;
        let bestDy = Number.POSITIVE_INFINITY;
        let bestName = '';
        for (const v of variants) {
            const dx = Math.abs(v.x - spineOffsetX);
            const dy = Math.abs(v.y - spineOffsetY);
            if (dx + dy < bestDx + bestDy) {
                bestDx = dx;
                bestDy = dy;
                bestName = v.name;
            }

            if (dx < TOLERANCE && dy < TOLERANCE) {
                finalAttachmentName = v.name;
                found = true;
                break;
            }
        }
        
        if (!found) {
            finalAttachmentName = baseImageName + '_' + (variants.length + 1);
            variants.push({ x: spineOffsetX, y: spineOffsetY, name: finalAttachmentName });

            if (debug) {
                Logger.trace(`[VARIANT_DBG] New '${finalAttachmentName}' for '${baseImageName}': offset=(${spineOffsetX.toFixed(2)}, ${spineOffsetY.toFixed(2)}) nearest='${bestName}' dx=${bestDx.toFixed(2)} dy=${bestDy.toFixed(2)} tol=${TOLERANCE} totalVariants=${variants.length}`);
            }
        } else {
            if (debug) {
                Logger.trace(`[VARIANT_DBG] Match '${finalAttachmentName}' for '${baseImageName}': offset=(${spineOffsetX.toFixed(2)}, ${spineOffsetY.toFixed(2)}) nearest='${bestName}' dx=${bestDx.toFixed(2)} dy=${bestDy.toFixed(2)} tol=${TOLERANCE} totalVariants=${variants.length}`);
            }
        }

        if (debug) {
            Logger.trace(`[ATTACH_DBG]   SpineOffset=(${spineOffsetX.toFixed(2)}, ${spineOffsetY.toFixed(2)}) FinalAttachment='${finalAttachmentName}' Variants=${variants.length}`);
        }

        const subcontext = context.createSlot(context.element);
        const slot = subcontext.slot;

        Logger.status(`[Slot] created '${slot.name}' image='${baseImageName}'`);

        Logger.debug(`[SLOT] Slot '${slot.name}' for '${baseImageName}' (Stage: ${context.global.stageType})`);

        if (context.global.stageType === ConverterStageType.STRUCTURE) {
            if (context.clipping != null) {
                context.clipping.end = slot;
            }
            Logger.status(`[Slot] structure-only '${slot.name}'`);
            return;
        }

        const attachmentName = this.prepareImagesAttachmentName(context, finalAttachmentName);
        const attachment = slot.createAttachment(attachmentName, SpineAttachmentType.REGION) as SpineRegionAttachment;

        Logger.status(`[Slot] attachment '${slot.name}' name='${attachmentName}'`);

        if (finalAttachmentName !== baseImageName) {
             attachment.path = this.prepareImagesAttachmentName(context, baseImageName);
        }

        attachment.width = spineImage.width;
        attachment.height = spineImage.height;
        attachment.scaleX = 1 / spineImage.scale;
        attachment.scaleY = 1 / spineImage.scale;
        attachment.x = spineOffsetX;
        attachment.y = spineOffsetY;

        SpineAnimationHelper.applySlotAttachment(
            context.global.animation,
            slot,
            context,
            attachment,
            context.time
        );

        Logger.status(`[Slot] applied '${slot.name}' t=${context.time.toFixed(3)}`);
    }

    private createSelectionHints(context: ConverterContext): { layerIndex: number, frameIndex: number, elementIndex: number } | undefined {
        try {
            const el = context.element;
            const layer = el.layer;
            const frame = context.frame; 
            const debugName = this.getElementDebugName(el);
            const debug = this.isDebugName(debugName) || this.isDebugName(context.symbolPath);
            if (!layer || !frame) {
                if (debug) {
                    Logger.trace(`[HINT_DBG] No layer/frame for '${debugName}'. layer=${layer ? layer.name : '<null>'} frame=${frame ? frame.startFrame : '<null>'} Path='${context.symbolPath}'`);
                }
                return undefined;
            }

            let timeline: FlashTimeline | null = null;
            let timelineSource = '';

            // Prefer the active (live) timeline: this works both on stage and in edit mode.
            // It also fixes nested symbol sampling where walking parent.libraryItem.timeline
            // cannot ever contain the child's layer object.
            try {
                const activeTl = this._document.getTimeline();
                if (activeTl && activeTl.layers) {
                    for (let i = 0; i < activeTl.layers.length; i++) {
                        if (activeTl.layers[i] === layer) {
                            timeline = activeTl;
                            timelineSource = `active:${activeTl.name}`;
                            break;
                        }
                    }
                }
            } catch (e) {
                // ignore
            }

            // Fallback: attempt to locate the layer in an ancestor's library timeline.
            // This path is useful if we are not in edit mode for some reason.
            if (!timeline) {
                let curr = context.parent;
                while(curr) {
                    if (curr.element && curr.element.libraryItem && curr.element.libraryItem.timeline) {
                        const tl = curr.element.libraryItem.timeline;
                        for(let i=0; i<tl.layers.length; i++) {
                            if (tl.layers[i] === layer) {
                                timeline = tl;
                                timelineSource = `ancestor:${tl.name}`;
                                break;
                            }
                        }
                    }
                    if (timeline) break;
                    curr = curr.parent;
                }
            }
            
            if (!timeline) {
                if (debug) {
                    try {
                        const activeTl = this._document.getTimeline();
                        const activeName = activeTl ? activeTl.name : '<null>';
                        const activeLayers = activeTl && activeTl.layers ? activeTl.layers.length : 0;
                        Logger.trace(`[HINT_DBG] Failed to resolve timeline for '${debugName}'. ActiveTL='${activeName}' layers=${activeLayers}. Layer='${layer.name}'. Frame.start=${frame.startFrame}. Path='${context.symbolPath}'`);
                    } catch (eTl) {
                        Logger.trace(`[HINT_DBG] Failed to resolve timeline for '${debugName}'. Layer='${layer.name}'. Frame.start=${frame.startFrame}. Path='${context.symbolPath}'`);
                    }
                }
                return undefined;
            }

            let layerIndex = -1;
            for (let i = 0; i < timeline.layers.length; i++) {
                if (timeline.layers[i] === layer) {
                    layerIndex = i;
                    break;
                }
            }
            if (layerIndex === -1) {
                if (debug) {
                    const tlName = (timeline as any).name || '<unknown>';
                    Logger.trace(`[HINT_DBG] Timeline resolved (${timelineSource}) but layer not found. TL='${tlName}' layers=${timeline.layers.length} wantedLayer='${layer.name}' Path='${context.symbolPath}'`);
                }
                return undefined;
            }

            let elementIndex = -1;
            if (frame.elements) {
                for (let i = 0; i < frame.elements.length; i++) {
                     if (frame.elements[i] === el) {
                         elementIndex = i;
                         break;
                     }
                }
            }
            if (elementIndex === -1) {
                if (debug) {
                    const tlName = (timeline as any).name || '<unknown>';
                    const elems = frame.elements || [];
                    const list: string[] = [];
                    for (let i = 0; i < elems.length && i < 8; i++) {
                        const ee:any = elems[i];
                        const n = this.getElementDebugName(ee);
                        list.push(`${i}:${n}:${ee.elementType}${ee.instanceType ? '/' + ee.instanceType : ''}`);
                    }
                    Logger.trace(`[HINT_DBG] Layer ok (idx=${layerIndex}) but element not found by identity. TL='${tlName}' (${timelineSource}) frame.start=${frame.startFrame} frameIdx=${(timeline as any).currentFrame} elems=${elems.length} [${list.join(', ')}] wanted='${debugName}'`);
                }
                return undefined;
            }

            if (debug) {
                const tlName = (timeline as any).name || '<unknown>';
                const cf = (timeline as any).currentFrame;
                Logger.trace(`[HINT_DBG] Resolved (${timelineSource}) '${debugName}': tl='${tlName}' cf=${cf} layerIdx=${layerIndex} elIdx=${elementIndex} frame.start=${frame.startFrame} Path='${context.symbolPath}'`);
            }

            return {
                layerIndex: layerIndex,
                // Prefer the active timeline frame when available. This is important for
                // sampling tweened (in-between) frames.
                frameIndex: (timeline && typeof (timeline as any).currentFrame === 'number') ? (timeline as any).currentFrame : frame.startFrame,
                elementIndex: elementIndex
            };
        } catch (e) {
            return undefined;
        }
    }

    private convertBitmapElementSlot(context:ConverterContext):void {
        this.convertElementSlot(
            context, context.element.libraryItem,
            (context, imagePath) => {
                return ImageUtil.exportBitmap(
                    imagePath,
                    context.element,
                    this._document,
                    this._config.rasterExportScale ?? 1,
                    !!this._config.exportImages
                );
            }
        );
    }

    private convertShapeMaskElementSlot(context:ConverterContext, matrix:FlashMatrix = null, controlOffset:{x:number, y:number} = null):void {
        let attachmentName = context.global.shapesCache.get(context.element);
        if (attachmentName == null) {
            attachmentName = ConvertUtil.createAttachmentName(context.element, context);
            context.global.shapesCache.set(context.element, attachmentName);
        }

        const subcontext = context.createSlot(context.element);
        const slot = subcontext.slot;
        const attachment = slot.createAttachment(attachmentName, SpineAttachmentType.CLIPPING) as SpineClippingAttachment;
        context.clipping = attachment;

        // Use adaptive subdivision tolerance from config, default to 2.0 (high quality but reasonable vertex count)
        const tolerance = this._config.maskTolerance ?? 2.0;
        Logger.debug(`[Converter] Processing mask slot '${slot.name}'. Tolerance: ${tolerance}`);
        
        attachment.vertices = ShapeUtil.extractVertices(context.element, tolerance, matrix, controlOffset);
        attachment.vertexCount = attachment.vertices != null ? attachment.vertices.length / 2 : 0;
        
        Logger.debug(`[Converter] Mask '${slot.name}' created with ${attachment.vertexCount} vertices.`);

        if (context.global.stageType === ConverterStageType.STRUCTURE) {
            attachment.end = slot;
            return;
        }

        SpineAnimationHelper.applySlotAttachment(
            context.global.animation,
            slot,
            context,
            attachment,
            context.time
        );
    }

    private convertShapeElementSlot(context:ConverterContext):void {
        this.convertElementSlot(
            context, context.element,
            (context, imagePath) => {
                const hints = this.createSelectionHints(context);
                return ImageUtil.exportShape(imagePath, context.element, this._document, this._config.rasterExportScale ?? 1, !!this._config.exportShapes, hints);
            }
        );
    }

    private composeElementMaskLayer(context:ConverterContext, convertLayer:FlashLayer, allowBaking:boolean):void {
        this.convertElementLayer(
            context.switchContextLayer(convertLayer), convertLayer,
            (subcontext) => {
                const type = subcontext.element.elementType;
                if (type === 'shape') {
                    const m = subcontext.element.matrix;
                    const localAnchorX = subcontext.element.transformationPoint.x;
                    const localAnchorY = subcontext.element.transformationPoint.y;
                    const offsetMatrix = {
                        a: m.a, b: m.b, c: m.c, d: m.d,
                        tx: m.tx - localAnchorX,
                        ty: m.ty - localAnchorY
                    };
                    this.convertShapeMaskElementSlot(subcontext, offsetMatrix, null);
                    context.clipping = subcontext.clipping;
                } else if (type === 'instance') {
                    const innerShape = this.findFirstShapeInSymbol(subcontext.element);
                    if (innerShape) {
                        const im = innerShape.matrix;
                        const localAnchorX = subcontext.element.transformationPoint.x;
                        const localAnchorY = subcontext.element.transformationPoint.y;
                        const offsetMatrix = {
                            a: im.a, b: im.b, c: im.c, d: im.d,
                            tx: im.tx - localAnchorX,
                            ty: im.ty - localAnchorY
                        };
                        const originalElement = subcontext.element;
                        subcontext.element = innerShape;
                        this.convertShapeMaskElementSlot(subcontext, offsetMatrix, null);
                        subcontext.element = originalElement;
                        context.clipping = subcontext.clipping;
                    }
                }
            },
            allowBaking
        );
    }

    private findFirstShapeInSymbol(instance: FlashElement): FlashElement | null {
        if (!instance.libraryItem || !instance.libraryItem.timeline) return null;
        const timeline = instance.libraryItem.timeline;
        for (const layer of timeline.layers) {
            if (layer.layerType !== 'normal') continue;
            for (const frame of layer.frames) {
                for (const element of frame.elements) {
                    if (element.elementType === 'shape') return element;
                }
            }
        }
        return null;
    }

    private disposeElementMaskLayer(context:ConverterContext):void {
        context.clipping = null;
    }

    private convertPrimitiveElement(context:ConverterContext):void {
        this.convertElementSlot(
            context, context.element.libraryItem,
            (context, imagePath) => {
                return ImageUtil.exportLibraryItem(
                    imagePath,
                    context.element,
                    this._config.rasterExportScale ?? 1,
                    !!this._config.exportShapes
                );
            }
        );
    }

    private convertCompositeElementLayer(context:ConverterContext, convertLayer:FlashLayer, allowBaking:boolean):void {
        this.convertElementLayer(
            context.switchContextLayer(convertLayer), convertLayer,
            (subcontext) => {
                const { elementType, instanceType } = subcontext.element;
                if (elementType === 'shape') this.convertShapeElementSlot(subcontext);
                if (elementType === 'text' && this._config.exportTextAsShapes) this.convertShapeElementSlot(subcontext);
                if (elementType === 'instance') {
                    if (instanceType === 'bitmap') this.convertBitmapElementSlot(subcontext);
                    if (instanceType === 'symbol') this.convertElement(subcontext);
                }
            },
            allowBaking
        );
    }

    private getLiveTransform(context: ConverterContext, frameIndex: number): { matrix: FlashMatrix, transformX: number, transformY: number, colorAlpha?: number, colorRed?: number, colorMode?: string } | null {
        const dom = this._document;
        const timeline = dom.getTimeline();
        
        try {
            timeline.currentFrame = frameIndex;
            const isDbg = this.shouldDebugElement(context, context.element, undefined);

            if (isDbg) {
                Logger.trace(`    [LIVE_DBG] Enter '${this.getElementDebugName(context.element)}' frame=${frameIndex} tl='${timeline.name}' cf=${timeline.currentFrame} editModeTl='${this._document.getTimeline().name}' Path='${context.symbolPath}'`);
            }

            const hints = this.createSelectionHints(context);
            if (!hints) {
                const dn = this.getElementDebugName(context.element);
                if (this.isDebugName(dn) || this.isDebugName(context.symbolPath)) {
                    Logger.trace(`    [LIVE_DBG] No selection hints for '${dn}' at frame ${frameIndex}. Path='${context.symbolPath}'`);
                }
                return null;
            }
            if (isDbg) {
                Logger.trace(`    [LIVE_DBG] Hints for '${this.getElementDebugName(context.element)}' @${frameIndex}: layerIdx=${hints.layerIndex} frameIdx=${hints.frameIndex} elIdx=${hints.elementIndex} tl='${timeline.name}'`);
            }

            // Aggressively ensure the layer is visible and unlocked for selection
            const layer = timeline.layers[hints.layerIndex];
            const wasLocked = layer.locked;
            const wasVisible = layer.visible;
            layer.locked = false;
            layer.visible = true;

            dom.selectNone();
            const frame = layer.frames[frameIndex];
            if (!frame) {
                layer.locked = wasLocked;
                layer.visible = wasVisible;
                return null;
            }

            // Fast path: keyframes and untweened spans hold the authored pose; avoid selection/bake.
            // This also helps after a span was baked once: every frame becomes a keyframe.
            // Selection is unreliable with several instances of one symbol in a frame: it can
            // return a sibling, so a mirrored pair would collapse onto one side.
            if ((frame.startFrame === frameIndex || frame.tweenType === 'none') && frame.elements && frame.elements.length > 0) {
                const directEl = frame.elements[hints.elementIndex] || frame.elements[0];
                const res = {
                    matrix: directEl.matrix,
                    transformX: (directEl as any).transformX,
                    transformY: (directEl as any).transformY,
                    colorAlpha: (directEl as any).colorAlphaPercent,
                    colorRed: (directEl as any).colorRedPercent,
                    colorMode: (directEl as any).colorMode
                };
                layer.locked = wasLocked;
                layer.visible = wasVisible;
                return res;
            }

            if (isDbg) {
                const elems = frame.elements || [];
                const list: string[] = [];
                for (let i = 0; i < elems.length && i < 10; i++) {
                    const ee:any = elems[i];
                    const n = this.getElementDebugName(ee);
                    const m:any = ee.matrix;
                    list.push(`${i}:${n}:${ee.elementType}${ee.instanceType ? '/' + ee.instanceType : ''}(tx=${m?.tx?.toFixed ? m.tx.toFixed(2) : 'NA'} ty=${m?.ty?.toFixed ? m.ty.toFixed(2) : 'NA'})`);
                }
                Logger.trace(`    [LIVE_DBG] Frame snapshot: layer='${layer.name}' frame.start=${frame.startFrame} tween='${frame.tweenType}' elems=${elems.length} [${list.join(', ')}]`);
            }

            let el = frame.elements[hints.elementIndex];
            if (!el) {
                Logger.trace(`    [LIVE] No element at index ${hints.elementIndex} on layer ${hints.layerIndex} frame ${frameIndex}`);
                layer.locked = wasLocked;
                layer.visible = wasVisible;
                return null;
            }

            // In some Animate tween setups, the element index can shift in in-between frames
            // (e.g. additional helper instances). If we are debugging and selection is failing,
            // try to locate by name within the frame.
            if (isDbg && this.isDebugName(this.getElementDebugName(context.element))) {
                const expectedName = this.getElementDebugName(context.element);
                if (expectedName && expectedName !== '<anon>' && expectedName !== this.getElementDebugName(el) && frame.elements && frame.elements.length > 1) {
                    for (let i = 0; i < frame.elements.length; i++) {
                        const cand = frame.elements[i];
                        if (this.getElementDebugName(cand) === expectedName) {
                            // Override the target element for selection.
                            const prevIdx = hints.elementIndex;
                            (hints as any).elementIndex = i;
                            el = cand;
                            if (isDbg) Logger.trace(`    [LIVE_DBG] elementIndex remap: ${prevIdx} -> ${i} (name match '${expectedName}')`);
                            break;
                        }
                    }
                }
            }

            if (isDbg) {
                const elName = this.getElementDebugName(el);
                Logger.trace(`    [LIVE_DBG] FrameEl '${elName}' type=${(el as any).elementType}/${(el as any).instanceType || ''} layer='${layer.name}' frame.start=${frame.startFrame} tween='${frame.tweenType}'`);
            }
            
            el.selected = true;
            
            // Selection sometimes fails in JSFL if not forced
            if (dom.selection.length === 0) {
                dom.selection = [el];
            }

            if (isDbg) {
                Logger.trace(`    [LIVE_DBG] Selection count=${dom.selection.length} after select for '${this.getElementDebugName(el)}' @${frameIndex}`);
            }

            // Additional fallback: if selection is empty, try selecting by layer+frame range.
            if (dom.selection.length === 0) {
                try {
                    // Attempt to force-refresh selection by selecting the exact frame range.
                    timeline.setSelectedLayers(hints.layerIndex);
                    timeline.setSelectedFrames(frameIndex, frameIndex + 1);
                    dom.selectNone();
                    el.selected = true;
                    if (dom.selection.length === 0) dom.selection = [el];
                    if (isDbg) {
                        Logger.trace(`    [LIVE_DBG] After layer/frame select fallback: selection=${dom.selection.length} @${frameIndex}`);
                    }
                } catch (eSel) {
                    if (isDbg) Logger.trace(`    [LIVE_DBG] Layer/frame select fallback failed: ${eSel}`);
                }
            }

            if (dom.selection.length > 0) {
                const selected = dom.selection[0];
                if (isDbg) {
                    const sm:any = selected.matrix as any;
                    Logger.trace(`    [LIVE_DBG] Selected '${this.getElementDebugName(selected)}' @${frameIndex}: tx=${sm.tx.toFixed(2)} ty=${sm.ty.toFixed(2)} a=${sm.a.toFixed(4)} d=${sm.d.toFixed(4)} alpha=${(selected as any).colorAlphaPercent}`);
                    Logger.trace(`    [LIVE_DBG] Selected props: x=${(selected as any).x?.toFixed ? (selected as any).x.toFixed(2) : 'NA'} y=${(selected as any).y?.toFixed ? (selected as any).y.toFixed(2) : 'NA'} transform=(${(selected as any).transformX?.toFixed ? (selected as any).transformX.toFixed(2) : 'NA'}, ${(selected as any).transformY?.toFixed ? (selected as any).transformY.toFixed(2) : 'NA'}) pivot=(${(selected as any).transformationPoint?.x?.toFixed ? (selected as any).transformationPoint.x.toFixed(2) : 'NA'}, ${(selected as any).transformationPoint?.y?.toFixed ? (selected as any).transformationPoint.y.toFixed(2) : 'NA'}) colorMode=${(selected as any).colorMode}`);
                }
                const res = {
                    matrix: selected.matrix,
                    transformX: selected.transformX,
                    transformY: selected.transformY,
                    // Capture live color data for debugging
                    colorAlpha: selected.colorAlphaPercent,
                    colorRed: selected.colorRedPercent,
                    colorMode: selected.colorMode
                };
                layer.locked = wasLocked;
                layer.visible = wasVisible;
                return res;
            } else {
                Logger.trace(`    [LIVE] Selection failed for '${el.name || '<anon>'}' at frame ${frameIndex} even after forcing.`);
            }

            // Motion tweens (and some other tween types) do not reliably expose interpolated
            // matrices via DOM selection in JSFL. When selection fails on a motion span,
            // bake the WHOLE span into keyframes (once) and read the baked element.
            if (frame && frame.tweenType === 'motion') {
                try {
                    if (isDbg) {
                        Logger.trace(`    [LIVE_DBG] Motion tween selection failed. Baking span at ${frameIndex} (spanStart=${frame.startFrame} dur=${frame.duration}).`);
                    }

                    // Keep UI updates disabled as much as possible. Some Animate versions
                    // require livePreview=true for correct sampling, so we toggle it only
                    // for the duration of the bake and then restore.
                    let hadLivePreview = false;
                    let prevLivePreview: any = null;
                    if ((dom as any).livePreview !== undefined) {
                        hadLivePreview = true;
                        try { prevLivePreview = (dom as any).livePreview; } catch (e) { prevLivePreview = null; }
                        try { (dom as any).livePreview = true; } catch (e) {}
                    }

                    try {
                        const spanStart = frame.startFrame;
                        const spanEndExclusive = frame.startFrame + frame.duration;

                        if (!this.isSpanBaked(timeline, hints.layerIndex, spanStart, frameIndex)) {
                            this.bakeSpanToKeyframes(timeline, hints.layerIndex, spanStart, spanEndExclusive, isDbg, '    [LIVE_DBG]');
                        }
                    } finally {
                        if (hadLivePreview) {
                            try { (dom as any).livePreview = prevLivePreview; } catch (e) {}
                        }
                    }

                    const bakedLayer = timeline.layers[hints.layerIndex];
                    const bakedFrame = bakedLayer ? bakedLayer.frames[frameIndex] : null;
                    if (bakedFrame && bakedFrame.elements && bakedFrame.elements.length > 0) {
                        let bakedEl = bakedFrame.elements[hints.elementIndex] || bakedFrame.elements[0];
                        if (bakedFrame.elements.length > 1) {
                            const expected = this.getElementDebugName(context.element);
                            for (let i = 0; i < bakedFrame.elements.length; i++) {
                                const cand = bakedFrame.elements[i];
                                if (this.getElementDebugName(cand) === expected) {
                                    bakedEl = cand;
                                    break;
                                }
                            }
                        }

                        if (isDbg) {
                            const bm:any = bakedEl.matrix as any;
                            Logger.trace(`    [LIVE_DBG] BakedEl '${this.getElementDebugName(bakedEl)}' @${frameIndex}: tx=${bm.tx.toFixed(2)} ty=${bm.ty.toFixed(2)} a=${bm.a.toFixed(4)} d=${bm.d.toFixed(4)} alpha=${(bakedEl as any).colorAlphaPercent} mode=${(bakedEl as any).colorMode}`);
                        }

                        const res = {
                            matrix: bakedEl.matrix,
                            transformX: bakedEl.transformX,
                            transformY: bakedEl.transformY,
                            colorAlpha: (bakedEl as any).colorAlphaPercent,
                            colorRed: (bakedEl as any).colorRedPercent,
                            colorMode: (bakedEl as any).colorMode
                        };

                        layer.locked = wasLocked;
                        layer.visible = wasVisible;
                        return res;
                    } else if (isDbg) {
                        Logger.trace(`    [LIVE_DBG] Bake produced no elements at ${frameIndex} (layer='${layer.name}').`);
                    }
                } catch (eBake) {
                    if (isDbg) Logger.trace(`    [LIVE_DBG] Motion bake fallback failed at ${frameIndex}: ${eBake}`);
                }
            }

            layer.locked = wasLocked;
            layer.visible = wasVisible;
        } catch (e) {
            Logger.warning(`[Converter] LiveTransform failed for frame ${frameIndex} (Layer ${context.layer?.name}): ${e}`);
        }
        return null;
    }

    private convertCompositeElement(context:ConverterContext):void {
        const item = context.element.libraryItem;
        if (!item) return;

        const indent = this.getIndent(context.recursionDepth);
        if (Logger.isTraceEnabled()) Logger.trace(`${indent}[STRUCT] Symbol: ${item.name} (Depth: ${context.recursionDepth})`);

        if (context.recursionDepth > 32) {
            Logger.warning(`${indent}[WARN] Max recursion depth reached for ${item.name}. Skipping.`);
            return;
        }
        
        let canEdit = false;
        let mustRestoreContext = false;
        const currentTl = this._document.getTimeline();
        
        if (!this.isTimelineForLibraryItem(currentTl.name, item)) {
            if (this._document.library.itemExists(item.name)) {
                // ALWAYS enter edit mode to enable "Live" matrix sampling for all depths.
                // This ensures nested tweens are correctly interpolated.
                this._document.library.editItem(item.name);
                canEdit = true;
                mustRestoreContext = true;
            }
        } else {
            canEdit = true; 
        }

        try {
            const timeline = canEdit ? this._document.getTimeline() : item.timeline;
            const layers = timeline.layers;

            // SAVE CONTEXT FRAME: Prevent frame leaks between layers
            const savedFrame = context.frame;
            this.separateConflictingSameNamedLayers(context, layers);

            for (let i = layers.length - 1; i >= 0; i--) {
                const layer = layers[i];
                
                // RESTORE CONTEXT FRAME: Ensure each layer starts with the correct parent frame context
                context.frame = savedFrame;

                if (!layer.visible) {
                    if (Logger.isTraceEnabled()) Logger.trace(`${indent}  [LAYER] Skipping Hidden Layer: ${layer.name}`);
                    continue;
                }

                if (Logger.isTraceEnabled()) Logger.trace(`${indent}  [LAYER] Processing: ${layer.name} (Type: ${layer.layerType})`);

                if (layer.layerType === 'normal' || layer.layerType === 'guided') {
                    this.convertCompositeElementLayer(context, layer, canEdit);
                } else if (layer.layerType === 'masked') {
                    const mask = LayerMaskUtil.extractTargetMask(layers, i);
                    if (mask) this.composeElementMaskLayer(context, mask, canEdit);
                    this.convertCompositeElementLayer(context, layer, canEdit);
                } else if (layer.layerType === 'mask') {
                    this.disposeElementMaskLayer(context);
                }
            }
        } finally {
            if (mustRestoreContext) {
                this._document.exitEditMode();
            }
        }
    }

    // Same-named sibling layers share bones by name. A shared bone holds one pose per
    // frame, so a layer that poses an element differently from such a sibling at the same
    // frame gets its own bones; otherwise one of the two drawings silently disappears.
    private separateConflictingSameNamedLayers(context: ConverterContext, layers: FlashLayer[]): void {
        const identities = context.global.layerBoneIdentities;
        const converted: FlashLayer[] = [];
        for (let i = layers.length - 1; i >= 0; i--) {
            const layer = layers[i];
            if (!layer.visible || (layer.layerType !== 'normal' && layer.layerType !== 'guided' && layer.layerType !== 'masked')) continue;
            for (let k = 0; k < converted.length; k++) {
                // Only the siblings still on the shared bones can clash with this layer.
                if (converted[k].name === layer.name && !identities.has(converted[k]) && this.layersPoseDifferently(converted[k], layer)) {
                    identities.set(layer, layer.name + '#' + i);
                    Logger.debug(`[LAYER] '${layer.name}' (index ${i}) poses differently from a same-named sibling; giving it its own bones.`);
                    break;
                }
            }
            converted.push(layer);
        }
    }

    private layersPoseDifferently(a: FlashLayer, b: FlashLayer): boolean {
        // JSFL builds a new frame array on every layer.frames read.
        const aFrames = a.frames;
        const bFrames = b.frames;
        const count = Math.min(aFrames.length, bFrames.length);
        for (let f = 0; f < count; f++) {
            const aFrame = aFrames[f];
            const bFrame = bFrames[f];
            // A span holds one pose until either layer's next keyframe.
            if (!aFrame || !bFrame || (aFrame.startFrame !== f && bFrame.startFrame !== f)) continue;
            const left = aFrame.elements;
            const right = bFrame.elements;
            if (!left || !right) continue;
            for (let e = 0; e < left.length && e < right.length; e++) {
                const m = left[e].matrix;
                const n = right[e].matrix;
                if (Math.abs(m.a - n.a) > 0.0001 || Math.abs(m.b - n.b) > 0.0001 || Math.abs(m.c - n.c) > 0.0001
                    || Math.abs(m.d - n.d) > 0.0001 || Math.abs(m.tx - n.tx) > 0.01 || Math.abs(m.ty - n.ty) > 0.01) {
                    return true;
                }
            }
        }
        return false;
    }

    private hideLayerSlots(context: ConverterContext, layer: FlashLayer, time: number, reason: string = 'unspecified'): void {
        const slots = context.global.layersCache.get(layer);
        const bones = context.global.layerBonesCache.get(layer);
        const scopeBone = context.bone;
        const indent = this.getIndent(context.recursionDepth);

        if (Logger.isTraceEnabled()) {
            const frameStart = context.frame ? context.frame.startFrame : -1;
            Logger.trace(`${indent}    [Visibility] hideLayerSlots reason='${reason}' layer='${layer.name}' time=${time.toFixed(3)} ctx.time=${context.time.toFixed(3)} ctx.offset=${context.timeOffset.toFixed(3)} frame.start=${frameStart} slots=${slots ? slots.length : 0} bones=${bones ? bones.length : 0} path='${context.symbolPath}'`);
        }

        if (slots && slots.length > 0) {
            for (const s of slots) {
                if (scopeBone && !this.isBoneDescendant(s.bone, scopeBone)) {
                    if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Skipping slot '${s.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name}) because it is outside scope bone '${scopeBone.name}'`);
                    continue;
                }
                if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Hiding slot '${s.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name})`);
                SpineAnimationHelper.applySlotAttachment(context.global.animation, s, context, null, time);
                
                // Also hide all children slots recursively
                this.hideChildSlots(context, s.bone, time);
            }
        }

        // Fix: Also hide slots associated with bones on this layer (for nested symbols)
        if (bones && bones.length > 0) {
            for (const b of bones) {
                if (scopeBone && !this.isBoneDescendant(b, scopeBone)) {
                    if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Skipping bone '${b.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name}) because it is outside scope bone '${scopeBone.name}'`);
                    continue;
                }
                if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Hiding children of bone '${b.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name})`);
                this.hideChildSlots(context, b, time);
            }
        }
    }

    private isBoneDescendant(candidateBone: any, ancestorBone: any): boolean {
        if (!candidateBone || !ancestorBone) return false;
        let curr = candidateBone;
        while (curr) {
            if (curr === ancestorBone) return true;
            curr = curr.parent;
        }
        return false;
    }

    private hideChildSlots(context: ConverterContext, parentBone: any, time: number): void {
        const skeleton = context.global.skeleton;
        const animation = context.global.animation;
        for (let i = 0; i < skeleton.slots.length; i++) {
            const slot = skeleton.slots[i];
            
            // Optimization: slot.bone.name.indexOf(parentBone.name + "/") === 0 
            // would also work if we used naming conventions strictly.
            // But checking the actual parent reference is safer.
            
            if (this.isBoneDescendant(slot.bone, parentBone)) {
                SpineAnimationHelper.applySlotAttachment(animation, slot, context, null, time);
            }
        }
    }

    /**
     * Hides slots under this layer's bones that the frame just converted did not key.
     *
     * When a keyframe swaps one nested symbol for another, both instances resolve to the
     * same bone, but the old symbol's inner layers become slots that nothing keys again.
     * Spine then keeps showing their last attachment for the rest of the animation.
     */
    private hideSlotsNotKeyedSince(context: ConverterContext, layer: FlashLayer, serialBefore: number, time: number): void {
        const layerBones = context.global.layerBonesCache.get(layer);
        if (!layerBones || layerBones.length === 0) return;

        const scopeBone = context.bone;
        const bones: any[] = [];
        for (const b of layerBones) {
            if (!scopeBone || this.isBoneDescendant(b, scopeBone)) bones.push(b);
        }
        if (bones.length === 0) return;

        let keyedSlots = context.global.layerKeyedSlotsCache.get(layer);
        if (!keyedSlots) {
            keyedSlots = [];
            context.global.layerKeyedSlotsCache.set(layer, keyedSlots);
        }

        const animation = context.global.animation;
        const slots = context.global.skeleton.slots;
        for (let i = 0; i < slots.length; i++) {
            const slot = slots[i];
            if (!this.isBoneUnderAny(slot.bone, bones)) continue;
            if (slot.attachmentKeySerial > serialBefore) {
                if (keyedSlots.indexOf(slot) === -1) keyedSlots.push(slot);
                continue;
            }
            // Only this layer's own content can go stale here; a same-named sibling layer
            // shares these bones but holds its slots on its own schedule.
            if (keyedSlots.indexOf(slot) === -1) continue;

            const group = animation.findSlotTimeline(slot);
            const timeline = group ? group.findTimeline(SpineTimelineType.ATTACHMENT) : null;
            if (!timeline) continue;

            // The key in effect at `time`. Already hidden needs nothing; a visible key at this
            // exact time came from a same-named sibling layer, which shares this layer's bones.
            let current: any = null;
            for (const f of timeline.frames) {
                if (f.time <= time + 0.000001 && (current == null || f.time >= current.time)) current = f;
            }
            if (current == null || current.name == null) continue;
            if (Math.abs(current.time - time) <= 0.000001) continue;

            if (Logger.isTraceEnabled()) Logger.trace(`${this.getIndent(context.recursionDepth)}    [Visibility] Hiding stale slot '${slot.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name}, last shown '${current.name}' at ${current.time.toFixed(3)})`);
            SpineAnimationHelper.applySlotAttachment(animation, slot, context, null, time);
        }
    }

    private isBoneUnderAny(bone: any, ancestors: any[]): boolean {
        for (let curr = bone; curr; curr = curr.parent) {
            if (ancestors.indexOf(curr) !== -1) return true;
        }
        return false;
    }

    private registerLayerBone(context: ConverterContext, layer: FlashLayer, bone: any): void {
        if (!bone) return;
        let bones = context.global.layerBonesCache.get(layer);
        if (!bones) {
            bones = [];
            context.global.layerBonesCache.set(layer, bones);
        }
        if (bones.indexOf(bone) === -1) bones.push(bone);
    }

    private convertElementLayer(context:ConverterContext, layer:FlashLayer, factory:LayerConvertFactory, allowBaking:boolean = true):void {
        const { label, stageType, frameRate } = context.global;
        let start = 0, end = layer.frames.length - 1;
        
        const indent = this.getIndent(context.recursionDepth);

        let isNestedFlattening = false;
        let targetFrame = 0;
        let nestedHideReason:string = null;

        if (context.parent == null && label != null && stageType === ConverterStageType.ANIMATION) {
            start = label.startFrameIdx;
            end = label.endFrameIdx;
        } else if (context.parent != null && stageType === ConverterStageType.ANIMATION) {
            try {
                const instance = context.element as any;
                // FIX: Check context.frame instead of context.parent.frame
                // We rely on the current context's frame/internalFrame to determine state relative to parent
                if (instance && instance.libraryItem && instance.libraryItem.timeline && context.frame) {
                    const tl = instance.libraryItem.timeline;
                    
                    // NESTED TIME RESOLUTION:
                    // Use THIS context's internal frame (passed from parent's loop) to determine playhead position.
                    // This ensures "Animations in Animations" stay in sync because context.internalFrame IS the parent's current frame index.
                    const parentInternalFrame = (context.internalFrame !== undefined) ? context.internalFrame : 0;
                    const parentKeyframeStart = context.frame.startFrame;
                    const frameOffset = Math.max(0, parentInternalFrame - parentKeyframeStart);
                    
                    const firstFrame = (instance.firstFrame !== undefined) ? instance.firstFrame : 0;
                    const loopMode = (instance.loop !== undefined) ? instance.loop : 'loop'; 
                    const tlFrameCount = tl.frameCount;
                    
                    if (tlFrameCount <= 0) {
                        Logger.warning(`${indent}[NESTED] Instance '${instance.name || instance.libraryItem.name}' has no timeline frames. Hiding layer '${layer.name}' path='${context.symbolPath}'.`);
                        if (stageType === ConverterStageType.ANIMATION) {
                            this.hideLayerSlots(context, layer, context.time, 'flatten-empty-nested-timeline');
                        }
                        return;
                    }
                    
                    if (loopMode === 'single frame') {
                        targetFrame = firstFrame;
                    } else if (loopMode === 'play once') {
                        targetFrame = firstFrame + frameOffset;
                        if (targetFrame >= tlFrameCount) {
                            nestedHideReason = `flatten-play-once-finished(requested=${targetFrame}, total=${tlFrameCount})`;
                        }
                    } else { // loop
                        targetFrame = (firstFrame + frameOffset) % tlFrameCount;
                    }
                    
                    Logger.trace(`${indent}    [NESTED] Instance: ${instance.name || instance.libraryItem.name} Loop: ${loopMode} FirstFrame: ${firstFrame} ParentFrame: ${parentInternalFrame} Offset: ${frameOffset} Target: ${targetFrame}/${tlFrameCount}`);

                    if (nestedHideReason != null) {
                        Logger.trace(`${indent}    [NESTED] Hiding exhausted play-once instance '${instance.name || instance.libraryItem.name}' on layer '${layer.name}' reason='${nestedHideReason}' path='${context.symbolPath}'`);
                        if (stageType === ConverterStageType.ANIMATION) {
                            this.hideLayerSlots(context, layer, context.time, nestedHideReason);
                        }
                        return;
                    }

                    if (targetFrame >= 0 && targetFrame < layer.frames.length) {
                        isNestedFlattening = true;
                        start = targetFrame;
                        end = targetFrame;
                    } else {
                        Logger.warning(`${indent}[NESTED] Resolved frame ${targetFrame} is outside layer '${layer.name}' (${layer.frames.length} frames) for instance '${instance.name || instance.libraryItem.name}'. Hiding layer. Path='${context.symbolPath}'`);
                        if (stageType === ConverterStageType.ANIMATION) {
                            this.hideLayerSlots(context, layer, context.time, `flatten-invalid-target-frame(${targetFrame})`);
                        }
                        return;
                    }
                }
            } catch (e) {
                Logger.warning(`${indent}[NESTED] Failed frame resolution for layer '${layer.name}' path='${context.symbolPath}': ${e}`);
            }
        }

        if (Logger.isTraceEnabled()) {
            const frameStart = context.frame ? context.frame.startFrame : -1;
            const parentName = layer.parentLayer ? layer.parentLayer.name : '<none>';
            const labelName = label ? label.name : '<none>';
            Logger.trace(`${indent}  [LAYER_CTX] Stage=${stageType} Layer='${layer.name}' Type=${layer.layerType} Parent='${parentName}' Label='${labelName}' Range=${start}-${end} Nested=${isNestedFlattening} CtxTime=${context.time.toFixed(3)} CtxOffset=${context.timeOffset.toFixed(3)} Internal=${context.internalFrame} Frame.start=${frameStart} Path='${context.symbolPath}'`);
        }
        
        if (isNestedFlattening) {
            const frame = layer.frames[start];
            if (!frame) return;

            const time = context.time;
            Logger.trace(`${indent}  [FLATTEN] ${layer.name} Frame: ${start} (AbsTime: ${time.toFixed(3)}) (context.timeOffset: ${context.timeOffset.toFixed(3)})`);
            const flattenDelta = time - context.timeOffset;
            if (Logger.isTraceEnabled() && Math.abs(flattenDelta) > 0.0001) {
                Logger.trace(`${indent}    [FLATTEN_TIME] Layer='${layer.name}' using absolute context.time=${time.toFixed(3)} instead of context.timeOffset=${context.timeOffset.toFixed(3)} (delta=${flattenDelta.toFixed(3)}) frame=${start} path='${context.symbolPath}'`);
            }
            if (frame.elements.length === 0) {
                if (stageType === ConverterStageType.ANIMATION) {
                    this.hideLayerSlots(context, layer, time, `flatten-empty-frame(target=${start})`);
                }
                return; 
            }

            const activeSlots: any[] = [];
            const serialBefore = context.global.attachmentKeySerial;
            for (let eIdx = 0; eIdx < frame.elements.length; eIdx++) {
                let el = frame.elements[eIdx];
                
                let matrixOverride: FlashMatrix = null;
                let positionOverride: {x:number, y:number} = null;
                let colorOverride: IColorData = null;
                
                if (stageType === ConverterStageType.ANIMATION) {
                    const elName = el.name || el.libraryItem?.name || '<anon>';
                    
                    // SAVE CONTEXT STATE: getLiveTransform uses switchContext... which mutates the context
                    const savedElement = context.element;
                    const savedFrame = context.frame;
                    
                    const live = this.getLiveTransform(context.switchContextFrame(frame).switchContextElement(el), start);
                    
                    // RESTORE CONTEXT STATE
                    context.element = savedElement;
                    context.frame = savedFrame;

                    if (live) {
                        Logger.trace(`${indent}    [LIVE] Sampled '${elName}' at frame ${start}: tx=${live.matrix.tx.toFixed(2)} ty=${live.matrix.ty.toFixed(2)}`);
                        matrixOverride = live.matrix;
                        positionOverride = { x: live.transformX, y: live.transformY };

                        // Capture live color (alpha/tint) for nested symbols too.
                        // Without this, nested motion tweens often snap opacity at the end.
                        if (live.colorMode) {
                            colorOverride = {
                                visible: (el as any).visible !== undefined ? (el as any).visible : true,
                                alphaPercent: live.colorAlpha !== undefined ? live.colorAlpha : 100,
                                alphaAmount: 0,
                                redPercent: live.colorRed !== undefined ? live.colorRed : 100,
                                redAmount: 0,
                                greenPercent: 100,
                                greenAmount: 0,
                                bluePercent: 100,
                                blueAmount: 0
                            };
                        }
                    } else {
                        Logger.trace(`${indent}    [LIVE] Sampling failed for '${elName}' at frame ${start}. Using context matrix.`);
                    }

                    if (this.isDebugName(elName)) {
                        const m:any = el.matrix;
                        const mo:any = matrixOverride as any;
                        const px = positionOverride ? positionOverride.x.toFixed(2) : 'NA';
                        const py = positionOverride ? positionOverride.y.toFixed(2) : 'NA';
                        Logger.trace(`${indent}    [FLATTEN_DBG] '${elName}' frame=${start} ctxTime=${context.time.toFixed(3)} timeOffset=${context.timeOffset.toFixed(3)} el.matrix(tx=${m.tx.toFixed(2)} ty=${m.ty.toFixed(2)} a=${m.a.toFixed(4)} d=${m.d.toFixed(4)}) override=${mo ? `tx=${mo.tx.toFixed(2)} ty=${mo.ty.toFixed(2)} a=${mo.a.toFixed(4)} d=${mo.d.toFixed(4)}` : 'none'} posOverride=(${px}, ${py})`);
                    }
                }

                // FIX: When flattening, we pass 0 as time because context.time is already absolute for Spine.
                const sub = context.switchContextFrame(frame).createBone(el, 0, matrixOverride, positionOverride, colorOverride);
                this.registerLayerBone(context, layer, sub.bone);
                sub.internalFrame = start; // Store the calculated internal frame for child symbols
                if (el.elementType === 'instance' && el.instanceType === 'symbol' && stageType === ConverterStageType.ANIMATION) {
                    const instance = el as any;
                    const firstFrameOffset = (instance.firstFrame || 0) / frameRate;
                    // timeOffset must be set relative to the new sub-context's absolute time
                    sub.timeOffset = sub.time - firstFrameOffset;
                }

                let frameSlot: any = null;
                const originalCreateSlot = sub.createSlot;
                sub.createSlot = (element: FlashElement) => {
                    const res = originalCreateSlot.call(sub, element);
                    frameSlot = res.slot;
                    return res;
                };

                factory(sub);
                if (frameSlot) activeSlots.push(frameSlot);
            }

            if (stageType === ConverterStageType.ANIMATION) {
                const allLayerSlots = context.global.layersCache.get(layer);
                if (allLayerSlots) {
                    for (let sIdx = 0; sIdx < allLayerSlots.length; sIdx++) {
                        const s = allLayerSlots[sIdx];
                        if (context.bone && !this.isBoneDescendant(s.bone, context.bone)) {
                            if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Flatten skipping slot '${s.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name}) because it is outside scope bone '${context.bone.name}'`);
                            continue;
                        }

                        let isActive = false;
                        for (let aIdx = 0; aIdx < activeSlots.length; aIdx++) {
                            if (activeSlots[aIdx] === s) {
                                isActive = true;
                                break;
                            }
                        }

                        if (!isActive) {
                            if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Flatten auto-hiding inactive slot '${s.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name})`);
                            SpineAnimationHelper.applySlotAttachment(context.global.animation, s, context, null, time);
                            this.hideChildSlots(context, s.bone, time);
                        }
                    }
                }
                this.hideSlotsNotKeyedSince(context, layer, serialBefore, time);
            }

            return;
        }

        if (Logger.isTraceEnabled()) Logger.trace(`${indent}  [LOOP] ${layer.name}: Start=${start} End=${end}`);
        for (let i = start; i <= end; i++) {
            let time = (i - start) / frameRate;
            time += context.timeOffset;

            if (i < 0 || i >= layer.frames.length || !layer.frames[i]) {
                if (stageType === ConverterStageType.ANIMATION) {
                    this.hideLayerSlots(context, layer, time, `loop-missing-frame(i=${i})`);
                }
                continue;
            }

            const frame = layer.frames[i];
            if (!frame) continue;

            // ANIMATION: For classic tweens with a curve that Spine can represent, we only need
            // the keyframes (startFrame entries). JSFL does not reliably expose interpolated
            // element transforms for in-between frames without baking.
            if (stageType === ConverterStageType.ANIMATION && i !== frame.startFrame) {
                const isGuided = (layer.parentLayer && layer.parentLayer.layerType === 'guide');
                const isClassic = frame.tweenType === 'classic';
                const isNoneTween = frame.tweenType === 'none';

                let classicCurveSupported = false;
                if (isClassic && !isGuided) {
                    // Linear / standard easing are supported. Custom ease is only supported
                    // when it is a single cubic bezier segment (4 points).
                    if (!frame.hasCustomEase) {
                        classicCurveSupported = true;
                    } else {
                        try {
                            const pts:any = frame.getCustomEase();
                            classicCurveSupported = !!(pts && pts.length === 4);
                        } catch (e) {
                            classicCurveSupported = false;
                        }
                    }
                }

                if (isNoneTween || classicCurveSupported || !allowBaking) {
                    // Even with no tween or supported ease, we must NOT skip if the frame
                    // contains symbol instances with internal animated timelines (e.g. nested
                    // movie clips playing their own rotation/scale tweens). Each parent frame
                    // advances the child's playhead, so we need frame-by-frame sampling.
                    let hasNestedAnimation = false;
                    if (isNoneTween) {
                        for (let eCheck = 0; eCheck < frame.elements.length; eCheck++) {
                            const elCheck = frame.elements[eCheck] as any;
                            if (elCheck.elementType === 'instance' && elCheck.instanceType === 'symbol') {
                                const loopMode: string = elCheck.loop || 'loop';
                                if (loopMode !== 'single frame') {
                                    // Check if the child symbol's timeline has more than 1 frame
                                    try {
                                        const libItem = elCheck.libraryItem;
                                        if (libItem && libItem.timeline && libItem.timeline.frameCount > 1) {
                                            hasNestedAnimation = true;
                                            if (Logger.isTraceEnabled()) {
                                                Logger.trace(`${indent}    [NESTED_DETECT] Frame ${i}: element '${elCheck.name || libItem.name}' has internal timeline (${libItem.timeline.frameCount} frames, loop='${loopMode}') - forcing sampling`);
                                            }
                                            break;
                                        }
                                    } catch (e) {
                                        // libraryItem may not be accessible; skip this element
                                    }
                                }
                            }
                        }
                    }
                    if (!hasNestedAnimation) {
                        continue;
                    }
                }
            }

            // STRUCTURE pass should only visit keyframes.
            // Visiting in-between frames can explode work (e.g. long particle spans) and freeze Animate.
            if (stageType !== ConverterStageType.ANIMATION && i !== frame.startFrame) {
                continue;
            }
            
            if (Logger.isTraceEnabled()) Logger.trace(`${indent}  [STEP] Frame: ${i} (Time: ${time.toFixed(3)})`);
            if (this._config.exportFrameCommentsAsEvents && frame.labelType === 'comment') {
                context.global.skeleton.createEvent(frame.name);
                if (stageType === ConverterStageType.ANIMATION) SpineAnimationHelper.applyEventAnimation(context.global.animation, frame.name, time);
            }
            
            if (frame.elements.length === 0) {
                if (stageType === ConverterStageType.ANIMATION) {
                    this.hideLayerSlots(context, layer, time, `loop-empty-frame(i=${i})`);
                }
                continue;
            }
            
            const activeSlots: any[] = [];
            const serialBefore = context.global.attachmentKeySerial;
            for (let eIdx = 0; eIdx < frame.elements.length; eIdx++) {
                let el = frame.elements[eIdx];
                const elName = el.name || el.libraryItem?.name || '<anon>';
                if (stageType === ConverterStageType.ANIMATION) {
                    if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [ELEM] Processing element '${elName}' at Frame ${i} (Start: ${frame.startFrame})`);
                }

                let parentMat: FlashMatrix = null;
                if (layer.parentLayer) {
                    this._document.getTimeline().currentFrame = i;
                    parentMat = this.getLayerParentMatrix(layer, i);
                }

                let bakedData: { matrix: FlashMatrix, transformX: number, transformY: number, colorAlpha?: number, colorRed?: number, colorMode?: string } | null = null;

                if (stageType === ConverterStageType.ANIMATION && i !== frame.startFrame) {
                    const isClassic = frame.tweenType === 'classic';
                    const isNoneTween = frame.tweenType === 'none';
                    const isGuided = (layer.parentLayer && layer.parentLayer.layerType === 'guide');
                    let isSupportedEase = !frame.hasCustomEase;

                    if (this.isDebugName(elName)) {
                        Logger.trace(`[FRAME_DBG] '${elName}' i=${i} frame.start=${frame.startFrame} dur=${frame.duration} tween='${frame.tweenType}' hasCustomEase=${frame.hasCustomEase} tweenEasing=${(frame as any).tweenEasing} labelType=${frame.labelType || ''} label='${frame.name || ''}'`);
                    }

                    // DEBUG: Detailed Logging for Yellow/Glow/Dash elements
                    if (elName.toLowerCase().indexOf('yellow') !== -1 || elName.toLowerCase().indexOf('glow') !== -1 || elName.toLowerCase().indexOf('dash') !== -1) {
                         const shouldBake = !(!allowBaking || (isClassic && !isGuided && isSupportedEase));
                         Logger.trace(`[DEBUG_ANIM] Element '${elName}' Frame ${i} (Start: ${frame.startFrame}): TweenType='${frame.tweenType}' Classic=${isClassic} Guided=${isGuided} SupportedEase=${isSupportedEase} -> BAKING=${shouldBake}`);
                         Logger.trace(`[DEBUG_ANIM]   Frame Values: Alpha=${el.colorAlphaPercent} Matrix=[a:${el.matrix.a.toFixed(2)}, tx:${el.matrix.tx.toFixed(2)}]`);
                    }

                    // Check for nested animated symbols before skipping baking
                    let hasNestedAnimInBake = false;
                    if (isNoneTween) {
                        for (let eCheck2 = 0; eCheck2 < frame.elements.length; eCheck2++) {
                            const elCheck2 = frame.elements[eCheck2] as any;
                            if (elCheck2.elementType === 'instance' && elCheck2.instanceType === 'symbol') {
                                const loopMode2: string = elCheck2.loop || 'loop';
                                if (loopMode2 !== 'single frame') {
                                    try {
                                        const libItem2 = elCheck2.libraryItem;
                                        if (libItem2 && libItem2.timeline && libItem2.timeline.frameCount > 1) {
                                            hasNestedAnimInBake = true;
                                            break;
                                        }
                                    } catch (e2) {
                                        // libraryItem may not be accessible
                                    }
                                }
                            }
                        }
                    }

                    if ((!allowBaking || (isClassic && !isGuided && isSupportedEase)) && !hasNestedAnimInBake
                        || (isNoneTween && !hasNestedAnimInBake)) {
                        // Skip baking, let Spine interpolate
                        // But we MUST still mark the slot as active!
                        // Recursively discover the slot name
                        const sub = context.switchContextFrame(frame).createBone(el, time, null, null);
                        sub.internalFrame = i;
                        if (el.elementType === 'instance' && el.instanceType === 'symbol' && stageType === ConverterStageType.ANIMATION) {
                             const instance = el as any;
                             const firstFrameOffset = (instance.firstFrame || 0) / frameRate;
                             sub.timeOffset = time - firstFrameOffset;
                        }
                        
                        let tempSlot: any = null;
                        const originalCreateSlot = sub.createSlot;
                        sub.createSlot = (element: FlashElement) => {
                            const res = originalCreateSlot.call(sub, element);
                            tempSlot = res.slot;
                            return res;
                        };
                        
                        // We need to call factory to ensure the slot is created/retrieved
                        factory(sub);
                        if (tempSlot) activeSlots.push(tempSlot);
                        continue;
                    }

                    if (allowBaking) {
                        if (context.recursionDepth > 0) {
                            // SAVE CONTEXT STATE
                            const savedElement = context.element;
                            const savedFrame = context.frame;

                            bakedData = this.getLiveTransform(context.switchContextFrame(frame).switchContextElement(el), i);
                            
                            if (bakedData && Logger.isTraceEnabled()) {
                                Logger.trace(`${indent}    [BAKE] '${elName}' frame ${i}: Matrix=[a:${bakedData.matrix.a.toFixed(3)}, b:${bakedData.matrix.b.toFixed(3)}, c:${bakedData.matrix.c.toFixed(3)}, d:${bakedData.matrix.d.toFixed(3)}, tx:${bakedData.matrix.tx.toFixed(2)}, ty:${bakedData.matrix.ty.toFixed(2)}] Alpha=${bakedData.colorAlpha}`);
                            }

                            // RESTORE CONTEXT STATE
                            context.element = savedElement;
                            context.frame = savedFrame;
                        } else {
                            // ... depth 0 baking ...
                            this._document.getTimeline().currentFrame = i;
                            const wasLocked = layer.locked;
                            const wasVisible = layer.visible;
                            layer.locked = false;
                            layer.visible = true;
                            
                            const timeline = this._document.getTimeline();
                            // Keep UI updates disabled as much as possible. Some Animate versions
                            // require livePreview=true for correct sampling, so we toggle it only
                            // for the duration of the bake and then restore.
                            let hadLivePreview = false;
                            let prevLivePreview: any = null;
                            if ((this._document as any).livePreview !== undefined) {
                                hadLivePreview = true;
                                try { prevLivePreview = (this._document as any).livePreview; } catch (e) { prevLivePreview = null; }
                                try { (this._document as any).livePreview = true; } catch (e) {}
                            }

                            let layerIdx = -1;
                            for (let k = 0; k < timeline.layers.length; k++) {
                                if (timeline.layers[k] === layer) { layerIdx = k; break; }
                            }
                            if (layerIdx === -1) {
                                for (let k = 0; k < timeline.layers.length; k++) {
                                    if (timeline.layers[k].name === layer.name) { layerIdx = k; break; }
                                }
                            }

                            if (layerIdx !== -1) {
                                timeline.setSelectedLayers(layerIdx); 
                            }
                            timeline.setSelectedFrames(i, i + 1);

                            try {
                                // Bake the entire span once to avoid per-frame convertToKeyframes() calls.
                                const spanStart = frame.startFrame;
                                const spanEndExclusive = frame.startFrame + frame.duration;
                                this.bakeSpanToKeyframes(timeline, layerIdx, spanStart, spanEndExclusive, false, '');

                                const freshLayer = timeline.layers[layerIdx];
                                const freshFrame = freshLayer.frames[i];
                                if (freshFrame.elements.length > 0) {
                                    const bakedEl = freshFrame.elements[0];
                                    
                                    // EXTENDED DEBUGGING FOR DEPTH 0 BAKING
                                    if (elName.toLowerCase().indexOf('yellow') !== -1 || elName.toLowerCase().indexOf('glow') !== -1) {
                                        let filtersLog = "None";
                                        if (bakedEl.filters && bakedEl.filters.length > 0) {
                                            filtersLog = bakedEl.filters.map((f:any) => f.name).join(",");
                                        }
                                        
                                        // Check if it's a Symbol Instance
                                        const typeLog = (bakedEl.elementType === 'instance') ? `Instance(${bakedEl.instanceType})` : bakedEl.elementType;
                                        
                                        Logger.trace(`[BAKE_D0] Frame ${i}: Type=${typeLog} Mode=${bakedEl.colorMode} Alpha%=${bakedEl.colorAlphaPercent} Filters=[${filtersLog}]`);
                                        
                                        // Dump Motion XML if Alpha is static 100 but expected to change
                                        if (bakedEl.colorAlphaPercent === 100 && bakedEl.colorMode === 'none') {
                                            if (frame.hasCustomEase || frame.tweenType === 'motion') {
                                                // JSFL API for Motion Object is notoriously weird.
                                                // Try checking if there's a Motion Object on the ORIGINAL frame
                                                // (which we can't access easily here as we just destroyed it with convertToKeyframes)
                                                // But we can check if the NEW element has anything.
                                            }
                                        }
                                    }

                                    bakedData = {
                                        matrix: bakedEl.matrix,
                                        transformX: bakedEl.transformX,
                                        transformY: bakedEl.transformY,
                                        colorAlpha: bakedEl.colorAlphaPercent,
                                        colorMode: bakedEl.colorMode,
                                        colorRed: bakedEl.colorRedPercent // Capture red for tint checks
                                    };
                                }
                            } catch (e) {
                                Logger.warning(`[Converter] Bake failed for frame ${i} (${layer.name}): ${e}`);
                            } finally {
                                if (hadLivePreview) {
                                    try { (this._document as any).livePreview = prevLivePreview; } catch (e) {}
                                }
                            }
                            
                            if (!bakedData) {
                                this._document.selectNone();
                                el.selected = true;
                                if (this._document.selection.length > 0) {
                                    const proxy = this._document.selection[0];
                                    bakedData = {
                                        matrix: proxy.matrix,
                                        transformX: proxy.transformX,
                                        transformY: proxy.transformY,
                                        colorAlpha: proxy.colorAlphaPercent,
                                        colorMode: proxy.colorMode
                                    };
                                }
                            }
                            
                            layer.locked = wasLocked;
                            layer.visible = wasVisible;
                        }
                    } 
                } else {
                    if (allowBaking) {
                        this._document.getTimeline().currentFrame = i;
                    }
                }

                let finalMatrixOverride: FlashMatrix = null;
                let finalPositionOverride: {x:number, y:number} = null;
                // Capture Color Override from Baked Data
                let finalColorOverride: IColorData = null;

                const sourceMatrix = bakedData ? bakedData.matrix : el.matrix;
                const sourceTransX = bakedData ? bakedData.transformX : el.transformX;
                const sourceTransY = bakedData ? bakedData.transformY : el.transformY;

                if (bakedData && bakedData.colorMode) {
                     // Normalize Color Data
                     finalColorOverride = {
                         visible: el.visible, // Baked element should be visible
                         alphaPercent: bakedData.colorAlpha !== undefined ? bakedData.colorAlpha : 100,
                         alphaAmount: 0, // JSFL live selection doesn't easily expose advanced color amounts, assume 0 for amount if unavailable
                         redPercent: bakedData.colorRed !== undefined ? bakedData.colorRed : 100,
                         redAmount: 0,
                         greenPercent: 100, // Partial capture in getLiveTransform, assuming uniformed tint if RGB not fully exposed
                         greenAmount: 0,
                         bluePercent: 100,
                         blueAmount: 0
                     };
                     
                     // If we have full color mode support (alpha/tint), refine above. 
                     // For now, mapping alpha is the critical part for the reported bug.
                }

                if (parentMat) {
                    finalMatrixOverride = this.concatMatrix(sourceMatrix, parentMat);
                    finalPositionOverride = {
                        x: sourceTransX * parentMat.a + sourceTransY * parentMat.c + parentMat.tx,
                        y: sourceTransX * parentMat.b + sourceTransY * parentMat.d + parentMat.ty
                    };
                } else if (bakedData) {
                    finalMatrixOverride = sourceMatrix;
                    finalPositionOverride = { x: sourceTransX, y: sourceTransY };
                }

                // Pass finalColorOverride to createBone
                const sub = context.switchContextFrame(frame).createBone(el, time, finalMatrixOverride, finalPositionOverride, finalColorOverride);
                // Register bone to layer for visibility tracking (Structure Phase or Animation Phase if missed)
                this.registerLayerBone(context, layer, sub.bone);

                sub.internalFrame = i; // Fix: Pass current loop index as internal frame for nested time resolution
                if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [INTERNAL] Passed internal frame ${i} to child '${el.name || el.libraryItem?.name || '<anon>'}'`);
                
                if (el.elementType === 'instance' && el.instanceType === 'symbol' && stageType === ConverterStageType.ANIMATION) {
                    const instance = el as any;
                    const firstFrameOffset = (instance.firstFrame || 0) / frameRate;
                    sub.timeOffset = time - firstFrameOffset;
                }

                let frameSlot: any = null;
                const originalCreateSlot = sub.createSlot;
                sub.createSlot = (element: FlashElement) => {
                    const res = originalCreateSlot.call(sub, element);
                    frameSlot = res.slot;
                    return res;
                };

                factory(sub);
                if (frameSlot) activeSlots.push(frameSlot);
                
                if (context.element && context.element.libraryItem && allowBaking) {
                    const targetName = context.element.libraryItem.name;
                    const dom = this._document;
                    const currentTl = dom.getTimeline();
                    if (!this.isTimelineNameMatchItemName(currentTl.name, targetName)) {
                        if (dom.library.itemExists(targetName)) {
                            dom.library.editItem(targetName);
                        }
                    }
                }

                if (allowBaking && this._document.getTimeline().currentFrame !== i) {
                    this._document.getTimeline().currentFrame = i;
                }
            }

            // VISIBILITY FIX: Hide inactive slots on this layer
            if (stageType === ConverterStageType.ANIMATION) {
                const allLayerSlots = context.global.layersCache.get(layer);
                if (allLayerSlots) {
                    for (let sIdx = 0; sIdx < allLayerSlots.length; sIdx++) {
                        const s = allLayerSlots[sIdx];
                        if (context.bone && !this.isBoneDescendant(s.bone, context.bone)) {
                            if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Skipping slot '${s.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name}) because it is outside scope bone '${context.bone.name}'`);
                            continue;
                        }

                        let isActive = false;
                        for (let aIdx = 0; aIdx < activeSlots.length; aIdx++) {
                            if (activeSlots[aIdx] === s) { isActive = true; break; }
                        }
                        
                        if (!isActive) {
                            if (Logger.isTraceEnabled()) Logger.trace(`${indent}    [Visibility] Auto-hiding inactive slot '${s.name}' at Time ${time.toFixed(3)} (Layer: ${layer.name})`);
                            SpineAnimationHelper.applySlotAttachment(context.global.animation, s, context, null, time);
                            this.hideChildSlots(context, s.bone, time);
                        }
                    }
                }
                this.hideSlotsNotKeyedSince(context, layer, serialBefore, time);
            }
        }
    }

    private convertElement(context:ConverterContext):void {
        const indent = this.getIndent(context.recursionDepth);
        if (Logger.isTraceEnabled()) Logger.trace(`${indent}[CONVERT] Path: ${context.symbolPath} (Depth: ${context.recursionDepth})`);

        if (LibraryUtil.isPrimitiveLibraryItem(context.element.libraryItem, this._config)) {
            this.convertPrimitiveElement(context);
        } else {
            this.convertCompositeElement(context);
        }
    }

    public prepareImagesExportPath(context:ConverterContext, image:string):string {
        const folder = this.resolveWorkingPath(context.global.skeleton.imagesPath);
        if (!FLfile.exists(folder)) FLfile.createFolder(folder);
        return PathUtil.joinPath(folder, image + '.png');
    }

    public prepareImagesAttachmentName(context:ConverterContext, image:string):string {
        return (this._config.appendSkeletonToImagesPath && this._config.mergeSkeletons) ? PathUtil.joinPath(context.global.skeleton.name, image) : image;
    }

    public resolveWorkingPath(path:string):string {
        return PathUtil.joinPath(this._workingPath, path);
    }

    private extendAnimationToLabelEnd(context: ConverterContext, label: ConverterFrameLabel): void {
        if (!context.global.animation || !label) {
            return;
        }

        context.global.animation.extendToTime(Math.max(0, (label.endFrameIdx - label.startFrameIdx) / context.global.frameRate));
    }

    public convertSymbolInstance(element:FlashElement, context:ConverterContext):boolean {
        if (element.elementType === 'instance' && element.instanceType === 'symbol') {
            try {
                Logger.status(`[Symbol] Start '${element.name || element.libraryItem.name}'`);
                context.global.stageType = ConverterStageType.STRUCTURE;
                this.convertElement(context);
                
                Logger.trace(`[Converter] Converting animations for symbol instance: ${element.name || element.libraryItem.name}. Found ${context.global.labels.length} labels.`);
                Logger.status(`[Symbol] Structure done. Labels=${context.global.labels.length}`);
                
                if (context.global.labels.length > 0) {
                    const isDefaultOnly = context.global.labels.length === 1 && context.global.labels[0].name === 'default';
                    
                    if (!isDefaultOnly) {
                        for (const l of context.global.labels) {
                            Logger.trace(`  - Processing label: ${l.name} (frames ${l.startFrameIdx}-${l.endFrameIdx})`);
                            Logger.status(`[Anim] Label '${l.name}' frames=${l.startFrameIdx}-${l.endFrameIdx}`);
                            context.global.processedSymbols.clear(); 
                            const sub = context.switchContextAnimation(l);
                            sub.global.stageType = ConverterStageType.ANIMATION;
                            this.convertElement(sub);
                            this.extendAnimationToLabelEnd(sub, l);
                            Logger.status(`[Anim] Label '${l.name}' done`);
                        }
                    } else {
                        Logger.trace(`  - Processing default timeline animation (frames 0-${context.global.labels[0].endFrameIdx})`);
                        Logger.status(`[Anim] Label 'default' frames=0-${context.global.labels[0].endFrameIdx}`);
                        context.global.processedSymbols.clear();
                        const sub = context.switchContextAnimation(context.global.labels[0]);
                        sub.global.stageType = ConverterStageType.ANIMATION;
                        this.convertElement(sub);
                        this.extendAnimationToLabelEnd(sub, context.global.labels[0]);
                        Logger.status(`[Anim] Label 'default' done`);
                    }
                }
                
                Logger.status(`[Symbol] Done '${element.name || element.libraryItem.name}'`);
                return true;
            } catch (e) { Logger.error(JsonEncoder.stringify(e)); }
        }
        return false;
    }

    private concatMatrix(m1: FlashMatrix, m2: FlashMatrix): FlashMatrix {
        return {
            a: m1.a * m2.a + m1.b * m2.c,
            b: m1.a * m2.b + m1.b * m2.d,
            c: m1.c * m2.a + m1.d * m2.c,
            d: m1.c * m2.b + m1.d * m2.d,
            tx: m1.tx * m2.a + m1.ty * m2.c + m2.tx,
            ty: m1.tx * m2.b + m1.ty * m2.d + m2.ty
        };
    }

    private getLayerParentMatrix(layer: FlashLayer, frameIndex: number): FlashMatrix {
        if (!layer.parentLayer) return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

        const parentLayer = layer.parentLayer;
        const parentGlobal = this.getLayerParentMatrix(parentLayer, frameIndex);
        const parentFrame = parentLayer.frames[frameIndex];
        
        if (!parentFrame || parentFrame.elements.length === 0) {
            Logger.trace(`    [PARENTING] Layer '${layer.name}' has empty parent layer '${parentLayer.name}' at frame ${frameIndex}.`);
            return parentGlobal;
        }

        const wasLocked = parentLayer.locked;
        const wasVisible = parentLayer.visible;
        parentLayer.locked = false;
        parentLayer.visible = true;

        try {
            const el = parentFrame.elements[0];
            const elName = el.name || el.libraryItem?.name || '<anon>';

            let layerIdx = -1;
            const layers = this._document.getTimeline().layers;
            for (let k = 0; k < layers.length; k++) {
                if (layers[k] === parentLayer) {
                    layerIdx = k;
                    break;
                }
            }

            if (layerIdx !== -1) {
                this._document.getTimeline().setSelectedLayers(layerIdx);
                this._document.getTimeline().setSelectedFrames(frameIndex, frameIndex + 1);
                this._document.selectNone();
                el.selected = true;

                let finalMat = el.matrix;
                if (this._document.selection.length > 0) {
                    finalMat = this._document.selection[0].matrix;
                }

                Logger.trace(`    [PARENTING] Resolved parent '${parentLayer.name}' (${elName}) at frame ${frameIndex}. Raw Child Mat: a=${el.matrix.a.toFixed(2)} tx=${el.matrix.tx.toFixed(2)}. Final Mat: a=${finalMat.a.toFixed(2)} tx=${finalMat.tx.toFixed(2)} ty=${finalMat.ty.toFixed(2)}`);
                return this.concatMatrix(finalMat, parentGlobal);
            }

            Logger.trace(`    [PARENTING] Failed to find parent layer index for '${parentLayer.name}' at frame ${frameIndex}. Using global parent matrix only.`);
            return parentGlobal;
        } finally {
            parentLayer.locked = wasLocked;
            parentLayer.visible = wasVisible;
        }
    }

    public convertSelection():SpineSkeleton[] {
        this._canonicalBoneTransformsByFamily.clear();
        const skeleton = (this._config.mergeSkeletons ? new SpineSkeleton() : null);
        const cache = (this._config.mergeSkeletons && this._config.mergeSkeletonsRootBone) ? ConverterContextGlobal.initializeCache() : null;
        const output:SpineSkeleton[] = [];
        const selection = this._document.selection.slice();
        selection.sort((left:FlashElement, right:FlashElement) => {
            const leftName = this.getRootExportName(left);
            const rightName = this.getRootExportName(right);
            const familyCompare = this.getSetupPoseFamily(leftName).localeCompare(this.getSetupPoseFamily(rightName));
            if (familyCompare !== 0) return familyCompare;
            const priorityCompare = this.getSetupPosePriority(leftName) - this.getSetupPosePriority(rightName);
            if (priorityCompare !== 0) return priorityCompare;
            return leftName.localeCompare(rightName);
        });

        for (const el of selection) {
            const context = ConverterContextGlobal.initializeGlobal(el, this._config, this._document.frameRate, skeleton, cache);
            context.global.setupPoseFamilyKey = this.getSetupPoseFamily(context.skeleton.name);
            context.global.canonicalBoneTransformsByFamily = this._canonicalBoneTransformsByFamily;
            if (this.convertSymbolInstance(el, context) && skeleton == null) output.push(context.skeleton);
        }
        if (skeleton) {
            skeleton.imagesPath = this._config.imagesExportPath;
            skeleton.name = StringUtil.simplify(PathUtil.fileBaseName(this._document.name));
            output.push(skeleton);
        }
        for (const converted of output) {
            for (const animation of converted.animations) {
                SpineAnimationHelper.stepSymbolSwaps(animation, this._document.frameRate);
            }
        }
        return output;
    }
}
