---
title: Changing the speed
nav: Speed
description: Speed up, slow down, vary the speed inside a clip, and keep slow motion smooth.
---

## Speeding up or slowing down a clip

Select the clip. In the inspector, under `ui:inspector.group.timing`, `ui:inspector.speed` has four buttons, from half to double speed, and a box to type any value from 0.1 to 8.

- `0.5` is half speed: the clip becomes twice as long.
- `2` is double speed: the clip becomes twice as short.

You can also hold `key:ctrl` and drag the edge of the clip: it stretches until it fills the length you want, and the speed follows. The linked sound always goes with its picture.

The pitch of the sound changes with the speed: a voice gets deeper in slow motion and higher when sped up. If that is a problem, [unlink the sound](../audio/#linking-picture-and-sound) first and leave it at normal speed.

### When the clip gets longer

A slowed clip does not push what follows. It runs over the next clip, and the two blend into each other. To keep a clean cut, make room first:

1. Put the playhead on the end of the clip you are going to slow down.
2. Press `key:ctrl+shift+A` to select everything after it, and drag it to the right.
3. Slow the clip down.
4. Click in the gap that is left and press `key:ctrl+backspace`.

A clip that is sped up leaves a gap behind it: `key:ctrl+backspace` closes it too.

## Speed ramps

A ramp varies the speed along the clip: normal, then slow at the key moment, then normal again.

![The speed settings in the inspector: the buttons, the four ramps, the curve with its points and its easing.](/docs-images/en/ramp.webp)

1. Cut the clip so that it only holds the moment you are interested in.
2. Under `ui:inspector.speed.ramp`, pick a starting point:

| Ramp | Effect |
| --- | --- |
| `ui:inspector.speed.ramp.slowDown` | Starts at normal speed and slows down |
| `ui:inspector.speed.ramp.speedUp` | Starts slowly and picks up |
| `ui:inspector.speed.ramp.highlight` | Slows down in the middle, for a jump, a goal, a fall |
| `ui:inspector.speed.ramp.whip` | Speeds past, then lands on slow motion |

3. Adjust the curve. Drag a point up to speed up, down to slow down, sideways to change the moment. The curve goes from a quarter of the speed to four times the speed. Double-click the curve to add a point, a point to remove it.
4. `ui:inspector.easing` sets how the speed goes from one point to the next.

The same curve is drawn on the clip in the timeline, where it can be dragged too. `key:alt` makes the drag finer.

- `ui:inspector.speed.lock` keeps the length of the clip: the rest of the edit does not move, and the ramp shares the time out differently.
- `ui:inspector.speed.ramp.clear` goes back to a constant speed.

**`msg:inspector.speed.mutedAudio`** That is on purpose: a sound whose speed keeps changing is unpleasant. To keep some, put music or ambient sound on another track.

**`msg:inspector.speed.unreached`** or **`msg:inspector.speed.frozen`** With `ui:inspector.speed.lock` on, the video runs too slowly to finish, or too fast to last. Move a point, or turn the lock off.

## Keeping slow motion smooth

At 30 frames per second, a video slowed four times only has seven or eight real frames per second left. Below normal speed, `ui:inspector.speed.frames` offers two answers:

- `ui:inspector.speed.frames.smooth` blends the frames. Best for real footage.
- `ui:inspector.speed.frames.sharp` keeps them separate. Best for text, a screen recording, or a jerky look you actually want.

The real solution is at the shoot: film at 60 or 120 frames per second, and slow down as much as you like. If you deliver the shot to someone who will slow it down later, see [Video masters](../handoff/#video-masters).

## Freezing a picture

1. Put the playhead on the picture and split with `key:S`.
2. Move forward by one frame with `key:right` and split again. You get a clip of a single frame.
3. Push what follows to the right, as explained [above](../speed/#when-the-clip-gets-longer).
4. Zoom in with `key:up` to see the tiny clip, select it and type `0.1` in the speed box: the picture holds ten times longer. For more, copy that clip and place the copies one after the other.
5. Close the gap with `key:ctrl+backspace`.
