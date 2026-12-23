# Animate-Spine Converter

A simple JSFL script that converts basic Adobe Animate (Adobe Flash) animations to the Spine format.

Several examples of converted animations are available [here](https://dmn-chumak.github.io/animate-spine-converter/example/examples.html).

## Supported Features

- supports v3.8.99, v4.0.64 and v.4.1.19 formats;
- auto-export shapes, text fields and bitmaps;
- auto-merge simple MovieClips into a single Spine slot;
- auto-cleanup unnecessary keyframes to reduce output size;
- auto-merge similar MovieClips into a single Spine skeleton;
- basic shape masks (rectangles, circles, polygons);
- blend modes (normal, add, multiply, screen);
- basic bitmap sequence animations (each bitmap should have the same width/height);
- basic transform animations (position, scale, skew, rotation);
- basic color effects parsing and animating (tint, brightness, etc);
- basic easing functions (linear, easeIn, easeOut);
- basic transparency animation;
- split timeline into multiple animations.

## Installation

- download **output/converter.jsfl** file;
- open project with animation in Adobe Animate;
- select MovieClips that should be converted to Spine;
- open Commands > "Run Command..." and select downloaded **converter.jsfl** file;
- wait until converter finish exporting;
- **converted files will be located near the project file**;
- open new project in Spine;
- open Spine > "Import Data..." and select converted **.json** file;
- **animation will be imported to Spine project**.

### Symbol size

The default export uses the Library symbol at 100%, even if you resized its
instance on the Stage. Transforms inside the symbol still animate as authored.
For denser artwork, set **PNG resolution (density)** to `2` and
**Skeleton size multiplier** to `1`. This does not double the skeleton.

To change the size deliberately, set **Skeleton size multiplier** to a factor
(`2` doubles the size). **Use Stage position, scale and rotation** also applies
the selected instance's transform, and its scale multiplies with the
multiplier. Earlier versions copied Stage scale even with the Stage transform
disabled. To keep just that uniform scale, use the size multiplier.

With the Stage option off, the `+` inside the symbol becomes the skeleton's
origin, wherever the instance and its pivot (the small circle) sit on the Stage.
To centre an animation, move the artwork inside the symbol so its middle is on
the `+`. Earlier versions used the pivot instead, so a symbol whose pivot was off
the `+` changes position when you export it again.

### Sharing a drawing across colors

Apply **Color Effect → Tint** to instances of the same Library symbol. The
artwork can include outlines and shading. With the default shared images folder, the
converter exports the drawing once and writes each instance's color and opacity
to its Spine slot. Motion tweens can change that color over time.

When the effect colors black pixels, the converter uses Spine's **Tint Black**
feature (`rgba2` in Spine 4, `twoColor` in 3.8). Enable two-color tinting in
your renderer if needed. Pure multipliers and opacity alone use ordinary slot
color. Re-export from Animate to update older JSON files. Advanced effects that
clip intermediate colors or add opacity to transparent pixels can still differ.

### Held artwork

When a slot shows the same drawing for several frames, the exporter keeps the
first key, every change of drawing or visibility, and the final key for timing.
This happens automatically in all supported Spine versions. Repeated events
and keys that control motion or color are separate from these holds.

### Clip length

A clip lasts as long as its Animate timeline or label: 16 frames at 30 fps export
as 16/30 s, with the last frame held for its own frame. Earlier versions ended the
clip on the last frame's key, so loops skipped that frame. Clips you export again
are one frame longer than before. A single still frame stays a zero-length pose.

### Export settings

The export dialog opens with the settings of your last accepted export, such as
**Skeleton size multiplier**.
It saves them to `animate-spine-converter-settings.txt` in Animate's user
configuration folder (`fl.configURI`); delete that file to go back to the
defaults. Each Animate version and language has its own configuration folder,
so after an Animate update the dialog starts from the defaults again.
**Debug/profiling logs (slow)** is never saved, so turn it on again for each run
that needs it.

### Mirrored poses

The converter exports scale sign changes between adjacent source frames as stepped
scale keys. This preserves one-frame horizontal or vertical flips without inserting
a flattened pose when Spine plays a 30 fps animation at 60 fps. Position, rotation
and shear keep their original interpolation. Longer scale tweens and explicitly
authored zero-scale poses are left unchanged.

Use the rebuilt **output/converter.jsfl** when re-exporting affected animations.
Replacing the script does not update JSON files that were already exported.

## Development

- run **npm install** to install all packages;
- open **source/index.ts** file to change converter configuration;
- run **npm run compile** to re-build **output/converter.jsfl** file.
- run **npm test** to type-check the source and run the exporter regressions. The
  compiler skips declaration checks for the incomplete third-party JSFL typings.

## Configuration

- outputFormat;
- imagesExportPath;
- appendSkeletonToImagesPath;
- mergeSkeletons;
- mergeSkeletonsRootBone;
- transformRootBone;
- simplifyBonesAndSlots;
- exportFrameCommentsAsEvents;
- exportShapes;
- exportTextAsShapes;
- rasterExportScale;
- rootScaleMultiplier;
- mergeShapes;
- exportImages;
- mergeImages.

## License Notice

This project is designed to simplify migration from Adobe Animate to Spine software.
By using this project, you confirm, you have valid licenses for both Adobe Animate and Spine software.
