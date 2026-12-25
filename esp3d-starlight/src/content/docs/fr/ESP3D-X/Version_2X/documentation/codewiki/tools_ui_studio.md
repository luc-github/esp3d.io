---
title: "UI Studio — Outil de personnalisation pour les développeurs"
---

# UI Studio — Outil de personnalisation pour les développeurs

`tools/ui_studio/` est une **application web Flask locale** qui offre aux développeurs et aux
utilisateurs finaux une interface graphique accessible depuis un navigateur afin de personnaliser
les trois types de ressources d'UI intégrées à la partition flash `ui_resources` du boîtier de
commande : **couleurs de thème**, **images** et **polices**.

Elle fonctionne entièrement sur la machine du développeur — aucun cloud, aucune connexion à un
appareil n'est nécessaire. Après l'édition, elle produit les artefacts consommés par le
[pipeline des ressources d'UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) :

| Artefact de sortie | Destination |
|---|---|
| `esp3dtheme.ini` | Racine de la carte SD → appliqué au démarrage ; ou enregistré dans le kit pour une reconstruction complète |
| `<name>.bin` | Carte SD pour un patch d'image individuel |
| `<name>.fnt` | Carte SD pour un patch de police individuel |
| `ui_resources.bin` | Flash via USB (reconstruction complète incluant toutes les personnalisations) |

> **Documentation associée**
> - [Référence de développement des ressources d'UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — format binaire, disposition des partitions, mécanismes de mise à jour
> - [Référence de la palette de thème](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — les 26 jetons sémantiques, valeurs par thème, format RGBA
> - [Guide de style de l'UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles` LVGL, fonctions `apply*`, inventaire par écran
> - [Personnalisation des ressources d'UI (doc utilisateur)](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md) — guide de l'utilisateur final pour le kit SD

---

## Aperçu de l'architecture

```mermaid
graph TB
    subgraph Browser["Navigateur (localhost:5000)"]
        direction TB
        TabColors["Onglet Couleurs<br/>(main.js)"]
        TabImages["Onglet Images<br/>(images.js)"]
        TabFonts["Onglet Polices<br/>(fonts.js)"]
        KitBar["Barre du kit<br/>(kit.js - partagé)"]
    end

    subgraph Server["Serveur Flask (app.py + kit_api.py)"]
        direction TB
        AppPy["app.py<br/>API Couleurs + rendu de la page"]
        KitApi["kit_api.py Blueprint<br/>/api/kit/*"]
    end

    subgraph Filesystem["Machine du développeur"]
        RepoResources["repo/resources/<br/>(polices TTF pour l'aperçu)"]
        ThemeIniFiles["docs/ui_resources/theme-*.ini<br/>(palettes par défaut)"]
        StandaloneDir["tools/ui_studio/standalone/<br/>(esp3d_ui_simulator.html)"]
        KitDir["ui_resources_kit/<br/>(fourni par l'utilisateur)"]
        CustomDir["kit/custom/<br/>(remplacements mis en attente)"]
        DefaultsDir["kit/defaults/<br/>(ressources d'origine)"]
        ManifestJSON["kit/ui_resources_manifest_*.json"]
        KitScripts["kit/*.py<br/>(scripts inclus)"]
    end

    subgraph Outputs["Artefacts générés"]
        ThemeIni["esp3dtheme.ini"]
        PatchBin["name.bin (patch d'image)"]
        PatchFnt["name.fnt (patch de police)"]
        FullBin["ui_resources.bin (reconstruction complète)"]
    end

    TabColors -- "POST /api/colors/import<br/>POST /api/export" --> AppPy
    TabImages -- "GET|POST|DELETE /api/kit/override<br/>POST /api/kit/generate_one" --> KitApi
    TabFonts -- "POST /api/kit/convert_font<br/>POST /api/kit/generate_one" --> KitApi
    KitBar -- "GET /api/kit/resources<br/>POST /api/kit/generate_all" --> KitApi

    AppPy --> ThemeIniFiles
    AppPy --> StandaloneDir
    AppPy --> RepoResources

    KitApi --> KitDir
    KitDir --> ManifestJSON
    KitDir --> DefaultsDir
    KitDir --> KitScripts
    KitDir --> CustomDir

    AppPy -- "export" --> ThemeIni
    KitApi -- "generate_one" --> PatchBin
    KitApi -- "generate_one" --> PatchFnt
    KitApi -- "generate_all<br/>(subprocess)" --> FullBin
    KitApi -- "convert_font<br/>(subprocess)" --> PatchFnt
```

---

## Structure du module

```
tools/ui_studio/
├── app.py                    ← Flask entry point + Colors tab backend
├── kit_api.py                ← Blueprint: Images & Fonts tab backend (/api/kit/*)
├── templates/
│   └── index.html            ← Jinja2 template: three-tab layout
├── static/
│   └── js/
│       ├── main.js           ← Colors tab: token editing, import/export, live preview
│       ├── kit.js            ← Shared: kit path selection, "Generate all" button
│       ├── images.js         ← Images tab: grid rendering, override upload, patch gen
│       └── fonts.js          ← Fonts tab: grid rendering, TTF conversion, patch gen
└── standalone/
    └── esp3d_ui_simulator.html ← Embedded live preview iframe (Colors tab)
```

---

## Détails des composants

### `app.py` — Application principale + backend des couleurs

La racine de l'application Flask. Elle gère :

1. **Rendu des pages** (`GET /`) — Lit `docs/ui_resources/theme-1.ini` comme palette par défaut, transmet les 26 définitions de jetons et leurs valeurs par défaut au modèle Jinja2.

2. **Service des ressources statiques** pour l'aperçu en direct :
   - `GET /preview/<filename>` → `tools/ui_studio/standalone/` (hosts `esp3d_ui_simulator.html`)
   - `GET /resources/<filename>` → `repo/resources/` (les ressources TTF du dépôt utilisées par le simulateur)

3. **Colors API**:
   - `POST /api/colors/import` — Accepte un fichier `esp3dtheme.ini` téléversé, l'analyse avec `configparser`, renvoie le dictionnaire de jetons et le numéro de thème détecté au format JSON.
   - `POST /api/export` — Accepte un corps JSON `{ tokens: {...}, theme: 1..4 }`, valide les 26 jetons, normalise chacun au format `0xRRGGBBAA` et renvoie en flux un fichier joint `esp3dtheme.ini`.

4. **Filtres Jinja2** : `csshex` (→ `#rrggbb`) et `alphapct` (→ `0-100`) pour l'usage dans les modèles.

#### Groupes de jetons

Les 26 jetons sémantiques sont organisés en 8 groupes nommés correspondant à `esp3dtheme.ini.example` :

```mermaid
graph LR
    subgraph Tokens["26 Semantic Color Tokens"]
        G1["Backgrounds (4)<br/>bg_main · bg_panel · bg_overlay · bg_disabled"]
        G2["Text (3)<br/>text_primary · text_secondary · text_disabled"]
        G3["Icons (1)<br/>icon_idle"]
        G4["Borders (2)<br/>border_idle · border_focus"]
        G5["Accent BG (4)<br/>accent_select · accent_active · accent_alert · accent_action"]
        G6["Text-on-accent (4)<br/>text_on_select · text_on_active · text_on_alert · text_on_action"]
        G7["Glows (4)<br/>glow_select · glow_active · glow_alert · glow_action"]
        G8["State indicators (4)<br/>indicator_success · indicator_info · indicator_error · indicator_warning"]
    end
```

Consultez [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) pour la référence complète des jetons, avec les valeurs par thème et les conventions de conception.

---

### `kit_api.py` — Blueprint du kit Images & Polices

Enregistré sur `/api/kit`. Il travaille sur un **dossier `ui_resources_kit/` fourni par
l'utilisateur** (le kit autonome distribué avec chaque version du firmware — voir
[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
pour le processus de préparation du kit).

Le contrat du dossier du kit :

| Chemin | Rôle |
|---|---|
| `ui_resources_manifest_*.json` | Exactement un manifeste (liste des images + polices, dimensions, tailles des emplacements) |
| `defaults/` | Répertoire plat contenant les images PNG par défaut et les fichiers `.c` de lv_font_conv |
| `custom/` | Créé par l'outil ; remplacements mis en attente (PNG, `.c`, `.fnt`, `esp3dtheme.ini`) |
| `generate_single_resource.py` | Script du kit inclus : ressource unique → bloc binaire de patch |
| `build_ui_resources_from_manifest.py` | Script du kit inclus : reconstruction complète de `ui_resources.bin` |
| `ttf_to_fnt.py` | Script du kit inclus : TTF/OTF/WOFF → bloc binaire `.fnt` |

> **Principe de conception** : `kit_api.py` est un simple wrapper d'orchestration. Il met les
> fichiers en attente et délègue l'exécution aux scripts inclus dans le kit pour toute la logique
> de conversion et de validation. Il ne duplique jamais la logique de format binaire ou de rendu
> de polices — les scripts du kit échouent bruyamment en cas de divergence, et le message est
> transmis tel quel à l'utilisateur.

#### Fonctions utilitaires internes

| Utilitaire | Objectif |
|---|---|
| `_resolve_kit(path_str)` | Valide le dossier du kit, localise le manifeste unique, renvoie `(kit_dir, manifest, manifest_path)` |
| `_entries(manifest, kind)` | Renvoie `manifest["images"]` ou `manifest["fonts"]` |
| `_font_fit(entry, blob_size)` | Calcule le retour sur la taille du patch par rapport à l'emplacement : booléen `patchable` + tailles en octets |
| `_parse_font_opts(kit_dir, source_file)` | Analyse le commentaire `Opts:` d'un fichier `.c` par défaut pour retrouver les `size`/`bpp`/sources d'origine |
| `_extra_bundled_fonts(defaults_dir, used)` | Détecte les fichiers de polices supplémentaires dans `defaults/` non encore utilisés par une entrée de police (ex. polices d'icônes) |
| `_font_override_paths(custom_dir, source_file)` | Renvoie `[stem.fnt, source_file]` — le `.fnt` l'emporte lorsque les deux existent |
| `_remember_kit_path(kit_dir)` | Persiste le dernier chemin du kit dans `.work/last_kit_path.txt` |
| `_script_error(result)` | Extrait les lignes `ERROR` de la sortie du sous-processus pour obtenir des messages d'erreur lisibles |

---

### `static/js/kit.js` — État partagé du kit

Définit le singleton partagé `kitState = { path, manifest }` et la liste d'abonnés
`kitListeners` utilisée à la fois par `images.js` et `fonts.js`.

```mermaid
sequenceDiagram
    participant User
    participant KitBar as kit.js (initKitBar)
    participant Server as /api/kit/*
    participant ImgTab as images.js
    participant FntTab as fonts.js

    User->>KitBar: Saisir/parcourir le chemin du kit → "Charger"
    KitBar->>Server: GET /api/kit/resources?path=…
    Server-->>KitBar: { variant, fw, transport, resolution, images[], fonts[] }
    KitBar->>KitBar: Mettre à jour kitState.manifest
    KitBar->>ImgTab: notifyKitChange() → renderImageGrid()
    KitBar->>FntTab: notifyKitChange() → renderFontGrid()

    User->>KitBar: "Tout générer"
    KitBar->>Server: POST /api/kit/generate_all { path }
    Server->>Server: subprocess: build_ui_resources_from_manifest.py
    Server-->>KitBar: ui_resources.bin (octet-stream)
    KitBar->>User: Téléchargement dans le navigateur
```

**Comportement au démarrage** : Au chargement de la page, `initKitBar()` appelle `GET /api/kit/last`. Si un chemin mémorisé existe, il est chargé automatiquement et silencieusement (les erreurs sont journalisées et non signalées — le chemin mémorisé a peut-être été supprimé ou déplacé depuis la dernière session).

---

### `static/js/main.js` — Onglet Couleurs

Gère l'éditeur de couleurs à 26 jetons. Trois contrôles synchronisés par jeton :

```
[color picker]  ↔  [alpha % input]  ↔  [hex input (0xRRGGBBAA)]
                                              ↑ source of truth on export
```

#### Fonctions de conversion de format de couleur

| Fonction | Objectif |
|---|---|
| `iniHexToCssHex(iniHex)` | `0xRRGGBB[AA]` → `#rrggbb` for `<input type=color>` |
| `cssHexToIniHex(cssHex)` | `#rrggbb` → `0xRRGGBB` (partie RGB uniquement) |
| `alphaPercentFromIniHex(iniHex)` | Extrait l'octet alpha en 0–100 % |
| `setHexAlphaPercent(hexInput, percent)` | Remplace l'octet alpha dans une saisie hexadécimale |
| `buildIniHex(rgb6, alpha)` | Combine RGB + octet alpha → `0xRRGGBBAA` |
| `parseIniHex(iniHex)` | Analyse en `{ rgb, alpha }` — tolère un alpha manquant (considéré comme FF) |

#### Aperçu en direct

Un `<iframe>` intègre `esp3d_ui_simulator.html` provenant de `tools/ui_studio/standalone/`. Les modifications de jetons sont transmises à l'iframe via `postMessage` :

```javascript
previewFrame.contentWindow.postMessage({ type: "esp3d-preview-update", tokens }, "*");
```

Le script de l'iframe écoute ce message et redessine l'UI du boîtier de commande simulée à l'aide
de la palette fournie — aucun rechargement de page n'est nécessaire.

#### Intégration au kit (Enregistrer dans le kit)

Le bouton "Enregistrer dans le kit" (`save-theme-kit-btn`) appelle `POST /api/kit/theme_ini` pour
mettre la palette actuelle en attente en tant que `custom/esp3dtheme.ini` dans le dossier du kit
chargé. Ce fichier est ensuite pris en compte automatiquement par "Tout générer" et intégré dans
`ui_resources.bin`.

Plusieurs thèmes peuvent être accumulés : chaque `POST` fusionne la nouvelle section `[themeN]`
dans le fichier existant, de sorte que les thèmes 1 à 4 puissent chacun être personnalisés dans des
sessions d'édition distinctes.

---

### `static/js/images.js` — Onglet Images

Affiche une grille de cartes, une carte par entrée d'image dans `kitState.manifest.images`.

Chaque carte affiche :
- Une vignette chargée depuis `GET /api/kit/default_file?kind=image&source_file=…`
- Le nom de l'image, ses dimensions et son format
- Un champ de téléversement de fichier (`.png` uniquement)
- L'état du remplacement (`Default` / `Custom`)
- **"Générer le patch (.bin)"** — appelle `POST /api/kit/generate_one` et déclenche le
  téléchargement dans le navigateur du fichier patch `.bin` obtenu

Au téléversement, la miniature d'aperçu est immédiatement remplacée à l'aide de `URL.createObjectURL()` afin que l'utilisateur voie le changement avant la génération du patch.

---

### `static/js/fonts.js` — onglet Fonts

Affiche une grille de cartes, une carte par entrée de police dans `kitState.manifest.fonts`. Plus
complexe que pour les images, car les polices peuvent être fournies sous trois formes :

1. **Remplacement `.c` de lv_font_conv** — téléversez le fichier C brut produit par `lv_font_conv`
2. **Blob `.fnt` pré-sérialisé** — téléversez un fichier `.fnt` provenant de `ttf_to_fnt.py` / `font_c_to_fnt.py`
3. **Conversion depuis TTF/WOFF/OTF dans le navigateur** — remplissez le panneau « Convert from TTF/WOFF… » et cliquez sur **Convert & stage**

#### Retour sur la taille du slot (`fontFitLabel`)

Pour un patch via SD, le blob `.fnt` généré doit tenir dans le slot réservé dans la partition
**déjà flashée**. S'il n'y tient pas, le patch ne peut pas être appliqué via la carte SD — seul un
rebuild complet de `ui_resources.bin` (via « Generate all ») fonctionnera, car il recalcule les
tailles des slots. La fonction `fontFitLabel()` rend cette distinction visible :

```
orbitron_14 — 18.3 KB / 24.0 KB slot (SD patch OK)
orbitron_14 — 26.1 KB exceeds the 24.0 KB slot: use Generate all (full rebuild)
```

#### Panneau de conversion TTF

Prérempli à partir des paramètres de génération d'origine (commentaire `Opts:` dans le `.c` par
défaut), le panneau expose :

- **Size (px)** — libre à ajuster ; l'outil indiquera la taille du blob par rapport au slot après la conversion
- **bpp** — 1 / 2 / 4 / 8
- Jusqu'à **2 lignes de source**, chacune avec :
  - Une case à cocher « Keep the bundled `<font>` » (pour les polices déjà incluses dans `defaults/`)
  - Un téléversement de fichier pour un TTF/OTF/WOFF de remplacement
  - Un champ de plages Unicode (p. ex. `32-126,176,192-253`)

Une seconde ligne facultative est proposée pour tout fichier de police supplémentaire détecté dans
`defaults/` (p. ex. une police d'icônes), ce qui permet aux utilisateurs de fusionner des glyphes de
symboles dans n'importe quelle police.

---

## Diagrammes de flux de données

### Onglet Colors : édition → export / application

```mermaid
flowchart TD
    A([Ouvrir UI Studio]) --> B[Charger les valeurs par défaut de theme-1.ini\ndepuis docs/ui_resources/]
    B --> C[Afficher 26 lignes de tokens\nsélecteur de couleur + alpha + hex]
    C --> D{Action utilisateur}

    D -- Importer .ini --> E[POST /api/colors/import\nanalyser configparser]
    E --> F[Remplir tous les champs de tokens]
    F --> C

    D -- Modifier le token --> G[Synchroniser le sélecteur de couleur + alpha % + hex\npostMessage vers l'iframe d'aperçu]
    G --> C

    D -- Exporter .ini --> H[POST /api/export\nnormaliser en 0xRRGGBBAA]
    H --> I([Télécharger esp3dtheme.ini])

    D -- Enregistrer dans le kit --> J[POST /api/kit/theme_ini\nfusionner dans custom/esp3dtheme.ini]
    J --> K([Palette mise en attente pour Generate all])
```

### Onglet Images : Override → Patch

```mermaid
flowchart TD
    A([Select kit folder]) --> B[GET /api/kit/resources\nparse manifest JSON]
    B --> C[Render image grid\nload default thumbnails]
    C --> D{User action}

    D -- Upload .png --> E[POST /api/kit/override\nsaved to kit/custom/source_file.png]
    E --> F[Update thumbnail preview\nstatus: Custom]

    D -- Generate patch --> G[POST /api/kit/generate_one\nsubprocess: generate_single_resource.py image]
    G --> H([Download name.bin])

    D -- Clear override --> I[DELETE /api/kit/override\ndelete kit/custom/source_file.png]
    I --> J[status: Default]
```

### Onglet Fonts : conversion → patch

```mermaid
flowchart TD
    A([Sélectionner le dossier du kit]) --> B[GET /api/kit/resources\nanalyser les commentaires Opts: des polices]
    B --> C[Afficher la grille de polices\npréremplir taille/bpp/plages]
    C --> D{Action utilisateur}

    D -- Téléverser .c ou .fnt --> E[POST /api/kit/override\nvérifier la compatibilité du slot si .fnt]
    E --> F[statut : Custom + libellé de compatibilité du slot]

    D -- Convertir depuis TTF --> G[POST /api/kit/convert_font\nsubprocess : ttf_to_fnt.py]
    G --> H[Enregistré comme custom/stem.fnt]
    H --> I[Renvoyer le retour sur la taille du slot + la fin du log]

    D -- Générer le patch --> J[POST /api/kit/generate_one\nsubprocess : generate_single_resource.py font]
    J --> K([Télécharger name.fnt])

    D -- Effacer l'override --> L[DELETE /api/kit/override\nsupprimer .fnt et/ou .c]
    L --> M[statut : Default]
```

### Flux de reconstruction complète

```mermaid
flowchart TD
    Start([All customizations staged in kit/custom/]) --> A

    A["POST /api/kit/generate_all"] --> B{custom/ dir\nnon-empty?}

    B -- Yes --> C["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/\n--overrides kit/custom/"]
    B -- No --> D["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/"]

    C --> E{Exit code 0\nand output exists?}
    D --> E

    E -- Yes --> F([Download ui_resources.bin])
    E -- No --> G([Return error: script stdout/stderr])
```

---

## Référence de l'API REST

### Points d'accès Colors (app.py)

| Méthode | Chemin | Requête | Réponse |
|---|---|---|---|
| `GET` | `/` | — | Page HTML (index.html avec les valeurs par défaut des tokens) |
| `GET` | `/preview/<filename>` | — | Fichier statique depuis `standalone/` |
| `GET` | `/resources/<filename>` | — | Fichier statique depuis `resources/` du dépôt |
| `POST` | `/api/colors/import` | multipart `file` (`.ini`) | `{ tokens: {…}, theme: 1..4 }` |
| `POST` | `/api/export` | `{ tokens: {…}, theme: 1..4 }` | `esp3dtheme.ini` en pièce jointe |

### Points d'accès du kit (kit_api.py — préfixe `/api/kit`)

| Méthode | Chemin | Requête | Réponse |
|---|---|---|---|
| `GET` | `/last` | — | `{ path: string\|null }` |
| `POST` | `/browse` | — | `{ path: string\|null }` (sélecteur de dossier natif du système) |
| `GET` | `/resources?path=…` | — | `{ variant, fw, transport, resolution, images[], fonts[] }` |
| `GET` | `/default_file?path=…&kind=…&source_file=…` | — | Fichier brut (PNG ou texte `.c`) |
| `POST` | `/override` | multipart `path`, `kind`, `source_file`, `file` | `{ ok, fit? }` |
| `DELETE` | `/override?path=…&source_file=…` | — | `{ ok }` |
| `POST` | `/generate_one` | `{ path, kind, name }` | `.bin` ou `.fnt` en pièce jointe |
| `POST` | `/convert_font` | multipart `path`, `source_file`, `size`, `bpp`, `file0/1`, `ranges0/1`, `default_font0/1` | `{ ok, stored_as, fit, log[] }` |
| `GET` | `/theme_ini?path=…` | — | `{ sections: ["themeN", …] }` |
| `POST` | `/theme_ini` | `{ path, theme: 1..4, tokens: {…} }` | `{ ok, sections }` |
| `DELETE` | `/theme_ini?path=…` | — | `{ ok }` |
| `POST` | `/generate_all` | `{ path }` | `ui_resources.bin` en pièce jointe |

---

## Format des valeurs de couleur

Toutes les valeurs de couleur utilisent le format `0xRRGGBBAA` défini dans
[theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) :

```
0xRRGGBBAA
  ^^^^^^^^
  ||||||||
  ||||++++── Alpha: last byte = LVGL opacity (0x00 = transparent, 0xFF = opaque)
  ++++────── RGB: standard 6-digit hex
```

Les champs de couleur de l'outil (`<input type=color>`) n'exposent que la partie RGB. Un curseur de
pourcentage d'alpha distinct contrôle l'octet `AA`. Le champ `hex` accepte la chaîne complète
`0xRRGGBBAA` et constitue la source de vérité unique utilisée à l'export.

**Chaîne de conversion** (bidirectionnelle) :

```
<input type=color>  "#3ca0ff"
       ↕  cssHexToIniHex / iniHexToCssHex
hex input           "0x3CA0FFCC"
       ↕  alphaPercentFromIniHex / setHexAlphaPercent
alpha input         "80"  (percent)
```

---

## Taille du slot de police et compatibilité des patches

Les patches SD individuels sont appliqués à un `ui_resources.bin` **déjà flashé** dont les tailles
de slots sont figées. Un blob `.fnt` de police qui dépasse le slot qui lui est réservé ne peut pas
être appliqué comme patch — mais il reste valide pour un rebuild complet (où les slots sont
recalculés à partir des tailles réelles).

```mermaid
graph LR
    A["Blob .fnt généré"] --> B{blob_size le slot_size?}
    B -- Oui --> C["Patch SD OK\nCopier name.fnt à la racine de la carte SD"]
    B -- Non --> D["Trop volumineux pour un patch SD\nUtiliser Generate all → flasher ui_resources.bin"]
    B -- "slot_size = 0" --> E["Manifeste pré-slot :\ncorrespondance exacte requise"]
```

Le champ `slot_size` provient du manifeste JSON. Une valeur de `0` signifie que le kit a été construit avant l'introduction de la patchabilité par slot ; dans ce cas, le blob doit correspondre exactement au `data_size` stocké.

---

## Exécution de UI Studio

```bash
# From the repo root
cd tools/ui_studio
python app.py
# Serving on http://127.0.0.1:5000
```

**Dépendances** : Flask (serveur), tkinter (facultatif — sélecteur de dossier natif du système pour
la barre de kit Images/Fonts).

Pour la conversion de polices via l'onglet Fonts, les dépendances
`requirements_font_tools.txt` du kit doivent également être installées dans cet environnement
Python (`freetype-py`, `fonttools`). Node.js ou `lv_font_conv` n'est pas nécessaire.

---

## Relation avec les modules connexes

```mermaid
graph TD
    Studio["tools_ui_studio\n(ce module)"]

    BuildScripts["tools_build_scripts\n(generate_resources.py,\nbuild_ui_resources_from_manifest.py,\nresources_config.py)"]

    ResourceGen["tools_resource_generation\n(ttf_to_fnt.py, font_c_to_fnt.py,\nimage_c_to_bin.py)"]

    UiResourcesDocs["docs/ui_resources/\ndevelopment.md - format binaire\ntheme_palette.md - référence des tokens\nui_style_guide.md - utilisation de LVGL"]

    UICore["UI_Framework_Screens\n(esp3d_resources.cpp - lecteur de partition\nesp3d_ui.cpp - ThemeStyles/ThemeColors)"]

    Studio -- "délègue aux copies du kit de" --> BuildScripts
    Studio -- "délègue aux copies du kit de" --> ResourceGen
    Studio -- "lit les valeurs par défaut dans" --> UiResourcesDocs
    Studio -- "produit des artefacts consommés par" --> UICore

    BuildScripts -- "empaquette les scripts dans kit/" --> Studio
    ResourceGen -- "empaquette les scripts dans kit/" --> Studio
```

Les scripts inclus dans chaque `ui_resources_kit/` sont des copies (empaquetées lors de la
construction du kit par `package_user_resources_kit.py` dans
[tools_build_scripts](tools_build_scripts.md)) des scripts `tools/build_scripts/` et
`tools/fonts|images/` du dépôt. UI Studio appelle toujours **les copies propres au kit**, jamais les
originaux du dépôt, ce qui garde l'outil autonome et lui permet de fonctionner sans clonage complet
du dépôt sur la machine de l'utilisateur final.

---

## Décisions de conception clés

| Décision | Justification |
|---|---|
| Serveur Flask local (pas une application de bureau) | Fonctionne sur tout système sans framework GUI natif ; le navigateur fournit une interface riche, sans dépendance bureau supplémentaire |
| Axé sur le kit pour Images/Fonts | Le kit résout tous les chemins spécifiques aux variantes et inclut tous les scripts ; UI Studio n'a besoin de connaître ni les configurations de carte ni les systèmes de build |
| `custom/` se trouve dans le dossier du kit de l'utilisateur | Les personnalisations persistent entre les sessions et sont visibles/gérables en dehors de l'outil ; aucun état d'application caché |
| Subprocess pour toutes les conversions | Évite de dupliquer la logique de format binaire ou de rendu de polices ; les erreurs des scripts du kit sont affichées telles quelles |
| L'onglet Colors lit directement `docs/ui_resources/` du dépôt | Les valeurs par défaut du dépôt font foi ; aucune duplication dans l'outil lui-même |
| `postMessage` pour l'aperçu en direct | L'iframe charge le même HTML de simulateur utilisé pour la validation du design ; les modifications de tokens sont poussées sans rechargement de page |
| L'override `.fnt` l'emporte sur le `.c` | Cohérent avec `build_ui_resources_from_manifest.py` ; un blob pré-sérialisé évite de réanalyser la source C, respectant la règle de précédence propre au pipeline de flashage |
| `theme_ini` fusionne les sections | Permet à l'utilisateur de personnaliser les thèmes 1 à 4 au fil de sessions d'édition distinctes, dans un seul `custom/esp3dtheme.ini` que « Generate all » récupérera |
