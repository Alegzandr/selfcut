---
title: Exporter une vidéo
nav: Exporter
description: Choisir le bon préréglage, vérifier avant de publier et comprendre ce que fait chaque option.
---

`key:ctrl+E` ouvre la fenêtre d'export. Elle commence par une question : à quoi sert ce fichier ?

- `ui:export.door.publish` produit une vidéo finie, prête à mettre en ligne.
- `ui:export.door.handoff` prépare de quoi reprendre le montage ailleurs. Cette partie a [sa propre page](../handoff/).

![La fenêtre d'export : les deux usages en haut, les préréglages, le nom du fichier, l'encadré qui relit le montage, et le bouton qui lance le rendu.](/docs-images/fr/export.webp)

## Produire le fichier

1. Appuyez sur `key:ctrl+E`, ou sur le bouton violet `ui:menu.file.export`.
2. Choisissez un préréglage. En cas de doute, prenez celui en Full HD 1080p.
3. Lisez l'encadré `ui:review.title`.
4. Tapez un nom dans `ui:export.fileName` si vous voulez le vôtre.
5. Appuyez sur le bouton du bas, puis choisissez l'emplacement du fichier.
6. À la fin, la fenêtre donne le nom du fichier. `ui:export.newExport` revient aux préréglages, pour produire une autre version.

**Le bouton ne fait rien ?** `msg:errors.export.emptyProject`

## Choisir un préréglage

Les préréglages suivent le format du projet. Un montage en 9:16 propose donc TikTok, Reels et Shorts.

- `ui:export.group.social` : de 720p à 4K. En cas de doute, prenez Full HD 1080p.
- `ui:export.group.custom` : des usages plus précis.
- `ui:export.group.audio` : le mixage seul, en MP3.

| Sur mesure | Quand le choisir |
| --- | --- |
| `ui:export.preset.hevc1080.label` | Même image, fichier environ moitié moins lourd. Lu par les appareils Apple et Windows récent |
| `ui:export.preset.av1_1080.label` | Le fichier le plus léger. Plus lent à produire |
| `ui:export.preset.cinema24.label` | Une cadence de cinéma, quels que soient les rushes |
| `ui:export.preset.light1080.label` | Un envoi par messagerie ou par e-mail |

La cadence suit celle de vos rushes, sauf quand le préréglage en impose une. Si votre navigateur ne sait pas produire du H.265 ou de l'AV1, le fichier sort en H.264.

Plus de pixels n'améliorent pas de petits rushes : une vidéo filmée en 1080p ne gagne rien à sortir en 4K.

### Une case nommée Forcer, avec un nombre d'images

Elle apparaît quand le préréglage permet plus d'images par seconde que vos rushes n'en ont. Les images en plus sont des copies : seuls les mouvements animés, un zoom ou un titre qui se déplace, paraissent plus fluides. Laissez-la décochée dans la plupart des cas.

### Exporter le son seul

`ui:export.group.audio` produit un MP3 en trois tailles. 320 pour de la musique, 192 pour un podcast, 128 pour un fichier très léger.

Avec le Companion, facultatif, `ui:export.group.custom` peut aussi proposer des formats encodés par votre puce graphique. Voyez [Exports natifs](../native-formats/).

## Avant de publier

L'encadré `ui:review.title` relit le montage et signale ce qui se remarquerait une fois en ligne :

- un fichier source introuvable,
- un trou noir entre deux clips,
- un texte placé sous les boutons de l'application,
- un plan qui ne remplit pas le cadre,
- une vidéo sans sous-titres,
- le volume pour les plateformes désactivé.

Chaque remarque a son bouton, qui corrige ou vous amène au bon endroit : `ui:review.action.reconnect`, `ui:review.action.goTo`, `ui:review.action.moveText`, `ui:review.action.show`, `ui:review.action.fill`, `ui:review.action.captions` ou `ui:review.action.loudness`. Vous pouvez aussi les ignorer : seul un fichier source introuvable empêche l'export.

## Le volume pour les plateformes

`ui:export.normalize` amène l'ensemble du mixage au niveau auquel la plupart des plateformes diffusent. Votre vidéo ne paraît donc ni plus faible ni plus forte que ses voisines. L'équilibre entre vos pistes ne change pas, et SelfCut retient votre choix.

À la fin, la fenêtre indique de combien le volume a bougé. S'il reste sous la cible, quelques moments très forts bloquent le passage : appliquez `ui:inspector.audioFx.leveler` à la voix, comme expliqué dans [Régler le son](../audio/#les-effets).

## N'exporter qu'un passage

1. Placez la tête de lecture au début du passage et appuyez sur `key:I`.
2. Allez à sa fin et appuyez sur `key:O`.
3. Ouvrez l'export avec `key:ctrl+E`. `ui:export.regionOnly` est déjà cochée, avec la durée du passage.

Décochez-la pour exporter toute la vidéo sans perdre la région. `msg:errors.export.emptyRegion` veut dire que le montage a raccourci : délimitez de nouveau la région.

## Pendant le rendu

Tout est calculé sur votre machine : une plus rapide termine plus vite. L'aperçu montre l'avancement, avec le temps écoulé et le temps restant.

- Gardez l'onglet ouvert.
- `key:esc` ne coupe pas un rendu en cours, pour éviter les accidents. Le bouton `ui:export.cancel` le fait.
- Sur Chrome et Edge, choisissez l'emplacement du fichier au départ. Ailleurs, il arrive dans vos téléchargements.
- `msg:export.fallback.oneEncoder` ou `msg:export.fallback.softwareEncoder` n'est pas une erreur : SelfCut a trouvé un autre moyen, et le fichier sera complet.

Si l'export échoue, voyez [L'export est lent ou s'arrête](../troubleshooting/#lexport-est-lent-ou-sarrête).

## Vérifier le résultat

Regardez le fichier une fois du début à la fin avant de le publier, sur un téléphone s'il est fait pour les téléphones. Écoutez au casque, puis sans.

Si quelque chose ne va pas, fermez la fenêtre, corrigez le montage et exportez de nouveau : votre projet n'a pas bougé.
