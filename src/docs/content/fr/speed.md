---
title: Changer la vitesse
nav: La vitesse
description: Accélérer, ralentir, faire varier la vitesse à l'intérieur d'un clip et garder un ralenti fluide.
---

## Accélérer ou ralentir un clip

Sélectionnez le clip. Dans l'inspecteur, sous `ui:inspector.group.timing`, `ui:inspector.speed` propose quatre boutons, de la moitié au double de la vitesse, et une case pour taper n'importe quelle valeur de 0,1 à 8.

- `0,5` est la moitié de la vitesse : le clip devient deux fois plus long.
- `2` est le double : le clip devient deux fois plus court.

Vous pouvez aussi maintenir `key:ctrl` et faire glisser le bord du clip : il s'étire jusqu'à remplir la durée voulue, et la vitesse suit. Le son lié accompagne toujours son image.

La hauteur du son change avec la vitesse : une voix devient plus grave au ralenti et plus aiguë en accéléré. Si cela gêne, [déliez d'abord le son](../audio/#lier-limage-et-le-son) et laissez-le à la vitesse normale.

### Quand le clip s'allonge

Un clip ralenti ne repousse pas la suite. Il déborde sur le clip suivant, et les deux se fondent l'un dans l'autre. Pour garder une coupe nette, faites d'abord de la place :

1. Placez la tête de lecture à la fin du clip que vous allez ralentir.
2. Appuyez sur `key:ctrl+shift+A` pour sélectionner tout ce qui suit, et faites-le glisser vers la droite.
3. Ralentissez le clip.
4. Cliquez dans le trou qui reste et appuyez sur `key:ctrl+backspace`.

Un clip accéléré laisse un trou derrière lui : `key:ctrl+backspace` le ferme aussi.

## Les rampes de vitesse

Une rampe fait varier la vitesse le long du clip : normale, puis lente au moment clé, puis de nouveau normale.

![Les réglages de vitesse dans l'inspecteur : les boutons, les quatre rampes, la courbe avec ses points et son lissage.](/docs-images/fr/ramp.webp)

1. Coupez le clip pour qu'il ne contienne que le moment qui vous intéresse.
2. Sous `ui:inspector.speed.ramp`, choisissez un point de départ :

| Rampe | Effet |
| --- | --- |
| `ui:inspector.speed.ramp.slowDown` | Part à vitesse normale et ralentit |
| `ui:inspector.speed.ramp.speedUp` | Part lentement et reprend de la vitesse |
| `ui:inspector.speed.ramp.highlight` | Ralentit au milieu, pour un saut, un but, une chute |
| `ui:inspector.speed.ramp.whip` | File à toute allure, puis se pose au ralenti |

3. Ajustez la courbe. Tirez un point vers le haut pour accélérer, vers le bas pour ralentir, sur le côté pour changer le moment. La courbe va du quart de la vitesse à quatre fois la vitesse. Double-cliquez sur la courbe pour ajouter un point, sur un point pour le retirer.
4. `ui:inspector.easing` règle la façon de passer d'un point au suivant.

La même courbe est tracée sur le clip dans la timeline, où elle se déplace aussi. `key:alt` rend le geste plus fin.

- `ui:inspector.speed.lock` garde la longueur du clip : le reste du montage ne bouge pas, et la rampe répartit le temps autrement.
- `ui:inspector.speed.ramp.clear` revient à une vitesse constante.

**`msg:inspector.speed.mutedAudio`** C'est voulu : un son dont la vitesse change sans cesse est désagréable. Pour en garder un, placez une musique ou une ambiance sur une autre piste.

**`msg:inspector.speed.unreached`** ou **`msg:inspector.speed.frozen`** Avec `ui:inspector.speed.lock`, la vidéo va trop lentement pour arriver au bout, ou trop vite pour tenir la durée. Déplacez un point, ou désactivez l'option.

## Garder un ralenti fluide

À 30 images par seconde, une vidéo ralentie quatre fois n'a plus que sept ou huit vraies images par seconde. Sous la vitesse normale, `ui:inspector.speed.frames` propose deux réponses :

- `ui:inspector.speed.frames.smooth` mélange les images. Le bon choix pour des prises de vue réelles.
- `ui:inspector.speed.frames.sharp` les garde séparées. Le bon choix pour du texte, un enregistrement d'écran, ou un effet saccadé voulu.

La vraie solution est au tournage : filmez à 60 ou 120 images par seconde, et ralentissez autant que vous voulez. Si vous livrez le plan à quelqu'un qui le ralentira plus tard, voyez [Les masters vidéo](../handoff/#les-masters-vidéo).

## Figer une image

1. Placez la tête de lecture sur l'image et divisez avec `key:S`.
2. Avancez d'une image avec `key:right` et divisez de nouveau. Vous obtenez un clip d'une seule image.
3. Repoussez la suite vers la droite, comme expliqué [plus haut](../speed/#quand-le-clip-sallonge).
4. Zoomez avec `key:up` pour voir ce tout petit clip, sélectionnez-le et tapez `0,1` dans la case de vitesse : l'image dure dix fois plus longtemps. Pour aller plus loin, copiez ce clip et placez les copies l'une après l'autre.
5. Fermez le trou avec `key:ctrl+backspace`.
