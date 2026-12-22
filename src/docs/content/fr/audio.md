---
title: Régler le son
nav: Le son
description: Volumes, fondus, effets et niveau homogène d'un clip à l'autre.
---

## Le volume d'un clip

Faites glisser la ligne de volume sur le clip, ou utilisez le curseur `ui:inspector.volume` de l'inspecteur. L'échelle va du silence à +12 dB. Un double-clic revient à 0 dB.

## Baisser la musique sous la voix

1. Sélectionnez la musique et appuyez sur `key:S` là où la voix commence, puis là où elle s'arrête.
2. Baissez le volume du morceau du milieu, de 12 à 18 dB pour commencer.
3. Pour adoucir le passage, étirez légèrement les bords des morceaux l'un sur l'autre. Le chevauchement devient un fondu enchaîné.

## Mettre les clips au même niveau

Deux prises enregistrées à des distances différentes n'ont pas le même volume à l'oreille. Sélectionnez-les et choisissez `ui:menu.clip/menu.clip.balanceVolume`. SelfCut mesure le volume perçu de chacune et règle les curseurs pour qu'elles se valent.

Pour toute une piste, le clic droit sur son en-tête propose `ui:ctx.track.balanceVolume`.

> Cette commande règle les clips entre eux. Le niveau général de la vidéo se règle à part, [au moment de l'export](../export/).

## Fondus

Faites glisser la poignée dans le coin supérieur du clip pour faire monter ou descendre le son en douceur. Sur un clip vidéo, le même geste agit sur l'image.

## Effets

L'onglet `ui:library.tab.effects` contient cinq effets audio :

- `ui:inspector.audioFx.leveler` resserre l'écart entre les passages forts et faibles.
- `ui:inspector.audioFx.voice` rend une voix plus claire.
- `ui:inspector.audioFx.bass` renforce le bas du spectre.
- `ui:inspector.audioFx.reverb` et `ui:inspector.audioFx.echo` ajoutent de l'espace.

Double-cliquez sur un effet pour l'appliquer au clip sélectionné, ou glissez-le sur un clip. Sur un en-tête de piste, il s'applique à toute la piste.

## Mono et balance

Un micro branché sur un seul canal ne s'entend que d'un côté. Passez `ui:inspector.channels` sur `ui:inspector.mono` pour le remettre au centre.

## Le vumètre

Chaque piste affiche son niveau pendant la lecture. Un point rouge indique un écrêtage : baissez un des clips qui jouent à ce moment-là.
