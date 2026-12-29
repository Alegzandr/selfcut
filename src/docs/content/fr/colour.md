---
title: Corriger la couleur
nav: La couleur
description: Éclaircir une image, retirer une dominante, appliquer un look, se servir des courbes et détourer un fond vert.
---

Sélectionnez un clip, puis ouvrez `ui:inspector.group.color` dans l'inspecteur. Tout ce qui suit fonctionne aussi sur plusieurs clips sélectionnés à la fois.

## Corriger une image

Un bon ordre de travail :

1. **La lumière.** Réglez `ui:inspector.adjust.brightness`, puis `ui:inspector.adjust.contrast`.
2. **La dominante.** Poussez `ui:inspector.adjust.temperature` vers la droite si l'image est trop bleue, vers la gauche si elle est trop orange. `ui:inspector.adjust.tint` fait de même entre le vert et le rose.
3. **La force.** Terminez par `ui:inspector.adjust.saturation`, légèrement.

| Réglage | À quoi il sert |
| --- | --- |
| `ui:inspector.adjust.vignette` | Assombrit les coins, pour attirer l'œil vers le centre |
| `ui:inspector.adjust.blur` | Floute toute l'image, pour un fond derrière un texte |
| `ui:inspector.adjust.sharpen` | Fait ressortir les détails. Un peu suffit, trop devient dur |
| `ui:inspector.adjust.motionBlur` | Floute ce qui bouge et laisse le reste net, voir plus bas |

- Pour comparer avec l'original, appuyez sur `key:ctrl+Z` puis `key:ctrl+shift+Z`.
- `ui:inspector.reset` efface tous les réglages d'image du clip.
- Votre écran peut vous tromper : les [scopes](../preview/#lire-les-scopes) mesurent l'image.
- Chacun de ces réglages peut évoluer dans le temps avec des [images clés](../animation/).

### Rendre un mouvement plus fluide

Une vidéo filmée avec un obturateur rapide, ou capturée dans un jeu, paraît saccadée parce que chaque image est parfaitement nette. `ui:inspector.adjust.motionBlur` suit ce qui bouge d'une image à l'autre et ajoute le flou qu'une caméra aurait enregistré.

- **50 %** ressemble à une caméra : partez de là. C'est aussi ce que règle l'effet du même nom. Au-delà de 100 %, le flou devient un style.
- Ce qui ne bouge pas reste net : un texte incrusté dans la vidéo, un logo, l'interface d'un jeu.
- Il ne s'applique qu'aux clips vidéo, et lit le mouvement dans les images filmées : un zoom ou un glissement ajouté dans SelfCut n'est pas flouté.
- Sur un clip ralenti, il reconstruit aussi les images intermédiaires.

Pendant la lecture, l'aperçu montre une version allégée. Mettez en pause pour voir l'image telle qu'elle sera exportée. **Le flou disparaît pendant la lecture ?** L'ordinateur ne suit pas : il est toujours là en pause, et dans l'export. L'export prend plus de temps avec ce réglage.

**Le contour d'un objet paraît déchiré ?** Le mouvement est trop rapide ou trop répétitif pour être suivi, comme une clôture qui défile. Baissez le réglage sur ce plan, ou découpez le clip autour.

Pour ne corriger qu'une partie de l'image, un ciel ou un visage, voyez [Régler une partie de l'image](../areas-animation/#régler-une-partie-de-limage).

## Accorder deux plans

1. Corrigez le premier plan jusqu'à ce qu'il vous plaise.
2. Placez la tête de lecture sur la coupe et passez de l'un à l'autre avec `key:left` et `key:right`.
3. Sur le second, corrigez d'abord la lumière, puis la température.
4. Ouvrez le scope `ui:preview.scopes.parade` : les plans s'accordent quand les trois couleurs sont à des hauteurs proches.

Pour des plans filmés avec la même caméra dans la même lumière, gagnez du temps : corrigez-en un, [enregistrez ses réglages](../effects/#enregistrer-vos-propres-réglages) et appliquez-les aux autres.

## Appliquer un look

Un look, aussi appelé LUT, est un fichier qui recolore toute l'image, pour lui donner le style d'un film par exemple. On en trouve beaucoup en ligne, sous forme de fichiers `.cube`.

1. Appuyez sur `ui:inspector.lut.import` à côté de `ui:inspector.lut` et choisissez le fichier.
2. Il s'applique au clip sélectionné. Baissez `ui:inspector.lut.intensity` s'il est trop fort.

Les looks importés restent avec le projet : reprenez-les dans le même menu, ou dans l'onglet `ui:library.tab.effects`, où ils s'appliquent à d'autres clips. `ui:inspector.lut.none` le retire du clip.

Corrigez la lumière avant de juger un look : il suppose une image bien exposée. Si le fichier est refusé, `msg:errors.lut.invalid` veut dire qu'il est abîmé ou dans un autre format.

## Les courbes

Sous `ui:inspector.group.colorAdvanced`, `ui:inspector.curves` offre un contrôle plus fin que les curseurs. Les zones sombres sont à gauche, les claires à droite. Tirez la ligne vers le haut pour éclaircir, vers le bas pour assombrir.

- **Plus de contraste** : baissez un peu la ligne à gauche et montez-la un peu à droite. Elle prend la forme d'un S.
- **Décoller les noirs**, pour un aspect délavé : montez le point tout à gauche.
- **Agir sur une seule couleur** : choisissez `ui:inspector.curves.r.short`, `ui:inspector.curves.g.short` ou `ui:inspector.curves.b.short` au lieu de `ui:inspector.curves.master.short`. Monter le bleu à gauche teinte les ombres en bleu, par exemple.

Cliquez sur la ligne pour ajouter un point, glissez-le pour le déplacer, double-cliquez dessus pour le retirer.

## Retirer un fond vert

1. Placez le plan au fond vert sur une piste au-dessus du nouveau décor.
2. Sélectionnez-le et activez `ui:inspector.chroma`, sous `ui:inspector.group.colorAdvanced`.
3. Si le fond n'est pas vert, changez `ui:inspector.chroma.color`.
4. Montez `ui:inspector.chroma.similarity` jusqu'à ce que le fond disparaisse, sans entamer la personne.
5. Montez `ui:inspector.chroma.smoothness` pour adoucir les bords, surtout dans les cheveux.
6. `ui:inspector.chroma.spill` retire le reflet vert sur la peau et les cheveux.

**Il reste des morceaux de fond ?** Il est sans doute éclairé de façon inégale. Recadrez ou [masquez](../areas-animation/#masquer) ce qui est loin de la personne, et ne détourez que le reste.
