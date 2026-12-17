---
title: "esp32s3_8048s070c_factory_app_tools"
---

# esp32s3_8048s070c_factory_app_tools

Utilitaires Python côté hôte pour la fabrication, le développement et le traitement des ressources sur la carte **ESP32-S3 8048S070C** (800×480, écran tactile capacitif de 7 pouces). Ces scripts s'exécutent sur le PC d'un développeur — jamais sur l'appareil embarqué — et couvrent trois aspects :

1. **Flashage** — envoyer des images de firmware et de partitions vers un appareil en série.
2. **Génération de polices** — compiler des polices TTF en tableaux C bitmap utilisés par la couche d'affichage de l'application d'usine.
3. **Conversion d'instantanés** — décoder les captures brutes RGB565 produites par l'application d'usine en cours d'exécution en fichiers PNG consultables.

> **Module parent :** [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md)  
> **Outils équivalents pour d'autres cartes :** [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)

---

## Arborescence des répertoires

```
boards/esp32s3_8048s070c/Factory/tools/
├── flash_all.py                  # Multi-mode full-device flash utility
├── flash_factory.py              # Single-partition factory flash utility
├── generate_font/
│   └── generate_font.py          # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py               # RGB565 raw → PNG converter
```

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Host["PC hôte (Python)"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph Artifacts["Build / Fichiers binaires"]
        BOOT[installer/bootloader.bin]
        PART[installer/partitions.bin]
        FACT[installer/factory.bin]
        FW[firmware.bin]
        CSV[partitions*.csv]
        TTF[Police TrueType .ttf]
        RAW[Fichiers snapshot .raw]
    end

    subgraph Device["Périphérique ESP32-S3"]
        FLASH[(Flash SPI)]
        UART[UART / pont USB-UART]
    end

    subgraph Outputs["Sorties générées"]
        CSRC[fontWxH.c / .h]
        PNG[snapshot .png]
    end

    FA -- lit --> BOOT
    FA -- lit --> PART
    FA -- lit --> FACT
    FA -- lit --> FW
    FA -- lit l'offset dans --> CSV
    FA -- esptool --> UART --> FLASH

    FF -- lit --> FACT
    FF -- lit l'offset dans --> CSV
    FF -- esptool --> UART --> FLASH

    GF -- lit --> TTF
    GF -- écrit --> CSRC

    S2P -- lit --> RAW
    S2P -- écrit --> PNG
```

---

## Référence des outils

### 1. `flash_all.py` — Utilitaire de flashage multi-modes

#### Objectif

Orchestre tous les scénarios de flashage, de la mise en service initiale de la carte jusqu'au développement itératif du firmware. Trois modes mutuellement exclusifs couvrent tous les cas d'usage.

#### Modes de flashage

| Indicateur | Cas d'usage | Ce qui est écrit |
|---|---|---|
| `--recovery` | Première installation, restauration après brick | bootloader + table des partitions + application d'usine |
| `--full --fw <bin>` | Installation complète propre | bootloader + table des partitions + application d'usine + firmware principal |
| `--fw <bin>` | Itération de développement | firmware principal uniquement → `app0` à `0x20000` |

#### Carte des adresses de flashage

```
SPI Flash (8 MB layout)
─────────────────────────────────────────────────────────────────
0x001000   bootloader.bin          (44 KB reserved space)
0x00C000   partitions.bin
0x010000   otadata
0x020000   app0   ← --fw / --full target
  ...
0x660000   filesystem partition
0x7A0000   factory.bin  ← offset auto-detected from partitions*.csv
```

> **Remarque :** Le décalage de la partition d'usine est lu dynamiquement dans le premier fichier `partitions*.csv` correspondant trouvé dans l'arborescence du répertoire de travail. La valeur de repli codée en dur est `0x7A0000` (disposition 8 Mo).

#### Logique de détection automatique du port

```mermaid
flowchart LR
    Start([début]) --> Check{--port indiqué ?}
    Check -- oui --> Use[utiliser le port spécifié]
    Check -- non --> Scan[list_ports.comports]
    Scan --> Keyword{mot-clé CP210x / CH340 /\nCH910 / FTDI\ndans la description ?}
    Keyword -- oui --> First[premier port correspondant]
    Keyword -- non --> Fallback[premier port de la liste]
    First --> Use
    Fallback --> Use
    Use --> Flash[esptool write_flash]
```

#### Paramètres clés

| Paramètre | Valeur par défaut | Description |
|---|---|---|
| `--port / -p` | détecté automatiquement | Port série (p. ex. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Vitesse de flashage |
| `--fw / --firmware` | — | Chemin vers le binaire du firmware principal (requis avec `--full`) |
| `--fw-file` | — | Alias de `--fw` lorsqu'il est utilisé avec `--full` |

#### Exemples d'utilisation

```bash
# Restore a bricked device (no firmware needed)
python flash_all.py --recovery

# Complete clean install
python flash_all.py --full --fw build/pibot_pendant.bin

# Dev iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin

# Specify port explicitly
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --full --fw build/pibot_pendant.bin --port COM3
```

---

### 2. `flash_factory.py` — Utilitaire de flashage de la partition d'usine

#### Objectif

Utilitaire spécialisé pour re-flasher **uniquement** la partition de restauration d'usine. Utile lorsque l'application d'usine a été mise à jour indépendamment du firmware principal, ou lorsqu'une actualisation rapide de l'image de restauration est nécessaire sans perturber le firmware en cours d'exécution dans `app0`.

#### Découverte du décalage

Recherche trois motifs glob CSV dans l'ordre :

```
partitions*.csv
boards/*/partitions*.csv
boards/*/*/partitions*.csv
```

Analyse chaque ligne du CSV à la recherche de la colonne où le champ de sous-type vaut `factory` (sans distinction de casse) et renvoie la valeur de décalage correspondante.

#### Paramètres clés

| Paramètre | Valeur par défaut | Description |
|---|---|---|
| `--port / -p` | détecté automatiquement | Port série |
| `--bin / -b` | `installer/factory.bin` | Binaire à flasher |
| `--baud` | `460800` | Vitesse de flashage |
| `--offset / -o` | automatique depuis le CSV | Remplacement manuel du décalage de la partition |

#### Exemples d'utilisation

```bash
# Auto-detect everything
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Override offset without a custom binary
python flash_factory.py --port COM4 --offset 0x7A0000
```

---

### 3. `generate_font/generate_font.py` — Générateur de polices bitmap

#### Objectif

Convertit une police TrueType en fichiers source C (`fontWxH.c` / `fontWxH.h`) utilisés par la couche d'affichage de l'application d'usine (`gfx.c`) pour le rendu du texte. Voir [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) pour savoir comment ces tableaux sont utilisés par `gfx_draw_char` et `gfx_draw_string`.

#### Couverture des caractères

Plage ASCII imprimable **de 0x20 (espace) à 0x7E (tilde)** — 95 caractères au total. Les caractères non imprimables sont remplacés par le glyphe d'espace à l'exécution.

#### Chaîne de génération

```mermaid
flowchart TD
    A([départ : WxH + font.ttf]) --> B[find_best_font_size\nparcourir la taille en pt de 6 à H+10\najuster le glyphe dans la cellule W x H]
    B --> C[render_font\nPillow ImageDraw par caractère]
    C --> D[mesurer l'ascendant et le descendant globaux\npour les 95 caractères]
    D --> E[centrer sur y l'ensemble des glyphes\ndans la hauteur de cellule cible]
    E --> F[centrer sur x chaque glyphe\ndans la largeur de cellule cible]
    F --> G[seuil : pixel supérieur à 127\ndonne 1 bit par pixel]
    G --> H[empaqueter les bits en commençant par le MSB\nbytes_per_row = arrondi supérieur de W divisé par 8]
    H --> I[generate_c_files\nfontWxH.h + fontWxH.c]
    I --> J([terminé])
```

#### Structure des fichiers de sortie

**En-tête (`fontWxH.h`)**
```c
#define FONT_WIDTH          W
#define FONT_HEIGHT         H
#define FONT_BYTES_PER_ROW  /* ceil(W / 8) */

const uint8_t *fontWxH_get_glyph(char c);
```

**Source (`fontWxH.c`)**
```c
static const uint8_t font_data[][bytes_per_glyph] = {
    { 0x00, 0x00, ... },  /* 0x20 ' ' */
    { 0x00, 0x18, ... },  /* 0x21 '!' */
    ...                   /* 0x7E '~' */
};

const uint8_t *fontWxH_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];  /* fallback: space */
    return font_data[c - 0x20];
}
```

#### Empreinte mémoire des glyphes

| Taille de cellule | Octets/ligne | Octets/glyphe | Total (95 caractères) |
|---|---|---|---|
| 6×12 | 1 | 12 | 1 140 octets |
| 8×16 | 1 | 16 | 1 520 octets |
| 10×20 | 2 | 40 | 3 800 octets |
| 16×32 | 2 | 64 | 6 080 octets |

Ces tailles tiennent confortablement dans la flash de l'ESP32 et peuvent être placées en DRAM pour un accès rapide.

#### Détection de la police (sans l'indicateur `--font`)

Recherche dans des chemins propres à chaque OS une police TTF monospace (DejaVu Sans Mono, Liberation Mono, Menlo, Consolas, Courier New, Lucida Console). S'arrête avec un message d'erreur explicite si aucune n'est trouvée.

#### Police recommandée

**Perfect DOS VGA 437** de Zeh Fernando (gratuite) offre la correspondance la plus proche avec l'apparence CP437/DOS utilisée dans l'interface d'usine. À utiliser de préférence à des multiples de 8 : `8x16`, `16x32`, `24x48`.  
Téléchargement : https://www.dafont.com/perfect-dos-vga-437.font

#### Paramètres clés

| Positionnel / Indicateur | Description |
|---|---|
| `<WxH>` | Dimensions de la cellule, p. ex. `8x16`, `10x20` (plage : 4–32 de large, 6–64 de haut) |
| `[output_dir]` | Répertoire des fichiers de sortie `.h` / `.c` (par défaut : `.`) |
| `--font <path.ttf>` | Remplace le fichier de police ; détection automatique d'une monospace système s'il est omis |

#### Exemples d'utilisation

```bash
# 8×16 with auto-detected font, output to current directory
python generate_font.py 8x16 .

# 8×16 with CP437 DOS font, output into ./main
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller 6×12 font into ./main
python generate_font.py 6x12 ./main

# Large font with an explicit system path
python generate_font.py 10x20 ./main --font /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf
```

---

### 4. `raw2png/snap2png.py` — Convertisseur d'instantanés RGB565

#### Objectif

Décode les fichiers d'instantanés binaires capturés par l'application d'usine en cours d'exécution (`gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` dans [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md)) et écrit des images PNG standard. Prend en charge la conversion d'un fichier unique et par lots, ce qui permet le contrôle visuel, les captures pour la documentation et le débogage de la mise en page de l'interface lors des tests d'usine.

#### Format du fichier brut

```
Offset    Size       Field
───────   ────────   ────────────────────────────────────────────
0         4 bytes    Width  (uint32, little-endian)
4         4 bytes    Height (uint32, little-endian)
8         W×H×2 B    Pixel data (RGB565, row-major, little-endian)
```

#### Conversion RGB565 → RGB888

```mermaid
flowchart LR
    IN["16-bit RGB565 pixel"] --> R["R5 = bits 15:11\nR8 = R5 shl 3 OR R5 shr 2"]
    IN --> G["G6 = bits 10:5\nG8 = G6 shl 2 OR G6 shr 4"]
    IN --> B["B5 = bits 4:0\nB8 = B5 shl 3 OR B5 shr 2"]
    R --> OUT["PIL RGB tuple\n(R8, G8, B8)"]
    G --> OUT
    B --> OUT
```

La formule `(channel << upshift) | (channel >> downshift)` réplique les bits de poids fort dans les bits de poids faible libérés, ce qui produit l'approximation 8 bits la plus proche sans table de correspondance.

#### Paramètres clés

| Paramètre | Description |
|---|---|
| `files` (positionnel) | Un ou plusieurs fichiers `.raw` ; l'expansion glob du shell est prise en charge |
| `-o / --output` | Nom de fichier de sortie personnalisé (mode fichier unique uniquement) |

#### Nomination des fichiers de sortie

Sans `-o`, le nom du fichier de sortie reprend celui de l'entrée avec l'extension remplacée par `.png` (p. ex. `snap000.raw` → `snap000.png`).

#### Exemples d'utilisation

```bash
# Single file
python snap2png.py snap000.raw

# Batch convert all snapshots in current directory
python snap2png.py snap*.raw

# Custom output name (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Carte des interactions entre composants

```mermaid
flowchart TD
    subgraph Factory_App["Application d'usine - sur l'appareil"]
        GFX["gfx.c\ngfx_snapshot_begin / end\nsnap_write"]
        SD["sdcard.c\nsdcard_mount / unmount"]
    end

    subgraph Tools["esp32s3_8048s070c_factory_app_tools - hôte"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph BuildOutput["Artefacts de compilation"]
        BINS["installer/bootloader.bin\ninstaller/partitions.bin\ninstaller/factory.bin"]
        CSV["partitions*.csv"]
        FNT["fontWxH.c / fontWxH.h"]
    end

    subgraph SnapshotFlow["Flux de capture"]
        RAW["snap*.raw sur la carte SD"]
        PNG["snap*.png sur l'hôte"]
    end

BINS --> FA
    BINS --> FF
    CSV --> FA
    CSV --> FF

    FA -- "esptool via UART" --> Device[(ESP32-S3\nSPI Flash)]
    FF -- "esptool via UART" --> Device

    GF -- génère --> FNT
    FNT -- "compilé dans l'application d'usine" --> Factory_App

    GFX -- "écrit les pixels bruts" --> SD --> RAW
    RAW -- "copie vers l'hôte" --> S2P
    S2P -- convertit --> PNG
```

---

## Dépendances Python

| Outil | Paquet | Installation |
|---|---|---|
| `flash_all.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `flash_factory.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `generate_font.py` | `Pillow` | `pip install pillow` |
| `snap2png.py` | `Pillow` | `pip install pillow` |

Tous les outils nécessitent **Python 3.6+** et s'exécutent uniquement sur l'hôte — aucune connexion à ESP-IDF ou à l'appareil n'est nécessaire pour la génération de polices et la conversion d'instantanés.

---

## Flux de travail de bout en bout

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant GF as generate_font.py
    participant Build as idf.py build
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant S2P as snap2png.py

    Note over Dev,S2P: Démarrage initial de la carte
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Build: font8x16.c / font8x16.h
    Dev->>Build: idf.py build (usine + micrologiciel)
    Build-->>FA: installer/*.bin + partitions.csv
    Dev->>FA: python flash_all.py --full --fw firmware.bin
    FA-->>Dev: l'appareil exécute l'application usine + le micrologiciel

    Note over Dev,S2P: Rafraîchissement de la partition usine uniquement
    Dev->>Build: recompiler uniquement l'application usine
    Dev->>FF: python flash_factory.py
    FF-->>Dev: partition usine mise à jour, micrologiciel intact

    Note over Dev,S2P: Contrôle qualité visuel des captures
    Dev->>Dev: déclencher une capture via l'interface tactile de l'appareil
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap*.png prêt pour l'inspection
```

---

## Modules liés

| Module | Relation |
|---|---|
| [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) | Parent — application d'usine complète pour cette carte |
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | Boucle principale — pilote le menu, déclenche les actions d'instantané |
| [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | Couche GFX — produit les fichiers d'instantané `.raw` ; consomme les tableaux de police issus de `generate_font.py` |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | Carte SD — support de stockage physique pour les fichiers d'instantané `.raw` |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | BSP — initialisation matérielle au niveau de la carte utilisée par le firmware principal |
| [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) | Ensemble d'outils identique pour la carte PiBot Pendant v1.0 |
| [tools_build_scripts](tools_build_scripts.md) | Ressources au niveau du projet et chaîne d'outils de build (périmètre distinct) |
