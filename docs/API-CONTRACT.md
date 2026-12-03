# Contrat API Yatte Media Server v1

L'addon utilise les routes bibliothèque et santé en lecture seule. Une URL de lecture Internet Archive signée constitue une action séparée : lorsqu'un utilisateur sélectionne ce flux, le serveur revalide les métadonnées publiques, ajoute le torrent à aria2 et sert le fichier une fois terminé. Les routes d'administration `/api/downloads` et l'interface aria2 ne sont jamais appelées avec le jeton addon.

## Authentification et réseau

Toutes les routes `/api/v1/addon/*` sauf les URLs de lecture signées exigent :

```http
Authorization: Bearer <YATTE_ADDON_TOKEN>
Accept: application/json
```

Les serveurs exposés à un hébergement public doivent utiliser HTTPS. L’addon bloque les hôtes locaux/privés en mode public et n’accepte aucune redirection. Le jeton est limité à la lecture.

## Routes

### `GET /api/v1/addon/health`

```json
{"status":"ok","service":"yatte-media-server-addon-api","version":1}
```

### `GET|HEAD /api/v1/addon/public-domain/:identifier?file=<nom>&expires=<epoch>&signature=<hmac>`

Cette route accepte uniquement des liens HMAC valides générés par l'addon. Elle revalide l'identifiant, le type `movies`, le fichier vidéo et une déclaration Internet Archive Public Domain Mark 1.0 ou CC0 avant de récupérer le torrent. La lecture commence quand aria2 a terminé le fichier. Deux téléchargements de cette route peuvent être actifs simultanément.

### `GET /api/v1/addon/library?type=movie|series&search=<texte>`

Ne renvoie que les vidéos complètes reconnues dans les tâches aria2 terminées. Le serveur écarte chemins hors du dossier vidéo, liens symboliques sortants, fichiers manquants, petits fichiers ou types non vidéo.

```json
{
  "items": [
    {
      "id": "<sha256 stable>",
      "type": "movie",
      "name": "Titre",
      "filename": "Titre.mp4",
      "sizeBytes": 123456,
      "completed": true,
      "streamUrl": "https://media.example/api/v1/addon/streams/<id>?expires=<epoch>&signature=<hmac>",
      "meta": {"id":"yatte:library:<id>","type":"movie","name":"Titre"}
    }
  ]
}
```

Les noms de fichiers correspondant à `SxxEyy` ou `x` sont regroupés comme séries. Les autres vidéos sont présentées comme films. Le nom/année/affiche reste incomplet sans enrichissement TMDB ; les vidéos ne sont jamais rendues disponibles avant `complete`.

### `GET /api/v1/addon/library/:id`

Renvoie `{ "item": ..., "meta": ... }` pour une vidéo, ou `{ "meta": ... }` pour la fiche d’une série. Les vidéos de série utilisent des identifiants Stremio `yatte:video:<sha256>`.

### `GET /api/v1/addon/downloads`

Renvoie les tâches aria2 suivies, avec progression, vitesse instantanée et estimation du temps restant. Ces entrées ne sont pas des flux lisibles.

```json
{"items":[{"id":"<gid>","type":"movie","name":"Titre","status":"active","progress":52.3,"completedBytes":64596,"totalBytes":123456,"downloadSpeedBytesPerSecond":1048576,"etaSeconds":1}]}
```

### `GET /api/v1/addon/downloads/:gid`

Renvoie la fiche d'un téléchargement actif (`{ "item": ... }`) afin que l'addon puisse afficher son nom, son état et son pourcentage. Une tâche terminée apparaît dans la bibliothèque; les tâches absentes, terminées, supprimées ou en erreur répondent `404`.

Les torrents Internet Archive sont rangés dans un sous-dossier par identifiant d'œuvre. Une nouvelle requête pour une œuvre déjà en cours reprend la tâche existante au lieu d'en créer une seconde.

### `GET|HEAD /api/v1/addon/streams/:id?expires=...&signature=...`

URL autonome signée HMAC, valable six heures. Elle n’expose pas le jeton addon et ne nécessite pas d’en-tête Authorization du lecteur Stremio. Le serveur revérifie l’existence, l’intégrité et l’achèvement du fichier.

Le flux répond à `HEAD`, `GET` et à une plage simple `Range: bytes=start-end` ou suffixe. Les plages valides renvoient `206`, `Content-Range`, `Accept-Ranges`, `Content-Length` et le type MIME; une plage invalide renvoie `416`.

## Configuration du serveur

Ajouter à l’environnement Termux (`$HOME/.yatte/.env`) :

```sh
YATTE_HOST=0.0.0.0
YATTE_ADDON_TOKEN=<jeton distinct et aléatoire pour l'addon>
YATTE_STREAM_SECRET=<secret aléatoire stable recommandé>
YATTE_STREAM_BASE_URL=https://media.example
```

Pour le Wi-Fi local uniquement, `YATTE_STREAM_BASE_URL` peut être une adresse LAN stable telle que `http://192.168.1.40:8787`, à condition que l’appareil Stremio puisse la joindre. Pour un accès externe, configurer HTTPS. Si l’URL est servie derrière un proxy ou un préfixe réseau, employer un domaine racine dédié au serveur ; l’implémentation publie les routes sous `/api/v1/addon` à la racine.

Le secret de flux peut être dérivé du jeton API admin si `YATTE_STREAM_SECRET` est absent ; le définir explicitement évite d’invalider les liens lors d’une rotation séparée du jeton admin. Les URL signées expirent au bout de six heures et peuvent être régénérées par une nouvelle requête Stremio.

## Réponses d’erreur

- `401 UNAUTHORIZED` : jeton manquant/invalide ou signature expirée.
- `404 NOT_FOUND` : fichier supprimé, incomplet ou absent.
- `416 Range Not Satisfiable` : plage invalide, avec `Content-Range: bytes */<taille>`.
- `503` : moteur aria2 indisponible pour actualiser le statut; la dernière photographie SQLite peut encore être renvoyée.

Le contrat n’autorise aucune commande, suppression, pause, reprise ni ajout torrent depuis l’addon.
