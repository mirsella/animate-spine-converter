import { SlotTint } from '../../core/ConverterColor';
import { SpineCurveType } from './SpineCurveType';

export class SpineTimelineFrame {
    public time:number;
    public curve:SpineCurveType;
    public angle:number;
    public name:string;
    public tint:SlotTint;
    public x:number;
    public y:number;

    public constructor() {
        this.time = 0;
    }
}
