# Phase 2 — Backend et moteur torrent

## Choix techniques

- Node.js 24+ et Express 5. Express 5 accepte Node.js 18 ou plus ; Node 24.22.3 a été vérifié sur le téléphone à la phase 1.
- aria2 reste un processus séparé, piloté par JSON-RPC avec `fetch` natif Node. Son port RPC est lié à loopback (`--rpc-listen-all=false`) et protégé par un secret.
- L’API écoute sur `127.0.0.1` par défaut. Pour permettre un client sur le Wi-Fi, configurer `YATTE_HOST=0.0.0.0` et conserver un jeton Bearer secret ; ne jamais transférer le port RPC aria2.
- Les fichiers `.torrent` transitent en Base64 JSON, limités à 2 Mio. Les destinations sont fixées côté serveur par `YATTE_DOWNLOAD_DIR`, jamais fournies par le client.
- aria2 gère la file, les téléchargements concurrents (`MAX_CONCURRENT_DOWNLOADS`, 2 par défaut) et son fichier de session. Le registre métier durable SQLite est réservé à la phase 3.
- Express est la seule dépendance applicative directe ; pas de module natif Node requis dans cette phase.

## Installation et lancement Termux

Dans le répertoire du projet sur le téléphone :

```sh
pkg install nodejs-lts aria2
termux-setup-storage
npm ci
bash scripts/start-termux.sh
```

Le script utilise `$HOME/.yatte/.env` pour le jeton API et `$HOME/.yatte/aria2` pour la session. Le dossier de téléchargement par défaut est `$HOME/storage/downloads/Yatte Media Server`. Le script s’attend à être lancé depuis une copie du projet où `npm ci` a été exécuté. Le jeton est généré à la première exécution et affiché une fois dans la sortie du serveur. Le garder privé.

Configuration facultative dans `$HOME/.yatte/.env` :

```sh
YATTE_HOST=0.0.0.0
YATTE_PORT=8787
MAX_CONCURRENT_DOWNLOADS=2
```

L’API reste protégée par `YATTE_API_TOKEN`. Si le serveur doit être accessible sur le réseau, définir un jeton long et aléatoire dans ce fichier avant le démarrage. Le bind LAN donne accès aux tâches à tout appareil du réseau qui possède ce jeton.

## Routes disponibles

Toutes les routes exigent `Authorization: Bearer <YATTE_API_TOKEN>`.

| Méthode / route | Fonction |
| --- | --- |
| `GET /api/status` | Vérifie le backend et la connexion aria2 |
| `GET /api/downloads` | Liste active, file et jusqu’aux 1000 tâches terminées les plus récentes |
| `POST /api/downloads` | Ajoute `{ "authorized": true, "magnet": "magnet:?xt=urn:btih:…" }` ou `{ "authorized": true, "torrentBase64": "…" }` |
| `GET /api/downloads/:id` | Détail/progression d’un GID aria2 |
| `POST /api/downloads/:id/pause` | Met en pause |
| `POST /api/downloads/:id/resume` | Reprend |
| `DELETE /api/downloads/:id` | Arrête la tâche et retire son résultat aria2 ; ne supprime pas les fichiers déjà écrits |

La route d'ajout accepte exactement une source (`magnet` ou `torrentBase64`) et exige `authorized: true`. Un JSON mal formé renvoie `400 INVALID_JSON`; un corps dépassant la limite Express de 3 Mio renvoie `413 BODY_TOO_LARGE`. Ces validations confirment la forme de la requête, pas les droits de téléchargement du contenu.

Exemple de requête locale (remplacer le jeton) :

```sh
curl -H 'Authorization: Bearer VOTRE_JETON' http://127.0.0.1:8787/api/status
curl -X POST -H 'Authorization: Bearer VOTRE_JETON' -H 'Content-Type: application/json' \
  -d '{"authorized":true,"magnet":"magnet:?xt=urn:btih:HASH_AUTORISE"}' http://127.0.0.1:8787/api/downloads
```

L’API exige `authorized: true` comme confirmation explicite pour chaque ajout, et valide la forme du magnet et l’infohash. Cette déclaration ne vérifie pas automatiquement les droits associés au contenu : l’utilisateur doit vérifier la licence de la source.

## Périmètre et limites connus

- Les données opérationnelles sont consultées directement auprès d’aria2. L’historique applicatif, SQLite, migrations, validation d’espace libre, bibliothèque et serveur vidéo ne sont pas encore inclus.
- Le fichier session aria2 permet de restaurer sa file après redémarrage normal ; reprise après arrêt brutal, intégrité et état métier doivent encore être validés sur le téléphone.
- La destination doit exister et être accessible depuis Termux ; accorder l’accès partagé avec `termux-setup-storage`.
- Une erreur « No mirror or mirror group selected » peut être affichée même si le miroir est ensuite vérifié et que l’installation réussit. Sélectionner un miroir avec `termux-change-repo` si les prochaines mises à jour échouent.
- L’API n’est pas encore destinée à l’exposition Internet. Pas de TLS, limitation de débit ou gestion multi-utilisateur dans cette phase.

## Vérifications de phase

Vérification locale initiale : Node.js 26.4.0, Express installé depuis le lockfile. Le runner Node natif essayait de créer des processus enfants dans l’environnement Windows (`spawn EPERM`), aussi le script `scripts/run-tests.js` exécute maintenant les fichiers de test du serveur séquentiellement dans le même processus. Les tests API utilisent aria2 simulé : ils ne prouvent pas la connexion au vrai aria2 sur Android. Le démarrage Termux, le téléchargement d'un contenu libre ou autorisé, la pause/reprise et la restauration après arrêt doivent être vérifiés sur le téléphone avant de déclarer opérationnel le chemin d'exécution de bout en bout. Les tests de l'addon se trouvent dans son dépôt indépendant.

## Source de compatibilité Express

- [Politique de support Express](https://expressjs.com/en/support/) — Express 5.x requiert Node 18+ ; cette version du projet est compatible avec Node 24 LTS.
- [Manuel aria2 RPC](https://aria2.github.io/manual/en/html/aria2c.html) — token RPC recommandé, méthodes `addTorrent`, `tell*`, `saveSession` et options RPC.
