---
title: "Outils : Génération des ressources"
---

# Outils : Génération des ressources

Outils hors ligne destinés aux développeurs pour générer, convertir et auditer les
trois catégories de ressources d'interface utilisées par le firmware à l'exécution :
**polices**, **images** et **packs de langue**.

Ces scripts s'exécutent sur un PC hôte, et non sur l'ESP32. Ils produisent des artefacts
binaires qui sont soit gravés dans la partition `ui_resources`, soit déployés via le
processus de mise à jour par carte SD documenté dans
[`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Aperçu du module

```
tools/
├── fonts/                        # Font conversion tools
│   ├── font_c_to_fnt.py          # LVGL .c  → .fnt blob (cross-check path)
│   └── ttf_to_fnt.py             # TTF/OTF  → .fnt blob (primary authoring path)
├── images/                       # Image conversion tools
│   └── image_c_to_bin.py         # LVGL image .c → .bin (cross-check path)
├── images_converter/             # Snapshot diagnostic tools
│   ├── raw2png.py                # Single ESP32 .raw snapshot → PNG
│   └── raws2pngs.py              # Batch wrapper around raw2png.py
└── language_packs/               # Localisation tooling
    ├── audit_translations.py     # Detect unused / undefined translation IDs
    └── build_template.py         # Generate template.lng from *_defs.inc
```

Trois familles d'outils, trois types de ressources :

| Famille | Type de ressource | Consommateur à l'exécution |
|--------|-----------|-----------------|
| `fonts/` | blob binaire `.fnt` | `esp3d_resources.cpp` → chargeur de polices LVGL |
| `images/` + `images_converter/` | image `.bin` / capture PNG | icônes de l'interface ; débogage par capture d'écran |
| `language_packs/` | `.lng` / `template.lng` | `ESP3DTranslationService` |

---

## Architecture

```mermaid
graph TD
    subgraph Host["Outils du PC hôte (tools_resource_generation)"]
        subgraph FT["fonts/"]
            ttf_to_fnt["ttf_to_fnt.py\n(FreeType + fontTools)"]
            font_c_to_fnt["font_c_to_fnt.py\n(vérification croisée lv_font_conv)"]
        end
        subgraph IMG["images/"]
            img_c_to_bin["image_c_to_bin.py\n(LVGL .c → .bin)"]
        end
        subgraph IC["images_converter/"]
            raw2png["raw2png.py\n(capture ESP32 → PNG)"]
            raws2pngs["raws2pngs.py\n(traitement par lots)"]
        end
        subgraph LP["language_packs/"]
            build_template["build_template.py\n(→ template.lng)"]
            audit_translations["audit_translations.py\n(audit de la base de code)"]
        end
    end

    subgraph BS["tools/build_scripts (module voisin)"]
        lv_font_c_parser["lv_font_c_parser.py"]
        font_blob["font_blob.py"]
        generate_resources["generate_resources.py\n(pipeline principal)"]
        pkg_kit["package_user_resources_kit.py"]
    end

    subgraph SRC["Ressources sources"]
        TTF["TTF / OTF / WOFF\nfichiers de polices"]
        LV_C_FONT["lv_font_conv .c\nfichiers de polices"]
        LV_C_IMG["LVGL image .c\nfichiers"]
        RAW_FILES["ESP32 .raw\nfichiers de capture"]
        DEFS_INC["*_defs.inc\nmacros de traduction"]
        SRC_CODE["Fichiers sources C++\n(usages de ESP3DLabel::)"]
    end

    subgraph FW["Firmware / Partition"]
        FNT_BLOB[".fnt blob\n(partition ui_resources)"]
        BIN_BLOB["blob d'image .bin"]
        LNG_TEMPLATE["template.lng\n(fourni avec le kit)"]
        LNG_PACK["pack de langue .lng\n(carte SD / flash)"]
        PNG_OUT["image PNG\n(visualisation de débogage)"]
    end

    TTF --> ttf_to_fnt
    LV_C_FONT --> font_c_to_fnt
    LV_C_FONT --> lv_font_c_parser

    lv_font_c_parser --> font_c_to_fnt
    lv_font_c_parser --> ttf_to_fnt
    font_blob --> font_c_to_fnt
    font_blob --> ttf_to_fnt

    font_c_to_fnt --> FNT_BLOB
    ttf_to_fnt --> FNT_BLOB
    FNT_BLOB --> generate_resources

    LV_C_IMG --> img_c_to_bin
    img_c_to_bin --> BIN_BLOB

    RAW_FILES --> raw2png
    raw2png --> PNG_OUT
    raws2pngs --> raw2png

    DEFS_INC --> build_template
    DEFS_INC --> audit_translations
    SRC_CODE --> audit_translations
    build_template --> LNG_TEMPLATE
    LNG_TEMPLATE --> LNG_PACK

    pkg_kit --> LNG_TEMPLATE
```

---

## Groupes de composants

### 1. Outils de polices (`tools/fonts/`)

Produisent des blobs binaires `.fnt` qui sont enregistrés dans la partition `ui_resources` et chargés à l'exécution par `esp3d_resources.cpp`. Voir [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) pour la spécification du format du blob et [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) pour le flux de travail complet.

Les deux outils partagent le même format de sortie grâce à la paire de bibliothèques partagée de [tools_build_scripts.md](tools_build_scripts.md) :

| Bibliothèque partagée | Rôle |
|------------|------|
| `lv_font_c_parser.py` | Analyse les fichiers `.c` générés par `lv_font_conv` et les convertit en une structure `ParsedFont` |
| `font_blob.py` | Sérialise un `ParsedFont` en blob binaire `.fnt` |

Les outils localisent ces fichiers automatiquement : ils cherchent d'abord dans `tools/build_scripts/`, puis se rabattent sur le même répertoire (structure plate `ui_resources_kit` produite par `package_user_resources_kit.py`).

#### `font_c_to_fnt.py` — LVGL C → .fnt

Convertit un fichier `.c` existant généré par `lv_font_conv` **directement** en blob `.fnt`, sans entrée de manifeste ni chaîne d'outils Node.js. Son utilisation principale est de servir de **référence de vérification croisée** par rapport à `ttf_to_fnt.py`.

```bash
python font_c_to_fnt.py --c orbitron_10.c --out orbitron_10.fnt
```

**Flux de traitement :**

```mermaid
flowchart LR
    A["Fichier .c\n(sortie de lv_font_conv)"] --> B["parse_font_c_file()\nlv_font_c_parser.py"]
    B --> C["ParsedFont\nstructure"]
    C --> D["build_font_blob()\nfont_blob.py"]
    D --> E["blob binaire .fnt"]
```

#### `ttf_to_fnt.py` — TTF/OTF → .fnt

Convertisseur TTF/OTF/WOFF → `.fnt` en Python pur, utilisant **FreeType** pour la rasterisation et **fontTools** pour le kerning GPOS. Node.js ou `lv_font_conv` non requis. Prend en charge la fusion de plusieurs polices sources en une seule sortie (par ex. Orbitron pour les glyphes de texte + FontAwesome pour les glyphes d'icônes).

```bash
# Single font
python ttf_to_fnt.py --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# Merged: icon subset from a second font in the same .fnt
python ttf_to_fnt.py --size 14 --bpp 4 \
    --font Orbitron-Bold.ttf   --range "32-126,176,192-253" \
    --font FontAwesome.woff    --range "61451,61452,61787" \
    --out orbitron_14.fnt
```

Détails d'implémentation clés vérifiés au byte près par rapport à `lv_font_conv` :

| Détail | Implémentation |
|--------|---------------|
| Drapeaux de chargement FreeType | `FT_LOAD_FORCE_AUTOHINT \| FT_LOAD_TARGET_LIGHT` |
| Largeur d'avance | `linearHoriAdvance / 65536 * 16` (sans hinting, point fixe 1/16 px) |
| `line_height` / `base_line` | Dérivés des étendues d'encre rendues, et non des métriques de la police |
| `underline_position/thickness` | Métriques en unités de conception, tronquées vers zéro |
| Découpage du Cmap | Algorithme DP porté depuis `cmap_build_subtables.js` de `lv_font_conv` |
| Source du kerning | GPOS PairPos Format 1 et 2 via fontTools (et non l'ancienne table `kern`) |
| Empaquetage des glyphes | Lignes serrées, début de glyphe aligné sur l'octet (`stride=1`, `align=1`) |
| Fusion multi-polices | Les arguments `--font` passés en premier l'emportent sur les points de code en double ; les identifiants de glyphes sont globaux, triés par point de code |

**Flux de traitement :**

```mermaid
flowchart TD
    A["Polices sources\n(TTF/OTF/WOFF)\n+ plages de points de code"] --> B["FreeType\nrasterize_glyph()"]
    B --> C["glyph_bitmap\n(échantillons empaquetés)"]
    B --> D["liste GlyphDsc"]
    A --> E["fontTools\ngpos_kern_pairs()"]
    E --> F["dict kern_pairs\n(mis à l'échelle en px)"]
    D --> G["_split_cmap_blocks()\nDP : partition minimaliste en octets\nformat0_tiny / format0 / sparse_tiny"]
    G --> H["liste CmapEntry"]
    C & D & H & F --> I["ParsedFont\nstructure"]
    I --> J["build_font_blob()\nfont_blob.py"]
    J --> K["blob binaire .fnt"]
```

---

### 2. Outils d'images (`tools/images/`)

#### `image_c_to_bin.py` — LVGL image .c → .bin

Convertit un fichier `.c` LVGL `lv_image_dsc_t` en `.bin` constitué d'un en-tête de 12 octets + de la charge utile de pixels bruts, tel que le produirait `LVGLImage.py --ofmt BIN`. Cas d'usage : **vérifier par diff** une icône `.c` présente dans le dépôt par rapport à son PNG source, sans relancer tout le pipeline d'icônes.

```bash
python image_c_to_bin.py --c back_b.c --out back_b.bin
```

**Disposition de l'en-tête binaire (12 octets, little-endian) :**

```
Offset  Size  Field
  0       1   magic  = 0x19
  1       1   cf     (color format code, see table below)
  2       2   flags  (u16)
  4       2   w      (u16, pixels)
  6       2   h      (u16, pixels)
  8       2   stride (u16, bytes per row)
 10       2   reserved
 12       ?   raw pixel data (palette + pixels for indexed; pixels only otherwise)
```

Valeurs `LV_COLOR_FORMAT_<NAME>` prises en charge :
`UNKNOWN`, `RAW`, `RAW_ALPHA`, `L8`, `I1`–`I8`, `A1`–`A8`, `ARGB8888`,
`XRGB8888`, `RGB565`, `ARGB8565`, `RGB565A8`, `RGB888`.

---

### 3. Outils de conversion d'images (`tools/images_converter/`)

Ces outils traitent les **captures d'écran** effectuées par le firmware à
l'exécution (déclenchées via l'application d'usine ou des crochets de débogage) et
stockées sur la carte SD sous forme de fichiers `.raw`. Voir `gfx_snapshot_begin` /
`gfx_snapshot_end` dans les fichiers `gfx.c` d'usine propres à chaque carte pour la
partie capture.

#### `raw2png.py` — Convertisseur de capture unique

`ESP32RawConverter` encapsule l'ensemble du pipeline de conversion ; `main()` fournit
l'interface en ligne de commande.

```bash
python raw2png.py screen.raw                   # → screen.png
python raw2png.py screen.raw -o debug.png      # explicit output name
python raw2png.py -d ./screenshots/            # built-in batch mode
```

**Format de fichier RAW ESP32 :**

```
Offset  Size  Field
  0       4   Signature: b'E3D\x00'
  4       4   Width   (uint32 LE)
  8       4   Height  (uint32 LE)
 12       4   Format  (uint32 LE): 0 = RGB565, 1 = RGB888
 16       4   Reserved
 20       ?   Pixel data
              RGB565: 2 bytes/pixel  → total = w × h × 2
              RGB888: 4 bytes/pixel  → total = w × h × 4
```

**Conversion RGB565 → RGB888 :**

```mermaid
flowchart LR
    A["RGB565\ntableau numpy uint16"] --> B["Extraction de bits\nR5 = px >> 11\nG6 = px >> 5 & 0x3F\nB5 = px & 0x1F"]
    B --> C["Expansion de bits\nR8 = R5<<3 | R5>>2\nG8 = G6<<2 | G6>>4\nB8 = B5<<3 | B5>>2"]
    C --> D["empilement numpy\nHxWx3 uint8"]
    D --> E["Image PIL\n→ PNG"]
```

#### `raws2pngs.py` — Traitement par lots

`BatchRawProcessor` appelle `raw2png.py` en tant que processus enfant pour chaque fichier `.raw` trouvé dans le répertoire d'entrée configuré.

```bash
python raws2pngs.py                            # convert raw/ → png/
python raws2pngs.py --script ../raw2png.py     # custom script path
python raws2pngs.py --list                     # list files, no conversion
python raws2pngs.py --clean                    # remove all PNG output
```

**Disposition de répertoire attendue :**

```
working_dir/
├── raw/         ← input .raw files (copied from SD card)
│   ├── snap_001.raw
│   └── snap_002.raw
├── png/         ← output PNGs (auto-created)
│   ├── snap_001.png
│   └── snap_002.png
├── raw2png.py
└── raws2pngs.py
```

---

### 4. Outils de packs de langue (`tools/language_packs/`)

Le système de traduction du firmware repose sur deux artefacts:

- **Fichiers `*_defs.inc`** — définissent chaque valeur d'énumération `ESP3DLabel` avec
  son texte anglais par défaut au moyen des macros `ESP3D_TR_DEF(label, id, "text")`.
- **Fichiers de pack de langue `.lng`** — fichiers clé-valeur (`l_<id>=<translated text>`)
  chargés à l'exécution par `ESP3DTranslationService`.

Pour l'architecture à l'exécution, voir `ESP3DTranslationService` dans
[Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md).

#### Plages d'identifiants de traduction

| Plage | Catégorie | Fichier source |
|-------|----------|-------------|
| `0 – 499` | Traductions de l'interface web principale | `esp3d_translations_defs.inc` |
| `500 – 999` | Traductions du système CNC | `esp3d_system_translations_defs.inc` |
| `1000+` | Traductions du firmware cible | `esp3d_target_translations_defs.inc` (un par cible) |

> **Remarque sur la plage des cibles :** Plusieurs fichiers `.inc` de cibles peuvent
> réutiliser les mêmes identifiants de la plage `1000` avec un libellé/texte identique,
> car une seule cible CNC est compilée à la fois. `build_template.py` fusionne toutes les
> cibles dans le modèle (en dédupliquant les entrées identiques, en signalant une erreur
> sur les entrées en conflit) afin qu'un seul fichier `.lng` puisse servir n'importe
> quelle version du firmware.

**Étiquettes a14 :** `template.lng` et `migration_map.txt` ont été régénérés avec les nouvelles étiquettes, par exemple `factory_reboot` / `confirm_factory_reboot` (l_109–110), les étiquettes de sensibilité de la molette (`jog_wheel_sensitivity`, `wheel_sens_off/low/medium/high`, l_111–115), les avis de débordement d'entrée et de lignes perdues (`input_overflow_title`, `input_overflow_msg`, `low_memory_cmd_dropped`, `controller_restarted`, `buffer_full_lines_lost`, `cnc_responses_lost`, `cnc_lines_not_sent`, l_116–122), les étiquettes d'unités (`unit_per_min`, `unit`, l_561–562), `probe_tool_change_hint`, `show_all_axes`, `jog_position_unit` (l_563–565) et les messages du changeur d'outils FluidNC (`tool_change_no_atc`, `tool_change_no_atc_m6_off`, `tool_change_reading_config`, l_1007–1009).

#### `build_template.py` — Générer `template.lng`

```bash
cd tools/language_packs
python build_template.py
# → template.lng        (for distribution to translators)
# → migration_map.txt   (label → numeric ID lookup aid)
```

**Flux de traitement :**

```mermaid
flowchart TD
    A["fichiers *_defs.inc\n(core + system + toutes les cibles)"] --> B["parse_defs_file()\nregex ESP3D_TR_DEF\nignore les commentaires //"]
    B --> C["toutes les entrées (label, id, texte)\nfusionnées entre les fichiers"]
    C --> D["validate_entries()\nalerte sur les trous dans les plages d'ID"]
    D --> E["generate_template()\ntri par ID\nsuppression des entrées identiques entre cibles\nerreur sur les ID en conflit"]
    E --> F["template.lng\nsections [translations] + [info]"]
    E --> G["migration_map.txt\nlabel = l_ID"]
```

**Output `template.lng` structure:**

```ini
[translations]
# Core translations (0-499)
l_0=English
l_1=Settings
...
# System translations (500-999)
l_500=Position
...
# Target translations (1000+)
l_1000=FluidNC
...

[info]
code=<code>
name=<name>
target_slot=<1|2|3>
creator=<creator>
creation_date=<creation_date>
maintainer=<maintainer>
last_update=<last_update>
target_language=<target_language>
target_version=3.0
```

#### `audit_translations.py` — Audit de traduction du code source

Détecte quatre classes de problèmes en croisant les fichiers de définition avec
tous les fichiers source C++/C/H sous `main/` :

| Classe de problème | Description | Sortie |
|------------|-------------|------|
| **Non utilisée** | entrée `ESP3D_TR_DEF` sans `ESP3DLabel::xxx` dans la source | 0 (avertissement) |
| **Non définie** | `ESP3DLabel::xxx` dans la source mais absente du `.inc` | 1 (erreur) |
| **ID en double** | même ID numérique dans deux entrées `ESP3D_TR_DEF` différentes | 1 (erreur) |
| **Textes en double** | même texte anglais par défaut dans plusieurs entrées (peut être intentionnel) | 0 (info) |

```bash
cd tools/language_packs
python audit_translations.py                        # default paths
python audit_translations.py \
    --main-dir ../../main --defs-dir ../../main/display
python audit_translations.py -o report.txt          # save report
python audit_translations.py -e unused.csv          # export unused IDs to CSV
```

Le scanner ignore volontairement :
- les lignes commençant par `//`, `/*` ou `*` (commentaires)
- les lignes commençant par `#define` (sites de définition de macro)
- les étiquettes `unknown_index` et `label` (sentinelles d'enum)
- les lignes contenant `ESP3D_TR_DEF` (sites de définition, pas d'utilisation)

**Flux de données de l'audit :**

```mermaid
flowchart TD
    A["fichiers *_defs.inc"] --> B["parse_all_definitions()\nparcours find_defs_files()"]
    B --> C["dict definitions\nlabel → TranslationDef"]

    D["arborescence source main/\n.cpp .c .h .inc"] --> E["scan_directory_for_usage()\nregex ESP3DLabel::\\w+\nignore commentaires & defines"]
    E --> F["dict usages\nlabel → list[TranslationUsage]"]

    C & F --> G["find_unused_translations()\ndefined_labels − used_labels"]
    C & F --> H["find_undefined_usages()\nused_labels − defined_labels"]
    C --> I["find_duplicate_ids()\ngroupe par ID numérique"]
    C --> J["find_duplicate_texts()\ngroupe par texte normalisé"]

    G & H & I & J --> K["generate_report()"]
    K --> L["Console / fichier .txt\nsortie 0 ou 1"]
```

---

## Carte des dépendances

```mermaid
graph LR
    subgraph This["tools_resource_generation"]
        ttf["ttf_to_fnt.py"]
        fc2fnt["font_c_to_fnt.py"]
        ic2bin["image_c_to_bin.py"]
        r2p["raw2png.py"]
        r2ps["raws2pngs.py"]
        bt["build_template.py"]
        at["audit_translations.py"]
    end

    subgraph BS["tools_build_scripts"]
        parser["lv_font_c_parser.py"]
        blob["font_blob.py"]
    end

    subgraph Ext["External Python libs"]
        FT["freetype-py"]
        FTL["fontTools"]
        PIL["Pillow"]
        NP["numpy"]
    end

    subgraph FWSrc["Firmware source"]
        DEFS["*_defs.inc\n(translation macros)"]
        SRC["main/ C++ source\n(ESP3DLabel:: usages)"]
    end

    fc2fnt --> parser & blob
    ttf --> parser & blob & FT & FTL
    r2p --> PIL & NP
    r2ps --> r2p
    bt --> DEFS
    at --> DEFS & SRC
```

---

## Intégration au pipeline principal de ressources

Ces outils sont des **aides à la création et au débogage**, et ne font pas partie du
pipeline de build automatisé. La relation avec le pipeline principal dans
[tools_build_scripts.md](tools_build_scripts.md) :

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant ttf as ttf_to_fnt.py
    participant fc2f as font_c_to_fnt.py
    participant gen as generate_resources.py<br/>(build_scripts)
    participant fw as Firmware<br/>(partition ui_resources)

    Note over Dev,fw: Création et vérification des polices
    Dev->>ttf: python ttf_to_fnt.py --font F.ttf ...
    ttf-->>Dev: orbitron_10.fnt (candidate)
    Dev->>fc2f: python font_c_to_fnt.py --c orbitron_10.c
    fc2f-->>Dev: orbitron_10.fnt (référence depuis .c)
    Note over Dev: comparer les deux fichiers .fnt pour vérifier une correspondance octet par octet

    Note over Dev,fw: Build de production (automatisé, CI)
    Dev->>gen: python generate_resources.py --variant ...
    Note over gen: lit resources_config.py<br/>utilise lv_font_c_parser + font_blob<br/>pour toutes les polices/images configurées
    gen-->>fw: ui_resources.bin (flashé sur l'appareil)
```

Pour les packs de langue :

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant at as audit_translations.py
    participant bt as build_template.py
    participant Tr as Translator
    participant SD as SD card / flash

    Dev->>at: python audit_translations.py
    at-->>Dev: Report: unused / undefined IDs
    Note over Dev: Fix errors in *_defs.inc or source, commit

    Dev->>bt: python build_template.py
    bt-->>Dev: template.lng + migration_map.txt
    Dev->>Tr: Distribute template.lng
    Tr->>Tr: Fill in translations → fr.lng
    Tr->>SD: Deploy via SD-card update workflow
```

---

## Référence rapide

### Outils de polices

```bash
# TTF → .fnt  (primary authoring path; no Node.js required)
python tools/fonts/ttf_to_fnt.py \
    --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# LVGL .c → .fnt  (cross-check / reference, no Node.js required)
python tools/fonts/font_c_to_fnt.py \
    --c resources/fonts/res_320_240/orbitron_10.c \
    --out orbitron_10_ref.fnt
```

### Outils d'images

```bash
# LVGL image .c → .bin  (cross-check against source PNG)
python tools/images/image_c_to_bin.py --c resources/icons/back_b.c
```

### Convertisseur de snapshots

```bash
# Single file
python tools/images_converter/raw2png.py snap_001.raw

# Batch (run from images_converter/; expects a raw/ sub-directory)
python tools/images_converter/raws2pngs.py
```

### Outils de packs de langue

```bash
cd tools/language_packs
python build_template.py                           # generate template.lng
python audit_translations.py                       # audit the whole codebase
python audit_translations.py -o audit_report.txt   # save report to file
python audit_translations.py -e unused.csv         # export unused IDs to CSV
```

---

## Documentation associée

| Document | Sujet |
|----------|-------|
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | format binaire blob `.fnt` / `.bin`, disposition de la partition `ui_resources`, pipeline de build complet |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | guide de bout en bout : ajouter/modifier des icônes et des polices, régénérer et flasher la partition |
| [tools_build_scripts.md](tools_build_scripts.md) | `generate_resources.py`, `resources_config.py`, `package_user_resources_kit.py` |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | système de jetons de couleur (type de ressource distinct dans la même partition) |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | système de styles LVGL ; où les icônes et polices générées sont appliquées |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | exécution de `ESP3DTranslationService` (consommateur de pack de langue) |
