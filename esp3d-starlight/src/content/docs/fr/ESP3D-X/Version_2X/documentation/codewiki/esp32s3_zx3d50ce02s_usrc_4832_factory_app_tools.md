---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Outils de l'application d'usine"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Outils de l'application d'usine

## Introduction

Ce module fournit les **outils Python côté hôte** inclus avec l'application d'usine pour la carte ESP32-S3 ZX3D50CE02S USRC 4832. Tous les scripts s'exécutent sur un PC de développement (et non sur l'appareil) et couvrent l'ensemble du flux de travail de production et de développement : flasher le firmware, générer des polices bitmap intégrées et convertir les captures d'écran de l'appareil en images PNG consultables.

Les quatre outils se trouvent sous :

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py               # Multi-mode flash orchestrator
├── flash_factory.py           # Single-partition factory flash
├── generate_font/
│   └── generate_font.py       # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py            # RGB565 snapshot → PNG converter
```

Ils complètent le firmware d'usine décrit dans [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) et sont structurellement identiques aux outils livrés avec toutes les autres cartes du dépôt (par ex. `pibot_pendant_v1_0`, `esp32s3_8048s070c`, `esp32s3_hmi43v3`).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "PC hôte"
        FA["flash_all.py\n(flash multi-mode)"]
        FF["flash_factory.py\n(partition d'usine uniquement)"]
        GF["generate_font.py\n(générateur de police bitmap)"]
        S2P["snap2png.py\n(RGB565 → PNG)"]
    end

    subgraph "Dépendances"
        ESP["esptool\n(pip install esptool)"]
        PIL["Pillow / PIL\n(pip install Pillow)"]
        SER["pyserial\n(serial.tools.list_ports)"]
        CSV["partitions*.csv\n(table de partition)"]
    end

    subgraph "Périphérique cible (ESP32-S3)"
        BL["Bootloader\n0x1000"]
        PT["Table de partition\n0xC000"]
        APP0["app0 / firmware\n0x20000"]
        FACT["Partition d'usine\n(offset détecté automatiquement)"]
    end

    subgraph "Artefacts de sortie"
        CNH["fontWxH.c / .h\n(incorporé dans le firmware)"]
        PNG["snap000.png …\n(examen visuel)"]
    end

    FA --> ESP
    FA --> SER
    FA --> CSV
    FF --> ESP
    FF --> SER
    FF --> CSV
    GF --> PIL
    S2P --> PIL

    FA -->|"write_flash"| BL
    FA -->|"write_flash"| PT
    FA -->|"write_flash"| FACT
    FA -->|"write_flash"| APP0
    FF -->|"write_flash"| FACT
    GF --> CNH
    S2P --> PNG
```

---

## Détails du composant

### 1. `flash_all.py` — Orchestrateur de flash multi-modes

Le point d'entrée principal du flashage. Il couvre trois modes mutuellement exclusifs, prenant en charge tout, de la mise en place initiale en production à l'itération quotidienne du firmware.

#### Modes

| Option | Écrit dans l'appareil |
|------|-----------------|
| `--recovery` | bootloader + table de partitions + application d'usine |
| `--full --fw <bin>` | bootloader + table de partitions + application d'usine + firmware |
| `--fw <bin>` | firmware uniquement → `app0` à `0x20000` |

#### Carte des adresses de flash

```
0x00000  ┌─────────────────────┐
0x01000  │   Bootloader        │  ← BOOTLOADER_OFFSET
         │                     │
0x0C000  ├─────────────────────┤
         │   Partition Table   │  ← PARTITIONS_OFFSET
0x20000  ├─────────────────────┤
         │   app0 (firmware)   │  ← APP0_OFFSET
         │                     │
         │       …             │
  auto   ├─────────────────────┤
         │   Factory App       │  ← from partitions*.csv
         └─────────────────────┘
```

L'offset de la partition d'usine n'est **pas codé en dur** : `find_factory_offset()` analyse les fichiers `partitions*.csv` par rapport au répertoire de travail et extrait la ligne de sous-type `factory`, avec repli sur `0x7A0000` (valeur par défaut de l'agencement 8 MB) si aucun fichier CSV n'est trouvé.

#### Détection automatique du port

`find_esp32_port()` interroge tous les ports COM/série disponibles via `serial.tools.list_ports` et les compare aux mots-clés connus des puces USB-UART ESP32 (`CP210x`, `CH340`, `CH910x`, `FTDI`). Le premier port correspondant est sélectionné ; si aucun ne correspond, le premier port disponible en ordre lexicographique est utilisé en dernier recours.

#### Flux d'exécution

```mermaid
flowchart TD
    A([Start]) --> B{Parse args}
    B -->|--recovery| C[Collect:\nbootloader\npartitions\nfactory]
    B -->|--full + --fw| D[Collect:\nbootloader\npartitions\nfactory\nfirmware]
    B -->|--fw FILE| E[Collect:\nfirmware only]

    C --> F[find_factory_offset from CSV]
    D --> F
    F --> G[find_esp32_port auto-detect]
    E --> G

    G --> H{check_file\nfor each binary}
    H -->|missing| X([Exit 1])
    H -->|all OK| I[flash via esptool subprocess]
    I -->|success| Z([Done])
    I -->|CalledProcessError| X
    I -->|FileNotFoundError esptool| X
```

#### Exemples d'utilisation

```bash
# First-time production setup
python flash_all.py --recovery

# Specify port explicitly
python flash_all.py --recovery --port COM3

# Complete flash (production + firmware)
python flash_all.py --full --fw build/pibot_pendant.bin

# Development iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin
```

---

### 2. `flash_factory.py` — Flash de la partition d'usine

Un script spécialisé pour mettre à jour **uniquement** la partition de récupération d'usine sur un appareil déjà configuré. Utile lorsque le firmware de production a été mis à jour et qu'une nouvelle image d'usine est nécessaire sans perturber le reste de la flash.

Partage la même logique que `flash_all.py` avec `find_factory_offset()` et `find_esp32_port()`, et appelle `esptool` directement via `subprocess`.

#### Déroulement de l'exécution

```mermaid
flowchart TD
    A([Début]) --> B{Vérifier que le\nbinaire existe}
    B -->|absent| X([Sortie 1])
    B -->|trouvé| C{Offset fourni\nou détection auto ?}
    C -->|--offset given| D[Utiliser l'offset manuel]
    C -->|détection auto| E[find_factory_offset\nanalyser les fichiers CSV]
    E -->|trouvé| D
    E -->|non trouvé| X
    D --> F{Port fourni\nou détection auto ?}
    F -->|--port given| G[Utiliser le port fourni]
    F -->|détection auto| H[find_esp32_port]
    H -->|trouvé| G
    H -->|non trouvé| X
    G --> I[esptool write_flash\noffset + binaire]
    I -->|succès| Z([Terminé])
    I -->|erreur| X
```

#### Exemples d'utilisation

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and manual offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

---

### 3. `generate_font/generate_font.py` — Générateur de police bitmap

Génère une **police bitmap 1 bit par pixel** sous forme de fichiers source C prêts à compiler (`.c` + `.h`) à intégrer dans le firmware d'usine. Il s'agit de la police utilisée par la couche d'affichage brute de l'application d'usine (voir [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)).

#### Format de la police

- **Couverture** : plage ASCII imprimable de `0x20` (espace) à `0x7E` (tilde) — 95 caractères
- **Encodage** : 1 bit par pixel, MSB = pixel le plus à gauche, regroupé en `(width + 7) / 8` octets par ligne
- **Stockage** : `bytes_per_row × height × 95` octets au total dans la flash

```
Glyph layout for 8×16 font:
  byte 0: row 0, pixels 7-0
  byte 1: row 1, pixels 7-0
  …
  byte 15: row 15, pixels 7-0

Access: font8x16_get_glyph('A')  → const uint8_t* (16 bytes)
```

#### Chaîne de rendu

```mermaid
flowchart LR
    A[Police TTF\nou police système] --> B[Pillow\nImageFont.truetype]
    B --> C[Trouver la meilleure\ntaille de point\nadaptée à WxH]
    C --> D[Mesurer toutes les\nmétriques de glyphes]
    D --> E[Calculer le y_offset\nglobal pour une\nligne de base cohérente]
    E --> F[Convertir chaque\ncaractère ASCII\nen image de niveaux de gris]
    F --> G[Seuil à 127\n→ bitmap 1 bit]
    G --> H[Emballer les bits\nMSB en premier\noctets par ligne]
    H --> I[fontWxH.c\nfontWxH.h]
```

#### Algorithme d'alignement vertical

Plutôt que d'aligner chaque glyphe indépendamment (ce qui provoque une incohérence visuelle), le générateur :
1. Parcourt tous les caractères pour déterminer le `max_top` global (ascendant le plus haut) et le `max_bottom` (descendant le plus bas).
2. Calcule un seul `y_offset` qui centre verticalement l'ensemble des glyphes dans la hauteur de cellule cible.
3. Utilise ce même décalage pour les 95 caractères, garantissant une ligne de base cohérente dans toute la police générée.

#### Priorité de recherche des polices

1. `--font path/to/font.ttf` (explicit)
2. Polices monospace système recherchées dans l'ordre :
   - Linux : DejaVu Sans Mono, Liberation Mono
   - macOS : Menlo, Monaco, Courier New
   - Windows : Consolas, Courier New, Lucida Console

#### Generated API

```c
/* fontWxH.h */
#define FONT_WIDTH           W
#define FONT_HEIGHT          H
#define FONT_BYTES_PER_ROW   ((W + 7) / 8)

const uint8_t *fontWxH_get_glyph(char c);
/* Returns FONT_BYTES_PER_ROW * FONT_HEIGHT bytes.
   Characters outside 0x20-0x7E return the space glyph. */
```

#### Exemples d'utilisation

```bash
# 8×16 font, output to current directory
python generate_font.py 8x16 .

# 8×16 with DOS-style CP437 font
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# 6×12 compact font
python generate_font.py 6x12 ./main

# 10×20 larger font with custom TTF
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

#### Référence d'utilisation de la flash

| Taille | Octets/glyphe | Total (95 caractères) |
|------|-------------|------------------|
| 6×12 | 12 | 1,140 octets |
| 8×16 | 16 | 1,520 octets |
| 10×20 | 30 | 2,850 octets |
| 12×24 | 36 | 3,420 octets |

---

### 4. `raw2png/snap2png.py` — Convertisseur de captures RGB565

Convertit les captures d'écran brutes produites par l'application d'usine (voir `gfx_snapshot_begin` / `gfx_snapshot_end` dans [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)) en images PNG standard pour l'inspection visuelle et le débogage.

#### Format du fichier brut

```
Offset  Size  Description
──────  ────  ─────────────────────────────────────
0x00    4     Width  (uint32_t, little-endian)
0x04    4     Height (uint32_t, little-endian)
0x08    W×H×2 Raw RGB565 pixels, row-major order
```

#### Conversion RGB565 → RGB888

```
RGB565 bit layout:  RRRRR GGGGGG BBBBB

R8 = (R5 << 3) | (R5 >> 2)   — scale 0-31 → 0-255
G8 = (G6 << 2) | (G6 >> 4)   — scale 0-63 → 0-255
B8 = (B5 << 3) | (B5 >> 2)   — scale 0-31 → 0-255
```

L'extension des bits réplique les bits les plus significatifs dans les bits de poids faible libérés, ce qui donne une mise à l'échelle de la luminosité précise sur toute la plage 8 bits.

#### Déroulement de la conversion

```mermaid
flowchart LR
    A[snap000.raw\n…snapNNN.raw] --> B[Lire l'en-tête de 8 octets\nlargeur × hauteur]
    B --> C[Lire W×H×2 octets\ndonnées de pixels]
    C --> D[Pour chaque pixel :\nRGB565 → RGB888]
    D --> E[PIL Image.new RGB\npixel par pixel]
    E --> F[img.save .png]
    F --> G[snap000.png\n…snapNNN.png]
```

#### Exemples d'utilisation

```bash
# Convert single file (output: snap000.png)
python snap2png.py snap000.raw

# Convert all raw files in directory
python snap2png.py snap*.raw

# Convert single file with custom output name
python snap2png.py snap000.raw -o screenshot.png

# Process specific range
python snap2png.py snap00?.raw
```

---

## Dépendances du module

```mermaid
graph LR
    subgraph "Ce module - Outils d'usine"
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font.py"]
        S2P["snap2png.py"]
    end

    subgraph "Paquets Python (pip)"
        ESP["esptool"]
        PIL["Pillow"]
        PSer["pyserial"]
    end

    subgraph "Entrées de fichiers"
        CSV["partitions*.csv"]
        INST["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
        RAW["*.raw captures\n(depuis l'appareil)"]
        TTF["*.ttf fichier de police\n(facultatif)"]
    end

    subgraph "Modules voisins"
        DISP["[Module d'affichage]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display"]
        STOR["[Module de stockage]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_storage"]
        MAIN["[Module principal]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_main"]
    end

    FA --> ESP
    FA --> PSer
    FA --> CSV
    FA --> INST
    FF --> ESP
    FF --> PSer
    FF --> CSV
    GF --> PIL
    GF --> TTF
    S2P --> PIL
    S2P --> RAW

    DISP -.->|"gfx_snapshot_begin/end\ngénère des fichiers .raw"| S2P
    DISP -.->|"utilise les données de police\ngénérées par"| GF
    STOR -.->|"la carte SD stocke les captures\n.raw"| S2P
    MAIN -.->|"binaire d'usine\nflashé par"| FA
```

## Intégration au flux de travail

### Production / Flash initial

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant Script as flash_all.py
    participant Tool as esptool
    participant Board as Carte ESP32-S3

    Dev->>Script: python flash_all.py --recovery
    Script->>Script: find_factory_offset() → analyse du CSV
    Script->>Script: find_esp32_port() → analyse des ports USB
    Script->>Script: check_file() × 3 (bootloader, partitions, factory)
    Script->>Tool: esptool write_flash\n0x1000 bootloader.bin\n0xC000 partitions.bin\n<offset> factory.bin
    Tool->>Board: effacement + programmation des secteurs de flash
    Board-->>Tool: ACK
    Tool-->>Script: exit 0
    Script-->>Dev: Flash réussi !
```

### Cycle de développement du firmware

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant Build as idf.py build
    participant Script as flash_all.py
    participant Board as ESP32-S3 Board

    Dev->>Build: idf.py build
    Build-->>Dev: build/app.bin
    Dev->>Script: python flash_all.py --fw build/app.bin
    Script->>Script: find_esp32_port()
    Script->>Script: check_file(app.bin)
    Script->>Board: esptool write_flash 0x20000 app.bin
    Board-->>Script: done
    Script-->>Dev: Flash successful!
```

### Flux de débogage par instantané

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant Board as Carte ESP32-S3
    participant SD as Carte SD
    participant Script as snap2png.py

    note over Board: Application d'usine en cours d'exécution\nInstantané déclenché par le menu
    Board->>SD: Écriture de snap000.raw\n(4B de largeur + 4B de hauteur + pixels RGB565)
    Dev->>SD: Copie de snap*.raw vers le PC
    Dev->>Script: python snap2png.py snap*.raw
    Script->>Script: Analyse de l'en-tête → W×H
    Script->>Script: RGB565 → RGB888 par pixel
    Script-->>Dev: snap000.png … (images visualisables)
```

### Flux de génération de police de caractères

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant Script as generate_font.py
    participant Firmware as Factory Firmware (gfx.c)

    Dev->>Script: python generate_font.py 8x16 ./main
    Script->>Script: Locate system monospace font
    Script->>Script: find_best_font_size() → point size
    Script->>Script: Compute global y_offset (baseline align)
    Script->>Script: Render 95 ASCII glyphs\nto 1-bit bitmaps
    Script-->>Dev: font8x16.c + font8x16.h
    Dev->>Firmware: Include font8x16.h in gfx.c\nCall font8x16_get_glyph(c)
    Firmware->>Firmware: Render text using bitmap data
```

---

## Applicabilité inter-cartes

Ce module d'outils est en pratique **indépendant de la carte**. Des scripts identiques (mêmes fonctions, même logique) sont présents dans le répertoire d'outils Factory de chaque carte :

| Carte | Module d'outils |
|-------|-------------|
| pibot_pendant_v1_0 | `pibot_pendant_v1_0_factory_app_tools` |
| esp32s3_8048s070c | `esp32s3_8048s070c_factory_app_tools` |
| esp32s3_bzm_tft35_gt911 | `esp32s3_bzm_tft35_gt911_factory_app_tools` |
| esp32s3_hmi43v3 | `esp32s3_hmi43v3_factory_app_tools` |
| esp32s3_zx3d50ce02s_usrc_4832 | **ce module** |

Le seul élément spécifique à la carte est le **décalage de la partition d'usine**, qui est toujours dérivé à l'exécution à partir du fichier `partitions*.csv` de la carte — aucune valeur codée en dur n'est nécessaire.

---

## Prérequis

Installez tous les packages Python requis avant d'exécuter un outil :

```bash
pip install esptool pillow pyserial
```

| Package | Utilisé par | Rôle |
|---------|---------|---------|
| `esptool` | `flash_all.py`, `flash_factory.py` | Programmation de la flash ESP32 |
| `Pillow` | `generate_font.py`, `snap2png.py` | Rendu d'images / de polices |
| `pyserial` | `flash_all.py`, `flash_factory.py` | Énumération des ports série |

---

## Documentation associée

- [Factory App (module parent)](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) — structure générale de l'application d'usine
- [Sous-système d'affichage](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — capture d'instantanés par `gfx.c` et rendu des polices (consommateur de la sortie de `generate_font.py` et producteur de fichiers `.raw`)
- [Sous-système de stockage](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) — montage/démontage de la carte SD utilisé pour récupérer les instantanés `.raw`
- [Application principale](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) — menu, actions de mise à jour SD et orchestration des instantanés
- [Outils de build et de développement](Build_and_Development_Tools.md) — outils de génération de ressources côté hôte (`generate_resources.py`, `png_to_lvgl_c.py`, etc.) pour le firmware principal
