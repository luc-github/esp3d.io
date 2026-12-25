---
title: "pibot_pendant_v1_0_factory_app_tools"
---

# pibot_pendant_v1_0_factory_app_tools

## Introduction

Le module `pibot_pendant_v1_0_factory_app_tools` est une collection d'**utilitaires Python côté hôte** qui prennent en charge la programmation, les tests et le flux de développement en usine du **PiBot CNC Pendant v1.0**. Ces outils s'exécutent sur un PC de développement, et non sur la cible ESP32 elle-même.

Le module contient quatre scripts indépendants situés dans `boards/pibot_pendant_v1_0/Factory/tools/` :

| Script | Objectif |
|---|---|
| `flash_all.py` | Programmation multi-mode : recovery, complète ou firmware uniquement |
| `flash_factory.py` | Programmation ciblée de la partition factory |
| `generate_font/generate_font.py` | Génère les fichiers C/H de police bitmap pour l'affichage de l'application factory |
| `raw2png/snap2png.py` | Convertit les instantanés d'affichage RGB565 bruts en images PNG |

Ces outils sont l'équivalent opérationnel de l'application factory embarquée documentée dans [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md). Des ensembles d'outils similaires existent pour d'autres cartes prises en charge (voir les modules frères `esp32s3_8048s070c_factory_app`, `esp32s3_bzm_tft35_gt911_factory_app`, etc.).

---

## Position du module dans l'application factory

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app (parent)"]
        MAIN["pibot_pendant_v1_0_factory_app_main\n(main.c - menu, OTA, mise à jour SD)"]
        DISPLAY["pibot_pendant_v1_0_factory_app_display\n(gfx.c, ili9341.c)"]
        INPUT["pibot_pendant_v1_0_factory_app_input\n(buttons.c, encoder.c, touch.c, buzzer.c)"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage\n(sdcard.c)"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools\n(outils Python côté hôte)"]
    end

    TOOLS -->|"programme"| TARGET["Cible ESP32\n(PiBot Pendant v1.0)"]
    TOOLS -->|"génère les polices pour"| DISPLAY
    TOOLS -->|"décode les instantanés de"| DISPLAY

    style TOOLS fill:#e8f5e9,stroke:#388e3c
```

Le module d'outils est **détaché du code embarqué à l'exécution** — il n'intervient qu'au moment de la compilation et lors des flux de travail de fabrication/de développement sur la machine hôte.

---

## Aperçu de l'architecture

```mermaid
graph LR
    subgraph Host["Host PC (Python 3)"]
        FA["flash_all.py\n─────────────\nrecovery / full / firmware"]
        FF["flash_factory.py\n─────────────\nfactory partition only"]
        GF["generate_font.py\n─────────────\nbitmap font generator"]
        S2P["snap2png.py\n─────────────\nRGB565 → PNG converter"]
    end

    subgraph Deps["Python Dependencies"]
        ESPTool["esptool\n(pip install esptool)"]
        Pillow["Pillow / PIL\n(pip install pillow)"]
        PySerial["pyserial\n(serial.tools.list_ports)"]
    end

    subgraph Artifacts["Build Artifacts / Inputs"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin (app0)"]
        TTF["*.ttf (system or custom font)"]
        RAW[".raw snapshot files (from SD card)"]
    end

    subgraph Outputs["Generated Outputs"]
        PNG[".png image files"]
        FONT_H["fontWxH.h"]
        FONT_C["fontWxH.c"]
    end

    FA --> ESPTool
    FA --> PySerial
    FA --> CSV
    FA --> BOOT
    FA --> PART
    FA --> FACT
    FA --> FW

    FF --> ESPTool
    FF --> PySerial
    FF --> CSV
    FF --> FACT

    GF --> Pillow
    GF --> TTF
    GF --> FONT_H
    GF --> FONT_C

    S2P --> Pillow
    S2P --> RAW
    S2P --> PNG
```

---

## Outil 1 : `flash_all.py` — script de programmation multi-mode

### Objectif

Fournit un point d'entrée unique pour tous les scénarios de programmation lors de la configuration en usine et du développement du firmware. Il encapsule `esptool` avec une logique adaptée au mode, une détection automatique du port et une résolution des offsets tenant compte de la table de partitions.

### Modes de fonctionnement

```mermaid
flowchart TD
    Start([Début]) --> ParseArgs["Analyse des arguments"]
    ParseArgs --> ModeCheck{Mode ?}

    ModeCheck -->|"--recovery"| Recovery["Programmation :\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ offset automatique"]
    ModeCheck -->|"--full --fw-file fw.bin"| Full["Programmation :\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ offset automatique\n• firmware @ 0x20000"]
    ModeCheck -->|"--fw fw.bin"| FwOnly["Programmation :\n• firmware @ 0x20000 uniquement"]

    Recovery --> PortDetect["Détection automatique ou utilisation de --port"]
    Full --> PortDetect
    FwOnly --> PortDetect

    PortDetect --> FileCheck["Vérifier que tous les fichiers existent"]
    FileCheck --> FlashCmd["esptool write_flash"]
    FlashCmd --> Done([Terminé])

    style Recovery fill:#fff3e0
    style Full fill:#e3f2fd
    style FwOnly fill:#f3e5f5
```

### Cartographie des adresses de flash

| Région | Décalage | Fichier |
|---|---|---|
| Bootloader | `0x1000` | `installer/bootloader.bin` |
| Table de partitions | `0xC000` | `installer/partitions.bin` |
| Données OTA | `0x10000` | _(non gravées directement par cet outil)_ |
| app0 (firmware principal) | `0x20000` | `fw.bin` fourni par l'utilisateur |
| App usine | détectée automatiquement | `installer/factory.bin` (généralement `0x780000` pour la disposition 8 Mo depuis a14) |

> Le décalage de la partition usine n'est **pas codé en dur**. `find_factory_offset()` lit le premier `partitions*.csv` correspondant dans l'arborescence du projet et extrait le décalage de la ligne où la colonne du sous-type vaut `factory`. Le repli par défaut est `0x780000` (disposition 8 Mo ; les scripts indiquaient `0x7A0000` avant a14). Les commentaires de référence dans `flash_all.py` donnent `FLASHFS_OFFSET` 0x660000 (8 Mo) / 0x2E0000 (4 Mo) et `FACTORY_OFFSET` 0x780000 (8 Mo).

### Logique de détection automatique du port

`find_esp32_port()` parcourt `serial.tools.list_ports.comports()` et compare les chaînes de description aux mots-clés connus des puces USB-UART : `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`. Si aucun mot-clé ne correspond, elle utilise le premier port disponible.

### Exemples d'utilisation

```bash
# First-time factory setup (bootloader + partitions + factory only)
python flash_all.py --recovery

# Complete flash: all partitions + main firmware
python flash_all.py --full --fw-file build/pibot_pendant_v1_0.bin

# Development iteration: update firmware only
python flash_all.py --fw build/pibot_pendant_v1_0.bin

# Specify port explicitly
python flash_all.py --recovery --port COM3
python flash_all.py --recovery --port /dev/ttyUSB0

# Custom baud rate
python flash_all.py --fw build/app.bin --port /dev/ttyUSB0 --baud 115200
```

### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Analyse des arguments, répartition selon le mode, validation des fichiers, appelle `flash()` |
| `find_factory_offset()` | Analyse `partitions*.csv` pour localiser l'offset de la partition factory |
| `find_esp32_port()` | Détecte automatiquement le port série USB de l'ESP32 |
| `check_file(path, name)` | Vérifie qu'un fichier binaire requis existe, affiche sa taille |
| `flash(port, baud, files)` | Construit et exécute la commande `esptool write_flash` via subprocess |

---

## Outil 2 : `flash_factory.py` — programmation de la partition factory

### Objectif

Une variante ciblée et mono-tâche de `flash_all.py` qui programme **uniquement la partition factory/recovery**. Utile lorsque le bootloader et la table de partitions sont déjà présents et que seul le firmware factory doit être actualisé (par exemple, après une mise à jour de l'application factory sans modifier la disposition des partitions).

### Déroulement

```mermaid
flowchart TD
    Start([Début]) --> ParseArgs["Analyse de --port, --bin, --offset, --baud"]
    ParseArgs --> BinCheck{"installer/factory.bin\nexiste ?"}
    BinCheck -->|Non| Err1(["Sortie : fichier introuvable"])
    BinCheck -->|Oui| OffsetCheck{"--offset\nspécifié ?"}
    OffsetCheck -->|Oui| UseManual["Utiliser l'offset manuel"]
    OffsetCheck -->|Non| FindCSV["find_factory_offset()\nrecherche dans partitions*.csv"]
    FindCSV --> Found{"Trouvé ?"}
    Found -->|Non| Err2(["Sortie : impossible de déterminer l'offset\nIndice : utilisez --offset"])
    Found -->|Oui| UseAuto["Utiliser l'offset du CSV"]
    UseManual --> PortDetect["find_esp32_port() si aucun --port"]
    UseAuto --> PortDetect
    PortDetect --> Flash["esptool write_flash\n<offset> factory.bin"]
    Flash --> Done([Terminé])
```

### Motifs de recherche CSV

`flash_factory.py` recherche le CSV de partition dans un ensemble de motifs plus large que `flash_all.py` :

```python
PARTITION_CSV_PATTERNS = [
    "partitions*.csv",
    "boards/*/partitions*.csv",
    "boards/*/*/partitions*.csv",
]
```

### Exemples d'utilisation

```bash
# Auto-detect everything (port and offset)
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Override offset (e.g., for a 4 MB flash layout)
python flash_factory.py --offset 0x3A0000

# Custom binary path and explicit port
python flash_factory.py --bin path/to/my_factory.bin --port COM4
```

### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Point d'entrée : résout l'offset et le port, appelle le subprocess `esptool` |
| `find_factory_offset()` | Recherche dans `PARTITION_CSV_PATTERNS` la ligne du sous-type factory |
| `find_esp32_port()` | Détection automatique de la puce USB-UART (même logique que `flash_all.py`) |

---

## Outil 3 : `generate_font/generate_font.py` — générateur de police bitmap

### Objectif

Génère des **fichiers source et en-têtes C** contenant une police bitmap rasterisée, destinée au moteur de rendu du framebuffer logiciel de l'application factory (`gfx.c` / `ili9341.c` — voir [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)). L'application factory n'utilise pas LVGL ; elle pilote directement l'affichage ILI9341 avec un moteur de rendu de pixels personnalisé qui consomme ces glyphes bitmap.

### Format des données de police

Chaque caractère occupe une cellule fixe de `W × H` pixels, empaquetée en **1 bit par pixel, MSB = pixel le plus à gauche**. Les données du glyphe sont stockées en ordre ligne par ligne :

```
bytes_per_row   = ceil(W / 8)
bytes_per_glyph = bytes_per_row × H
```

Couverture : plage ASCII imprimable de `0x20` (espace) à `0x7E` (tilde) — 95 caractères au total.

### Chaîne de génération

```mermaid
flowchart LR
    TTF["Fichier de police TTF\n(système ou --font)"] --> FindSize["find_best_font_size()\nplus grand pt qui tient dans W×H"]
    FindSize --> Render["render_font()\nPillow ImageDraw par glyphe\nASCII 0x20-0x7E"]
    Render --> Align["Alignement vertical global :\ncentrer tous les glyphes dans la cellule\nvia un balayage de la boîte englobante"]
    Align --> Threshold["Seuil : pixel > 127 → bit 1"]
    Threshold --> Pack["Empaquetage des lignes MSB en premier\n1 bit / pixel → octets"]
    Pack --> GenC["generate_c_files()\nÉcriture de fontWxH.c\nÉcriture de fontWxH.h"]

    subgraph Output["Fichiers de sortie"]
        HC["fontWxH.h\n──────────────\n#define FONT_WIDTH W\n#define FONT_HEIGHT H\n#define FONT_BYTES_PER_ROW\nconst uint8_t *fontWxH_get_glyph(char c)"]
        CC["fontWxH.c\n──────────────\nstatic const uint8_t font_data[][B]\nimplémentation de fontWxH_get_glyph()"]
    end

    GenC --> HC
    GenC --> CC
```

### Stratégie d'alignement vertical

Au lieu d'utiliser des constantes de ligne de base codées en dur, l'outil analyse les 95 glyphes afin de déterminer la boîte englobante globale, puis centre verticalement l'ensemble des glyphes dans la cellule cible :

```
max_top    = min(bbox.top)    across all glyphs   (most negative y)
max_bottom = max(bbox.bottom) across all glyphs
total_height = max_bottom - max_top
y_offset = max(0, (target_h - total_height) / 2) - max_top
```

Cela produit des lignes de base cohérentes entre différents fichiers TTF et différentes tailles de points.

### Generated API

```c
// fontWxH.h
#define FONT_WIDTH         W
#define FONT_HEIGHT        H
#define FONT_BYTES_PER_ROW ceil(W/8)

// Returns pointer to (FONT_BYTES_PER_ROW × FONT_HEIGHT) bytes of glyph bitmap.
// Characters outside [0x20, 0x7E] map to the space glyph (font_data[0]).
const uint8_t *fontWxH_get_glyph(char c);
```

### Priorité de recherche de la police

```mermaid
flowchart TD
    CLI{"--font path.ttf\nspécifié ?"}
    CLI -->|Oui| Validate["Vérifier que le chemin existe"]
    CLI -->|Non| Search["find_monospace_font()\nRecherche dans les chemins système"]
    Search --> Linux["Linux :\nDejaVuSansMono.ttf\nLiberationMono-Regular.ttf"]
    Search --> Mac["macOS :\nMenlo.ttc, Monaco.dfont\nCourier New.ttf"]
    Search --> Win["Windows :\nconsola.ttf, cour.ttf\nlucon.ttf"]
    Validate --> Use["Rendu avec la police choisie"]
    Linux --> Use
    Mac --> Use
    Win --> Use
    Search -->|"Aucune trouvée"| Error(["Sortie avec un indice d'installation\net l'URL de téléchargement"])
```

### Exemples d'utilisation

```bash
# 8×16 cell, current directory, system monospace font
python generate_font.py 8x16

# Output to factory main source directory
python generate_font.py 8x16 boards/pibot_pendant_v1_0/Factory/main

# Use a specific DOS-style font (recommended for readability)
python generate_font.py 8x16 . --font "Perfect DOS VGA 437.ttf"

# Smaller font for dense info display
python generate_font.py 6x12 ./main

# Larger font with explicit path
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

### Estimations de la taille en flash

| Taille de cellule | Octets/glyphe | Total (95 caractères) |
|---|---|---|
| 6×12 | 12 | ~1.1 KB |
| 8×16 | 16 | ~1.5 KB |
| 10×20 | 30 | ~2.8 KB |
| 16×32 | 64 | ~6.1 KB |

### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Analyse de la CLI, orchestre le pipeline |
| `find_monospace_font()` | Recherche d'une police TTF adaptée, sensible à l'OS |
| `find_best_font_size(font_path, w, h)` | Trouve la taille de point la plus grande dont les glyphes rendus tiennent dans `W×H` |
| `render_font(font_path, w, h)` | Rend les 95 glyphes avec un alignement vertical cohérent à l'aide de Pillow |
| `generate_c_files(glyphs, w, h, output_dir)` | Écrit les fichiers de sortie `.c` et `.h` avec les données de bitmap |

---

## Outil 4 : `raw2png/snap2png.py` — Convertisseur de captures

### Objectif

Convertit les fichiers bruts d'instantané d'affichage (`.raw`) capturés par l'application d'usine en images `.png` consultables. Les fonctions `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `snap_write()` de l'application d'usine (voir [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)) écrivent le contenu du framebuffer sur la carte SD dans un format binaire compact. Cet outil décode ces fichiers sur l'hôte pour inspection et débogage.

### Format de fichier brut

```
Offset    Size       Type        Field
────────────────────────────────────────────
0x00      4 bytes    uint32_le   Image width  (pixels)
0x04      4 bytes    uint32_le   Image height (pixels)
0x08      W×H×2      uint16_le[] RGB565 pixels, row-major order
```

Taille totale du fichier : `8 + width × height × 2` octets.

### Conversion RGB565 → RGB888

Chaque pixel RGB565 de 16 bits est étendu en RGB888 de 24 bits par **réplication de bits** (et non par remplissage de zéros) afin de préserver l'exactitude de la luminance sur toute la plage de valeurs :

```python
r = (r5 << 3) | (r5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
g = (g6 << 2) | (g6 >> 4)   # 6-bit → 8-bit  (0x3F → 0xFF)
b = (b5 << 3) | (b5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
```

### Flux de conversion

```mermaid
flowchart LR
    RAW["Fichier .raw\n(sortie carte SD)"] --> Header["Lire uint32_le width\nLire uint32_le height"]
    Header --> ReadPixels["Lire W × H × 2 octets\n(données de pixels RGB565)"]
    ReadPixels --> Loop["Pour chaque pixel :\nrgb565_to_rgb888()"]
    Loop --> PillowImg["Construire une image PIL RGB\nW × H pixels"]
    PillowImg --> SavePNG["Sortie .png\n(même nom de base ou remplacement par -o)"]
```

### Exemples d'utilisation

```bash
# Single file — output: snap000.png
python snap2png.py snap000.raw

# Batch conversion of all snapshots from the SD card
python snap2png.py snap*.raw

# Custom output filename (single input only)
python snap2png.py snap000.raw -o before_update.png

# Convert from a mounted SD card path
python snap2png.py /media/sdcard/snap*.raw
```

### Fonctions principales

| Fonction | Description |
|---|---|
| `main()` | Analyse des arguments, itère sur les fichiers, appelle `convert_raw_to_png()` |
| `convert_raw_to_png(raw_path, output_path)` | Lit l'en-tête, décode les données de pixels, enregistre le PNG via Pillow |
| `rgb565_to_rgb888(pixel)` | Extension de la profondeur de couleur par réplication de bits pour un pixel RGB565 unique |

---

## Relations entre les outils et intégration au flux de travail

```mermaid
sequenceDiagram
    participant Dev as Développeur / Ligne de production
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant GF as generate_font.py
    participant S2P as snap2png.py
    participant ESP as Cible ESP32
    participant SD as Carte SD

    Note over Dev,ESP: Configuration initiale de la carte (ligne de production)
    Dev->>FA: python flash_all.py --recovery
    FA->>ESP: esptool : bootloader (0x1000) + partitions (0xC000) + factory (décalage automatique)

    Note over Dev,ESP: Cycle de développement du firmware
    Dev->>FA: python flash_all.py --fw firmware.bin
    FA->>ESP: esptool : firmware → app0 @ 0x20000

    Note over Dev,ESP: Mise à jour de l'application d'usine uniquement
    Dev->>FF: python flash_factory.py
    FF->>ESP: esptool : factory.bin → décalage détecté via CSV

    Note over Dev,GF: Préparation de la police d'affichage (à la compilation)
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Dev: font8x16.c + font8x16.h
    Note over Dev: Reconstruire l'application d'usine avec la nouvelle police → factory.bin

    Note over Dev,S2P: Débogage / flux de captures d'écran
    ESP->>SD: L'application d'usine écrit snap000.raw, snap001.raw...
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap000.png, snap001.png (captures d'écran consultables)
```

---

## Dépendances et prérequis

| Dépendance | Requise par | Installation |
|---|---|---|
| Python ≥ 3.8 | Tous les outils | Python système ou environnement virtuel |
| `esptool` | `flash_all.py`, `flash_factory.py` | `pip install esptool` |
| `pyserial` | `flash_all.py`, `flash_factory.py` | `pip install pyserial` |
| `Pillow` | `generate_font.py`, `snap2png.py` | `pip install pillow` |
| Une police monospace TTF | `generate_font.py` | Fournie par le système ou téléchargée manuellement |

> **Police recommandée** pour `generate_font.py` : *Perfect DOS VGA 437* de Zeh Fernando (gratuite, couverture complète du CP437).
> Download: https://www.dafont.com/perfect-dos-vga-437.font  
> De meilleurs résultats avec des hauteurs multiples de 8 px : `8x16`, `16x32`.

---

## Structure du répertoire d'installation

Les scripts de flashage attendent des binaires précompilés dans un sous-répertoire `installer/` relatif à l'emplacement du script :

```
boards/pibot_pendant_v1_0/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── installer/
│   ├── bootloader.bin     ← custom bootloader (see pibot_pendant_v1_0_bootloader.md)
│   ├── partitions.bin     ← compiled partition table binary
│   └── factory.bin        ← compiled factory app binary
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

Les binaires de `installer/` sont des produits de compilation :
- `bootloader.bin` et `factory.bin` — produits par `idf.py build` dans `boards/pibot_pendant_v1_0/Factory/`
- `partitions.bin` — produit par `gen_esp32part.py` à partir des fichiers `partitions*.csv` du projet
- Binaire principal du firmware — construit séparément depuis le projet racine via `idf.py build`

---

## Documentation associée

| Document | Relation |
|---|---|
| [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) | Application d'usine embarquée qui s'exécute sur la cible ; ces outils la flashent et assurent son support |
| [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) | `gfx.c` / `ili9341.c` — utilise les polices issues de `generate_font.py` ; produit les instantanés `.raw` décodés par `snap2png.py` |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Binaire de bootloader personnalisé flashé par `flash_all.py --recovery` |
| [Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Référence technique approfondie de l'ensemble du système d'application d'usine |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Guide des outils hôte à l'échelle du projet (test WebSocket, bridge, simulateur, scripts de build) |
| [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Contexte du système de build : disposition de la table de partitions, chemins des binaires, système de variantes |
