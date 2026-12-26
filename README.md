# Sonora

Un serveur de musique auto-hébergé écrit en **Rust**, avec une interface web pensée pour
l'**iPhone** (et le bureau). Ta bibliothèque locale, en streaming, sans compte ni cloud.

![Accueil mobile](docs/mobile-home.png)

## Fonctionnalités

- **Bibliothèque locale** : scan récursif d'un dossier (`MP3`, `FLAC`, `M4A`, `AAC`, `WAV`, `AIFF`, `OGG`, `Opus`…).
- **Métadonnées** : titre, artiste, album, année, numéro de piste, genre et **pochettes intégrées** aux fichiers.
- **Complétion automatique des nouveaux titres** : depuis l'application (barre latérale ou Paramètres → Bibliothèque), un bouton recherche sur YouTube et Deezer l'artiste, l'album, la date, le genre, la position, la pochette et la photo d'artiste des morceaux incomplets, sauvegarde l'original dans `~/.local/share/sonora/backups/auto-tags-<horodatage>/`, puis écrit les tags et la pochette dans le fichier sans le renommer. Les correspondances douteuses sont signalées et laissées intactes.
- **Photos d'artistes** : récupérées depuis Deezer par `scripts/fetch-artist-images.py`, stockées dans `~/.config/sonora/artist-images/` et affichées dans la liste des artistes et leur page.
- **Streaming efficace** : support complet des requêtes HTTP `Range` → lecture instantanée et déplacement dans le morceau, même sur iOS.
- **Interface soignée** : accueil, titres, albums, artistes, favoris, **playlists**, recherche instantanée, file d'attente.
- **Favoris, playlists et statistiques synchronisés** : stockés sur le serveur, identiques sur
  l'ordinateur, sur l'iPhone et sur l'application Android, sans compte.
- **Lecture** : aléatoire sans répétition (chaque titre passe une fois), précédent/suivant dans
  l'historique réel, répétition (file / titre), volume, reprise de la dernière écoute.
- **Aléatoire dans les playlists** : le bouton « Aléatoire » d'une playlist active le mode
  aléatoire et ne pioche que parmi ses titres (jamais de morceaux extérieurs).
- **Mix du jour** : sélection renouvelée chaque jour selon tes favoris et ton historique.
- **Lecture automatique (façon Apple Music)** : à la fin de la file, enchaîne des titres du même
  artiste, album ou style, regroupés sous « Lecture automatique » (∞) dans la file. Bouton ∞ et
  réglage pour l'activer ou la désactiver.
- **Paramètres complets** : fondu entre titres, minuteur de sommeil, égaliseur 7 bandes, thème
  clair/sombre/auto, couleurs d'accent, affichage compact, animations réduites, tri de la
  bibliothèque, statistiques d'écoute et export/import des données.
- **iPhone** : design responsive, zones tactiles adaptées, encoches et barre d'accueil gérées, ajout à l'écran d'accueil (PWA).
- **Écran verrouillé** : titre, pochette et boutons précédent / lecture / suivant via l'API Media Session d'iOS.
  La lecture continue écran verrouillé / éteint : le lecteur reste un `<audio>` natif, Web Audio
  n'étant utilisé que lorsque l'égaliseur est activé.
- **Détection automatique** : les fichiers ajoutés ou supprimés sont pris en compte en ~20 secondes (ou via le bouton « Actualiser »).
- **Panneau d'administration** (`/admin`) : envoi de fichiers ou de dossiers entiers avec barre de progression, suppression, statistiques et rescan.
- **Mix entre les titres (crossfade)** : la fin d'un morceau et le début du suivant se
  superposent réellement (deux lecteurs audio), comme un DJ, pendant 2 à 8 secondes.
- **Conversion MP3 320 kbps** : via `ffmpeg`, les imports FLAC, M4A, WAV, OGG… sont convertis en MP3 320 kbps en conservant les tags et la pochette. Les MP3 existants ne sont pas réencodés.
- **Import par lien direct** : colle une URL vers un fichier audio (podcast, radio, musique libre) et Sonora le télécharge dans la bibliothèque.
- **Authentification** : deux mots de passe séparés (écoute et administration) et sessions
  HttpOnly générées au premier lancement.
- **Accès distant** : tunnel HTTPS gratuit via Cloudflare (`./run.sh --tunnel`), utilisable en 4G/5G.
- **QR code** affiché dans le terminal pour ouvrir l'app directement depuis le téléphone.

## Démarrage rapide

Prérequis : [Rust](https://rustup.rs) (édition 2024, Rust ≥ 1.85).

```bash
cd ~/Projets/sonora
cargo build --release
./run.sh
```

Au démarrage, le terminal affiche l'adresse locale, les deux mots de passe et un QR code :

```
  Local   : http://127.0.0.1:8080
  iPhone  : http://192.168.1.190:8080
  Écoute  : mot de passe k7mQ2xR9pLfA
  Admin   : http://127.0.0.1:8080/admin
  Admin   : mot de passe Zt4Wm8Qr2NcX
```

Les mots de passe sont générés au premier lancement puis conservés dans
`~/.config/sonora/password` et `~/.config/sonora/admin-password` (droits `600`).
Pour les choisir toi-même :

```bash
./run.sh --password monmotdepasse --admin-password monmotdeadmin
SONORA_PASSWORD=monmotdepasse SONORA_ADMIN_PASSWORD=monmotdeadmin ./run.sh
```

Le mot de passe d'**écoute** ouvre la bibliothèque. Celui d'**administration** ouvre `/admin`
(et donne aussi accès à l'écoute). Si tu ne définis pas de mot de passe admin, Sonora en
génère un automatiquement : l'administration est donc toujours séparée.

Pour désactiver complètement la protection (réseau local de confiance uniquement) :

```bash
./run.sh --no-auth
```

Pour tester immédiatement avec les morceaux de démonstration fournis :

```bash
./run.sh --demo
```

### Depuis l'iPhone

1. Connecte l'iPhone au **même Wi-Fi** que l'ordinateur.
2. Scanne le QR code avec l'appareil photo, ou ouvre l'adresse `http://<IP-du-PC>:8080` dans **Safari**.
3. Entre le mot de passe affiché dans le terminal (une seule fois par appareil).
4. Pour l'installer comme une app : bouton **Partager** → **Sur l'écran d'accueil**.
5. La musique continue en arrière-plan et se contrôle depuis l'écran verrouillé / le centre de contrôle.

Hors du Wi-Fi, lance `./run.sh --tunnel` et utilise l'adresse HTTPS affichée (voir
[Accès distant](#accès-distant-hors-du-wi-fi)).

![Connexion sur iPhone](docs/mobile-login.png)

## Applications (bureau, Android, iOS, PWA)

Le même serveur Sonora alimente quatre façons de l'utiliser comme une vraie application.
Chacune se connecte à **ton** adresse Sonora (réseau local, IP du Wi-Fi ou tunnel HTTPS) et
retrouve la même bibliothèque, les mêmes favoris, les mêmes playlists et les mêmes statistiques.

> **Aucune adresse de serveur n'est codée en dur dans le dépôt.** Le serveur local
> `http://127.0.0.1:8080/` sert de valeur par défaut ; pour un téléphone, indique ton adresse au
> moment du build (variables `SONORA_URL` ci-dessous).

### PWA — installation directe depuis le navigateur (iPhone, Android, ordinateur)

L'interface web embarque un manifeste (`/manifest.webmanifest`), des icônes 192/512, un service
worker (`/sw.js`) qui met en cache la coque de l'interface, et l'API Media Session pour les
commandes de l'écran verrouillé.

- **iPhone (Safari)** : bouton **Partager** → **Sur l'écran d'accueil**.
- **Android (Chrome)** : menu → **Installer l'application** (ou bouton dans *Paramètres →
  Application*).
- **Ordinateur (Chrome/Edge)** : icône d'installation dans la barre d'adresse.

Une fois installée, Sonora s'ouvre en plein écran, sans barre d'adresse, et continue la lecture
écran verrouillé. La section **Paramètres → Application → Installer Sonora** de l'interface
détecte le navigateur et propose le bouton d'installation quand il est disponible.

### Bureau Linux — `apps/desktop` (Electron)

Application de bureau native autour de l'interface Sonora : fenêtre dédiée, icône dans la barre
système, menu natif et touches média (`MediaPlayPause`, `MediaNextTrack`,
`MediaPreviousTrack`).

```bash
cd apps/desktop
npm install
npm run dist                 # construit dist/Sonora-1.0.0.AppImage
./dist/Sonora-1.0.0.AppImage
```

Pour pointer vers ton serveur, lance l'application avec `SONORA_URL`, ou renseigne `url` dans
`~/.config/sonora-desktop/config.json` :

```bash
SONORA_URL=https://sonora.ton-tailnet.ts.net/ ./dist/Sonora-1.0.0.AppImage
```

Fermer la fenêtre laisse Sonora dans la barre système et la musique continue ; **Quitter
Sonora** dans le menu de l'icône arrête vraiment l'application. L'adresse du serveur et la
taille de la fenêtre sont mémorisées dans `~/.config/sonora-desktop/config.json`. La lecture
reste active en arrière-plan (`backgroundThrottling: false`, autoplay autorisé).

Pour l'installer dans le menu applications et sur le Bureau (Linux) :

```bash
install -m 0755 dist/Sonora-1.0.0.AppImage ~/.local/bin/Sonora.AppImage
# puis crée un fichier ~/.local/share/applications/sonora-app.desktop
# avec Exec=/home/<toi>/.local/bin/Sonora.AppImage et Icon=sonora-app
```

### Android — `apps/mobile` (Capacitor)

Projet Capacitor qui charge l'interface Sonora dans une WebView native avec icône, écran de
démarrage sombre et service de lecture en arrière-plan :

- `PlaybackService` (foreground service `mediaPlayback`) garde le processus actif écran verrouillé
  pour que le morceau continue sans coupure ;
- `MainActivity` démarre ce service à l'ouverture et l'arrête quand on quitte l'application.

L'APK n'est pas fourni dans le dépôt (chaque serveur a sa propre adresse). Pour compiler le tien,
JDK 21 et le SDK Android 36 sont nécessaires :

```bash
cd apps/mobile
cp .env.example .env.local     # puis mets TON adresse dans SONORA_URL
npm install
./build-android.sh             # ou SONORA_URL=... ./build-android.sh
# → dist/Sonora-1.0.0-android-debug.apk
```

Sans fichier `.env.local`, passe l'adresse directement :

```bash
./build-android.sh https://sonora.ton-tailnet.ts.net/
```

Pour l'installer sur un téléphone Android : active **Sources inconnues** puis ouvre l'APK, ou
utilise `adb install dist/Sonora-1.0.0-android-debug.apk`. Sur un émulateur Android, l'adresse du
PC est `http://10.0.2.2:8080/`.

### iOS — `apps/mobile/ios` (Capacitor)

Le projet Xcode est prêt dans `apps/mobile/ios` : icône 1024 px, écran de lancement sombre,
`UIBackgroundModes: audio` dans `Info.plist` et session `AVAudioSession.playback` activée au
démarrage dans `AppDelegate.swift` pour que le verrouillage de l'écran ne coupe pas le son.

La compilation iOS exige un Mac avec Xcode (impossible depuis Linux) :

```bash
cd apps/mobile
cp .env.example .env.local     # mets TON adresse dans SONORA_URL
npm install
npm run ios                   # sync + ouvre Xcode
# dans Xcode : Signing & Capabilities puis Run sur l'iPhone
```

Pour installer durablement sur l'iPhone sans Mac, la PWA ci-dessus reste la voie la plus simple.

## Centre de contrôle (application de bureau)

Sonora dispose d'une petite application **GTK4** pour gérer le serveur depuis le bureau, sans
terminal : lancement, arrêt, redémarrage, tunnel Cloudflare, bibliothèque, sauvegardes, mots de
passe et journaux.

```bash
./sonora-control --install-desktop   # ajoute « Sonora » au menu d'applications
./sonora-control                     # ou lancement direct
```

![Centre de contrôle Sonora](docs/control-center.png)

- **Démarrer / Arrêter / Redémarrer** le serveur et le tunnel en un clic.
- **Adresses** locale et publique, avec copie et bouton **Relancer** le tunnel.
- **Actions rapides** : ouvrir l'interface ou l'administration, analyser la bibliothèque
  (rescan), ouvrir le dossier musique ou les données, sauvegarder les favoris/playlists,
  copier les mots de passe.
- **Bibliothèque** : nombre de titres, albums, artistes, durée, dossier, dernière analyse et
  état de FFmpeg.
- **Réglages du lancement** : port, dossier musique, tunnel, ouverture automatique de
  l'interface, arrêt du serveur à la fermeture.
- **Journaux** du serveur et du tunnel en direct, avec défilement automatique.
- **Recompiler le serveur** depuis le menu (utile après une mise à jour du code).

Par défaut, fermer la fenêtre **laisse le serveur tourner** en arrière-plan : la musique continue
sur l'iPhone. Active « Arrêter le serveur en quittant cette fenêtre » si tu préfères l'inverse.
Si le serveur a été lancé dans un terminal, l'application l'affiche comme **Actif (externe)** :
tu peux l'arrêter depuis l'application puis le relancer pour qu'elle prenne le relais.

## Discord Rich Presence

Quand tu écoutes de la musique **sur le site Sonora**, le centre de contrôle peut afficher ton
écoute dans Discord : artiste, titre, album et barre de progression. Rien n'est envoyé aux
serveurs de Discord en dehors de l'activité locale habituelle.

1. Ouvre <https://discord.com/developers/applications> et crée une application (nom : `Sonora`).
2. Dans **General Information**, copie l'**Application ID** (un long nombre).
3. Dans le centre de contrôle, section **Réglages du lancement**, colle cet ID dans
   **ID d'application Discord**, active **Afficher l'écoute dans Discord** puis enregistre.
4. Garde Discord lancé sur le PC : l'activité se met à jour toute seule pendant la lecture.

L'application parle directement à Discord via sa socket locale (aucun paquet Python
supplémentaire). Discord n'est pas lancé ? Sonora continue de fonctionner normalement.

## Ajouter sa musique

Par défaut, Sonora scanne `~/Musique`. Dépose simplement tes fichiers dedans, l'application
les détecte automatiquement.

Une organisation par dossiers est conseillée, mais tout fonctionne même à plat :

```
~/Musique/
├── Daft Punk/
│   └── Discovery/
│       ├── 01 One More Time.mp3
│       └── 02 Aerodynamic.mp3
└── Élodie Rêve/
    └── Rêveries/
        ├── 01 Café del Mar.flac
        └── 02 Nuit d'été.m4a
```

Les fichiers sans tags utilisent le nom du fichier et le nom du dossier comme titre / album.
Pour les pochettes, intègre une image dans les tags du fichier (ID3/APIC, FLAC picture, MP4 covr…).

## Panneau d'administration

Ouvre **`/admin`** (ou l'icône curseurs en haut de l'application) et entre le **mot de passe
d'administration** (différent de celui d'écoute). Tu peux y :

- **envoyer des fichiers** par glisser-déposer, par sélection, ou **importer un dossier entier**
  (utile depuis un ordinateur) — avec un champ « dossier de destination » optionnel ;
- **convertir en MP3 320 kbps** à l'envoi (case cochée par défaut) : les FLAC, M4A, WAV, OGG…
  passent par `ffmpeg`, tags et pochette conservés ; les MP3 restent intacts ;
- **importer un lien direct** vers un fichier audio (voir ci-dessous) ;
- suivre la **progression** de l'envoi et voir les fichiers refusés ;
- **supprimer** un titre (le fichier est effacé du disque, définitivement) ;
- lancer un **rescan** et consulter les statistiques de la bibliothèque.

![Administration sur ordinateur](docs/admin-desktop.png)

Depuis l'iPhone, le sélecteur de fichiers de Safari permet d'envoyer des morceaux depuis
l'app Fichiers ou iCloud Drive. En passage par le tunnel Cloudflare, les envois sont limités
à **100 Mo par requête** (limite du gratuit) : pour de gros fichiers, envoie-les sur le Wi-Fi
local ou dépose-les directement dans le dossier musique.

## Paramètres

L'icône **engrenage** (en haut, ou l'onglet « Réglages » sur iPhone) ouvre les paramètres de
lecture. Les réglages restent enregistrés sur l'appareil ; les **favoris, playlists et
statistiques d'écoute**, eux, sont synchronisés par le serveur (voir plus bas) :

- **Lecture** : mix/crossfade entre les titres (2 à 8 s), lecture automatique, minuteur de
  sommeil (15 min à 1 h 30), qualité « Original » (aucun réencodage).
- **Égaliseur** : 7 bandes (60 Hz à 14 kHz), presets Plat / Basses / Voix / Rock / Électro /
  Podcast, réglage libre « Perso ». Il agit en temps réel via l'API Web Audio, sans toucher aux
  fichiers.
- **Apparence** : thème sombre, clair ou automatique, six couleurs d'accent, pochettes animées,
  affichage compact, réduction des animations.
- **Bibliothèque** : tri des titres par artiste, titre, album, année ou durée ; bouton
  « Compléter les nouveaux titres » pour rechercher et enregistrer artiste, album, pochette et
  autres tags des morceaux incomplets ; accès au mix du jour.
- **Statistiques** : temps d'écoute, titres lancés, favoris et artistes les plus écoutés,
  identiques sur tous les appareils. Réinitialiser efface les totaux partout.
- **Sauvegarde** : export et import d'un fichier JSON (réglages, favoris, playlists,
  statistiques) pour changer d'appareil, plus la réinitialisation des réglages ou des
  statistiques.

![Playlists sur ordinateur](docs/playlists-desktop.png)

![Playlists sur iPhone](docs/playlists-mobile.png)

![Paramètres sur ordinateur](docs/settings-desktop.png)

## Favoris et playlists synchronisés

Les favoris et les playlists ne vivent plus seulement dans le navigateur : ils sont enregistrés
côté serveur dans `~/.config/sonora/userdata.json`. Résultat : le même cœur, la même playlist et
les mêmes titres sur l'ordinateur et sur l'iPhone, sans compte ni connexion supplémentaire.

- **Favoris** : le cœur du lecteur ajoute ou retire le titre pour tous les appareils.
- **Playlists** : onglet **Playlists** sur ordinateur comme sur iPhone. Crée, renomme, décrit,
  supprime, ajoute des titres depuis la bibliothèque (`+` à côté d'un titre) et lance la lecture
  ou l'aléatoire.
- **Synchronisation** : les données sont rechargées à l'ouverture de l'app et quand elle revient
  au premier plan. La première ouverture migre automatiquement les favoris déjà présents dans le
  navigateur.
- **Statistiques partagées** : temps d'écoute, titres lancés, historique et artistes les plus
  écoutés sont regroupés sur le serveur (`/api/stats`, dans le même `userdata.json`). Chaque
  appareil — navigateur, application Android, PWA iPhone, bureau — n'envoie que ses deltas
  (secondes écoutées, titres lancés) toutes les ~10 secondes, à la mise en pause, à la fermeture
  ou au passage en arrière-plan ; le serveur les additionne, donc deux appareils qui écoutent en
  même temps ne s'écrasent jamais. À la première ouverture d'un appareil migré, son historique
  local déjà accumulé est envoyé au serveur. Au retour sur l'app, les totaux sont rechargés depuis
  le serveur. « Effacer les statistiques » réinitialise les totaux pour tous les appareils.
- **Emplacement** : `~/.config/sonora/userdata.json` par défaut, modifiable avec `--data` ou la
  variable `SONORA_DATA`. Le fichier est lisible en JSON et sauvegardable.

```bash
./run.sh --data /mnt/disque/sonora-userdata.json
SONORA_DATA=~/.config/sonora/userdata.json ./run.sh
```

## Conversion MP3 et import par lien

Sonora détecte `ffmpeg` dans le `PATH` au démarrage. S'il est présent, le terminal affiche
`FFmpeg : conversion MP3 320 kbps prête` et la case **Convertir en MP3 320 kbps** fonctionne.
Pour l'installer :

```bash
sudo dnf install ffmpeg        # Fedora
sudo apt install ffmpeg        # Debian / Ubuntu
```

La conversion utilise `libmp3lame` à **320 kbps**, conserve les métadonnées et la pochette
intégrée, puis supprime le fichier d'origine. Un MP3 déjà présent n'est jamais réencodé (pas de
perte supplémentaire). Pour choisir un autre binaire :

```bash
./run.sh --ffmpeg /usr/local/bin/ffmpeg
SONORA_FFMPEG=/usr/local/bin/ffmpeg ./run.sh
```

L'**import par lien** accepte uniquement les liens **directs** vers un fichier audio :
`https://exemple.com/episode.mp3`, un FLAC d'archive.org, un podcast, etc. Le serveur vérifie
que le contenu est bien de l'audio avant de l'enregistrer (2 Go maximum) et refuse les adresses
locales ou privées. Les liens **Spotify, YouTube, SoundCloud et TikTok ne sont pas pris en
charge** : Spotify est protégé par DRM et ces plateformes interdisent le téléchargement dans
leurs conditions. Pour ces contenus, utilise un fichier ou un lien direct dont tu as les droits,
ou dépose tes fichiers dans le dossier musique : Sonora les convertira.

## Options

```bash
sonora [OPTIONS]

  -m, --music <DIR>   Dossier de musique (défaut : ~/Musique)
  -p, --port <PORT>   Port d'écoute (défaut : 8080)
      --host <ADDR>   Adresse d'écoute (défaut : 0.0.0.0)
      --password <PASS>  Mot de passe d'écoute (sinon généré dans ~/.config/sonora/password)
      --admin-password <PASS>
                       Mot de passe d'administration (sinon généré dans ~/.config/sonora/admin-password)
      --ffmpeg <PATH>  Binaire ffmpeg pour la conversion MP3 320 kbps (défaut : ffmpeg du PATH)
      --data <FILE>    Données partagées favoris + playlists
                       (défaut : ~/.config/sonora/userdata.json)
      --no-auth       Désactive les mots de passe
      --no-watch      Désactive la surveillance automatique du dossier
  -h, --help          Aide
```

Exemples :

```bash
./target/release/sonora --music ~/Musique --port 8080
SONORA_MUSIC=/mnt/disque/Musique ./run.sh
./run.sh --demo --port 8090
```

## Formats et iPhone

Safari sur iOS lit nativement le **MP3**, le **M4A/AAC**, le **FLAC** (iOS 11+) et le **WAV**.
Les fichiers **OGG / Opus / APE / WavPack** sont indexés mais peuvent ne pas être lisibles sur
l'iPhone. En cas de format non supporté, un message s'affiche dans l'application.

## Service au démarrage (optionnel, systemd)

```ini
# ~/.config/systemd/user/sonora.service
[Unit]
Description=Sonora — serveur de musique
After=network-online.target

[Service]
ExecStart=%h/Projets/sonora/target/release/sonora --music %h/Musique
WorkingDirectory=%h/Projets/sonora
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now sonora
loginctl enable-linger "$USER"   # pour tourner même sans session ouverte
journalctl --user -u sonora -f
```

## Pare-feu

Sur Fedora Workstation, les ports **1025–65535** sont déjà ouverts : le port 8080 est
accessible depuis le réseau local sans configuration. Si tu utilises un port plus bas ou un
pare-feu plus strict :

```bash
sudo firewall-cmd --add-port=8080/tcp --permanent
sudo firewall-cmd --reload
```

## Adresse fixe gratuite (Tailscale Funnel)

Le tunnel Cloudflare « quick » change d'adresse à chaque redémarrage. Pour une adresse
**qui ne change jamais**, Sonora peut utiliser Tailscale Funnel : un compte gratuit suffit, et
tout tourne en espace utilisateur (aucun `sudo`).

```bash
cd ~/Projets/sonora
./funnel.sh
```

Le script installe un petit service Tailscale propre à Sonora, ouvre la page de connexion
(Google, GitHub, Microsoft…), puis publie le serveur sur une adresse du type :

```
https://sonora.ton-tailnet.ts.net
```

Cette adresse reste la même hors du Wi-Fi et après un redémarrage du PC. Le service Tailscale
redémarre automatiquement avec ta session. Dans le centre de contrôle, la ligne **Adresse fixe**
affiche l'URL et le bouton **Copier**. Au démarrage du serveur, le navigateur ouvre directement
cette adresse fixe (au lieu de `127.0.0.1`). Tu peux ensuite décocher « Accès distant (Cloudflare
Tunnel) » pour n'utiliser que l'adresse fixe.

Si Funnel n'est pas encore activé sur ton compte, Tailscale affiche un lien vers
`login.tailscale.com/admin/settings/features` : active **Funnel**, puis relance `./funnel.sh`.
Le débit de Funnel est limité par Tailscale (suffisant pour de l'audio), et l'adresse dépend du
nom de la machine (`sonora`).

## Accès distant (hors du Wi-Fi)

Le serveur reste chez toi ; un tunnel sortant le rend joignable depuis Internet **sans ouvrir
de port sur la box**. Sonora intègre **Cloudflare Tunnel**, gratuit et en HTTPS :

```bash
./run.sh --tunnel
```

Le premier lancement télécharge `cloudflared` dans `bin/`. Le terminal affiche ensuite une
adresse du type :

```
  Accès distant (hors Wi-Fi, 4G/5G) :
  https://exemple-sonora.trycloudflare.com
```

Ouvre-la dans Safari sur l'iPhone (4G/5G, Wi-Fi d'un ami…), entre le mot de passe, puis
« Sur l'écran d'accueil » si tu veux l'installer.

À savoir :

- L'adresse `*.trycloudflare.com` **change à chaque redémarrage** de `--tunnel`. Pour une
  adresse fixe, crée un tunnel nommé gratuit dans un compte Cloudflare (avec un domaine) :
  `cloudflared tunnel login`, `cloudflared tunnel create sonora`, puis configure le DNS vers
  `http://127.0.0.1:8080`.
- Le serveur doit rester allumé et `--tunnel` actif pour que l'accès distant fonctionne.
- Le trafic passe par Cloudflare ; le mot de passe Sonora protège l'accès. Ne désactive pas
  l'authentification si le tunnel est actif.

### playit.gg

playit.gg fonctionne aussi, mais depuis 2026 les tunnels **TCP et HTTPS sont réservés à
l'offre Premium** (environ 3 $/mois) ; le gratuit ne couvre que l'UDP, inutilisable pour une
application web. Si tu as un abonnement Premium :

```bash
playit setup          # ou playit claim, puis ouvre l'URL de réclamation affichée
```

Crée ensuite un tunnel **HTTPS** (ou TCP) vers `127.0.0.1:8080` dans le tableau de bord
playit.gg, puis ouvre l'adresse fournie sur l'iPhone.

## Sécurité

- **Authentification à deux niveaux** : une session « écoute » pour la bibliothèque, une session
  « admin » séparée (cookie `sonora_admin`) pour `/admin`, l'upload et la suppression. Un
  auditeur ne peut donc pas administrer même s'il connaît son mot de passe. Les mots de passe
  sont comparés en temps constant, les échecs sont ralentis (250 ms à 2 s), et les sessions sont
  des jetons aléatoires de 256 bits stockés côté serveur (cookies `HttpOnly`, `SameSite=Lax`,
  valides 10 ans). Les sessions sont enregistrées dans `~/.config/sonora/sessions.json` : un
  appareil qui a entré le mot de passe **une seule fois** reste connecté, même après un
  redémarrage du serveur ou du PC. « Se déconnecter » supprime la session.
- **HTTPS** : en local, le trafic circule en HTTP sur le Wi-Fi. Pour Internet, utilise le tunnel
  Cloudflare (HTTPS de bout en bout jusqu'à Cloudflare). N'ouvre **pas** de redirection de port
  sur la box : le tunnel sortant suffit.
- **Fichiers** : l'upload nettoie les noms (pas de `../`), refuse les formats inconnus et écrit
  via un fichier temporaire. La suppression vérifie que le chemin reste bien dans le dossier
  musique. L'import par lien est réservé à l'admin, limité à 2 Go, vérifie la piste audio avec
  `ffprobe` et bloque les adresses locales/privées (pas de SSRF).
- **Mots de passe** : `~/.config/sonora/password` et `~/.config/sonora/admin-password` sont créés
  avec les droits `600`. Change-les avec `--password` / `--admin-password` ou en éditant ces
  fichiers (redémarrage nécessaire).
- Pour un réseau purement local et de confiance, `--no-auth` reste possible, mais ne l'utilise
  jamais avec un tunnel actif.

## Développement

```bash
cargo run -- --music demo
```

L'interface se trouve dans `web/` (`index.html`, `styles.css`, `app.js`) et est **embarquée
dans le binaire** (`include_str!` / `include_bytes!`) : relance `cargo build` après une
modification du front. Le HTML, le CSS et le JS sont servis sans cache navigateur : un simple
rechargement suffit après recompilation.

Stack : [Axum](https://github.com/tokio-rs/axum) + [Tokio](https://tokio.rs) pour le serveur,
[Lofty](https://github.com/Serial-ATA/lofty-rs) pour les métadonnées, streaming maison avec
`tokio-util::io::ReaderStream` et support `Range`.

## Structure

```
src/main.rs       serveur, routes, scan initial, surveillance, QR code, connexion
src/presence.rs   état d'écoute partagé (Discord)
src/auth.rs       mot de passe, sessions, cookies
src/admin.rs      upload multipart, suppression, statistiques
src/library.rs    scan du dossier, tags, pochettes, albums/artistes
src/autotag.rs    recherche YouTube/Deezer et écriture automatique des tags/pochettes
src/stream.rs     diffusion audio avec requêtes Range
src/userdata.rs   favoris, playlists et statistiques d'écoute partagés entre appareils
web/              interface (HTML/CSS/JS vanilla, zéro build) + page /admin
scripts/          utilitaires : pochettes, photos d'artistes (Deezer), contrôle anti-fuite
demo/             trois morceaux libres générés pour tester
run.sh            lanceur (--demo, --tunnel)
sonora-control    application GTK4 de gestion du serveur
funnel.sh         adresse HTTPS fixe gratuite via Tailscale Funnel
apps/desktop/     application de bureau Electron (AppImage, barre système, touches média)
apps/mobile/      application mobile Capacitor (Android APK + projet iOS)
docs/GITHUB.md    tutoriel : publier sur GitHub sans exposer son serveur
LICENSE           licence MIT
bin/              cloudflared téléchargé automatiquement pour --tunnel
```

## Publier ton propre Sonora

Le dépôt est prêt à être publié : aucune adresse de serveur n'est codée en dur, les applications
lisent `SONORA_URL`, et `.gitignore` protège les mots de passe, les données d'écoute, les builds
et les fichiers locaux. Le guide pas à pas — vérifications avant publication, création du dépôt,
sécurité et installation pour les visiteurs — se trouve dans
**[docs/GITHUB.md](docs/GITHUB.md)**.

## Licence

Projet distribué sous licence **MIT** (voir `LICENSE`). Les morceaux du dossier `demo/` sont des
sons de synthèse générés pour le test, libres de droits.
