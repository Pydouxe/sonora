# Bouton « Compléter les nouveaux titres » — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ajouter dans l'application normale un bouton qui recherche et écrit automatiquement les tags, pochettes et photos d'artiste des morceaux incomplets.

**Architecture:** Un module Rust `src/autotag.rs` isole l'analyse des noms de fichiers, la recherche YouTube oEmbed + Deezer et l'écriture atomique des tags avec `lofty`. Une route `POST /api/autotag` (session d'écoute normale) exécute le travail dans `spawn_blocking`, puis rescanne. Le front ajoute le bouton dans la barre latérale et dans Paramètres > Bibliothèque.

**Tech Stack:** Rust (axum, tokio, lofty, reqwest blocking rustls), JavaScript vanilla.

**Spec:** `docs/superpowers/specs/2026-12-24-autotag-button-design.md`

## Global Constraints

- Route protégée par `Authed` (session normale), jamais par `AdminAuthed`.
- Ne jamais modifier un morceau déjà complet (artiste, album et pochette présents, titre sans ID YouTube).
- Sauvegarder l'original dans `~/.local/share/sonora/backups/auto-tags-<epoch>/` avant toute écriture.
- Écriture via fichier temporaire dans le même dossier puis `fs::rename`.
- Aucune correspondance sous le seuil de confiance ne modifie le fichier.
- Aucun renommage de fichier.
- Ne pas exposer de secret ni d'adresse personnelle dans le dépôt.

## Review Focus

- Nom de fichier sans artiste (`CRITICAL [id].mp3`) : l'artiste doit venir de YouTube/Deezer sans faire échouer le match.
- Collaborations (`HLD & 1PLIKÉ140`) : un résultat Deezer sur un seul des artistes doit rester acceptable.
- Fichier sans identifiant YouTube ou réseau indisponible : ignoré proprement, fichier intact, bilan affiché.
- Deux clics rapides : une seule tâche, le second appel répond 409 sans corrompre les fichiers.
- Caractères spéciaux (`’`, `É`, `?`, `&`) : requête HTTP encodée et tags écrits sans mojibake.

---

### Task 1: Logique pure d'analyse et de correspondance

**Files:**
- Create: `src/autotag.rs`
- Modify: `src/main.rs` (`mod autotag;`)

**Interfaces:**
- Produces:
  - `pub struct Candidate { pub artists: Vec<String>, pub title: String, pub youtube_id: Option<String> }`
  - `pub fn extract_youtube_id(text: &str) -> Option<String>`
  - `pub fn candidate_from_names(file_stem: &str, tagged_artist: Option<&str>, tagged_title: Option<&str>) -> Candidate`
  - `pub fn enrich_candidate(candidate: Candidate, yt_title: Option<&str>, yt_author: Option<&str>) -> Candidate`
  - `pub fn normalize(text: &str) -> String`
  - `pub fn similarity(a: &str, b: &str) -> f64`
  - `pub fn artist_similarity(expected: &[String], found: &str) -> f64`
  - `pub fn needs_metadata(track: &Track) -> bool`

- [ ] **Step 1: Écrire les tests unitaires** dans `src/autotag.rs` (`#[cfg(test)]`) : extraction d'ID dans `[ROm4LlNkOw8]`, `(3hCJNDMFMQM)`, absence d'ID ; `candidate_from_names("01 - INTRO [PkI1Lfl7Axw].mp3", ...)` ; `"1PLIKÉ140 - FREESTYLE 1PLIKTOI BIEN [fUPXPJ4jC8g]"` ; `"PTSD [aBbH-nSCUMo]"` ; enrichissement avec `"HLD - WARZONE"`/`"HLD"` et `"PTSD"`/`"Dvgz - Topic"` ; similarité accents/apostrophes ; `needs_metadata` vrai sans pochette/artiste/album ou titre avec ID, faux pour un titre complet.
- [ ] **Step 2: Lancer `cargo test autotag` et vérifier l'échec de compilation** (fonctions absentes).
- [ ] **Step 3: Implémenter les fonctions** : suppression des segments `[...]`/`(...)` vides ou bruités (officiel, clip, audio, lyrics, visualizer, prod), retrait du préfixe numérique, séparation « Artiste - Titre », nettoyage ` - Topic`, repli sur l'artiste du tag ou de YouTube, normalisation ASCII minuscule, distance de Levenshtein pour `similarity`, découpage des collaborations (`&`, `,`, `feat.`, `feat`, `with`, `/`).
- [ ] **Step 4: Lancer `cargo test autotag`** → tous les tests passent.
- [ ] **Step 5: Commit** `git add src/autotag.rs src/main.rs && git commit -m "autotag : analyse des noms et correspondance"`.

### Task 2: Recherche en ligne, sauvegarde et écriture des tags

**Files:**
- Modify: `Cargo.toml` (ajouter `reqwest = { version = "0.12", default-features = false, features = ["blocking", "json", "rustls-tls"] }`)
- Modify: `src/autotag.rs`

**Interfaces:**
- Produces:
  - `#[derive(Serialize)] pub struct AutotagSummary { pub candidates: usize, pub updated: usize, pub skipped: usize, pub failed: usize, pub updated_tracks: Vec<String>, pub skipped_tracks: Vec<String>, pub errors: Vec<String> }`
  - `pub fn run(music_dir: &Path, artist_images_dir: &Path, backup_root: &Path, tracks: &[Track]) -> AutotagSummary`
- Consomme les fonctions de Task 1 et `Track` de `library.rs`.

- [ ] **Step 1: Écrire les tests unitaires** de `score_result` (bon match > seuil, mauvais artiste rejeté, durée trop différente pénalisée) avec une structure `DeezerTrack` factice.
- [ ] **Step 2: Lancer `cargo test autotag`** → échec attendu.
- [ ] **Step 3: Implémenter** `DeezerTrack`/`DeezerAlbumDetail`, `search_deezer(&Client, &Candidate)`, `fetch_album`, `fetch_cover` (URL `1000x1000` → `1400x1400`, repli URL d'origine, vérification en-tête JPEG/PNG), `write_metadata` (copie temporaire, `lofty::read_from_path`, `Tag::new` si absent, `set_title/set_artist/set_album/set_genre/set_track/set_track_total`, `ItemKey::AlbumArtist`, `ItemKey::RecordingDate` avec `release_date`, `ItemKey::DiscNumber`, `Picture::unchecked(...).pic_type(CoverFront).mime_type(...)`, `save_to_path`, relecture de contrôle, `fs::rename`), `save_artist_image` (slug identique à `main.rs` si photo absente), `backup_original`, `run`.
- [ ] **Step 4: Lancer `cargo test autotag` et `cargo build --release`** → OK.
- [ ] **Step 5: Commit** `git add Cargo.toml Cargo.lock src/autotag.rs && git commit -m "autotag : recherche Deezer et écriture des métadonnées"`.

### Task 3: Route API dans le serveur

**Files:**
- Modify: `src/main.rs` (`AppState.autotag_lock`, `api_autotag`, route `/api/autotag`, `artist_slug` en `pub(crate)`).

**Interfaces:**
- `POST /api/autotag` avec `Authed` → 200 JSON `{ candidates, updated, skipped, failed, updatedTracks, skippedTracks, errors, scan, scanError }` ; 409 `{ "error": "Recherche déjà en cours." }` si une tâche tourne.

- [ ] **Step 1: Ajouter `autotag_lock: Mutex<()>`** dans `AppState` et son initialisation.
- [ ] **Step 2: Implémenter `api_autotag`** : `try_lock`, cliché des `Track`, `spawn_blocking` vers `autotag::run` avec backup `~/.local/share/sonora/backups/auto-tags-<epoch>`, puis `rescan(&state).await` si `updated > 0`.
- [ ] **Step 3: Enregistrer `.route("/api/autotag", post(api_autotag))`**.
- [ ] **Step 4: `cargo build --release` et `cargo test`** → OK.
- [ ] **Step 5: Commit** `git add src/main.rs && git commit -m "api : route de complétion automatique des titres"`.

### Task 4: Bouton et bilan dans l'interface normale

**Files:**
- Modify: `web/index.html` (icône `icon-sparkle`, bouton `#sidebarAutotag` sous `#sidebarRescan`).
- Modify: `web/app.js` (`state.autotagging`, `state.autotagMessage`, `autotagLibrary()`, action `autotag`, listener `#sidebarAutotag`, carte Paramètres > Bibliothèque).
- Modify: `web/styles.css` (état désactivé/chargement si besoin).
- Modify: `web/sw.js` et `web/index.html` (version cache/asset).

**Interfaces:**
- `autotagLibrary(): Promise<void>` appelle `POST /api/autotag`, recharge la bibliothèque si `updated > 0`, met à jour toast + `state.autotagMessage`.

- [ ] **Step 1: Ajouter l'icône et le bouton latéral** avec libellé « Compléter les nouveaux titres ».
- [ ] **Step 2: Ajouter la carte Paramètres** avec description, bouton `data-settings-action="autotag"` et zone de bilan `aria-live="polite"`.
- [ ] **Step 3: Implémenter `autotagLibrary()`** : désactive les boutons, libellé « Recherche en cours… », gère 401 (`showAuthGate`), 409 et erreurs, formate le bilan `X complété(s) · Y à vérifier`, affiche ignorés/erreurs, puis restaure l'état.
- [ ] **Step 4: Brancher l'action et le listener**, incrémenter les versions de cache.
- [ ] **Step 5: `node --check web/app.js`, `cargo build --release`, tests** → OK.
- [ ] **Step 6: Commit** `git add web/ && git commit -m "interface : bouton de complétion des nouveaux titres"`.

### Task 5: Vérification de bout en bout et documentation

**Files:**
- Modify: `README.md` (mention du bouton et du dossier de sauvegarde).
- Test manuel isolé dans `/tmp/opencode/autotag-test` avec serveur temporaire sur port 8090.

- [ ] **Step 1: Créer des copies non taguées** de MP3 existants dans `/tmp/opencode/autotag-test` avec des noms du type `CRITICAL [pkDWaiJh6fQ].mp3`, `1PLIKÉ140 - DOLCE VITA [JOdl3ij9ZJU].mp3`, `PTSD [aBbH-nSCUMo].mp3`.
- [ ] **Step 2: Lancer un serveur temporaire** `./target/release/sonora --port 8090 --music /tmp/opencode/autotag-test` et appeler `POST /api/autotag` avec la session ; vérifier `updated = 3`, les tags et pochettes via `ffprobe`, et l'absence de doublons dans la réponse.
- [ ] **Step 3: Vérifier qu'un second appel ne retraite rien** (`candidates = 0`).
- [ ] **Step 4: Mettre à jour la documentation**, lancer `./scripts/check-no-secrets.sh`, redémarrer le service `sonora` réel, vérifier la bibliothèque réelle intacte.
- [ ] **Step 5: Commit et push** sur `origin main`.
