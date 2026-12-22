---
title: Régler le son
nav: Le son
description: Volumes, musique sous une voix, fondus, effets, son lié, et que faire quand on n'entend rien.
---

## Le volume d'un clip

Quatre façons, de la plus rapide à la plus précise :

- **Faites glisser la ligne de volume** tracée sur le clip. Un double-clic dessus revient à 0 dB.
- **Prenez le curseur** `ui:inspector.volume` dans l'inspecteur, sous `ui:inspector.group.sound`.
- **Cliquez sur le nombre** à côté du curseur et tapez une valeur, comme `-12`.
- **Clic droit sur la ligne de volume** pour taper une valeur sans quitter la timeline.

L'échelle va du silence à +12 dB. Pour se repérer, 6 dB de moins s'entendent nettement, et 10 dB de moins paraissent environ deux fois moins forts.

> Le curseur en haut à droite de la fenêtre ne change que ce que vous entendez en montant. Il ne modifie jamais la vidéo exportée.

## Baisser une musique sous une voix

1. Sélectionnez la musique et appuyez sur `key:S` là où la voix commence, puis là où elle s'arrête.
2. Baissez le volume du morceau du milieu, de 12 à 18 dB pour commencer.
3. Pour adoucir le passage, étirez un peu les bords des morceaux l'un sur l'autre. Le chevauchement devient un fondu enchaîné.

Si la voix parle du début à la fin, il n'y a rien à couper : baissez toute la piste de musique dans son [en-tête](../tracks/#len-tête-de-piste).

## Mettre des clips au même niveau

Deux prises enregistrées à des distances différentes ne paraissent pas aussi fortes l'une que l'autre.

- **Quelques clips** : sélectionnez-les et prenez `ui:menu.clip/menu.clip.balanceVolume`.
- **Un seul clip** : appuyez sur `ui:inspector.balanceVolume` sous son volume.
- **Toute une piste** : clic droit sur son en-tête, puis `ui:ctx.track.balanceVolume`.

SelfCut mesure le volume perçu de chaque clip et règle les volumes pour qu'ils se valent. Si une prise est si faible que +12 dB ne suffisent pas, le message indique combien de clips sont restés en dessous : ajoutez-leur `ui:inspector.audioFx.leveler`.

> Cette commande règle les clips les uns par rapport aux autres. Le niveau général de la vidéo est une autre question, traitée [à l'export](../export/#le-volume-pour-les-plateformes).

## Les fondus

Faites glisser la poignée du coin supérieur d'un clip pour faire monter ou descendre le son en douceur. Les durées exactes sont dans l'inspecteur, `ui:inspector.fadeIn` et `ui:inspector.fadeOut`, jusqu'à 5 secondes. Sur un clip vidéo, le même geste agit sur l'image.

Un petit clic s'entend sur une coupe ? Un fondu de 0,1 seconde de chaque côté suffit en général à l'effacer.

## Lier l'image et le son

Une vidéo apporte son son avec elle, sur une piste audio. Les deux sont liés : ils se déplacent, se divisent et se suppriment ensemble. L'icône de chaîne sur le clip le montre.

- **Les séparer** : sélectionnez le clip et prenez `ui:menu.clip/menu.clip.unlink`. Chacun peut ensuite être raccourci, déplacé ou supprimé seul.
- **Les réunir** : sélectionnez les deux et prenez `ui:menu.clip/menu.clip.link`. La même commande lie à son image un enregistrement fait avec un micro séparé.

Pour **remplacer le son d'une caméra** par un meilleur enregistrement : placez le bon son sur une piste audio, alignez les formes d'onde, déliez la vidéo, supprimez son son d'origine, puis liez l'image au nouveau.

Pour **ne garder que l'image** d'un plan : déliez-le, puis supprimez le clip audio. Pour ne garder que le son, supprimez le clip image.

## Les effets

L'onglet `ui:library.tab.effects` contient cinq effets audio :

| Effet | Ce qu'il fait |
| --- | --- |
| `ui:inspector.audioFx.leveler` | Réduit l'écart entre les passages forts et faibles |
| `ui:inspector.audioFx.voice` | Rend une voix plus claire |
| `ui:inspector.audioFx.bass` | Renforce les graves |
| `ui:inspector.audioFx.reverb` | Ajoute la résonance d'une pièce |
| `ui:inspector.audioFx.echo` | Répète le son, plus faiblement à chaque fois |

Double-cliquez sur un effet pour l'appliquer au clip sélectionné, ou glissez-le sur un clip. Sur un en-tête de piste, il s'applique à toute la piste. Sa force se règle ensuite dans l'inspecteur, sous `ui:inspector.audioFx`, à 50 % pour commencer. La croix le retire.

Pour une voix, commencez par `ui:inspector.audioFx.voice`, puis `ui:inspector.audioFx.leveler` si le niveau fait encore des bonds. Restez sous 50 % tant que vous n'entendez pas le besoin d'aller plus loin.

## Mono et balance

- Un micro branché sur un seul canal ne s'entend que d'un côté. Réglez `ui:inspector.channels` sur `ui:inspector.mono` pour le ramener au centre. `ui:inspector.stereo` est le réglage normal.
- `ui:inspector.balance` déplace le son vers la gauche ou la droite.

## L'indicateur de niveau

Chaque piste affiche son niveau pendant la lecture. Un point rouge signale une saturation : le son est trop fort et va grésiller. Baissez l'un des clips joués à cet instant, ou la piste.

## Si vous n'entendez rien

Vérifiez dans cet ordre :

1. Le volume de l'aperçu, en haut à droite : `ui:master.unmute` s'il est coupé.
2. La piste : est-elle muette, ou une autre est-elle en solo ?
3. Le clip : sa ligne de volume est-elle tout en bas ? Un clip délié confie son son au clip audio.
4. Une [rampe de vitesse](../speed/#les-rampes-de-vitesse) : elle rend le clip muet.
5. La bibliothèque : si elle propose `ui:library.audio.activate`, la piste doit d'abord être [convertie](../import/#une-piste-audio-à-activer).
6. La lecture arrière, avec `key:J`, est toujours muette.
