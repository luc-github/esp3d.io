---
title: "esp32s3_bzm_tft35_gt911_factory_app_tools"
---

# esp32s3_bzm_tft35_gt911_factory_app_tools

Utilitaires Python côté hôte pour l'application factory de l'**ESP32-S3 BZM TFT 3.5″ GT911**. Ces quatre scripts couvrent l'ensemble du flux de travail factory : flasher le firmware sur l'appareil, générer les polices bitmap pour l'affichage factory et convertir les captures d'écran de l'appareil en images standard sur un PC.

Tous les scripts s'exécutent sur un poste de travail de développement (Linux, macOS ou Windows) et nécessitent **Python 3** avec les paquets listés dans chaque section ci-dessous.

---

## Vue d'ensemble

| Script | Objectif | Dépendance principale |
|---|---|---|
| `flash_all.py` | Contrôleur de flash multi-modes (recovery / complet / firmware seul) | `esptool`, `pyserial` |
| `flash_factory.py` | Flash uniquement la partition factory | `esptool`, `pyserial` |
| `generate_font/generate_font.py` | Génère les sources C d'une police bitmap à partir d'un fichier TTF | `Pillow` |
| `raw2png/snap2png.py` | Convertit les fichiers de capture RGB565 de l'appareil en PNG | `Pillow` |

Ces scripts sont des adaptations spécifiques à la carte du motif d'outillage factory commun à toutes les cartes de ce dépôt. Pour les outils correspondants sur les autres cartes, voir [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) et [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md).

---

## Emplacement du module

```
boards/esp32s3_bzm_tft35_gt911/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

---

## Architecture

### Position dans l'écosystème factory

```mermaid
graph TD
    subgraph "Hôte (poste de développement)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "esp32s3_bzm_tft35_gt911_factory_app"
        MAIN[factory_app_main]
        DISP[factory_app_display\ngfx.c / st7796.c]
        INPUT[factory_app_input]
        STORE[factory_app_storage\nsdcard.c]
    end

    subgraph "Flash ESP32-S3 (8 Mo)"
        BL[bootloader\n0x1000]
        PT[table de partitions\n0xC000]
        OTA[otadata\n0x10000]
        APP0[firmware app0\n0x20000]
        FAPP[partition factory\n0x7A0000]
        FS[système de fichiers flash\n0x660000]
    end

    FA -- "esptool write_flash" --> BL
    FA -- "esptool write_flash" --> PT
    FA -- "esptool write_flash" --> FAPP
    FA -- "esptool write_flash" --> APP0

    FF -- "esptool write_flash" --> FAPP

    GF -- "génère la source C\nfontWxH.c / fontWxH.h" --> DISP

    DISP -- "enregistre snap*.raw\nsur la carte SD" --> STORE
    STORE -- "fichiers snap*.raw\ncopiés sur le PC" --> S2P
    S2P -- "produit des PNG" --> HOST_PNG[(Images PNG)]
```

### Relations entre les composants

```mermaid
graph LR
    subgraph "Module Tools (ce module)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "Modules voisins"
        DISP[esp32s3_bzm_tft35_gt911\nfactory_app_display]
        STORE[esp32s3_bzm_tft35_gt911\nfactory_app_storage]
    end

    subgraph "Parent"
        PARENT[esp32s3_bzm_tft35_gt911\nfactory_app]
    end

    PARENT --> FA
    PARENT --> FF
    PARENT --> GF
    PARENT --> S2P

    GF -- "génère les sources pour" --> DISP
    S2P -- "décode la sortie de" --> DISP
    S2P -- "lit les fichiers de" --> STORE
```

---

## Référence de la carte de flash

Tous les offsets de flash sont fixes et doivent correspondre au CSV de la table de partitions fourni avec la carte. Les scripts analysent automatiquement le CSV pour déterminer l'offset de la partition factory.

```
0x00001000  bootloader.bin          (44 KB reserved)
0x0000C000  partitions.bin          (partition table)
0x00010000  otadata                 (OTA state, 8 KB)
0x00020000  app0  ← main firmware
0x00660000  flashfs / LittleFS
0x007A0000  factory  ← recovery app  (default, CSV-derived)
```

> L'offset de la partition factory n'est **pas codé en dur** dans les scripts. `find_factory_offset()` parcourt tout fichier `partitions*.csv` accessible depuis le répertoire de travail et extrait l'offset de la ligne `factory`. La constante `0x7A0000` n'est qu'une solution de repli réservée aux dispositions 8 Mo.

---

## Scripts

### `flash_all.py` — contrôleur de flash multi-modes

Enveloppe `esptool` pour prendre en charge trois modes de flash mutuellement exclusifs depuis un seul point d'entrée.

#### Modes de flash

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Analyse des arguments]
    PARSE --> PORT{Port\nspécifié ?}
    PORT -- Non --> DETECT[find_esp32_port\ndétection auto via pyserial]
    PORT -- Oui --> OFFSET
    DETECT --> OFFSET[find_factory_offset\nanalyse de partitions*.csv]
    OFFSET --> MODE{Mode ?}

    MODE -- "--recovery" --> REC["Fichiers :\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ offset du CSV"]
    MODE -- "--full" --> FULL["Fichiers :\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ offset du CSV\n firmware @ 0x20000"]
    MODE -- "--fw FILE" --> FW["Fichiers :\n firmware @ 0x20000"]

    REC --> CHECK[check_file : vérifier que tous\nles binaires existent]
    FULL --> CHECK
    FW --> CHECK

    CHECK -- OK --> FLASH["flash(port, baud, files)\nesptool write_flash"]
    CHECK -- ÉCHEC --> EXIT1([sys.exit 1])
    FLASH -- succès --> EXIT0([sys.exit 0])
    FLASH -- échec --> EXIT2([sys.exit 1])
```

#### Fonctions principales

| Fonction | Signature | Description |
|---|---|---|
| `main` | `() → None` | Analyse des arguments et orchestration de haut niveau |
| `find_esp32_port` | `() → str\|None` | Parcourt `serial.tools.list_ports` ; recherche les motifs de mots-clés CP210x, CH340, FTDI |
| `find_factory_offset` | `() → str` | Analyse `partitions*.csv` pour le sous-type `factory` ; renvoie la chaîne d'offset hexadécimal ou `"0x7A0000"` |
| `check_file` | `(path, name) → bool` | Vérifie qu'un binaire existe et affiche sa taille |
| `flash` | `(port, baud, files) → bool` | Assemble et exécute le sous-processus `esptool` |

#### Utilisation

```bash
# First-time board setup — flashes bootloader + partition table + factory app
python flash_all.py --recovery

# Full production flash — all partitions plus the main firmware
python flash_all.py --full --fw-file build/firmware.bin

# Development iteration — firmware only (fastest)
python flash_all.py --fw build/firmware.bin

# Explicit port
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

#### Arguments

| Argument | Défaut | Description |
|---|---|---|
| `--port / -p` | détection auto | Port série |
| `--baud` | `460800` | Vitesse baud du flashage |
| `--recovery` | — | Mode : bootloader + partitions + factory |
| `--full` | — | Mode : tout (nécessite `--fw-file`) |
| `--fw FILE` | — | Mode : firmware uniquement à `APP0_OFFSET` |
| `--fw-file FILE` | — | Chemin du binaire firmware (utilisé avec `--full`) |

---

### `flash_factory.py` — flash de la partition factory

Script mono-objet : flash un seul binaire dans la partition factory. Utile pour itérer sur l'application factory sans perturber le firmware principal ni le bootloader.

#### Flux de données

```mermaid
flowchart TD
    START([python flash_factory.py]) --> PORT{--port\nspécifié ?}
    PORT -- Non --> DETECT[find_esp32_port]
    PORT -- Oui --> OFFSET
    DETECT --> OFFSET{--offset\nspécifié ?}
    OFFSET -- Non --> CSV[find_factory_offset\nanalyse de partitions*.csv]
    OFFSET -- Oui --> FLASH
    CSV -- trouvé --> FLASH["subprocess : esptool\nwrite_flash offset binary"]
    CSV -- non trouvé --> ERR([sys.exit 1\naide : utilisez --offset])
    FLASH -- succès --> DONE([Terminé])
    FLASH -- échec --> SYSEXIT([sys.exit returncode])
```

#### Fonctions principales

| Fonction | Signature | Description |
|---|---|---|
| `main` | `() → None` | Point d'entrée complet du script |
| `find_factory_offset` | `() → str\|None` | Recherche la ligne `factory` dans `PARTITION_CSV_PATTERNS` ; renvoie `None` en cas d'échec (contrairement à `flash_all.py` qui renvoie une valeur par défaut) |
| `find_esp32_port` | `() → str\|None` | Même détection par mots-clés USB-UART que `flash_all.py` |

#### Utilisation

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin custom_factory.bin --offset 0x7A0000

# Full explicit invocation
python flash_factory.py --port COM4 --baud 921600 --bin installer/factory.bin --offset 0x7A0000
```

#### Arguments

| Argument | Défaut | Description |
|---|---|---|
| `--port / -p` | détection auto | Port série |
| `--bin / -b` | `installer/factory.bin` | Chemin du binaire factory |
| `--baud` | `460800` | Vitesse baud du flashage |
| `--offset / -o` | dérivé du CSV | Remplacement de l'adresse de flash |

---

### `generate_font/generate_font.py` — générateur de police bitmap

Convertit une police TrueType en une paire de fichiers sources C (`fontWxH.c` + `fontWxH.h`) qui peuvent être compilés directement dans le firmware factory. Le sous-système d'affichage factory (voir [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)) utilise ces tableaux C via `gfx_draw_char` / `gfx_draw_string`.

#### Jeu de caractères

| Paramètre | Valeur |
|---|---|
| Premier caractère | `0x20` (espace) |
| Dernier caractère | `0x7E` (`~`) |
| Nombre total de caractères | 95 caractères ASCII imprimables |
| Format de pixel | 1 bit par pixel, MSB = le plus à gauche |

#### Chaîne de rendu

```mermaid
flowchart TD
    INPUT["Entrée : taille de cellule cible WxH\nFacultatif : chemin de la police TTF"] --> FINDFT

    FINDFT{Police\nspécifiée ?} -- Non --> SEARCH[find_monospace_font\nrecherche d'une police système]
    FINDFT -- Oui --> VALIDATE[Valider le chemin de la police]
    SEARCH -- trouvée --> SIZE
    VALIDATE --> SIZE[find_best_font_size\nrecherche binaire de la taille en pt\npour tenir dans la cellule WxH]

    SIZE --> METRICS[Calcul de la plage globale\nascente/descente\npour les 95 caractères]

    METRICS --> RENDER["boucle render_font\nPour chaque caractère 0x20-0x7E :\n  - Nouvelle image en mode L de taille WxH\n  - Centrage horizontal\n  - Alignement vertical par la ligne de base\n  - Seuil pixel > 127\n  - Packing en octets MSB en premier"]

    RENDER --> GLYPH["glyphs[]\nbytes_per_row = ceil(W/8)\nbytes_per_glyph = bytes_per_row x H"]

    GLYPH --> GEN[generate_c_files]

    GEN --> HDR["fontWxH.h\n- FONT_WIDTH / FONT_HEIGHT\n- FONT_BYTES_PER_ROW\n- déclaration de get_glyph(char)"]

    GEN --> SRC["fontWxH.c\n- static font_data[95][bytes_per_glyph]\n- implémentation de get_glyph(char)"]
```

#### Structure des fichiers de sortie

**En-tête (`fontWxH.h`)**

```c
#pragma once
#include <stdint.h>

#define FONT_WIDTH          8
#define FONT_HEIGHT        16
#define FONT_BYTES_PER_ROW  1

const uint8_t *font8x16_get_glyph(char c);
```

**Source (`fontWxH.c`)**

```c
static const uint8_t font_data[][16] = {
    { 0x00, ... },  /* 0x20 ' ' */
    { 0x00, ... },  /* 0x21 '!' */
    /* ... 95 entries total ... */
};

const uint8_t *font8x16_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];
    return font_data[c - 0x20];
}
```

#### Fonctions principales

| Fonction | Signature | Description |
|---|---|---|
| `main` | `() → None` | Analyse de la CLI, validation, orchestration |
| `find_monospace_font` | `() → str\|None` | Recherche dans les chemins de polices système connus (Linux / macOS / Windows) |
| `find_best_font_size` | `(font_path, w, h) → int` | Parcourt les tailles de points de 6 à (h+10) et renvoie la plus grande qui permet au glyphe `M` de tenir dans la cellule cible |
| `render_font` | `(font_path, w, h) → list[list[int]]` | Rend les 95 caractères ; renvoie une liste de tableaux d'octets |
| `generate_c_files` | `(glyphs, w, h, output_dir) → None` | Écrit les fichiers `.h` et `.c` dans `output_dir` |

#### Utilisation

```bash
# Minimum: 8x16 font, output to current directory, auto-detect system font
python generate_font.py 8x16

# Specify output directory
python generate_font.py 8x16 ./main

# Use a specific TTF (recommended for CP437/DOS aesthetic)
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller font for compact UI areas
python generate_font.py 6x12 ./main

# Larger font
python generate_font.py 10x20 ./main --font /path/to/CustomMono.ttf
```

#### Contraintes de taille de cellule

| Dimension | Min | Max |
|---|---|---|
| Largeur | 4 px | 32 px |
| Hauteur | 6 px | 64 px |

#### Estimation de la mémoire flash

Pour la cellule courante `8x16` :
- `bytes_per_row` = ⌈8/8⌉ = 1
- `bytes_per_glyph` = 1 × 16 = 16 octets
- Total pour 95 caractères = **1 520 octets** (~1,5 Ko)

### `raw2png/snap2png.py` — Convertisseur d'instantanés RGB565

Décode les fichiers d'instantanés enregistrés par le sous-système `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` de l'application d'usine (voir [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)) et les convertit en images PNG standard sur l'hôte.

#### Format du fichier

```
Offset  Size   Content
------  ----   -----------------------------------------------
0       4 B    Image width  (uint32_t, little-endian)
4       4 B    Image height (uint32_t, little-endian)
8       W×H×2  Raw RGB565 pixels, row-major, no padding
```

#### Conversion RGB565 → RGB888

Chaque mot de 16 bits est découpé ainsi :

```
Bit 15..11  → Red   (5 bits) → scale to 8 bits: (r << 3) | (r >> 2)
Bit 10..5   → Green (6 bits) → scale to 8 bits: (g << 2) | (g >> 4)
Bit 4..0    → Blue  (5 bits) → scale to 8 bits: (b << 3) | (b >> 2)
```

#### Chaîne de conversion

```mermaid
flowchart TD
    RAW["snap*.raw\n(sur carte SD / copié sur PC)"] --> OPEN[Ouvrir le fichier]
    OPEN --> HDR["Lire l'en-tête :\nwidth  = uint32 LE\nheight = uint32 LE"]
    HDR --> DATA["Lire width x height x 2 octets\nDonnées brutes de pixels RGB565"]
    DATA --> WARN{Taille réelle\n== attendue ?}
    WARN -- Non --> WARNMSG[Afficher un avertissement\ncontinuer]
    WARN -- Oui --> CONV
    WARNMSG --> CONV

    CONV["Boucle pixels x,y :\noffset = y x W + x x 2\npixel  = uint16 LE\nrgb565_to_rgb888 pixel"]
    CONV --> IMG[Image Pillow RGB\nW x H]
    IMG --> SAVE["img.save output_path\nformat .png"]
    SAVE --> DONE([Terminé])
```

#### Fonctions principales

| Fonction | Signature | Description |
|---|---|---|
| `main` | `() → None` | Analyse des arguments de la CLI ; parcourt les fichiers d'entrée |
| `convert_raw_to_png` | `(raw_path, output_path=None) → None` | Lit l'en-tête, décode les pixels, enregistre le PNG |
| `rgb565_to_rgb888` | `(pixel: int) → tuple[int,int,int]` | Convertit une valeur RGB565 de 16 bits en un tuple R/G/B de 8 bits |

#### Utilisation

```bash
# Single file (output name derived automatically: snap000.raw → snap000.png)
python snap2png.py snap000.raw

# Wildcard batch conversion
python snap2png.py snap*.raw

# Custom output filename (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Matrice des dépendances

| Script | Stdlib Python | Tiers |
|---|---|---|
| `flash_all.py` | `argparse`, `glob`, `os`, `sys`, `subprocess` | `pyserial` (`serial.tools.list_ports`), `esptool` (subprocess) |
| `flash_factory.py` | `argparse`, `csv`, `glob`, `os`, `sys`, `subprocess` | `pyserial`, `esptool` |
| `generate_font.py` | `sys`, `os`, `pathlib` | `Pillow` (`PIL.Image`, `PIL.ImageDraw`, `PIL.ImageFont`) |
| `snap2png.py` | `argparse`, `struct`, `sys`, `pathlib` | `Pillow` (`PIL.Image`) |

Installer le tout en une seule fois :

```bash
pip install esptool pyserial Pillow
```

---

## Flux de travail d'usine typique

```mermaid
sequenceDiagram
    participant DEV as Développeur (hôte)
    participant TOOL as tools/
    participant BOARD as Carte ESP32-S3

    Note over DEV, BOARD: Étape 1 - Configuration initiale de la carte
    DEV->>TOOL: python flash_all.py --recovery
    TOOL->>BOARD: esptool: bootloader + partitions + factory.bin
    BOARD-->>DEV: Flash OK

    Note over DEV, BOARD: Étape 2 - Compiler et flasher le firmware principal
    DEV->>TOOL: python flash_all.py --fw build/firmware.bin
    TOOL->>BOARD: esptool: firmware @ 0x20000
    BOARD-->>DEV: Flash OK

    Note over DEV, BOARD: Étape 3 - Itérer uniquement sur l'application d'usine
    DEV->>TOOL: python flash_factory.py
    TOOL->>BOARD: esptool: factory.bin @ CSV offset
    BOARD-->>DEV: Flash OK

    Note over DEV, BOARD: Étape 4 - Capturer et inspecter un instantané d'affichage
    BOARD->>BOARD: gfx_snapshot_begin / snap_write enregistre snap000.raw sur la carte SD
    DEV->>TOOL: python snap2png.py snap000.raw
    TOOL-->>DEV: snap000.png (image PNG)

    Note over DEV, BOARD: Étape 5 - Régénérer la police d'affichage
    DEV->>TOOL: python generate_font.py 8x16 ./main
    TOOL-->>DEV: font8x16.c / font8x16.h
    DEV->>DEV: Recompiler le firmware
```

---

## Logique de détection automatique du port

Les deux scripts de flash utilisent la même heuristique de détection :

```mermaid
flowchart TD
    LIST[Lister tous les ports série\nserial.tools.list_ports.comports] --> ITER
    ITER[Parcourir les ports] --> KW{description ou manufacturer\ncontient CP210x / CH340 / CH910 /\nFTDI / USB Serial ?}
    KW -- Oui --> RETURN[Retourner ce port]
    KW -- Non --> NEXT{D'autres ports ?}
    NEXT -- Oui --> ITER
    NEXT -- Non --> FALLBACK[Retourner le premier port\nde la liste s'il y en a un]
    FALLBACK --> NONE{Un port disponible ?}
    NONE -- Non --> NULL[Retourner None\nerreur : utiliser --port]
```

---

## Modules liés

| Module | Relation |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Application d'usine parente |
| [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Consomme les sources C des polices ; produit des fichiers d'instantanés `.raw` |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage.md`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Montage/démontage de la carte SD utilisé par la capture d'instantanés |
| [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) | Package de support de la carte BSP pour le firmware de production |
| [`esp32s3_bzm_tft35_gt911_build_scripts.md`](esp32s3_bzm_tft35_gt911_build_scripts.md) | Scripts de variantes de build (distincts des outils de flash) |
| [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) | Outils équivalents pour la carte PiBot Pendant v1.0 |
| [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md) | Outils équivalents pour la carte 7″ 800×480 |
