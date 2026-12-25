---
title: "esp32s3_hmi43v3_factory_app_tools"
---

# esp32s3_hmi43v3_factory_app_tools

Outils de développement Python côté hôte pour l'application d'usine de l'**ESP32-S3 HMI 4.3" V3**. Ce module fournit quatre scripts qui couvrent l'ensemble du flux de travail d'usine : provisionnement initial de la carte, mises à jour du firmware, génération des polices d'affichage et débogage par captures d'écran. Tous les scripts s'exécutent sur le PC du développeur — aucun n'est compilé dans le firmware.

---

## Table des matières

1. [Contexte du module](#1-contexte-du-module)
2. [Aperçu des outils](#2-aperçu-des-outils)
3. [Architecture et relations entre composants](#3-architecture-et-relations-entre-composants)
4. [Référence des outils](#4-référence-des-outils)
   - [flash_all.py — Orchestration du flash complet](#41-flash_allpy--orchestration-du-flash-complet)
   - [flash_factory.py — Flash de la partition d'usine](#42-flash_factorypy--flash-de-la-partition-dusine)
   - [generate_font.py — Générateur de police bitmap](#43-generate_fontpy--générateur-de-police-bitmap)
   - [snap2png.py — Convertisseur de captures](#44-snap2pngpy--convertisseur-de-captures-décran)
5. [Flux de données et de processus](#5-flux-de-données-et-de-processus)
   - [Flux de travail de flash](#51-flux-de-travail-de-flashage)
   - [Pipeline de génération de police](#52-chaîne-de-génération-des-polices)
   - [Flux de travail de débogage par capture](#53-flux-de-travail-de-débogage-par-capture-décran)
6. [Prérequis et installation](#6-prérequis-et-installation)
7. [Exemples d'utilisation](#7-exemples-dutilisation)
8. [Modèle inter-cartes](#8-pattern-inter-cartes)

---

## 1. Contexte du module

Ce module se situe au niveau feuille de la hiérarchie de la carte `esp32s3_hmi43v3`, dans le sous-arbre de l'application d'usine :

```
Board_Support_Packages
└── esp32s3_hmi43v3
    ├── esp32s3_hmi43v3_bsp              ← LVGL BSP, RM68120 i80 display, GT911 touch
    ├── esp32s3_hmi43v3_build_scripts    ← build_one.py, variants, common
    └── esp32s3_hmi43v3_factory_app
        ├── esp32s3_hmi43v3_factory_app_main     ← app_main, menu, OTA restore
        ├── esp32s3_hmi43v3_factory_app_display  ← gfx.c, rm68120.c (raw renderer)
        ├── esp32s3_hmi43v3_factory_app_input    ← buttons, encoder, touch, buzzer
        ├── esp32s3_hmi43v3_factory_app_storage  ← sdcard mount/unmount
        └── esp32s3_hmi43v3_factory_app_tools    ← THIS MODULE (host-side tools)
```

**Relations principales avec les modules voisins :**

| Module voisin | Relation avec ce module |
|---|---|
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | `snap2png.py` convertit les fichiers bruts produits sur la carte par `gfx_snapshot_begin`, `gfx_snapshot_end` et `snap_write` |
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | `flash_all.py` provisionne la pile complète de firmware dont `app_main` a besoin ; `snap_find_next_number` nomme les fichiers bruts consommés par `snap2png.py` |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Les captures sont écrites sur la carte SD gérée par `sdcard_mount/unmount` ; les scripts de flash référencent le CSV de partition qui se trouve à côté du firmware |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | `generate_font.py` produit des tables de polices C consommées par `gfx_draw_char/string` dans le firmware d'usine compilé contre ce BSP |

---

## 2. Aperçu des outils

| Script | Emplacement | Objectif | Dépendance principale |
|---|---|---|---|
| `flash_all.py` | `Factory/tools/` | Provisionnement complet de la carte — flash de récupération, complet ou firmware uniquement | `esptool`, `pyserial` |
| `flash_factory.py` | `Factory/tools/` | Flash à usage unique de la partition d'usine avec offset détecté automatiquement | `esptool`, `pyserial` |
| `generate_font.py` | `Factory/tools/generate_font/` | Convertit une police TTF ou système en tableaux bitmap C pour l'application d'usine | `Pillow` |
| `snap2png.py` | `Factory/tools/raw2png/` | Convertit en PNG les fichiers de capture bruts RGB565 capturés sur la carte | `Pillow` |

Tous les scripts sont des exécutables autonomes (`#!/usr/bin/env python3`) et acceptent `--help`.

---

## 3. Architecture et relations entre composants

### 3.1 Graphe de dépendances du module

```mermaid
graph TD
    subgraph HOST["PC hôte du développeur"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]

        FA -->|invoque| ET[esptool]
        FA -->|recherche de port| PS[pyserial]
        FF -->|invoque| ET
        FF -->|recherche de port| PS
        GF -->|rendu d'image| PIL[Pillow / PIL]
        S2P -->|sortie image| PIL

        FA -->|analyse| CSV[partitions*.csv]
        FF -->|analyse| CSV
    end

    subgraph BOARD["ESP32-S3 HMI 4.3 V3"]
        BL[bootloader.bin]
        PT[partitions.bin]
        FCT[factory.bin]
        FW[firmware.bin]
        SNAP[Carte SD : snapXXX.raw]
    end

    subgraph FW_SRC["Source du firmware d'usine"]
        GFX[gfx.c - gfx_draw_char / gfx_draw_string]
        SNAP_SRC[gfx.c - gfx_snapshot_begin / snap_write]
    end

    FA -->|write_flash| BL
    FA -->|write_flash| PT
    FA -->|write_flash| FCT
    FA -->|write_flash| FW
    FF -->|write_flash| FCT

    GF -->|génère| FONT_C[fontWxH.c / fontWxH.h]
    FONT_C -->|compilé dans| FCT
    FONT_C -.->|consommé par| GFX

    SNAP_SRC -.->|écrit les pixels bruts sur la carte SD| SNAP
    SNAP -->|lecture par l'hôte| S2P
    S2P -->|produit| PNG[screenshot.png]
```

### 3.2 Carte des adresses de flash

L'offset de la partition factory n'est **pas codé en dur** dans les scripts — il est découvert en analysant `partitions*.csv`. La constante `0x7A0000` n'est utilisée qu'en dernier recours.

```
ESP32-S3 Flash (8 MB layout)
────────────────────────────────────────────────────
0x0000_0000   Reserved
0x0000_1000   Bootloader          ← bootloader.bin
0x0000_C000   Partition Table     ← partitions.bin
0x0001_0000   OTA Data (otadata)
0x0002_0000   OTA app0 slot       ← firmware.bin
0x0066_0000   Flash FS (LittleFS / FAT)
0x007A_0000+  Factory Recovery    ← factory.bin  (auto-detected)
────────────────────────────────────────────────────
```

### 3.3 Aperçu des interactions entre composants

```mermaid
graph LR
    subgraph tools["esp32s3_hmi43v3_factory_app_tools  (host-side only)"]
        direction TB
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    DEV((Developer)) --> FA
    DEV --> FF
    DEV --> GF
    DEV --> S2P

    FA -->|Serial UART| CHIP[ESP32-S3 Chip]
    FF -->|Serial UART| CHIP

    GF -->|C source files| BUILD[idf.py build]
    BUILD -->|embeds font table| FCT[factory.bin]
    FA -->|flashes factory.bin| FCT

    CHIP -->|gfx_snapshot writes .raw| SD[SD Card]
    SD -->|developer copies to PC| S2P
    S2P -->|PNG| DEV
```

---

## 4. Référence des outils

### 4.1 `flash_all.py` — Orchestration du flash complet

**Chemin :** `boards/esp32s3_hmi43v3/Factory/tools/flash_all.py`

Le script de provisionnement principal. Il gère trois modes de flash mutuellement exclusifs, sélectionnés au moyen d'un groupe d'arguments obligatoire. Tous les fichiers binaires sont validés avant le début de toute opération de flash afin d'éviter les écritures partielles.

#### Modes

| Indicateur | Binaires écrits | Cas d'usage |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | Première installation de la carte ou récupération d'un état OTA corrompu |
| `--full --fw FILE` | bootloader + partitions + factory + firmware | Installation propre complète avec image d'usine et firmware de production |
| `--fw FILE` | firmware uniquement → `app0` à `0x20000` | Reflash rapide du firmware seul pendant les itérations de développement |

#### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Analyse des arguments, répartition du mode, vérifications préalables des fichiers, résolution du port, propagation du code de sortie |
| `flash(port, baud, files)` | Construit la commande `esptool write_flash` à partir d'une liste de tuples `(offset, path)` ; exécutée via `subprocess.run(check=True)` |
| `find_factory_offset()` | Analyse les glob `partitions*.csv` pour localiser l'entrée factory ; renvoie `"0x7A0000"` si aucun CSV n'est trouvé |
| `find_esp32_port()` | Parcourt `serial.tools.list_ports` à la recherche d'adaptateurs CP210x / CH340 / FTDI ; se rabat sur le premier port disponible |
| `check_file(path, name)` | Valide l'existence du fichier et affiche sa taille ; appelée pour tous les binaires avant le début du flash |

#### Adresses de flash fixes

```python
BOOTLOADER_OFFSET = "0x1000"   # Custom bootloader (44 KB reserved)
PARTITIONS_OFFSET = "0xC000"   # Compiled partition table
APP0_OFFSET       = "0x20000"  # OTA app0 slot (firmware)
# Factory offset is read dynamically from partitions*.csv
```

#### Arborescence du répertoire d'installation

```
Factory/tools/installer/
├── bootloader.bin     # Pre-built custom bootloader binary
├── partitions.bin     # Compiled partition table binary
└── factory.bin        # Factory recovery application binary
```

#### Référence CLI

```
flash_all.py [--port PORT] [--baud BAUD]
             { --recovery | --full | --fw FILE }
             [--fw-file FILE]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --recovery      Flash bootloader + partitions + factory
  --full          Flash all four binaries (requires --fw-file or --fw)
  --fw FILE       Flash firmware binary only (to app0)
  --fw-file FILE  Firmware path for use alongside --full
```

---

### 4.2 `flash_factory.py` — Flash de la partition d'usine

**Chemin :** `boards/esp32s3_hmi43v3/Factory/tools/flash_factory.py`

Un script spécialisé pour refletter uniquement la partition de récupération d'usine. Utile lorsque le bootloader et le firmware principal sont déjà installés et que seule l'image de récupération doit être mise à jour.

#### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Analyse des arguments, vérification de l'existence du binaire, résolution de l'offset, appel d'esptool |
| `find_factory_offset()` | Même logique d'analyse du CSV que `flash_all.py` ; explore la liste de glob `PARTITION_CSV_PATTERNS` |
| `find_esp32_port()` | Détection automatique identique à `flash_all.py` |

#### Comparaison avec `flash_all.py`

| Aspect | `flash_all.py` | `flash_factory.py` |
|---|---|---|
| Périmètre | Multi-binaires, multi-modes | Binaire unique (factory uniquement) |
| Sélection du mode | Indicateur de mode obligatoire | Flashe toujours la factory |
| Remplacement de l'offset | Non pris en charge | Indicateur `--offset` disponible |
| Remplacement du chemin du binaire | Non pris en charge | Indicateur `--bin` disponible |

#### Référence CLI

```
flash_factory.py [--port PORT] [--baud BAUD] [--bin FILE] [--offset OFFSET]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --bin, -b       Factory binary path (default: installer/factory.bin)
  --offset, -o    Flash offset (auto-detected from CSV if omitted)
```

---

### 4.3 `generate_font.py` — Générateur de police bitmap

**Chemin :** `boards/esp32s3_hmi43v3/Factory/tools/generate_font/generate_font.py`

Convertit une police TrueType monospace, à une taille de cellule cible en pixels, en deux fichiers source C. Le résultat est compilé directement dans le firmware d'usine et fournit les bitmaps de caractères consommés par `gfx_draw_char()` et `gfx_draw_string()` dans [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md).

#### Couverture des caractères

- Plage ASCII imprimable : de `0x20` (espace) à `0x7E` (tilde) — 95 caractères
- 1 bit par pixel, **MSB = pixel le plus à gauche**
- Ordre ligne par ligne : `bytes_per_row = (width + 7) / 8`
- Occupation totale du flash : `95 × bytes_per_row × height` octets

#### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Analyse la CLI `WxH [output_dir] [--font path]` ; valide les limites de taille (largeur 4–32, hauteur 6–64) ; orchestre le pipeline |
| `find_monospace_font()` | Explore les chemins de polices système connus sous Linux, macOS et Windows |
| `find_best_font_size(font_path, w, h)` | Incrémente les tailles de points et renvoie la plus grande qui tient dans la cellule cible sans écrêtage |
| `render_font(font_path, w, h)` | Convertit les 95 glyphes en images Pillow ; aligne les lignes de base globalement sur l'ensemble du jeu de caractères ; applique un seuil de 127 aux pixels ; emballe les bits en commençant par le MSB dans des tableaux d'octets |
| `generate_c_files(glyphs, w, h, output_dir)` | Écrit `fontWxH.h` (constantes + déclaration de `get_glyph`) et `fontWxH.c` (tableau 2D statique + implémentation de l'accèsseur) |

#### API générée

```c
/* fontWxH.h --------------------------------------------------------- */
#pragma once
#include <stdint.h>

#define FONT_WIDTH          W           /* cell width in pixels            */
#define FONT_HEIGHT         H           /* cell height in pixels           */
#define FONT_BYTES_PER_ROW  ((W+7)/8)   /* bytes per pixel row             */

/**
 * Get glyph data for an ASCII character.
 * @param c  ASCII character in [0x20, 0x7E]
 * @return   Pointer to FONT_BYTES_PER_ROW * FONT_HEIGHT bytes (read-only).
 *           For c outside the range, returns the space glyph (index 0).
 */
const uint8_t *fontWxH_get_glyph(char c);
```

#### Police recommandée

Pour une esthétique CP437/DOS correspondant au style visuel de l'application d'usine, utilisez **Perfect DOS VGA 437** (gratuite, licence zero-width) :
- Téléchargement : https://www.dafont.com/perfect-dos-vga-437.font
- Optimal aux multiples de 8 : `8x16`, `16x32`, `24x48`

#### Référence CLI

```
generate_font.py <WxH> [output_dir] [--font path/to/font.ttf]

  WxH          Cell size (e.g. 8x16); width 4–32, height 6–64
  output_dir   Destination for .c/.h output (default: current directory)
  --font       Path to TrueType font file (system font auto-detected if omitted)
```

---

### 4.4 `snap2png.py` — Convertisseur de captures d'écran

**Chemin:** `boards/esp32s3_hmi43v3/Factory/tools/raw2png/snap2png.py`

Convertit les fichiers binaires de capture RGB565 bruts produits par l'application d'usine de la carte en fichiers PNG standard pour le débogage visuel.

#### Format de fichier brut

```
Offset   Size      Type       Description
─────────────────────────────────────────────────────────────
0        4 bytes   uint32_t   Image width  (little-endian)
4        4 bytes   uint32_t   Image height (little-endian)
8        W×H×2     uint16_t[] Pixel data, RGB565, row-major, little-endian
```

Les fichiers de capture sont écrits sur la carte SD par `gfx_snapshot_begin()`, `gfx_snapshot_is_capturing()` et `snap_write()` dans [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md). La nomination des fichiers (`snap000.raw`, `snap001.raw`, …) est gérée par `snap_find_next_number()` dans [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md).

#### Conversion RGB565 → RGB888

```python
r = (pixel >> 11) & 0x1F        # extract 5-bit red
g = (pixel >>  5) & 0x3F        # extract 6-bit green
b =  pixel        & 0x1F        # extract 5-bit blue

r = (r << 3) | (r >> 2)         # scale 5-bit → 8-bit
g = (g << 2) | (g >> 4)         # scale 6-bit → 8-bit
b = (b << 3) | (b >> 2)         # scale 5-bit → 8-bit
```

#### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Analyse des arguments ; impose la contrainte d'un seul fichier lorsque `-o` est utilisé ; parcourt la liste des fichiers |
| `convert_raw_to_png(raw_path, output_path)` | Lit l'en-tête de 8 octets, alloue un `PIL.Image`, appelle `rgb565_to_rgb888` pour chaque pixel, enregistre le PNG |
| `rgb565_to_rgb888(pixel)` | Extraction des canaux par décalage de bits et mise à l'échelle 5/6→8 bits |

#### Référence CLI

```
snap2png.py FILE [FILE ...] [-o OUTPUT]

  FILE        One or more .raw snapshot files (glob-friendly)
  -o OUTPUT   Output PNG filename (only valid with a single input file)
```

---

## 5. Flux de données et de processus

### 5.1 Flux de travail de flashage

```mermaid
flowchart TD
    START([Le développeur lance flash_all.py]) --> MODE{Mode ?}

    MODE -->|--recovery| R1[Vérifier installer/\nbootloader + partitions + factory]
    MODE -->|--full| F1[Vérifier les 4 binaires]
    MODE -->|--fw FILE| FW1[Vérifier uniquement le firmware FILE]

    R1 --> PORT[Résoudre le port série\nauto-détection ou --port]
    F1 --> PORT
    FW1 --> PORT

    PORT --> CSV{partitions*.csv\ntrouvé ?}
    CSV -->|oui| PARSE[Analyser le CSV pour\nobtenir l'offset de la partition factory]
    CSV -->|non| FALLBACK[Utiliser l'offset de secours\n0x7A0000]

    PARSE --> BUILD_CMD[Construire la commande\nesptool write_flash]
    FALLBACK --> BUILD_CMD

    BUILD_CMD --> FLASH[subprocess: esptool write_flash]
    FLASH -->|exit 0| RESET[Hard reset de la carte]
    FLASH -->|exit non-zero| ERR([Sortie non nulle])

    RESET --> END([Carte avec le nouveau firmware])
```

### 5.2 Chaîne de génération des polices

```mermaid
flowchart LR
    DEV([Developer]) -->|python generate_font.py 8x16 ./main| PARSE[Parse WxH + args]

    PARSE --> FONT_Q{--font\nprovided?}
    FONT_Q -->|yes| LOAD_TTF[Load specified TTF]
    FONT_Q -->|no| SCAN[find_monospace_font\nSystem path scan]

    LOAD_TTF --> SIZE[find_best_font_size\nIterate pt sizes until cell overflows]
    SCAN --> SIZE

    SIZE --> RENDER["render_font\nPillow: render 95 glyphs\nGlobal baseline alignment\nThreshold at 127\nBit-pack MSB-first"]

    RENDER --> GEN_C[generate_c_files]
    GEN_C --> H[font8x16.h\nconstants + get_glyph decl]
    GEN_C --> C[font8x16.c\nstatic 2D uint8_t array\nget_glyph accessor]

    H --> BUILD[idf.py build factory firmware]
    C --> BUILD

    BUILD --> BIN[factory.bin]
    BIN --> FLASH[flash_all.py --recovery]
    FLASH --> BOARD([Board: gfx_draw_char\ncalls fontWxH_get_glyph])
```

### 5.3 Flux de travail de débogage par capture d'écran

```mermaid
sequenceDiagram
    participant Developer
    participant FactoryApp as Application d'usine (sur la carte)
    participant SD as Carte SD
    participant PC as PC hôte
    participant snap2png as snap2png.py

    Developer->>FactoryApp: Naviguer jusqu'à l'élément de menu de capture
    FactoryApp->>FactoryApp: snap_find_next_number() → "snap003"
    FactoryApp->>FactoryApp: gfx_snapshot_begin()
    Note over FactoryApp: gfx_snapshot_is_capturing() == true<br/>Chaque appel à gfx_flush() invoque snap_write()
    FactoryApp->>SD: Écrire snap003.raw<br/>[4B width][4B height][RGB565 pixels]
    FactoryApp->>FactoryApp: gfx_snapshot_end()

    Developer->>SD: Retirer la carte SD / la monter via un lecteur de cartes
    SD->>PC: Copier snap003.raw vers l'hôte

    Developer->>snap2png: python snap2png.py snap003.raw
    snap2png->>snap2png: Lire l'en-tête de 8 octets → width, height
    snap2png->>snap2png: Lire les données de pixels width × height × 2 octets
    snap2png->>snap2png: rgb565_to_rgb888() pour chaque pixel
    snap2png->>PC: Enregistrer snap003.png (PNG RGB888 standard)
    PC->>Developer: Consulter la capture dans n'importe quel visualiseur d'images
```

---

## 6. Prérequis et installation

Tous les outils nécessitent **Python 3.7+**. Installez les paquets requis :

```bash
pip install esptool pyserial Pillow
```

| Package | Version minimale | Utilisé par |
|---|---|---|
| `esptool` | ≥ 4.x | `flash_all.py`, `flash_factory.py` |
| `pyserial` | ≥ 3.x | `flash_all.py`, `flash_factory.py` (auto-détection du port) |
| `Pillow` | ≥ 9.x | `generate_font.py`, `snap2png.py` |

> **Environnement virtuel ESP-IDF:** Les deux scripts de flashage invoquent esptool via `sys.executable -m esptool`, ils fonctionnent donc dans le venv Python d'ESP-IDF sans installation séparée lorsque `idf.py` est déjà configuré.

---

## 7. Exemples d'utilisation

### Provisionnement initial de la carte

```bash
cd boards/esp32s3_hmi43v3/Factory/tools

# Auto-detect port — flash bootloader + partition table + factory recovery
python flash_all.py --recovery

# Specify port explicitly (Linux / Windows)
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

### Flashage complet de production

```bash
# Flash all four binaries in one operation
python flash_all.py --full --fw ../../../../build/firmware.bin --port COM5
```

### Itération de développement — firmware uniquement

```bash
# Re-flash only the application after idf.py build (fastest path)
python flash_all.py --fw ../../../../build/firmware.bin
```

### Actualiser uniquement la partition de recovery d'usine

```bash
# Update factory.bin without touching the bootloader or OTA firmware
python flash_factory.py --bin installer/factory.bin --port /dev/ttyACM0

# Manual offset override (bypasses CSV parsing)
python flash_factory.py --offset 0x7A0000
```

### Générer une police bitmap pour l'affichage de l'application d'usine

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/generate_font

# Auto-detect a system monospace font, write C files to ../main/
python generate_font.py 8x16 ../main

# Use Perfect DOS VGA 437 for a CP437 DOS look
python generate_font.py 8x16 ../main --font "Perfect DOS VGA 437.ttf"

# Generate a larger cell for higher-resolution panels
python generate_font.py 12x24 ../main --font /path/to/MyMono.ttf
```

> Les fichiers `font8x16.c` et `font8x16.h` générés doivent être ajoutés à la liste des sources du `CMakeLists.txt` de l'application d'usine avant de reconstruire.

### Convertir les captures d'écran de la carte en PNG

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/raw2png

# Single file (produces snap000.png in the same directory)
python snap2png.py snap000.raw

# Batch convert all snapshots copied from the SD card
python snap2png.py snap*.raw

# Save to a custom filename
python snap2png.py snap001.raw -o before_update.png
```

---

## 8. Pattern inter-cartes

L'organisation des outils en quatre scripts est un **pattern standardisé** répliqué sur toutes les cartes avec support d'usine dans ce dépôt. Les scripts sont fonctionnellement identiques d'une carte à l'autre ; seuls le CSV de la table de partitions (qui détermine l'offset d'usine auto-détecté) et le pilote d'affichage lié diffèrent.

| Carte | Module d'outils |
|---|---|
| `pibot_pendant_v1_0` | [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) |
| `esp32s3_8048s070c` | [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) |
| `esp32s3_bzm_tft35_gt911` | [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) |
| `esp32s3_zx3d50ce02s_usrc_4832` | [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) |

**Les différences propres à une carte se limitent à:**
- Le pilote d'affichage que l'application d'usine lie (RM68120 i80 pour cette carte contre ST7796 SPI, ST7262 RGB ou ILI9341 SPI sur les autres)
- Le CSV de la table de partitions, qui détermine l'offset de la partition d'usine auto-détecté
- La couche de support de carte BSP utilisée à l'exécution du firmware

---

*Voir aussi:*
- [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) — rendu d'affichage brut et capture de snapshot (contrepartie côté carte de `snap2png.py`)
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — boucle principale de l'application d'usine, système de menus, restauration OTA
- [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) — pilotes des boutons, encodeur, tactile, buzzer
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — montage/démontage de la carte SD (stockage des snapshots)
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — support de carte : pilote RM68120 i80, intégration LVGL
