# Phase 1 — Faisabilité ARMv7 et Termux

Date de l’analyse : 3 décembre 2026.

## Résultat

**Faisable sous conditions, pas encore validé sur l’appareil cible.** Les recettes officielles Termux consultées compilent Node.js pour l’architecture `arm` 32 bits et aria2 est empaqueté par Termux. Cela confirme qu’une voie logicielle existe ; cela ne confirme ni la disponibilité des paquets dans le dépôt configuré sur le téléphone, ni les performances, ni la stabilité en arrière-plan de ce modèle précis.

Inventaire et exécution communiqués par l’utilisateur le 3 décembre 2026 : Android 16, ABI `armeabi-v7a`, `uname -m` = `armv8l`, architecture dpkg = `arm`. Le dépôt Termux `termux-main` pour `arm` a fourni Node.js LTS 24.22.3, npm 12.2.3, aria2 1.37.0-3 et SQLite 3.54.1-2. L’utilisateur a installé aria2 avec `pkg install aria2` puis exécuté les quatre outils de version sans erreur. La sortie aria2 confirme `targeting arm-unknown-linux-androideabi`, BitTorrent, HTTPS, XML-RPC et OpenSSL.

**Phase 1 validée pour ce téléphone** : les versions ciblées s’installent et démarrent dans Termux ARM 32 bits. Cela valide la compatibilité de base du runtime et du moteur, pas encore un téléchargement torrent, la persistance, les performances soutenues, l’arrière-plan Android ou la lecture Stremio/Google TV ; ces validations appartiennent aux phases ultérieures. `pkg` a affiché un avertissement initial de miroir non sélectionné mais a trouvé le miroir Purdue, téléchargé le paquet et terminé l’installation avec succès.

## Choix de versions pour l’essai

| Composant | Cible d’essai | Motif / réserve |
| --- | --- | --- |
| Android / Termux | Android 7+ avec Termux officiel actuel | Les dépôts Termux indiquent Android 7+ comme minimum. Installer Termux depuis une source officielle et ne pas mélanger des APK signés par des sources différentes. |
| Node.js | Paquet Termux `nodejs-lts` disponible le jour de l’installation ; relever `node --version` | La recette Termux `nodejs-lts` prend explicitement en charge `TERMUX_ARCH=arm`. La version de branche et le binaire publié évoluent : figer la version réellement installée dans le journal de validation. Node 24 et 26 sont LTS au moment de l’analyse ; préférer le paquet LTS Termux effectivement fourni plutôt qu’un binaire Linux générique téléchargé manuellement. Installer `npm` séparément si le paquet le recommande. |
| aria2 | Paquet Termux `aria2` ; recette consultée : 1.37.0 | La recette officielle Termux contient un réglage spécifique à `arm` et utilise les bibliothèques fournies par Termux. Vérifier `aria2c --version` sur l’appareil avant d’intégrer l’API RPC. |
| SQLite | Paquet Termux `sqlite` / client natif Node à choisir ensuite | SQLite est léger. Les modules Node natifs (par ex. `better-sqlite3`) ne seront pas retenus avant preuve d’installation ARMv7. Pour réduire le risque, envisager un module pur JS ou le client SQLite Termux derrière une interface interne, puis valider sauvegarde et concurrence en phase 3. |
| Express et SDK Stremio | JavaScript pur si possible, versions verrouillées dans le lockfile | Le SDK Stremio est une bibliothèque JavaScript Node. Éviter les dépendances qui téléchargent des binaires précompilés ou déclenchent une compilation native, sauf validation réelle sous ARMv7. |

Les versions exactes des paquets Termux sont celles de son dépôt, susceptibles d’évoluer. Valeurs rapportées et exécutées sur cet appareil le 3 décembre 2026 : Node.js 24.22.3 ; npm 12.2.3 ; aria2 1.37.0 (paquet Termux 1.37.0-3) ; SQLite 3.54.1.

## Vérifications à exécuter dans Termux

Ces commandes sont en lecture seule et ne démarrent aucun téléchargement torrent :

```sh
getprop ro.build.version.release
getprop ro.product.cpu.abi
uname -m
dpkg --print-architecture
pkg update
apt-cache policy nodejs-lts nodejs aria2 sqlite
pkg show nodejs-lts aria2 sqlite
```

Après installation contrôlée depuis le dépôt Termux officiel :

```sh
node --version
npm --version
aria2c --version
sqlite3 --version
```

Critères bloquants : l’ABI Android doit inclure `armeabi-v7a` (ou l’environnement Termux doit annoncer `arm`), les dépôts doivent fournir Node LTS et aria2 installables, et les quatre versions doivent pouvoir être relevées sans erreur. Si le téléphone est ARMv8 mais Android uniquement 32 bits, valider tout de même le cas `arm` 32 bits : ne pas supposer qu’un binaire `aarch64` fonctionnera.

## Dépendances et stratégie de repli

- N’utiliser que les paquets natifs du dépôt Termux pour Node.js, aria2 et les outils système ; ne pas installer les binaires Linux génériques non construits pour Android/Bionic.
- Éviter en première intention les modules Node avec extensions `.node`, notamment les pilotes SQLite natifs, les bibliothèques de transcodage et les outils d’image. Leur disponibilité ARMv7 n’est pas établie par la seule présence de Node.
- Si un module natif requis échoue à compiler ou à se charger, basculer vers une implémentation JavaScript pure ou le binaire Termux correspondant, derrière une interface de module afin de ne pas lier le reste du backend à ce choix.
- aria2 doit écouter son RPC uniquement sur loopback, protégé par un secret, et l’API du backend ne doit jamais relayer son port RPC sur le Wi-Fi.
- L’accès au stockage Android partagé nécessite l’autorisation Termux (`termux-setup-storage`). Tester la destination réelle : les restrictions de stockage Android peuvent différer du stockage privé Termux.

## Limites de faisabilité à garder visibles

- **Arrière-plan :** Termux:Boot, `tmux` et un wake lock peuvent aider à reprendre les processus, mais Android peut toujours arrêter Termux. Aucun fonctionnement permanent ne peut être garanti.
- **Stockage :** les 128 Go annoncés ne sont pas 128 Go libres ; réserver une marge et contrôler l’espace juste avant chaque tâche.
- **Puissance :** le téléphone doit servir des fichiers déjà téléchargés ; aucun transcodage ne doit être prévu. Un essai de débit Wi-Fi et de lecture longue sur le téléviseur reste indispensable.
- **Stremio/Google TV :** la compatibilité ARM du serveur ne prouve pas l’accessibilité de l’addon depuis le réseau local. Le téléphone et le téléviseur devront accéder à une URL LAN stable ; le test réel est réservé à la phase correspondante.
- **Support logiciel :** la branche Node LTS, les paquets Termux et les politiques Android changent. Enregistrer les versions et refaire les vérifications lors de l’installation.

## Conclusion de phase

La combinaison la moins risquée à essayer est **Termux officiel + `nodejs-lts` fourni par le dépôt Termux + `aria2` fourni par le même dépôt**, sans dépendance native Node présumée compatible ARMv7. Les recettes officielles prouvent l’existence d’une cible `arm`, mais le projet ne peut passer à une validation opérationnelle qu’après retour des commandes d’inventaire et d’installation exécutées sur le téléphone réel. Aucun code des phases 2 à 9 n’est inclus dans cette phase.

## Sources consultées

- [Recette officielle Termux de Node.js](https://github.com/termux/termux-packages/blob/master/packages/nodejs/build.sh) — choix explicite de la cible `arm`; recette consultée le 3 décembre 2026.
- [Recette officielle Termux de Node.js LTS](https://github.com/termux/termux-packages/blob/master/packages/nodejs-lts/build.sh) — cible `arm` et dépendances de compilation.
- [Recette officielle Termux d’aria2](https://github.com/termux/termux-packages/blob/master/packages/aria2/build.sh) — paquet 1.37.0 et ajustement `arm` dans la recette consultée.
- [Dépôts et miroirs Termux](https://github.com/termux/termux-packages/wiki/Mirrors) — dépôts officiels et exigence Android 7+.
- [Cycle de support Node.js](https://nodejs.org/en/about/previous-releases) — état LTS des branches au moment de l’analyse.
- [SDK officiel des addons Stremio](https://github.com/Stremio/stremio-addon-sdk) — SDK Node.js et protocole addon.
