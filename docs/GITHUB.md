# Publier Sonora sur GitHub sans exposer son serveur

Ce guide explique comment mettre le projet Sonora en ligne sur GitHub, comment vérifier que
**ton** adresse de serveur et tes secrets n'apparaissent nulle part, et comment installer le
projet quand on le découvre.

> **Principe à retenir** : GitHub héberge uniquement le **code**. Chaque personne installe et
> lance Sonora sur sa propre machine, avec son propre mot de passe et sa propre adresse. Ton
> serveur n'est joignable que si quelqu'un connaît **ton** adresse et **ton** mot de passe.
> Le dépôt ne doit donc contenir ni adresse personnelle, ni mot de passe, ni fichier de données.

---

## 1. Ce qui ne doit jamais être publié

| Élément | Pourquoi |
| --- | --- |
| `~/.config/sonora/password`, `admin-password` | Mots de passe d'écoute et d'administration |
| `~/.config/sonora/userdata.json`, `control.json`, `control.log` | Données d'écoute, favoris, réglages, journaux |
| `apps/mobile/.env.local` | Contient l'adresse de ton serveur |
| `apps/mobile/dist/*.apk` compilé avec ton adresse | L'APK embarque l'adresse du serveur dans sa configuration |
| `apps/mobile/android/app/src/main/assets/capacitor.config.json` et `ios/App/App/capacitor.config.json` | Générés par Capacitor à partir de ton adresse |
| `bin/cloudflared` | Binaire de 39 Mo téléchargé automatiquement par `run.sh` |
| `target/`, `node_modules/`, `apps/desktop/dist/` | Résultats de compilation |
| Ta musique personnelle | À garder hors du dépôt (le dossier `demo/` fourni est libre et peut rester) |
| Captures d'écran avec ton adresse | À flouter avant publication |

Tous ces éléments sont **déjà dans `.gitignore`**. Vérifie quand même avant chaque envoi.

> Les liens `trycloudflare.com` changent à chaque lancement du tunnel : même s'ils fuient, ils
> ne donnent pas accès à ton serveur après redémarrage. L'adresse Tailscale Funnel, elle, est
> **fixe** : c'est celle qu'il ne faut jamais mettre dans le dépôt.

---

## 2. Ce qui a été préparé dans le dépôt

- **Aucune adresse personnelle codée en dur** :
  - application de bureau (`apps/desktop/main.js`) : adresse par défaut `http://127.0.0.1:8080/`,
    surchargeable par `SONORA_URL` ou `~/.config/sonora-desktop/config.json` ;
  - application mobile (`apps/mobile/capacitor.config.ts`) : lit la variable `SONORA_URL`
    (ou `apps/mobile/.env.local`, ignoré par git) avec `http://127.0.0.1:8080/` par défaut ;
  - README : exemples génériques (`sonora.ton-tailnet.ts.net`, `192.168.x.x`).
- **`.gitignore` complet** : secrets, données, `.env.local`, builds, binaires téléchargés,
  dossiers générés par Capacitor/Gradle/Xcode.
- **`.env.example`** : modèle pour renseigner l'adresse de son propre serveur.
- **Capture du centre de contrôle floutée** (`docs/control-center.png`) : l'ancienne URL de
  tunnel avait été masquée.
- **Licence MIT** (`LICENSE`).

---

## 3. Vérifier qu'aucune information personnelle ne traîne

Depuis la racine du projet :

```bash
cd ~/Projets/sonora

# 1. Rien d'important n'est suivi par git
git status --short

# 2. Aucune trace d'un chemin personnel ou d'un domaine dans le code
#    (ajoute aussi le nom de ton tailnet et ton nom d'utilisateur à la recherche)
git grep -nIE "/home/|/var/home/|\.ts\.net|trycloudflare\.com" || echo "RAS"

# 3. Aucun fichier sensible dans les fichiers qui seraient ajoutés
git add -A --dry-run | grep -Ei "password|userdata|control\.json|\.env\.local|\.apk|cloudflared|userdata\.json" || echo "RAS"
```

Si le point 2 remonte quelque chose, corrige le fichier **avant** de faire le commit (ou
regénère les fichiers Capacitor : `npx cap sync` sans `.env.local`).

Un script fait ces vérifications automatiquement. Passe-lui ton nom de tailnet, ton pseudo ou
n'importe quelle adresse que tu ne veux pas publier :

```bash
./scripts/check-no-secrets.sh mon-pseudo https://sonora.mon-tailnet.ts.net
```

Les captures d'écran doivent aussi être vérifiées à l'œil : aucune barre d'adresse montrant ton
domaine ou ton IP publique.

---

## 4. Créer le dépôt GitHub et envoyer le projet

### Avec GitHub CLI (`gh`)

```bash
cd ~/Projets/sonora
git init                       # déjà fait si le dossier contient .git
git config user.name "Ton Nom"
git config user.email "ton@email"   # ou l'adresse noreply de GitHub
git add .
git status                     # relis la liste des fichiers une dernière fois
git commit -m "Sonora — serveur de musique, applications et statistiques partagées"
gh auth login
gh repo create sonora --public --source=. --remote=origin --push
```

### Sans GitHub CLI (site web)

1. Ouvre <https://github.com/new>, nomme le dépôt `sonora`, ne coche **ni** README **ni**
   `.gitignore` **ni** licence (ils sont déjà fournis), puis crée-le.
2. Dans le dossier du projet :

```bash
git add .
git commit -m "Sonora — serveur de musique, applications et statistiques partagées"
git branch -M main
git remote add origin git@github.com:<ton-compte>/sonora.git   # ou https://github.com/<ton-compte>/sonora.git
git push -u origin main
```

### Description et sujets suggérés

- **Description** : « Serveur de musique local en Rust, interface web/PWA, applications bureau
  et mobile avec lecture en arrière-plan, favoris, playlists et statistiques synchronisés. »
- **Topics** : `music`, `rust`, `axum`, `self-hosted`, `pwa`, `electron`, `capacitor`, `linux`.
- Pour rester discret, tu peux aussi créer le dépôt en **privé** (`gh repo create sonora --private`)
  puis le passer en public quand tout te convient.

---

## 5. Juste après la publication

- [ ] Ouvre le dépôt dans une fenêtre de navigation privée et fais une recherche GitHub sur
      ton nom de tailnet (la partie avant `.ts.net`) : le résultat doit être vide.
- [ ] Vérifie les **Releases** : ne joins **jamais** un APK compilé avec ton adresse. Si tu veux
      distribuer un APK, compile-le avec une adresse neutre :
      `./build-android.sh http://127.0.0.1:8080/` (ou ne publie que les sources).
- [ ] Si une adresse fixe a déjà été poussée par erreur :
  1. supprime-la du dépôt et réécris l'historique (`git filter-repo --replace-text`, ou repartir
     d'un dépôt neuf) ;
  2. change l'adresse : dans la console Tailscale, désactive Funnel pour ce nœud puis renomme la
     machine (nouveau nom = nouvelle URL `<nom>.<ton-tailnet>.ts.net`), ou change de méthode de
     tunnel ;
  3. change les mots de passe (`~/.config/sonora/password` et `admin-password`, puis redémarre le
     serveur) et les sessions des appareils si nécessaire.

---

## 6. Tutoriel d'installation pour les visiteurs du dépôt

Une fois le dépôt publié, le README sert de tutoriel. Voici le parcours complet pour quelqu'un
qui clone le projet.

### Prérequis

- **Rust** stable (pour le serveur) : <https://rustup.rs>
- **Node.js 20+** uniquement pour l'application de bureau ou mobile (optionnel)
- **JDK 21 + Android SDK 36** pour compiler un APK Android (optionnel)
- **macOS + Xcode** pour compiler l'application iOS (optionnel)
- `ffmpeg` (optionnel) pour convertir les imports en MP3

### 1. Lancer le serveur

```bash
git clone https://github.com/<auteur>/sonora.git
cd sonora
cargo build --release
./target/release/sonora --music ~/Musique --port 8080
```

Le terminal affiche l'adresse locale (`http://127.0.0.1:8080`), le mot de passe d'écoute et le
mot de passe d'administration (générés dans `~/.config/sonora/`). Ouvre l'adresse dans le
navigateur et entre le mot de passe. Pour tester sans musique :
`./run.sh --demo`.

Accès depuis un téléphone sur le même Wi-Fi : `http://<IP-du-PC>:8080`. Hors du réseau :
`./run.sh --tunnel` (Cloudflare, URL HTTPS temporaire) ou `./funnel.sh` (Tailscale Funnel,
adresse HTTPS fixe). N'active jamais `--no-auth` avec un tunnel.

### 2. Installer la PWA (iPhone, Android, ordinateur)

Depuis le navigateur, une fois l'adresse Sonora ouverte :

- **iPhone (Safari)** : Partager → **Sur l'écran d'accueil** ;
- **Android (Chrome)** : menu → **Installer l'application** ;
- **Ordinateur (Chrome/Edge)** : icône d'installation dans la barre d'adresse ;
- ou dans Sonora : **Paramètres → Application → Installer Sonora**.

### 3. Application de bureau Linux

```bash
cd apps/desktop
npm install
npm run dist
SONORA_URL=https://ton-adresse./dist/Sonora-1.0.0.AppImage
```

Sans `SONORA_URL`, l'application ouvre `http://127.0.0.1:8080/` ; l'adresse peut aussi être
enregistrée dans `~/.config/sonora-desktop/config.json`.

### 4. Application Android

```bash
cd apps/mobile
cp .env.example .env.local       # renseigne SONORA_URL avec TON adresse
npm install
./build-android.sh               # ou : ./build-android.sh https://ton-adresse/
adb install dist/Sonora-1.0.0-android-debug.apk
```

L'APK pointe vers l'adresse fournie au moment du build. Sur un émulateur Android, utilise
`http://10.0.2.2:8080/`.

### 5. Application iOS

```bash
cd apps/mobile
cp .env.example .env.local       # renseigne SONORA_URL
npm install
npm run ios                      # sur macOS : sync + ouvre Xcode
```

Dans Xcode : Signing & Capabilities, choisis ton équipe de développement, puis lance sur
l'iPhone. Sans Mac, la PWA donne le même résultat.

---

## 7. Bonnes pratiques de sécurité pour ton serveur

- Mot de passe d'écoute long et unique, mot de passe d'administration différent.
- Ne communique ton adresse qu'aux personnes de confiance ; ne la mets pas dans une bio, une
  capture d'écran ou un message public.
- Désactive le tunnel quand tu ne l'utilises pas (`tailscale funnel --bg=false 8080` ou arrêt de
  `run.sh --tunnel`).
- Garde `~/.config/sonora/` hors de tout dépôt et de toute sauvegarde partagée.
- Le serveur n'est pas prévu pour être exposé sans mot de passe : `--no-auth` est réservé à un
  réseau local de confiance.
