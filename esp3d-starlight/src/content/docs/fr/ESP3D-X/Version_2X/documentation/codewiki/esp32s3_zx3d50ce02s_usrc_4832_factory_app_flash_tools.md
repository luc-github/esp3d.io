---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools

## Introduction

Ce module fournit les **outils de flash Python côté hôte** destinés au flux de provisionnement et de récupération d'usine de la carte ESP32-S3 ZX3D50CE02S USRC 4832. Il contient deux scripts qui s'exécutent sur un PC de développement ou de production et communiquent avec le dispositif cible via USB-UART pour écrire des images firmware directement dans la mémoire flash de l'ESP32-S3 à l'aide d'`esptool`.

Les outils prennent en charge trois scénarios de déploiement distincts :

| Scénario | Script | Description |
|----------|--------|-------------|
| **Provisionnement initial** | `flash_all.py --recovery` | Écrit le bootloader + la table de partitions + l'application de récupération d'usine |
| **Flash complet** | `flash_all.py --full` | Écrit toutes les partitions + le firmware principal en une seule opération |
| **Mise à jour du firmware (dev)** | `flash_all.py --fw` | Écrit uniquement le binaire du firmware principal dans `app0` |
| **Re-flash d'usine** | `flash_factory.py` | Restaure uniquement la partition de récupération d'usine |

Ces outils constituent le **point d'entrée de production** — ce sont les premiers programmes exécutés sur une nouvelle carte, ou chaque fois qu'une récupération est nécessaire. Ils fonctionnent en conjonction avec l'application de récupération d'usine documentée dans [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md), qui fournit le flux de mise à jour par carte SD sur l'appareil que ces scripts installent initialement.

---

## Position du module dans la hiérarchie de l'application d'usine

Ce module est un enfant feuille de la famille complète des modules de l'application d'usine pour cette carte.

```mermaid
graph TD
    ROOT["esp32s3_zx3d50ce02s_usrc_4832_factory_app<br/>(parent)"]
    DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display<br/>Pilote ST7796 i80 + couche GFX"]
    INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input<br/>Boutons, Encodeur, Tactile"]
    RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery<br/>Menu de récupération, mise à jour SD, gestion OTA"]
    TOOLS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools<br/>Scripts de flash côté hôte - CE MODULE"]

    ROOT --> DISPLAY
    ROOT --> INPUT
    ROOT --> RECOVERY
    ROOT --> TOOLS

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Les outils de flashage sont le **mécanisme de déploiement** de tout ce que produisent les autres modules frères. Les binaires compilés des sous-modules d'affichage, d'entrée et de récupération sont regroupés dans `factory.bin` puis écrits sur l'appareil par ces scripts.

---

## Structure des fichiers

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py        # Multi-mode flash: recovery / full / firmware-only
├── flash_factory.py    # Single-purpose: re-flash factory partition only
└── installer/          # Pre-built binaries (populated by build pipeline)
    ├── bootloader.bin
    ├── partitions.bin
    └── factory.bin
```

> **Répertoire `installer/`** : Ce répertoire n'est pas versionné dans le dépôt. Il est rempli par le pipeline de compilation (voir [esp32s3_zx3d50ce02s_usrc_4832_build.md](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)) avant l'exécution des outils de flashage.

---

## Cartographie de la mémoire flash

Les scripts écrivent à des adresses fixes qui doivent être alignées avec la table de partition intégrée à `partitions.bin`. La disposition cible une flash de 8 MB :

```mermaid
block-beta
  columns 1
  block:FLASH["ESP32-S3 Flash (8 MB total)"]
    A["0x0000 - 0x0FFF  (4 KB)  ROM / Reserved"]
    B["0x1000 - 0xBFFF  (44 KB)  Secondary Bootloader  ← bootloader.bin"]
    C["0xC000 - 0x1FFFF  (80 KB)  Partition Table + OTA Data  ← partitions.bin"]
    D["0x20000 - 0x65FFFF  (~6 MB)  app0 main firmware  ← firmware.bin"]
    E["0x660000 - 0x76FFFF  (~1 MB)  Flash FS / LittleFS"]
    F["0x770000 - 0x7FFFFF  (~576 KB)  Factory Recovery App  ← factory.bin  (offset auto-detected)"]
  end
```

### Constantes d'adresses (`flash_all.py`)

| Constante | Valeur | Cible |
|----------|-------|--------|
| `BOOTLOADER_OFFSET` | `0x1000` | Bootloader secondaire |
| `PARTITIONS_OFFSET` | `0xC000` | Table de partitions (44 KB au-dessus du bootloader) |
| `APP0_OFFSET` | `0x20000` | Application principale (slot OTA `app0`) |
| Offset d'usine | Détecté automatiquement depuis le CSV | Partition de récupération d'usine (par défaut `0x7A0000` pour 8 MB) |

L'offset de la partition d'usine n'est **pas codé en dur** — les deux scripts analysent à l'exécution le fichier `partitions*.csv` du projet pour localiser la bonne adresse, ce qui rend les outils robustes aux changements de disposition entre les variantes de carte.

---

## Architecture des scripts

### `flash_all.py` — Outil de flash multi-modes

#### Décomposition des fonctions

```mermaid
graph TD
    MAIN["main()"]

    MAIN -->|"analyse des arguments"| AP["argparse\n--recovery / --full / --fw\n--port / --baud / --fw-file"]
    MAIN -->|"pas de --port"| FP["find_esp32_port()\nDétection auto via\nserial.tools.list_ports"]
    MAIN -->|"--recovery ou --full"| FFO["find_factory_offset()\nAnalyse de partitions*.csv\npour le sous-type factory"]
    MAIN -->|"valide chaque binaire"| CF["check_file(path, name)\nVérifie l'existence + affiche la taille"]
    MAIN -->|"assemble la liste de fichiers"| FL["Construit la liste des\npaires (offset, path)\nselon le mode choisi"]
    MAIN -->|"exécute"| FLASH["flash(port, baud, files)\nAppelle esptool via subprocess"]

    FLASH -->|"succès"| OK["Affiche le succès + exit 0"]
    FLASH -->|"CalledProcessError"| ERR["Affiche l'erreur + exit 1"]
    FLASH -->|"FileNotFoundError"| NOESP["esptool non installé\naffiche l'indice pip install + exit"]

    style MAIN fill:#e8f4fd,stroke:#2196F3
    style FLASH fill:#e8f4fd,stroke:#2196F3
```

#### Arbre de décision du mode de fonctionnement

```mermaid
flowchart TD
    START([Start flash_all.py]) --> PARSE[Parse CLI arguments]
    PARSE --> PORT{--port\nspecified?}
    PORT -->|No| AUTOPORT[find_esp32_port\nauto-detect USB-UART]
    PORT -->|Yes| USEPORT[Use specified port]
    AUTOPORT --> PORTOK{Port found?}
    PORTOK -->|No| EXIT1([exit 1 - No port detected])
    PORTOK -->|Yes| USEPORT

    USEPORT --> MODE{Mode?}

    MODE -->|--recovery| RECOV["Load:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    MODE -->|--full| FULL["Load:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    MODE -->|--fw FILE| FW["Load:\nfirmware.bin only"]

    RECOV --> OFFSET[find_factory_offset\nparse partitions*.csv]
    FULL --> OFFSET

    OFFSET --> CHECK[check_file each binary]
    FW --> CHECK

    CHECK --> VALID{All files\nexist?}
    VALID -->|No| EXIT2([exit 1 - missing file])
    VALID -->|Yes| FLASHCMD["flash()\nesptool write_flash\noffset binary ..."]

    FLASHCMD --> RESULT{esptool\nresult?}
    RESULT -->|success| SUCCESS([Flash successful - exit 0])
    RESULT -->|error| EXIT3([exit 1 - flash failed])
```

#### `flash()` — Appel d'esptool

La fonction `flash()` construit et exécute la commande effective suivante :

```sh
python -m esptool \
    --chip esp32 \
    --port <port> \
    --baud 460800 \
    --before default_reset \
    --after hard_reset \
    write_flash \
    <offset1> <binary1> [<offset2> <binary2> ...]
```

> **⚠️ Note sur l'argument de puce** : `flash_all.py` passe `--chip esp32`. Pour une cible ESP32-S3, `--chip esp32s3` est la valeur strictement correcte. Les versions modernes d'`esptool` détectent la puce automatiquement, indépendamment de ce drapeau, mais passer explicitement `esp32s3` est préférable pour une stricte correction. `flash_factory.py` omet complètement `--chip` et s'appuie sur la détection automatique d'esptool.

---

### `flash_factory.py` — Outil de re-flash de la partition d'usine

Un script plus simple, à usage unique, qui ne restaure que la partition de récupération d'usine. Utile lorsque l'application de récupération est corrompue ou doit être mise à jour sans re-provisionner l'appareil entier.

#### Décomposition des fonctions

```mermaid
graph TD
    MAIN2["main()"]

    MAIN2 -->|"analyse des arguments"| AP2["argparse\n--port / --bin / --baud / --offset"]
    MAIN2 -->|"valide le binaire"| CHECK2["os.path.isfile(args.bin)\nvérifie installer/factory.bin"]
    MAIN2 -->|"pas de --offset"| FFO2["find_factory_offset()\nRecherche plusieurs motifs CSV"]
    MAIN2 -->|"pas de --port"| FP2["find_esp32_port()\nDétection auto du port"]
    MAIN2 -->|"exécute"| CMD2["subprocess.run esptool\nwrite_flash offset factory.bin"]

    FFO2 --> PATTERNS["Motifs recherchés :\npartitions*.csv\nboards/*/partitions*.csv\nboards/*/*/partitions*.csv"]
    PATTERNS --> PARSE2["Analyse les lignes CSV\nCherche subtype == 'factory'\nRetourne la chaîne d'offset"]

    style MAIN2 fill:#e8f4fd,stroke:#2196F3
```

#### Principales différences avec `flash_all.py`

| Feature | `flash_all.py` | `flash_factory.py` |
|---------|----------------|-------------------|
| **Modes** | `--recovery` / `--full` / `--fw` | Mode unique (usine uniquement) |
| **Indicateur de puce** | `--chip esp32` (codé en dur) | Aucun (esptool détecte automatiquement) |
| **Séquence de réinitialisation** | `--before default_reset --after hard_reset` | Non spécifiée (valeurs par défaut d'esptool) |
| **Décalage manuel** | Non pris en charge | Remplacement par `--offset` pris en charge |
| **Profondeur de recherche CSV** | Glob à 2 niveaux | Glob à 3 niveaux (recherche plus large) |
| **Fichiers multiples** | Prend en charge N paires offset+binaire | Fichier unique uniquement |
| **Offset de secours** | Retourne `0x7A0000` | Retourne `None` → se termine avec une erreur |

---

## Détection automatique du port

Les deux scripts partagent la même logique `find_esp32_port()` pour découvrir le port série de l'appareil :

```mermaid
flowchart LR
    LIST["serial.tools.list_ports\n.comports()"] --> SCAN["Scan each port\ndescription + manufacturer"]
    SCAN --> MATCH{"Matches any\nkeyword?"}

    MATCH -->|"CP210x"| RET[Return port.device]
    MATCH -->|"CH340"| RET
    MATCH -->|"CH910x"| RET
    MATCH -->|"FTDI"| RET
    MATCH -->|"USB Serial"| RET
    MATCH -->|"USB-SERIAL"| RET
    MATCH -->|No keyword match| FALLBACK["Return first\navailable port"]
    FALLBACK --> NONE{Any port\navailable?}
    NONE -->|No| NULL[Return None - exit 1]
    NONE -->|Yes| RET
```

La liste de mots-clés couvre les puces pont USB-UART les plus courantes que l'on trouve sur les cartes de développement ESP32. La correspondance est insensible à la casse et appliquée sur la concaténation de `port.description` et `port.manufacturer`.

---

## Découverte de l'offset d'usine

Les deux scripts analysent à l'exécution les tables de partitions CSV pour déterminer l'adresse flash de la partition d'usine. Le format CSV suit le schéma standard de table de partitions d'ESP-IDF :

```csv
# Name,   Type, SubType,  Offset,   Size,    Flags
factory,   app,  factory, 0x7A0000, 0x60000,
```

L'analyseur ignore les lignes de commentaire (`#`) et les lignes vides, découpe sur les virgules et recherche `SubType == "factory"` (insensible à la casse). Si aucun CSV n'est trouvé, `flash_all.py` revient à `0x7A0000` (la valeur par défaut pour la disposition flash de 8 MB). `flash_factory.py` n'a aucune solution de repli et se termine avec une erreur, ce qui impose de fournir `--offset` manuellement dans ce cas.

```mermaid
flowchart TD
    GLOB["glob(pattern)"] --> FILES["Parcourt les fichiers CSV\ncorrespondants"]
    FILES --> READLINE["Lit chaque ligne"]
    READLINE --> SKIP{"Commentaire '#'\nou vide ?"}
    SKIP -->|Oui| READLINE
    SKIP -->|Non| SPLIT["Découpe par virgule\nparts[0..n]"]
    SPLIT --> MATCH3{"parts[2] ==\n'factory'?"}
    MATCH3 -->|Non| READLINE
    MATCH3 -->|Oui| RETURN["Retourne parts[3]\n(chaine d'offset)"]
    RETURN --> DONE([Offset trouvé])
    FILES -->|Épuisé| DEFAULT["flash_all.py : retourne '0x7A0000'\nflash_factory.py : retourne None - exit"]
```

---

## Dépendances externes

```mermaid
graph LR
    SCRIPTS["flash_all.py\nflash_factory.py"]

    SCRIPTS -->|"pip install"| ESPTOOL["esptool\nEspressif flash utility"]
    SCRIPTS -->|"pip install"| PYSERIAL["pyserial\nserial.tools.list_ports"]
    SCRIPTS -->|"stdlib"| STDLIB["argparse · glob · os\nsys · subprocess · csv"]

    ESPTOOL -->|"USB-UART"| DEVICE["ESP32-S3\nTarget Device"]
    SCRIPTS -->|"reads"| CSV["partitions*.csv\npartition table layout"]
    SCRIPTS -->|"reads"| INSTALLER["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
```

**Installer les dépendances d'exécution :**

```sh
pip install esptool pyserial
```

Les deux paquets doivent être disponibles dans l'environnement Python utilisé pour exécuter les scripts. `esptool` est appelé comme module Python (`python -m esptool`) plutôt que comme commande shell simple, ce qui garantit que la version de l'environnement virtuel actif est toujours utilisée.

---

## Référence d'utilisation

### `flash_all.py`

```sh
# First-time board provisioning (recovery mode)
python flash_all.py --recovery

# Provisioning with an explicit port
python flash_all.py --recovery --port COM3           # Windows
python flash_all.py --recovery --port /dev/ttyUSB0   # Linux/macOS

# Full flash: recovery partitions + main firmware in one pass
python flash_all.py --full --fw path/to/firmware.bin
python flash_all.py --full --fw-file path/to/firmware.bin   # alternate flag

# Development: update main firmware only (leaves factory app intact)
python flash_all.py --fw path/to/firmware.bin

# Custom baud rate
python flash_all.py --recovery --port /dev/ttyUSB0 --baud 115200
```

### `flash_factory.py`

```sh
# Auto-detect port and offset from CSV
python flash_factory.py

# Specify port only
python flash_factory.py --port COM3

# Custom binary path
python flash_factory.py --port /dev/ttyUSB0 --bin my_factory.bin

# Manual offset override (skip CSV parsing)
python flash_factory.py --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

### Référence des arguments

**`flash_all.py`**

| Argument | Valeur par défaut | Description |
|----------|---------|-------------|
| `--recovery` | — | Mode : flasher le bootloader + les partitions + l'usine |
| `--full` | — | Mode : flasher tout, y compris le firmware |
| `--fw FILE` / `--firmware FILE` | — | Mode : flasher le firmware uniquement sur `app0` |
| `--fw-file FILE` | — | Chemin du binaire firmware (compagnon de `--full`) |
| `--port` / `-p` | détection auto | Port série |
| `--baud` | `460800` | Vitesse en bauds |

**`flash_factory.py`**

| Argument | Valeur par défaut | Description |
|----------|---------|-------------|
| `--port` / `-p` | détection auto | Port série |
| `--bin` / `-b` | `installer/factory.bin` | Chemin du binaire d'usine |
| `--baud` | `460800` | Vitesse en bauds |
| `--offset` / `-o` | détection auto depuis le CSV | Offset flash pour la partition d'usine |

---

## Flux de provisionnement complet

Le diagramme de séquence suivant montre comment les outils de flash s'intègrent dans la séquence de provisionnement de bout en bout pour une nouvelle carte :

```mermaid
sequenceDiagram
    participant PC as PC de développement
    participant TOOL as flash_all.py
    participant ESP as Périphérique ESP32-S3
    participant FLASH as Flash SPI

    Note over PC: Le pipeline de build produit :<br/>bootloader.bin, partitions.bin,<br/>factory.bin → installer/

    PC->>TOOL: python flash_all.py --recovery

    TOOL->>TOOL: find_esp32_port() - détection auto
    TOOL->>TOOL: find_factory_offset() - analyse du CSV
    TOOL->>TOOL: check_file() × 3 - validation des binaires

    TOOL->>ESP: esptool --before default_reset (entrez en mode téléchargement)
    TOOL->>FLASH: écriture 0x1000 ← bootloader.bin
    TOOL->>FLASH: écriture 0xC000 ← partitions.bin
    TOOL->>FLASH: écriture 0x7A0000 ← factory.bin
    TOOL->>ESP: --after hard_reset (démarrage sur l'application d'usine)

    ESP->>ESP: Démarrage → l'application de récupération d'usine démarre
    Note over ESP: Menu à l'écran disponible :<br/>mise à jour SD, sélection du démarrage OTA

    Note over PC: Plus tard : déployer le firmware principal
    PC->>TOOL: python flash_all.py --fw firmware.bin
    TOOL->>FLASH: écriture 0x20000 ← firmware.bin
    TOOL->>ESP: hard_reset → démarre le firmware principal
```

---

## Modèle commun entre les cartes

Ce module suit un modèle identique utilisé sur toutes les cartes du projet. La même structure à deux scripts (`flash_all.py` + `flash_factory.py`) apparaît dans :

- [`factory_tools.md`](factory_tools.md) — couvre `esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`, `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7`
- [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) — variante PiBot Pendant V1.0
- [`esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md`](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) — variante BZM TFT35 GT911

Les différences propres à chaque carte se limitent à la disposition des partitions (CSV) et à l'offset de la partition d'usine qui en découle — la logique des scripts est par ailleurs identique sur toutes les cartes. Toute correction ou amélioration du modèle d'outils de flash doit être appliquée de manière cohérente sur toutes les cartes.

---

## Voir aussi

| Document | Relation |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Module parent — vue d'ensemble complète de l'application d'usine |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) | Le binaire de l'application d'usine installé par ces scripts |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Pilote d'affichage ST7796 i80 utilisé dans l'application d'usine |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Entrées bouton, encodeur et tactile utilisées dans l'application d'usine |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Pack de support de la carte — définitions des broches matérielles et intégration LVGL |
| [`factory_tools.md`](factory_tools.md) | Même modèle d'outils de flash appliqué à toutes les autres cartes du projet |
