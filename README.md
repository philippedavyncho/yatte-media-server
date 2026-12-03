# Yatte Media Server

Serveur multimÃ©dia personnel pour les contenus que vous possÃ©dez, qui sont libres de droits ou que vous Ãªtes autorisÃ© Ã  utiliser. Le serveur gÃ¨re les tÃ¢ches aria2, leur Ã©tat SQLite, l'espace de stockage, une API REST et des flux HTTP compatibles avec la navigation dans les vidÃ©os.

Ce dÃ©pÃ´t est indÃ©pendant de Yatte Media Addon, l'addon Stremio qui utilise le contrat dÃ©crit dans [`docs/API-CONTRACT.md`](docs/API-CONTRACT.md).

## PrÃ©requis

- Node.js 24 ou plus rÃ©cent (branche majeure 24 recommandÃ©e)
- aria2 disponible dans le `PATH`
- Android avec Termux (ARM/ARM64) ou un systÃ¨me Node.js compatible

## DÃ©marrage

```sh
npm ci
npm start
```

Par dÃ©faut, l'API Ã©coute uniquement sur `127.0.0.1:8787`. Les donnÃ©es persistantes sont Ã©crites dans `data/`.

### Android / Termux

Installez Termux depuis une source prise en charge, puis installez Node.js et aria2 :

```sh
pkg update
pkg install nodejs-lts aria2 git
git clone <URL_DU_DEPOT> yatte-media-server
cd yatte-media-server
npm ci
bash scripts/start-termux.sh
```

Le script garde les secrets dans `$HOME/.yatte/.env`, limite l'Ã©coute Ã  localhost par dÃ©faut et place les vidÃ©os dans le dossier TÃ©lÃ©chargements de Termux si le stockage partagÃ© a Ã©tÃ© configurÃ©.

## Configuration

Les variables sont facultatives sauf si vous souhaitez remplacer les valeurs par dÃ©faut. DÃ©finissez-les dans l'environnement ou dans le fichier local que vous utilisez pour lancer le serveur; ne commitez jamais de secrets.

| Variable | Valeur par dÃ©faut | Usage |
| --- | --- | --- |
| `YATTE_HOST` | `127.0.0.1` | Interface d'Ã©coute; garder localhost sauf nÃ©cessitÃ© rÃ©seau |
| `YATTE_PORT` | `8787` | Port de l'API et des flux |
| `YATTE_API_TOKEN` | gÃ©nÃ©rÃ© au dÃ©marrage | Jeton de l'interface d'administration |
| `YATTE_ADDON_TOKEN` | vide | Jeton dÃ©diÃ© pour l'API addon et les flux domaine public signÃ©s |
| `YATTE_DOWNLOAD_DIR` | `data/downloads` | Dossier des contenus |
| `YATTE_STATE_DIR` | `data/aria2` | Session aria2 et base SQLite |
| `MAX_CONCURRENT_DOWNLOADS` | `2` | TÃ¢ches simultanÃ©es, maximum 8 |
| `YATTE_MAX_STORAGE_BYTES` | `100 GiB` | Plafond de stockage rÃ©servÃ© aux tÃ¢ches |
| `YATTE_MIN_FREE_BYTES` | `2 GiB` | Espace libre Ã  prÃ©server |

Pour accÃ©der au serveur depuis un autre appareil du rÃ©seau local, configurez `YATTE_HOST=0.0.0.0` et un pare-feu rÃ©seau appropriÃ©. Ne transfÃ©rez pas le port RPC aria2. Un addon hÃ©bergÃ© publiquement ne peut pas joindre directement une adresse privÃ©e du Wi-Fi; utilisez une adresse HTTPS joignable par l'instance addon, ou dÃ©ployez les composants dans un environnement rÃ©seau maÃ®trisÃ©.

## API

- API d'administration protÃ©gÃ©e par `YATTE_API_TOKEN`
- API addon limitÃ©e Ã  la bibliothÃ¨que et aux torrents Internet Archive dÃ©clarÃ©s domaine public, protÃ©gÃ©e par `YATTE_ADDON_TOKEN`
- Flux vidÃ©o signÃ©s avec prise en charge de `HEAD`, `Range` et `206 Partial Content`
- Le port aria2 JSON-RPC reste liÃ© Ã  `127.0.0.1` et utilise un secret distinct

Le contrat consommÃ© par l'addon est documentÃ© dans [`docs/API-CONTRACT.md`](docs/API-CONTRACT.md). Le schÃ©ma et les dÃ©cisions sont dÃ©crits dans les notes de phase sous [`docs/`](docs/).

## Sources et droits

Le logiciel ne fournit pas de catalogue de sources de tÃ©lÃ©chargement. L'utilisateur doit fournir uniquement des contenus personnels, libres de droits, du domaine public ou couverts par ses autorisations. Le logiciel ne peut pas dÃ©terminer les droits applicables Ã  une URL ou Ã  un fichier.

## Ã‰tat du projet

Le backend aria2/SQLite et l'API de lecture Stremio sont prÃ©sents. Le tableau de bord web responsive dÃ©crit dans la vision du projet reste Ã  construire. La lecture et la compatibilitÃ© doivent Ãªtre validÃ©es sur chaque appareil ciblÃ© avant d'Ãªtre annoncÃ©es comme testÃ©es.

## Licence

MIT. Voir [`LICENSE`](LICENSE).
