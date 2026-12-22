---
title: Couper sur la timeline
nav: Couper
description: Lire, diviser, ajuster, déplacer, copier, combler les trous et régler une coupe à l'image près.
---

![Un clip sélectionné sur la timeline, avec des numéros sur la tête de lecture, un marqueur, la règle, le bord du clip, la poignée de fondu, la ligne de volume, le son lié et l'en-tête de piste.](/docs-images/fr/timeline.webp)

1. **La tête de lecture** : l'instant affiché dans l'aperçu, et l'endroit où agissent la plupart des commandes.
2. **Un marqueur**. Voyez [Pistes, marqueurs et régions](../tracks/#les-marqueurs).
3. **La règle** : cliquez ou glissez dessus pour déplacer la tête de lecture.
4. **Le bord du clip** : faites-le glisser pour raccourcir ou rallonger.
5. **La poignée de fondu**, dans chaque coin supérieur.
6. **La ligne de volume**.
7. **Le son** de la vidéo, lié à son image.
8. **L'en-tête de piste**. Voyez [Les pistes](../tracks/#len-tête-de-piste).

## Lire et se déplacer

`key:space` lance et arrête la lecture. Le reste dépend de la distance à parcourir :

| Touches | Effet |
| --- | --- |
| `key:left` `key:right` | Une image à l'arrêt, 5 secondes en arrière ou 10 en avant pendant la lecture |
| `key:shift+left` `key:shift+right` | Une seconde |
| `key:ctrl+left` `key:ctrl+right` | La coupe précédente ou suivante |
| `key:home` `key:end` | Le début ou la fin du projet |
| `key:J` `key:K` `key:L` | Arrière, arrêt, avant. Appuyez de nouveau sur `key:J` ou `key:L` pour accélérer, jusqu'à 8 fois la vitesse |

Cliquez sur le temps, dans la barre de lecture, pour taper où aller : `0:42` y va directement, `+5` avance de cinq secondes, `-5` recule d'autant. Cliquez sur la durée totale pour afficher à la place le temps restant.

Sans le clavier, prenez les boutons de la barre de lecture, ou `ui:menu.playback.playPause` et `ui:menu.playback.start` dans le menu `ui:menu.playback`. La lecture arrière est muette, c'est normal.

## Zoomer sur la timeline

- `key:ctrl+wheel`, `key:up` et `key:down`, ou `key:plus` et `key:minus`, zooment autour de la tête de lecture. Les loupes de la barre de lecture, ainsi que `ui:menu.view.zoomIn` et `ui:menu.view.zoomOut` dans le menu `ui:menu.view`, font de même.
- `key:shift+Z` fait tenir tout le projet dans la fenêtre : `ui:menu.view/menu.view.zoomFit`.
- `key:wheel` avance le long de la timeline, `key:alt+wheel` fait défiler les pistes de haut en bas.

## Sélectionner des clips

| Geste | Sélectionne |
| --- | --- |
| `key:click` | Un clip |
| `key:ctrl+click` | Ajoute ou retire un clip |
| `key:shift+click` | Tout, du dernier clip jusqu'à celui-ci |
| `key:dragBackground` | Ce que touche le cadre |
| `key:ctrl+A`, ou `ui:menu.edit/menu.edit.selectAll` | Tout |
| `key:ctrl+shift+A`, ou `ui:menu.edit/menu.edit.selectForward` | Tout ce qui se termine après la tête de lecture |

`key:esc`, ou un clic dans le vide, désélectionne. Un contour violet montre les clips liés à celui que vous avez sélectionné.

## Diviser

Placez la tête de lecture à l'endroit de la coupe et appuyez sur `key:S`, ou prenez `ui:menu.clip/menu.clip.split`.

- Si un clip sélectionné se trouve sous la tête de lecture, lui seul est divisé, avec le son qui lui est lié.
- Sinon, tous les clips sous la tête de lecture sont divisés, sur toutes les pistes. Verrouillez une piste pour la protéger.

**Rien ne se passe ?** La tête de lecture n'est pas au-dessus d'un clip, ou la piste est verrouillée.

## Ajuster les bords

- **Faites glisser un bord** pour raccourcir le clip, ou pour récupérer ce que vous avez retiré. Rien n'est jamais perdu : le fichier d'origine reste intact.
- `key:[` et `key:]` amènent le début ou la fin du clip sélectionné à la tête de lecture.

**Le bord refuse d'aller plus loin ?** Vous êtes au bout de la vidéo d'origine. Ralentissez le clip, ou couvrez le trou avec un autre plan. Les images, les titres et les fonds n'ont pas cette limite.

### Les réglages fins autour d'une coupe

Ces quatre gestes évitent beaucoup de petites manipulations. Maintenez les touches, puis glissez :

| Geste | Ce qu'il fait | Quand s'en servir |
| --- | --- | --- |
| `key:ctrl+alt+dragTrimEdge` | Ajuste, et toute la suite se décale | Raccourcir un plan sans laisser de trou |
| `key:alt+dragTrimEdge` | Déplace la coupe entre deux clips qui se touchent | Couper un peu plus tôt ou plus tard sans changer la durée totale |
| `key:alt+drag` | Fait glisser la vidéo à l'intérieur du clip | Garder la place et la durée, mais montrer un autre moment |
| `key:ctrl+dragTrimEdge` | Étire le clip en changeant sa vitesse | Faire tenir un plan dans une durée précise |

## Déplacer

Faites glisser un clip le long de sa piste, ou sur une autre. Sous la dernière piste, il en reçoit une nouvelle. Appuyez sur `key:esc` avant de lâcher pour annuler.

- `key:,` et `key:.` déplacent les clips sélectionnés d'une image, tout comme `key:alt+left` et `key:alt+right`.
- `key:alt+shift+left` et `key:alt+shift+right` les déplacent de dix images.
- `key:alt+up` et `key:alt+down` les envoient sur la piste du dessus ou du dessous.

### Le magnétisme

Les clips se collent aux coupes, aux marqueurs, à la tête de lecture et aux bords de la région. `key:N`, ou `ui:menu.view/menu.view.snap`, l'active ou le désactive. `key:shift` l'inverse le temps d'un seul geste, quand un clip s'obstine à se coller au mauvais endroit.

### Si deux clips se chevauchent

Sur une même piste, le chevauchement devient un fondu enchaîné : le premier clip se fond dans le second. Deux lignes bleues croisées le montrent. Si vous ne le vouliez pas, éloignez le second clip ou appuyez sur `key:ctrl+Z`.

## Copier

- `key:ctrl+drag` déplace une copie et laisse l'original en place.
- `key:ctrl+D`, ou `ui:menu.clip/menu.clip.duplicate`, pose une copie juste après la sélection.
- `key:ctrl+C` copie, `key:ctrl+X` coupe, `key:ctrl+V` colle à la tête de lecture, sur la même piste. Le menu `ui:menu.edit` les propose aussi : `ui:menu.edit.copy`, `ui:menu.edit.cut` et `ui:menu.edit.paste`.
- `key:ctrl+shift+V`, ou `ui:menu.edit/menu.edit.pasteInsert`, colle et repousse tout ce qui suit la tête de lecture pour faire de la place.

Un collage simple peut tomber sur ce qui est déjà là. Dans ce cas, annulez et collez en faisant de la place.

## Supprimer et combler les trous

- `key:del` supprime et laisse l'espace vide. Les autres clips ne bougent pas.
- `key:shift+del`, ou `ui:menu.clip/menu.clip.rippleDelete`, supprime et rapproche la suite.
- `key:ctrl+backspace`, ou `ui:menu.edit/menu.edit.closeGap`, ferme le trou sous la tête de lecture.
- Un clic droit dans le trou propose aussi `ui:ctx.timeline.closeGap`.

Par défaut, seule la piste sur laquelle vous travaillez se resserre. Si les autres pistes se décalent, réglez `ui:preferences.ripple` sur `ui:preferences.ripple.all` dans les [Préférences](../preferences/#général).

## Annuler

`key:ctrl+Z` revient en arrière, jusqu'à 50 étapes, et `key:ctrl+shift+Z` ou `key:ctrl+Y` repart en avant. Les mêmes commandes sont dans le menu `ui:menu.edit` : `ui:menu.edit.undo` et `ui:menu.edit.redo`. La liste est vidée quand vous fermez l'onglet.
