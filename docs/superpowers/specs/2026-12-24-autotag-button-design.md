# Bouton « Compléter les nouveaux titres » — conception

## Intention

Quand de nouveaux morceaux arrivent dans `~/Musique` sans tags ni pochette, l'utilisateur veut
un bouton dans l'application normale de Sonora qui cherche en ligne les informations
(artiste/rappeur, titre, album, année, genre, numéro de piste, pochette, photo d'artiste) et
les enregistre directement dans les fichiers, puis rafraîchit la bibliothèque.

## Objectifs

- Bouton accessible dans l'application normale (barre latérale et Paramètres > Bibliothèque),
  sans passer par `/admin` ni par le mot de passe d'administration.
- Ne traiter que les morceaux incomplets : sans pochette, sans artiste, sans album, ou dont le
  titre contient encore un identifiant YouTube `[xxxxxxxxxxx]`.
- Rechercher via YouTube oEmbed (si identifiant présent) puis l'API publique Deezer.
- N'accepter qu'une correspondance fiable ; sinon ne pas modifier le fichier et le signaler.
- Sauvegarder chaque original avant modification ; écriture atomique via fichier temporaire.
- Mettre à jour les tags intégrés (titre, artiste, album, artiste de l'album, date, genre,
  numéro de piste/total, disque) et la pochette JPEG/PNG.
- Récupérer aussi la photo de profil Deezer de l'artiste si elle manque localement.
- Rescanner la bibliothèque après modification et afficher un bilan clair.
- Ne pas renommer les fichiers (les identifiants de pistes, favoris et playlists restent valides).

## Non-objectifs

- Pas de traitement des morceaux déjà complets.
- Pas de toucher au panneau d'administration existant.
- Pas de reconnaissance audio par empreinte ; la recherche part du nom de fichier, des tags
  existants et de l'identifiant YouTube présent dans le nom.

## Approches considérées

1. **Tout dans Sonora en Rust (retenu)** : nouveau module `src/autotag.rs`, client HTTP
   `reqwest` (rustls), écriture des tags avec `lofty` déjà présent, route `POST /api/autotag`
   protégée par la session d'écoute normale. Fonctionne depuis le téléphone comme depuis
   l'application de bureau, sans Python.
2. **Appeler les scripts Python existants depuis le bouton** : plus rapide au départ, mais
   dépend de Python, de chemins locaux et de scripts non prévus pour une exécution concurrente ;
   rejetée.
3. **Stockage des métadonnées uniquement dans Sonora sans modifier les fichiers** : laisse les
   MP3 non tagués pour les autres lecteurs ; rejetée.

## Déroulement

1. L'utilisateur clique sur « Compléter les nouveaux titres ».
2. Le serveur liste les morceaux incomplets et verrouille la tâche (une seule à la fois).
3. Pour chacun : analyse du nom de fichier, appel YouTube oEmbed si un ID est trouvé, recherche
   Deezer, score de similarité (titre, artiste, durée). Sous le seuil de confiance : ignoré.
4. Pour un match retenu : détail de l'album Deezer (date, genre, position), téléchargement de la
   pochette en 1400×1400, sauvegarde de l'original, écriture atomique des tags, photo d'artiste
   si absente.
5. Rescan et réponse JSON avec compteurs et listes (mis à jour, ignorés, erreurs).

## Interface

- Barre latérale : bouton « Compléter les nouveaux titres » sous « Actualiser ».
- Paramètres > Bibliothèque : même action avec description et bilan textuel accessible.
- Pendant l'exécution : bouton désactivé, libellé « Recherche en cours… », toast de fin.
- Bilan : « X titre(s) complété(s) · Y à vérifier » et détail des ignorés/erreurs.

## Vérification

- Tests unitaires Rust sur l'extraction d'ID YouTube, l'analyse de nom de fichier, la similarité
  et la détection des morceaux incomplets.
- Test d'intégration manuel sur une copie isolée de MP3 non tagués avec un serveur temporaire,
  puis contrôle des tags/pochettes avec `ffprobe` et de la réponse API.
- `cargo build --release`, `node --check web/app.js`, contrôle anti-fuite du dépôt.
