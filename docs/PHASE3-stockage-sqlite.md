# Phase 3 — Persistance SQLite et contrôle du stockage

## Choix retenus

- Utiliser `node:sqlite` (`DatabaseSync`) fourni par le runtime Node.js, sans dépendance npm native. Node.js 24.22.3 a été relevé sur le téléphone en phase 1 ; l'API est disponible depuis Node 22.5 et en Release Candidate depuis Node 24.15. Le module est synchrone : les accès sont courts et limités au registre local.
- Appliquer les fichiers `database/migrations/*.sql` dans une transaction, avec une table de migrations et un index sur la date de mise à jour. Le fichier SQLite est placé dans le dossier d'état privé Termux (`$HOME/.yatte/aria2/yatte.sqlite` par défaut), séparé des vidéos.
- Enregistrer l'identifiant aria2, la source, le nom, l'état, les tailles, les erreurs, les fichiers et les dates. aria2 conserve la source de vérité pour l'exécution et sa propre session ; au démarrage, le backend réconcilie son registre avec les tâches aria2 restaurées.
- Contrôler l'espace libre avec `fs.statfs` avant l'ajout et avant la reprise. La taille d'un torrent connue immédiatement est vérifiée contre la limite configurée ; si elle la dépasse, la tâche est mise en pause et l'API renvoie `507`.

## Configuration

```sh
YATTE_MAX_STORAGE_BYTES=107374182400
YATTE_MIN_FREE_BYTES=2147483648
YATTE_DOWNLOAD_DIR="$HOME/storage/downloads/Yatte Media Server"
YATTE_STATE_DIR="$HOME/.yatte/aria2"
```

Valeurs par défaut : plafond de 100 Gio de réservations torrent suivies et marge libre minimale de 2 Gio. Les chiffres sont en octets. `GET /api/storage` renvoie les informations du système de fichiers, l'espace disponible, les octets réservés par les tâches connues et les limites configurées.

## Limites

- Un magnet peut être accepté avant que les métadonnées donnent la taille totale. Dans ce cas, le backend peut vérifier la marge libre, mais ne peut pas appliquer la limite de taille totale avant la découverte de ces métadonnées. Une validation de taille après métadonnées et un contrôle en continu restent à renforcer avant une utilisation intensive.
- Le registre comptabilise la taille annoncée des tâches aria2 suivies ; il ne mesure pas récursivement les fichiers placés manuellement dans le dossier. L'espace réellement libre du volume reste contrôlé séparément.
- Supprimer une tâche enlève son entrée de registre et son résultat aria2 sans effacer les fichiers déjà téléchargés. L'espace libre du système de fichiers reflète toujours ces fichiers.
- L'usage de `node:sqlite` est confirmé sur Node.js 26.4.0 dans l'environnement de développement. Le Node.js 24.22.3 et sa liaison SQLite ont été relevés sur le téléphone en phase 1 ; un redémarrage serveur et une écriture réelle sur ce téléphone restent à vérifier pour la phase 9.

## Vérifications locales

Les tests du serveur couvrent migrations, réouverture de la base, persistance de tâche, endpoint de stockage et rejet/pause lorsque le plafond est dépassé. Le runner séquentiel `scripts/run-tests.js` évite `spawn EPERM`. Les tests propres à l'addon sont exécutés depuis son dépôt indépendant.

## Référence technique

- [Documentation officielle Node.js 24.22.3 — SQLite](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)
- [Recette officielle Termux Node.js LTS](https://github.com/termux/termux-packages/blob/master/packages/nodejs-lts/build.sh) — utilise SQLite partagé dans la compilation LTS.
