import { NumberUtil } from '../utils/NumberUtil';

export interface IColorData {
    visible: boolean;
    alphaPercent: number;
    alphaAmount: number;
    redPercent: number;
    redAmount: number;
    greenPercent: number;
    greenAmount: number;
    bluePercent: number;
    blueAmount: number;
}

export interface SlotTint {
    readonly light:string;
    readonly dark:string;
}

export class ConverterColor {
    private _parent:ConverterColor;
    private _data:IColorData;

    public constructor(data:IColorData = null) {
        this._parent = null;
        this._data = data;
    }

    public static fromElement(element:FlashElement): IColorData {
        if (!element) return null;
        return {
            visible: element.visible,
            // Some JSFL proxies expose only the channels changed by a color effect.
            // An omitted multiplier is identity; an explicit zero is a full tint.
            alphaPercent: element.colorAlphaPercent ?? 100,
            alphaAmount: element.colorAlphaAmount ?? 0,
            redPercent: element.colorRedPercent ?? 100,
            redAmount: element.colorRedAmount ?? 0,
            greenPercent: element.colorGreenPercent ?? 100,
            greenAmount: element.colorGreenAmount ?? 0,
            bluePercent: element.colorBluePercent ?? 100,
            blueAmount: element.colorBlueAmount ?? 0
        };
    }

    public blend(element:FlashElement, overrideData: IColorData = null):ConverterColor {
        const data = overrideData || ConverterColor.fromElement(element);
        const color = new ConverterColor(data);
        color._parent = this;
        return color;
    }

    public merge():SlotTint {
        let current:ConverterColor = this;

        let visible = 1;
        let alpha = 1;
        let red = 1;
        let green = 1;
        let blue = 1;
        // Spine interpolates dark -> light per texture channel. Apply the same
        // nested Animate transforms to black and white to recover both endpoints.
        let darkRed = 0;
        let darkGreen = 0;
        let darkBlue = 0;

        while (current != null && current._data != null) {
            const data = current._data;

            if (data.visible === false) {
                visible = 0;
            }

            alpha = visible * NumberUtil.clamp(alpha * (data.alphaPercent / 100) + data.alphaAmount / 255);
            red = NumberUtil.clamp(red * (data.redPercent / 100) + data.redAmount / 255);
            green = NumberUtil.clamp(green * (data.greenPercent / 100) + data.greenAmount / 255);
            blue = NumberUtil.clamp(blue * (data.bluePercent / 100) + data.blueAmount / 255);
            darkRed = NumberUtil.clamp(darkRed * (data.redPercent / 100) + data.redAmount / 255);
            darkGreen = NumberUtil.clamp(darkGreen * (data.greenPercent / 100) + data.greenAmount / 255);
            darkBlue = NumberUtil.clamp(darkBlue * (data.bluePercent / 100) + data.blueAmount / 255);

            current = current._parent;
        }

        return {
            light: NumberUtil.color(red) + NumberUtil.color(green) + NumberUtil.color(blue) + NumberUtil.color(alpha),
            dark: NumberUtil.color(darkRed) + NumberUtil.color(darkGreen) + NumberUtil.color(darkBlue)
        };
    }
}
