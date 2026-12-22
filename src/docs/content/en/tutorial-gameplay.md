---
title: "Tutorial: a gameplay highlight"
nav: A gameplay highlight
description: Put the facecam above the game, slow down the decisive moment, add zooms and publish a vertical clip.
---

**What you will make**: a vertical clip with your face at the top, the game below, and a slow motion on the best moment.

**What you need**: a recording of a game with your facecam in a corner, around twenty seconds long. **How long it takes**: about twenty minutes.

You will learn the facecam layout, slow motion in the middle of a shot, and quick zooms.

> If your recording lasts an hour, first find the moment, split on both sides with `key:S`, and delete everything else with `key:shift+del`.

## 1. Set up the two pictures

1. Start an empty project and drag the recording onto the timeline.
2. Click `9:16` at the top right.
3. Click the clip, then choose `ui:menu.clip/menu.clip.stream`.
4. The crop of the facecam is open: an amber rectangle shows on the whole recording. Drag it onto your face and adjust its corners.
5. Press `key:esc`.

You should see your face in the top third and the game below. A new track has appeared: it carries the facecam, without sound, linked to the game.

To frame the game better, click its clip, the lower one, and press `ui:inspector.crop.edit`. Finish with `ui:inspector.crop.done`.

## 2. Isolate the decisive moment

1. Play the clip and stop one second before the moment. Press `key:S`.
2. Move to one second after it. Press `key:S` again.

All the tracks are cut at once: game, facecam and sound. The moment is now a clip of its own.

## 3. Make room for the slow motion

A slowed clip gets longer. What follows has to move first.

1. The playhead is still on the second cut. Press `key:ctrl+shift+A`: everything after it is selected.
2. Drag it to the right by about five seconds.

## 4. Slow down

1. Click the clip of the moment, on the game track.
2. In the inspector, under `ui:inspector.speed.ramp`, press `ui:inspector.speed.ramp.highlight`.
3. Play. The action slows in the middle, then goes back to normal speed. The facecam follows.
4. For a longer slow motion, move the two low points of the curve apart. For a shorter one, bring them together.
5. Click in the gap that is left after the clip and press `key:ctrl+backspace`. The rest comes back against it.

The sound stops during the slow motion, which is normal. Add music or a sound effect on another track to fill it.

**The next shot appears during the slow motion?** It is not far enough away. `key:ctrl+Z`, and move it further.

## 5. Add rhythm

- Click another clip of the game and press `key:P` for a quick zoom.
- To draw the eye to a detail, `ui:menu.clip/menu.clip.maskedFx` brightens a single area.
- To hide a username, `ui:menu.clip/menu.clip.blurRegion` blurs it. See [Blurring a face or a number plate](../areas-animation/#blurring-a-face-or-a-number-plate).

## 6. Add a title

1. Press `key:home`, then `key:T`.
2. Type two or three words, for example "Alexandre against five".
3. Click the timeline, turn on `ui:menu.view/preview.guides.social` and place the title outside the red areas.

The line between the facecam and the game is a good place: it hides neither.

## 7. Export

1. Press `key:ctrl+E` and choose Full HD 1080p.
2. If `ui:review.title` reports a text under the app's buttons, press `ui:review.action.moveText`.
3. Press the button at the bottom.

> For the smoothest slow motion, record your games at 60 or 120 frames per second.

## To go further

- Draw your own speed curve: [Speed ramps](../speed/#speed-ramps).
- Add captions for what you say: [Adding subtitles](../subtitles/).
- Reuse your settings on the next clip: [Saving your own settings](../effects/#saving-your-own-settings).
