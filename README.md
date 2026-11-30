# Kitab — liseuse d'ebooks gratuits pour iPad

Application web installable (PWA) au style liseuse : bibliothèque en couvertures, lecture paginée, thèmes blanc/sépia/vert/nuit/noir, polices, marges, colonnes, sommaire, marque-pages, dictionnaire et traduction par appui long sur un mot.
Catalogues : Project Gutenberg (via Gutendex) et Wikisource (FR/EN). Import de tes propres fichiers EPUB et PDF : les PDF sont convertis sur l'iPad en EPUB (texte remis en paragraphes, chapitres détectés, en-têtes et numéros de page retirés ; les PDF scannés gardent leurs pages en images).
Les livres téléchargés sont stockés sur l'iPad et se lisent hors ligne.

## 1. Mettre l'app en ligne avec GitHub Pages (≈ 5 min, à faire depuis un PC)

1. Va sur https://github.com et connecte-toi (crée un compte gratuit si besoin).
2. En haut à droite : **+ › New repository**. Nom : `kitab`. Coche **Public**. Clique **Create repository**.
3. Sur la page du dépôt vide, clique **uploading an existing file**.
4. Dézippe `kitab.zip` sur ton PC, puis glisse **tous les fichiers** (pas le dossier) dans la zone. Clique **Commit changes**.
5. Onglet **Settings › Pages**. Dans *Branch*, choisis `main` et `/ (root)`, puis **Save**.
6. Attends 1 à 2 minutes. L'adresse s'affiche en haut de cette page : `https://TON-PSEUDO.github.io/kitab/`.

## 2. Installer sur l'iPad

1. Ouvre l'adresse dans **Safari** (pas Chrome).
2. Bouton **Partager** › **Sur l'écran d'accueil** › **Ajouter**.
3. Lance Kitab depuis son icône. Ouvre-la une fois avec internet pour qu'elle se mette en cache. Ensuite elle fonctionne hors ligne.
4. Dans **Settings**, touche **Keep books safe on this iPad** pour éviter que iPadOS efface les livres.

## 3. Si les téléchargements échouent : le relais (proxy) gratuit

Certains sites refusent les téléchargements faits depuis une app web. Dans ce cas, Kitab propose d'ouvrir l'EPUB dans Safari et de l'importer (Library › Import). Pour que les téléchargements marchent directement dans l'app :

1. Crée un compte gratuit sur https://dash.cloudflare.com.
2. **Workers & Pages › Create › Create Worker**. Nomme-le `kitab-proxy`, puis **Deploy**.
3. **Edit code** : remplace tout par le contenu de `worker.js`, puis **Deploy**.
4. Copie l'adresse du Worker (`https://kitab-proxy.TON-PSEUDO.workers.dev`).
5. Dans Kitab : **Settings › Download proxy**, colle l'adresse, puis **Test**.

Le relais n'accepte que les sites listés dans `worker.js` (Gutenberg, Wikisource, Wiktionary, dictionnaires). Pour plus de sécurité, remplace `'*'` dans `ALLOWED_ORIGIN` par `https://TON-PSEUDO.github.io`.

## Mettre à jour l'app

Remplace les fichiers modifiés dans le dépôt GitHub, et change `VERSION` dans `sw.js` (ex. `kitab-v1.0.1`). L'iPad prend la nouvelle version au deuxième lancement.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html`, `style.css`, `app.js` | L'application |
| `epub.min.js`, `jszip.min.js` | Moteur de lecture EPUB (epub.js 0.3.93, JSZip 3.10.1), embarqués pour le hors-ligne |
| `pdf2epub.js`, `vendor/pdf*.js` | Conversion PDF → EPUB (pdf.js 3.11), embarquée pour le hors-ligne |
| `fonts/` | Police Literata (titres et lecture), embarquée pour le hors-ligne |
| `sw.js` | Service worker (fonctionnement hors ligne) |
| `manifest.webmanifest`, `icon-*.png` | Icône et installation sur l'écran d'accueil |
| `worker.js` | Relais optionnel pour Cloudflare (n'est pas utilisé par GitHub Pages) |

Gestes de lecture : toucher à droite = page suivante, à gauche = page précédente, au centre = menus. Glisser fonctionne aussi. Appui long sur un mot = définition + traduction (connexion nécessaire).

## Rayon « Claude's picks »

Les livres du dossier `books/` (éditions Standard Ebooks, domaine public, licence CC0) sont listés dans `shelf.json` et apparaissent dans **Store › Claude's picks**, avec un bouton **Download all**. Comme ils sont hébergés sur le même site que l'app, leur téléchargement fonctionne toujours, sans relais.

Pour ajouter un livre : dépose l'EPUB dans `books/`, sa couverture (jpg) dans `books/covers/`, et ajoute une entrée dans `shelf.json`.
