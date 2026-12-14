import { SpineFormatV4_2_00 } from './SpineFormatV4_2_00';

// Animate emits region attachments and bone/slot timelines, whose JSON
// representation is unchanged in 4.3. We don't emit Spine constraints.
export class SpineFormatV4_3_00 extends SpineFormatV4_2_00 {
    public override readonly version:string = '4.3.0';
}
