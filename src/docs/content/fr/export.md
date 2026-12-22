---
title: Exporter une vidéo
nav: Exporter
description: Choisir le bon préréglage, vérifier avant de publier et comprendre ce que fait chaque option.
---

`key:ctrl+E` ouvre la fenêtre d'export. Elle commence par une question : à quoi sert ce fichier ?

- `ui:export.door.publish` produit une vidéo finie, prête à mettre en ligne.
- `ui:export.door.handoff` prépare de quoi reprendre le montage ailleurs. Cette partie a [sa propre page](../handoff/).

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

La cadence suit celle de vos rushes, sauf quand le préréglage en impose une. Si votre navigateur ne sait pas encoder en H.265 ou en AV1, le fichier sort en H.264.

Avec le Companion, facultatif, `ui:export.group.custom` peut aussi proposer des formats encodés par votre puce graphique. Voyez [Exports natifs](../native-formats/).

## Avant de publier

L'encadré `ui:review.title` relit le montage et signale ce qui se remarquerait une fois en ligne :

- un fichier source introuvable,
- un trou noir entre deux clips,
- un texte placé sous les boutons de l'application,
- un plan qui ne remplit pas le cadre,
- une vidéo sans sous-titres,
- le volume pour les plateformes désactivé.

Chaque remarque a son bouton, qui corrige ou vous amène au bon endroit.

## Le volume pour les plateformes

`ui:export.normalize` amène l'ensemble du mixage au niveau auquel la plupart des plateformes diffusent. Votre vidéo ne paraît donc ni plus faible ni plus forte que ses voisines. L'équilibre entre vos pistes ne change pas.

## N'exporter qu'un passage

Délimitez une région avec `key:I` et `key:O`, puis cochez `ui:export.regionOnly` dans la fenêtre d'export.

## Pendant le rendu

Tout est calculé sur votre machine : une plus rapide termine plus vite. L'aperçu montre l'avancement.

- Gardez l'onglet ouvert.
- `key:esc` ne coupe pas un rendu en cours, pour éviter les accidents. Le bouton `ui:export.cancel` le fait.
- Sur Chrome et Edge, choisissez l'emplacement du fichier au départ. Ailleurs, il arrive dans vos téléchargements.
