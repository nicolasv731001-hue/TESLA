# Lecteur IPTV

Lecteur web pour playlists **M3U** et **Xtream Codes** : catégories, recherche, favoris,
plusieurs playlists, guide des programmes (EPG), plein écran.

## Pourquoi un serveur ?

Un navigateur ne peut pas lire directement la plupart des serveurs IPTV : liens en `http`
(bloqués depuis une page `https`), absence d'en-têtes CORS, flux `.ts`. Le petit serveur
inclus (`server.js`) sert la page `index.html` **et** relaie les requêtes (`/api/proxy`).
Aucune dépendance : seul Node.js 18+ est nécessaire.

## Lancer

```bash
node server.js          # puis ouvrir http://localhost:3000
```

Sur un serveur accessible depuis Internet, **protège-le par mot de passe** (sinon n'importe
qui peut utiliser ton relais) :

```bash
APP_USER=moi APP_PASS=un-mot-de-passe-solide node server.js
```

| Variable | Rôle | Défaut |
|---|---|---|
| `PORT` / `HOST` | Port et interface d'écoute | `3000` / `0.0.0.0` |
| `APP_USER` / `APP_PASS` | Active la connexion (Basic Auth) | désactivé |
| `ALLOW_PRIVATE` | `1` = autorise les adresses du réseau local (ex. un serveur chez toi) | refusé |
| `UPSTREAM_UA` | User-Agent envoyé aux serveurs IPTV | navigateur standard |

### Mettre en ligne avec HTTPS (nécessaire pour la voiture)

La voiture doit joindre le lecteur par Internet. Il te faut un petit serveur (VPS Linux avec
Docker) et un nom de domaine.

1. Crée un enregistrement DNS de type **A** : `iptv.tondomaine.com` → l'IP de ton serveur.
2. Copie le dossier sur le serveur, puis :
   ```bash
   cp .env.example .env     # remplis DOMAIN, APP_USER, APP_PASS
   docker compose up -d
   ```
3. Caddy obtient tout seul le certificat HTTPS. Ouvre `https://iptv.tondomaine.com`.

Les ports 80 et 443 doivent être ouverts sur le serveur.

### Option gratuite : GitHub + Render

1. Crée un dépôt GitHub **privé** et envoie-y le contenu du dossier (sans `.env`).
2. Sur render.com : **New + → Blueprint**, choisis ce dépôt. Render lit `render.yaml`.
3. Renseigne `APP_USER` et `APP_PASS` quand Render les demande (jamais dans GitHub).
4. Après le déploiement, ton adresse est `https://lecteur-iptv-xxxx.onrender.com` (HTTPS inclus).

Tant que la page est ouverte (ou qu'une vidéo joue), le lecteur envoie un signal discret toutes les 4 minutes pour que le service ne s'endorme pas en pleine lecture. Il se rendort ensuite, ce qui est le fonctionnement normal de l'offre gratuite.

Limites de l'offre gratuite : le service s'endort après 15 min sans requête et met environ
une minute à se réveiller (ouvre la page avant de t'installer) ; le trafic sortant est limité,
et un flux vidéo en consomme beaucoup (plusieurs Go par heure) ; Render peut suspendre un
service gratuit au trafic très élevé.

## Conversion du son et des formats (ffmpeg)

Beaucoup de films ont un son AC-3 / E-AC-3 ou sont en mkv : le navigateur ne sait pas les lire
(image sans son, ou rien du tout). Avec le `Dockerfile` fourni, le serveur embarque ffmpeg :

- **Films et séries :** avant la lecture, le serveur regarde le fichier. Si le son ou le format
  pose problème, il convertit **seulement le son** en AAC et refait le conteneur (mkv vers mp4).
  L'image est recopiée telle quelle : très peu de calcul, donc compatible avec la machine gratuite.
  L'avance et le retour fonctionnent (ils relancent la conversion à la bonne minute).
- **TV en direct :** lecture directe d'abord. Si aucun son n'est détecté au bout de 6 secondes,
  le lecteur bascule seul sur la conversion.
- **Bouton « Réparer le son »** (sous la vidéo) : active ou coupe la conversion à la main.
- **Limites :** une image en H.265 (HEVC) n'est pas convertie ; selon le navigateur elle peut ne
  pas s'afficher. La machine gratuite ne gère qu'une conversion à la fois (`MAX_TRANSCODES`).

Sans ffmpeg (mode Node simple), tout le reste fonctionne ; seul ce bouton disparaît.

Passer un service Render existant au Docker : Render ne permet peut-être pas de changer le type
d'un service déjà créé. Le plus sûr est de pousser les nouveaux fichiers sur GitHub, puis de
créer un nouveau service avec **New + > Blueprint**, et de supprimer l'ancien.

## Sur la Tesla

1. **À l'arrêt (Park)**, ouvre le navigateur et va sur ton adresse HTTPS, puis connecte-toi.
2. Touche le bouton **plein écran** du lecteur : la vidéo passe en grand, avec ses commandes
   (lecture, -10 s, +10 s, barre de progression, volume). Si le navigateur refuse le plein
   écran, la vidéo occupe toute la fenêtre (✕ pour quitter).
3. **AD** dans la barre d'adresse : c'est le bloqueur de publicités intégré au navigateur de
   la Tesla (mise à jour 2026.32). Si le lecteur se comporte bizarrement, désactive-le.
4. Si un contenu ne démarre pas : **Réglages > Diagnostic** montre les codecs que le
   navigateur sait lire. Avec un compte Xtream, le lecteur retente tout seul dans l'autre
   format (TS ou HLS).
5. Après une mise à jour de la voiture, si la page paraît ancienne :
   Contrôles > Service > Effacer les données du navigateur.

La vidéo ne s'affiche qu'à l'arrêt : en roulant, Tesla coupe l'image et le son continue.
C'est une règle de sécurité du véhicule, que ce lecteur ne cherche pas à contourner.

## Utilisation

1. **⚙** → *Ajouter une playlist* :
   - **Xtream** : adresse du serveur, utilisateur, mot de passe.
   - **Lien M3U** : l'URL de la playlist (+ guide XMLTV optionnel).
2. Choisis une catégorie, cherche, clique sur une chaîne. **★** = favori.
3. **Guide** : charge le guide XMLTV (Xtream : automatique ; M3U : lien `url-tvg` ou celui saisi).
   Avec Xtream, le programme en cours s'affiche aussi chaîne par chaîne, sans charger le guide.
4. **Fichier .m3u** : ouvre une playlist locale sans l'enregistrer.
5. **Onglets TV en direct / Films / Séries** :
   - Xtream : films et séries sont chargés au premier clic sur l'onglet (les listes peuvent être très longues).
   - M3U : le lecteur trie tout seul d'après le lien (`/live/`, `/movie/`, `/series/`) ou le nom du groupe
     (Films, Séries…). Les épisodes « Titre S01 E02 » sont regroupés par série et par saison.
   - Les films et épisodes reprennent là où tu t'étais arrêté, et l'épisode suivant démarre seul.
   - Les fichiers `.mkv` / `.avi` ne passent pas toujours dans un navigateur ; le `.mp4` est le plus sûr.

Les playlists et favoris sont gardés dans le navigateur (`localStorage`) ; rien n'est stocké
côté serveur.

## Sécurité

- Le relais refuse par défaut les adresses privées (127.0.0.1, 192.168.x.x…) et les protocoles
  autres que http/https, redirections comprises.
- Identifiants Xtream : ils transitent dans les URL vers ton propre serveur ; garde-le en HTTPS
  avec mot de passe.
- À utiliser uniquement avec des contenus auxquels tu as légalement accès.

## Limites

- Les formats lus sont ceux du navigateur (H.264/AAC en TS ou HLS). Un flux HEVC/H.265 peut ne
  pas passer selon le navigateur.
- Pas d'enregistrement ni de replay (catch-up).
- Un très gros guide XMLTV (plusieurs dizaines de Mo) peut ralentir l'onglet.
