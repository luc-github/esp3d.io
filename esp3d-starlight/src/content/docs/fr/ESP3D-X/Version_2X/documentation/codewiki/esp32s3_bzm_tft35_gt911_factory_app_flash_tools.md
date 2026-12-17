---
title: "ESP32-S3 BZM TFT35 GT911 — Outils de flash de l'application d'usine"
---

# ESP32-S3 BZM TFT35 GT911 — Outils de flash de l'application d'usine

Sous-module flash-tools de l'application d'usine **esp32s3_bzm_tft35_gt911**.  
Deux scripts Python gèrent tous les flux de flash de production et de développement pour cette carte : un orchestrateur multi-modes complet (`flash_all.py`) et un utilitaire ciblé sur une seule partition (`flash_factory.py`).

---

## Table des matières

1. [Objet et périmètre](#1-objet-et-périmètre)
2. [Architecture du module](#2-architecture-du-module)
3. [Référence des scripts](#3-référence-des-scripts)
   - 3.1 [`flash_all.py` — Orchestrateur multi-modes](#31-flash_allpy--orchestrateur-multi-modes)
   - 3.2 [`flash_factory.py` — Utilitaire de partition d'usine](#32-flash_factorypy--utilitaire-de-partition-dusine)
4. [Référence des modes de flash](#4-référence-des-modes-de-flash)
5. [Disposition de la mémoire flash de l'ESP32-S3](#5-disposition-de-la-mémoire-flash-de-lesp32-s3)
6. [Détection automatique du port et de l'offset](#6-détection-automatique-du-port-et-de-loffset)
7. [Flux de données](#7-flux-de-données)
8. [Dépendances](#8-dépendances)
9. [Exemples d'utilisation](#9-exemples-dutilisation)
10. [Cohérence entre les cartes](#10-cohérence-entre-les-cartes)
11. [Modules associés](#11-modules-associés)

---

## 1. Objet et périmètre

Le sous-module flash-tools fournit des scripts Python côté hôte, utilisés en production et pendant le développement du firmware pour programmer la carte **ESP32-S3 BZM TFT35 GT911** via USB-UART.

Les deux scripts couvrent trois phases distinctes du cycle de vie :

| Phase | Script | Ce qui est écrit dans la flash |
|---|---|---|
| **Provisionnement initial** | `flash_all.py --recovery` | Bootloader personnalisé + table de partitions + application de récupération d'usine |
| **Flash complet** | `flash_all.py --full --fw <bin>` | Bootloader + table de partitions + application de récupération d'usine + firmware principal |
| **Mise à jour du firmware (développement)** | `flash_all.py --fw <bin>` | Binaire du firmware principal uniquement (slot app0) |
| **Flash de la seule partition d'usine** | `flash_factory.py` | Partition de récupération d'usine uniquement |

Les deux scripts reposent sur **esptool** (invoqué via `python -m esptool`) et détectent automatiquement le port série et l'offset de la partition d'usine lorsque cela est possible, sans qu'aucune commande manuelle ne soit nécessaire dans le cas courant.

---

## 2. Architecture du module

### 2.1 Position dans l'arborescence des modules de l'application d'usine

```mermaid
graph TD
    FAP["esp32s3_bzm_tft35_gt911_factory_app<br/>(parent module)"]

    FAP --> DISP["esp32s3_bzm_tft35_gt911_factory_app_display<br/>ST7796 driver · GFX renderer"]
    FAP --> INPUT["esp32s3_bzm_tft35_gt911_factory_app_input<br/>Buttons · Encoder · GT911 touch"]
    FAP --> REC["esp32s3_bzm_tft35_gt911_factory_app_recovery<br/>Recovery UI · OTA restore · SD update"]
    FAP --> TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools<br/>flash_all.py · flash_factory.py"]

    BUILD["esp32s3_bzm_tft35_gt911_build<br/>build_one.py · common.py · variants.py"]
    BSP["esp32s3_bzm_tft35_gt911_bsp<br/>board_init · LVGL flush · touch callbacks"]

    BUILD --> FAP
    BSP --> FAP

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

### 2.2 Relations entre les composants

```mermaid
graph LR
    subgraph HOST ["Host Machine (Python 3)"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin"]
    end

    subgraph TOOLS_LIB ["Python Libraries"]
        ESPTOOL["esptool (pip)"]
        SERIAL["pyserial"]
    end

    subgraph TARGET ["ESP32-S3 Flash (8 MB)"]
        F_BOOT["0x001000 - Bootloader"]
        F_PART["0x00C000 - Partition table"]
        F_APP0["0x020000 - app0 (main firmware)"]
        F_FACTORY["0x7A0000 - factory (recovery)"]
    end

    FA -- reads --> CSV
    FA -- reads --> BOOT
    FA -- reads --> PART
    FA -- reads --> FACT
    FA -- reads --> FW
    FF -- reads --> CSV
    FF -- reads --> FACT
    FA -- invokes --> ESPTOOL
    FF -- invokes --> ESPTOOL
    FA -- uses --> SERIAL
    FF -- uses --> SERIAL

    BOOT --> F_BOOT
    PART --> F_PART
    FACT --> F_FACTORY
    FW  --> F_APP0

    ESPTOOL -- "USB-UART 460800 baud" --> TARGET
```

---

## 3. Référence des scripts

### 3.1 `flash_all.py` — Orchestrateur multi-modes

**Emplacement :** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_all.py`

L'outil de flash principal, qui couvre tous les scénarios de déploiement grâce à des modes mutuellement exclusifs.

#### Interface CLI

```
flash_all.py [--port PORT] [--baud BAUD] <MODE> [--fw-file FILE]

Modes (mutually exclusive, one required):
  --recovery                           Bootloader + partitions + factory
  --full                               Bootloader + partitions + factory + firmware
  --fw FILE / --firmware FILE          Firmware only (app0)
```

| Argument | Valeur par défaut | Description |
|---|---|---|
| `--port` / `-p` | détection auto | Port série (par ex. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Vitesse UART transmise à esptool |
| `--recovery` | — | Mode de configuration initiale en production |
| `--full` | — | Mode de flash complet ; nécessite `--fw-file` ou `--fw` |
| `--fw FILE` / `--firmware FILE` | — | Mode firmware seul pour le développement |
| `--fw-file FILE` | — | Chemin du binaire du firmware (forme alternative pour `--full`) |

#### Fonctions internes principales

| Fonction | Objet |
|---|---|
| `main()` | Analyse des arguments, répartition des modes, orchestration |
| `find_factory_offset()` | Analyse `partitions*.csv` pour obtenir l'offset de l'entrée `factory` |
| `find_esp32_port()` | Parcourt les ports série ; recherche les descripteurs CP210x, CH340, CH910, FTDI |
| `check_file(path, name)` | Valide l'existence d'un binaire requis et affiche sa taille |
| `flash(port, baud, files)` | Construit et exécute la commande `esptool write_flash` |

#### Constantes de flash codées en dur

```python
BAUD_RATE         = "460800"
BOOTLOADER_BIN    = "installer/bootloader.bin"
PARTITIONS_BIN    = "installer/partitions.bin"
FACTORY_BIN       = "installer/factory.bin"
BOOTLOADER_OFFSET = "0x1000"
PARTITIONS_OFFSET = "0xC000"
APP0_OFFSET       = "0x20000"
```

L'offset de la partition d'usine n'est **pas** codé en dur pour la commande de flash ; il est toujours résolu par `find_factory_offset()` à l'exécution, avec une valeur de repli de `0x7A0000` pour les dispositions de flash de 8 Mo.

---

### 3.2 `flash_factory.py` — Utilitaire de partition d'usine

**Emplacement :** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_factory.py`

Un script ciblé à usage unique qui ne flash que la partition d'usine (récupération). Conçu pour :
- Reprogrammer la partition de récupération sans perturber le firmware principal.
- Les flux de ligne de production où seule l'image de récupération a été mise à jour.

#### Interface CLI

```
flash_factory.py [--port PORT] [--bin FILE] [--baud BAUD] [--offset OFFSET]
```

| Argument | Valeur par défaut | Description |
|---|---|---|
| `--port` / `-p` | détection auto | Port série |
| `--bin` / `-b` | `installer/factory.bin` | Binaire à flasher |
| `--baud` | `460800` | Vitesse UART |
| `--offset` / `-o` | détection auto depuis le CSV | Offset de la partition d'usine |

#### Fonctions internes principales

| Fonction | Objet |
|---|---|
| `main()` | Analyse des arguments, validation des fichiers, invocation d'esptool |
| `find_factory_offset()` | Recherche dans `partitions*.csv` et `boards/*/partitions*.csv` le sous-type `factory` |
| `find_esp32_port()` | Même heuristique de détection de port que `flash_all.py` |

> **Différence avec `flash_all.py` :** lorsque `find_factory_offset()` ne trouve aucune correspondance dans le CSV, `flash_factory.py` renvoie `None` et se termine avec une erreur explicite invitant l'utilisateur à passer `--offset` manuellement. `flash_all.py`, lui, bascule silencieusement vers `0x7A0000`.

---

## 4. Référence des modes de flash

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Parse arguments]
    PARSE --> PORT{Port specified?}
    PORT -- No --> AUTOPORT[Auto-detect USB-UART port]
    PORT -- Yes --> MODE
    AUTOPORT --> MODE

    MODE{Mode?}

    MODE -- "--recovery" --> REC_OFFSET[find_factory_offset]
    REC_OFFSET --> REC_CHECK["Verify:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    REC_CHECK -- OK --> REC_FLASH["Flash:\n0x1000  bootloader\n0xC000  partitions\nauto    factory"]

    MODE -- "--full" --> FULL_OFFSET[find_factory_offset]
    FULL_OFFSET --> FULL_CHECK["Verify:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    FULL_CHECK -- OK --> FULL_FLASH["Flash:\n0x1000  bootloader\n0xC000  partitions\nauto    factory\n0x20000 firmware"]

    MODE -- "--fw FILE" --> FW_CHECK["Verify:\nfirmware.bin"]
    FW_CHECK -- OK --> FW_FLASH["Flash:\n0x20000 firmware"]

    REC_CHECK -- Fail --> ERR([Exit 1])
    FULL_CHECK -- Fail --> ERR
    FW_CHECK -- Fail --> ERR

    REC_FLASH --> DONE([Done / Exit 0])
    FULL_FLASH --> DONE
    FW_FLASH --> DONE
```

---

## 5. Disposition de la mémoire flash de l'ESP32-S3

Les constantes d'adresse utilisées par ces scripts correspondent à la disposition de partitions fixe convenue entre le bootloader et le CSV des partitions.

```
┌──────────────────────────────────────────────────────────────┐
│  Address     Region                       Script constant     │
├──────────────────────────────────────────────────────────────┤
│  0x000000    (unused by these scripts)                        │
│  0x001000    Bootloader               ← BOOTLOADER_OFFSET     │
│  0x00C000    Partition table          ← PARTITIONS_OFFSET     │
│  0x010000    OTA data (otadata)                               │
│  0x020000    app0 / main firmware     ← APP0_OFFSET           │
│  ...         Filesystem partitions                            │
│  0x7A0000    factory / recovery       ← find_factory_offset() │
│              (8 MB layout default)                            │
└──────────────────────────────────────────────────────────────┘
```

> **Remarque :** l'offset de la partition d'usine est lu dynamiquement depuis `partitions*.csv` à l'exécution. La valeur `0x7A0000` est la valeur de repli pour une disposition de flash de 8 Mo. Vérifiez toujours l'offset correct par rapport au CSV fourni avec la compilation avant d'utiliser des remplacements via `--offset`, surtout si la carte utilise une flash de 4 Mo (valeur de repli typique : `0x320000`).

---

## 6. Détection automatique du port et de l'offset

### 6.1 Détection du port série

Les deux scripts partagent la même heuristique : ils parcourent `serial.tools.list_ports.comports()` et comparent avec les descripteurs des puces USB-UART ESP32 connues.

**Mots-clés recherchés :** `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`

```mermaid
flowchart LR
    LP[list_ports.comports] --> MATCH{Description matches\nknown ESP32 chip?}
    MATCH -- Yes --> RETURN[Return port.device]
    MATCH -- No --> NEXT[Next port]
    NEXT --> MATCH
    NEXT -- "No more ports" --> FALLBACK{Any port listed?}
    FALLBACK -- Yes --> FIRST["Return ports[0].device\n(first available fallback)"]
    FALLBACK -- No --> ERR["Exit 1:\nno port detected\nUse --port to specify"]
```

### 6.2 Détection de l'offset de la partition d'usine

`find_factory_offset()` parcourt les fichiers CSV correspondant à des motifs glob, analyse chaque ligne non commentée comme un descripteur de partition séparé par des virgules, puis renvoie le champ d'offset de la première entrée dont la colonne de **sous-type** vaut `factory` (sans distinction de casse).

**Motifs de recherche (dans l'ordre) :**
1. `partitions*.csv`
2. `boards/*/partitions*.csv`
3. `boards/*/*/partitions*.csv` *(flash_factory.py uniquement)*

```mermaid
flowchart TD
    GLOBS["Glob patterns:\npartitions*.csv\nboards/*/partitions*.csv"] --> ITER[Iterate matching files]
    ITER --> OPEN[Open CSV file]
    OPEN --> LINE[Read line]
    LINE --> SKIP{Comment or blank?}
    SKIP -- Yes --> LINE
    SKIP -- No --> SPLIT["Split by comma → parts[]"]
    SPLIT --> CHECK{"parts[2].lower()\n== 'factory'?"}
    CHECK -- Yes --> RETURN["Return parts[3]\n(offset string)"]
    CHECK -- No --> LINE
    ITER -- "No match in any file" --> DEFAULT["flash_all.py → '0x7A0000' (fallback)\nflash_factory.py → None → Exit 1"]
```

---

## 7. Flux de données

### 7.1 Séquence de flash de bout en bout (mode `--full`)

```mermaid
sequenceDiagram
    participant Dev as Developer / CI
    participant FA as flash_all.py
    participant FS as installer/ directory
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3 Board

    Dev->>FA: python flash_all.py --full --fw firmware.bin

    FA->>FA: Parse arguments & validate mode
    FA->>FA: Auto-detect serial port
    FA->>CSV: find_factory_offset()
    CSV-->>FA: offset (e.g. "0x7A0000")

    FA->>FS: check_file(bootloader.bin)
    FA->>FS: check_file(partitions.bin)
    FA->>FS: check_file(factory.bin)
    FA->>FS: check_file(firmware.bin)
    FS-->>FA: All files verified

    FA->>EST: esptool --chip esp32 --port <port> --baud 460800<br/>write_flash 0x1000 bootloader.bin<br/>0xC000 partitions.bin<br/>0x7A0000 factory.bin  0x20000 firmware.bin

    EST->>HW: USB-UART @ 460800 baud
    HW-->>EST: Flash ACK
    EST-->>FA: subprocess exit 0
    FA-->>Dev: "Flash successful!"
```

### 7.2 Séquence usine uniquement (`flash_factory.py`)

```mermaid
sequenceDiagram
    participant Op as Operator
    participant FF as flash_factory.py
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3 Board

    Op->>FF: python flash_factory.py

    FF->>FF: Auto-detect serial port
    FF->>CSV: find_factory_offset()
    CSV-->>FF: offset

    FF->>FF: Verify factory.bin exists & print size
    FF->>EST: esptool --port <port> --baud 460800<br/>write_flash <offset> factory.bin

    EST->>HW: USB-UART @ 460800 baud
    HW-->>EST: Flash ACK
    EST-->>FF: subprocess exit 0
    FF-->>Op: "Factory partition flashed successfully!"
```

---

## 8. Dépendances

### 8.1 Exécution (hôte)

| Dépendance | Version | Rôle |
|---|---|---|
| Python 3 | ≥ 3.7 | Interpréteur de script |
| `esptool` | ≥ 4.x | Écriture de la flash via `python -m esptool` |
| `pyserial` | ≥ 3.x | Énumération des ports série (`serial.tools.list_ports`) |

Installer avec :

```bash
pip install esptool pyserial
```

### 8.2 Fichiers d'entrée

Tous les fichiers binaires d'entrée sont attendus dans le répertoire `installer/` relatif à l'emplacement du script, sauf indication contraire via la CLI.

| Fichier | Produit par | Description |
|---|---|---|
| `installer/bootloader.bin` | Build de l'application usine ESP-IDF | Bootloader personnalisé avec des crochets de sauvegarde des données OTA |
| `installer/partitions.bin` | Build de l'application usine ESP-IDF | Table de partitions binaire compilée |
| `installer/factory.bin` | Build de l'application usine ESP-IDF | Binaire de l'application de récupération / usine |
| `<firmware>.bin` | Build du firmware du boîtier de commande principal | Application principale du boîtier de commande; chemin fourni par l'appelant |

> Le répertoire `installer/` et ses binaires sont générés par le pipeline de build décrit dans [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md).

### 8.3 CSV de la table de partitions

Les deux scripts recherchent `partitions*.csv` afin de résoudre dynamiquement l'offset de la partition usine. Ce CSV fait partie du projet ESP-IDF de la carte et est également utilisé par le système de build. Aucun CSV n'est nécessaire au moment du flashage si `--offset` est fourni manuellement.

---

## 9. Exemples d'utilisation

### 9.1 Provisionnement initial de la carte (mode récupération)

Programme le bootloader, la table de partitions et l'application de récupération usine. L'emplacement du firmware principal reste non programmé; la carte démarrera sur l'interface de récupération au premier allumage.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect port
python flash_all.py --recovery

# Specify port explicitly (Linux / macOS)
python flash_all.py --recovery --port /dev/ttyUSB0

# Specify port explicitly (Windows)
python flash_all.py --recovery --port COM3
```

### 9.2 Flashage usine complet (mode complet)

Programme toutes les partitions, y compris le firmware principal. Utilisé pour la programmation finale en production ou la restauration complète de la carte.

```bash
# Using --fw-file
python flash_all.py --full --fw-file ../../build/esp32s3_bzm_tft35_gt911.bin

# Using short alias --fw with explicit port
python flash_all.py --full --fw ../../build/esp32s3_bzm_tft35_gt911.bin --port COM4
```

### 9.3 Mise à jour du firmware de développement

Flashe uniquement le binaire du firmware principal dans l'emplacement `app0` à `0x20000`. C'est le chemin d'itération le plus rapide pendant le développement; il laisse intacts la partition usine, la table de partitions et le bootloader.

```bash
python flash_all.py --fw build/output/firmware.bin
```

### 9.4 Rafraîchir uniquement la partition usine

Reprogramme seulement la partition de récupération/usine — par exemple après une mise à jour de l'interface de récupération ou du comportement de l'application usine.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect everything
python flash_factory.py

# Override offset for a non-standard layout
python flash_factory.py --offset 0x320000

# Specify a custom binary and port
python flash_factory.py --bin /path/to/new_factory.bin --port COM5
```

### 9.5 Remplacement du débit en bauds

Lorsque les adaptateurs ou les câbles USB sont peu fiables à 460800 bauds :

```bash
python flash_all.py --recovery --baud 115200
python flash_factory.py --baud 230400
```

---

## 10. Cohérence entre les cartes

Le schéma des outils de flashage (`flash_all.py` + `flash_factory.py`) est reproduit à l'identique dans chaque variante de carte de ce dépôt. Toutes les variantes partagent les mêmes signatures de fonctions, les mêmes heuristiques de détection de la puce et les mêmes conventions de répertoire `installer/`.

```mermaid
graph TD
    TMPL["Shared Flash Tool Pattern\nflash_all.py + flash_factory.py"]

    TMPL --> B1["esp32_2432s028r/Factory/tools/"]
    TMPL --> B2["esp32_3248s035c/Factory/tools/"]
    TMPL --> B3["esp32_3248s035r/Factory/tools/"]
    TMPL --> B4["esp32s3_4827s043c/Factory/tools/"]
    TMPL --> B5["esp32s3_8048s043c/Factory/tools/"]
    TMPL --> B6["esp32s3_8048s050c/Factory/tools/"]
    TMPL --> B7["esp32s3_8048s070c/Factory/tools/"]
    TMPL --> B8["esp32s3_8048_touch_lcd_7/Factory/tools/"]
    TMPL --> B9["esp32s3_hmi43v3/Factory/tools/"]
    TMPL --> B10["esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/"]
    TMPL --> B11["pibot_pendant_v1_0/Factory/tools/"]
    TMPL --> CURRENT["esp32s3_bzm_tft35_gt911/Factory/tools/\n← this module"]

    style CURRENT fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Les différences propres à chaque carte se limitent à :
- **Offset de la partition usine** — résolu à partir du `partitions*.csv` propre à chaque carte.
- **Chaîne de cible de la puce** — `flash_all.py` passe `--chip esp32`; la détection automatique d'esptool gère ESP32-S3 de manière transparente, sans remplacement spécifique à la carte.

---

## 11. Modules associés

| Module | Documentation | Relation |
|---|---|---|
| Application de récupération usine | [esp32s3_bzm_tft35_gt911_factory_app_recovery.md](esp32s3_bzm_tft35_gt911_factory_app_recovery.md) | Produit le `installer/factory.bin` que ces scripts flashent; implémente l'interface de restauration OTA et de mise à jour SD |
| Sous-système d'affichage usine | [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Pilote d'écran SPI ST7796 et moteur de rendu GFX liés dans `factory.bin` |
| Sous-système d'entrée usine | [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Boutons, encodeur rotatif et tactile GT911 liés dans `factory.bin` |
| Système de build de la carte | [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Génère tous les binaires de `installer/` utilisés par ces scripts |
| Paquet de support de la carte | [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | BSP utilisé par le binaire du firmware principal que les modes `--fw` / `--full` écrivent dans `app0` |
| Bootloader usine | [factory_bootloader.md](factory_bootloader.md) | Bootloader personnalisé écrit à `0x1000`; implémente la sauvegarde des données OTA déclenchée par un appui sur un bouton au démarrage |
| Guide général des outils | [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Référence des outils à l'échelle du projet, incluant les utilitaires de flashage, le test WebSocket et les scripts de pont |
| Documentation usine | [docs/Factory/](docs/Factory/) | Documentation de haut niveau sur le processus de fabrication et le flux de provisionnement |
