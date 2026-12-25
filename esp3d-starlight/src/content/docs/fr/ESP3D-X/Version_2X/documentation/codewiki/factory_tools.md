---
title: "Outils d'usine"
---

# Outils d'usine

Le module **factory_tools** est une collection de scripts Python côté hôte situés dans le répertoire `Factory/tools/` de chaque carte. Ces scripts constituent la dernière étape du processus de fabrication et de développement : ils prennent les artefacts binaires produits par le système de build et les envoient vers le matériel physique via USB-série en utilisant **esptool**.

Le module contient deux scripts canoniques partagés par toutes les cartes, plus un générateur spécifique à une carte :

| Script | Objectif |
|---|---|
| `flash_all.py` | Utilitaire de flash multi-mode — recovery, complet ou firmware uniquement |
| `flash_factory.py` | Flash ciblé de la partition factory (recovery) uniquement |
| `gen_ota_initial.py` | Génère un `ota_data_initial.bin.bkp` valide (ESP32-S3-WROOM-CAM uniquement) |

---

## Écosystème du module

Les scripts factory_tools opèrent au sein d'un écosystème de fabrication à trois couches. Il est essentiel de comprendre ce contexte avant d'utiliser les outils.

```mermaid
graph TD
    subgraph "Hôte (PC)"
        BS[build_system<br/>build_one.py / build_mgr.py]
        FT[factory_tools<br/>flash_all.py / flash_factory.py]
        GEN[factory_tools<br/>gen_ota_initial.py]
    end

    subgraph "Disposition de la mémoire flash"
        BL["0x1000 - Bootloader<br/>(custom_bootloader)"]
        PT["0xC000 - Table de partitions"]
        OD["0x10000 - Données OTA<br/>(otadata)"]
        A0["0x20000 - App0<br/>(firmware principal)"]
        FF["0x660000+ - FS flash<br/>(LittleFS / FAT)"]
        FA["0x7A0000+ - App factory<br/>(recovery)"]
    end

    BS -->|produit des binaires| FT
    GEN -->|produit ota_data_initial.bin.bkp| FT
    FT -->|esptool write_flash| BL
    FT -->|esptool write_flash| PT
    FT -->|esptool write_flash| OD
    FT -->|esptool write_flash| A0
    FT -->|esptool write_flash| FA

    style FT fill:#f0f4ff,stroke:#4a6cf7
    style GEN fill:#f0f4ff,stroke:#4a6cf7
```

- **[factory_bootloader](factory_bootloader.md)** — Le binaire de bootloader personnalisé (`bootloader.bin`) que `flash_all.py --recovery` écrit en flash à l'adresse `0x1000`. Il contient la logique de sauvegarde/restauration des données OTA et le mécanisme de récupération par appui long sur le bouton.
- **factory_app** — Le binaire de l'application d'usine (`factory.bin`) écrit en flash dans la partition d'usine. Il fournit le menu intégré à l'appareil pour les mises à jour par carte SD, la sélection de partition et l'autotest matériel.
- **build_system** — Produit tous les artefacts `.bin` qui se retrouvent dans le répertoire `Factory/installer/` de chaque carte avant l'exécution de `flash_all.py`.

---

## Couverture des cartes

Chaque carte prise en charge possède sa propre copie du répertoire des outils. Les scripts sont fonctionnellement identiques d'une carte à l'autre ; les différences propres à chaque carte (puce flash, disposition des partitions) sont gérées automatiquement par l'analyseur CSV de la table de partitions et par l'option `--chip` transmise à esptool.

| Répertoire de la carte | flash_all | flash_factory | gen_ota_initial |
|---|:---:|:---:|:---:|
| `boards/ESP32_S3_WROOM_CAM/Factory/tools/` | — | — | ✓ |
| `boards/esp32_2432s028r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_4827s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048_touch_lcd_7/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s050c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s070c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_bzm_tft35_gt911/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_hmi43v3/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/` | ✓ | ✓ | — |
| `boards/pibot_pendant_v1_0/Factory/tools/` | ✓ | ✓ | — |

> **Remarque :** `ESP32_S3_WROOM_CAM` ne fournit que `gen_ota_initial.py` ; ses opérations de flash sont gérées par le script global `tools/flash_scripts/flash_mgr.py`.

---

## Disposition des adresses de flash

Tous les scripts doivent être cohérents avec la table de partitions. Les adresses fixes sont définies sous forme de constantes en tête de chaque `flash_all.py` :

| Symbole | Adresse | Binaire |
|---|---|---|
| `BOOTLOADER_OFFSET` | `0x1000` | `bootloader.bin` |
| `PARTITIONS_OFFSET` | `0xC000` | `partitions.bin` |
| OTA data | `0x10000` | `ota_data_initial.bin` |
| `APP0_OFFSET` | `0x20000` | firmware principal |
| Décalage de la partition d'usine | détecté automatiquement | `factory.bin` — analysé depuis le CSV, par défaut `0x7A0000` |

```mermaid
block-beta
    columns 1
    block:flash["SPI Flash - 8 MB typical layout"]
        b1["0x1000   Bootloader (bootloader.bin)"]
        b2["0xC000   Partition table (partitions.bin)"]
        b3["0x10000  OTA data (ota_data_initial.bin)"]
        b4["0x20000  App0 / main firmware"]
        b5["0x660000 Flash filesystem (LittleFS / FAT)"]
        b6["0x7A0000 Factory app (factory.bin)"]
    end
```

---

## `flash_all.py` — utilitaire de flash multi-mode

### Aperçu

`flash_all.py` est l'outil de flash principal pour la production et le développement. Il prend en charge trois modes mutuellement exclusifs sélectionnés au moyen d'un argument de ligne de commande obligatoire.

### Modes

| Mode | Ce qui est flashé | Usage typique |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | Configuration initiale de la carte ; restaurer l'infrastructure de recovery |
| `--full --fw <bin>` | bootloader + partitions + factory + firmware | Programmation complète en usine d'une nouvelle unité |
| `--fw <bin>` | firmware uniquement en app0 | Développement : itération rapide sans toucher au recovery |

```mermaid
flowchart LR
    CLI["flash_all.py CLI"] --> MG{Mode ?}

    MG -->|"--recovery"| REC["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset"]
    MG -->|"--full --fw bin"| FULL["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset\nfirmware.bin @ 0x20000"]
    MG -->|"--fw bin"| FW["firmware.bin @ 0x20000"]

    REC --> ESP["esptool write_flash"]
    FULL --> ESP
    FW --> ESP
```

### Référence de la ligne de commande

```
flash_all.py --recovery [--port PORT] [--baud RATE]
flash_all.py --full --fw FIRMWARE.bin [--port PORT] [--baud RATE]
flash_all.py --fw FIRMWARE.bin [--port PORT] [--baud RATE]
```

| Argument | Par défaut | Description |
|---|---|---|
| `--recovery` | — | Flashe le bootloader + les partitions + l'usine |
| `--full` | — | Flashe tout (nécessite `--fw`) |
| `--fw FILE` / `--firmware FILE` | — | Flashe uniquement le firmware vers app0 |
| `--fw-file FILE` | — | Chemin de firmware alternatif à utiliser avec `--full` |
| `--port`, `-p` | détection automatique | Port série (par ex., `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Vitesse en bauds pour esptool |

### Flux d'exécution

```mermaid
flowchart TD
    Start([Start]) --> Parse[Parse CLI arguments]
    Parse --> ValidateMode{Mode valid?}
    ValidateMode -->|No| Err1[Print error, exit 1]
    ValidateMode -->|Yes| DetectPort{Port specified?}

    DetectPort -->|No| AutoPort["Auto-detect via pyserial\nKeywords: CP210x / CH340\nCH9102 / FTDI / USB Serial"]
    DetectPort -->|Yes| UsePort[Use specified port]
    AutoPort --> PortFound{Found?}
    PortFound -->|No| Err2[Print error, exit 1]
    PortFound -->|Yes| UsePort

    UsePort --> BuildList[Build file list]

    BuildList --> RecFull{recovery or full?}
    RecFull -->|Yes| FindOffset[find_factory_offset\nparse partitions CSV]
    FindOffset --> CheckBins[check_file for\nbootloader / partitions / factory]
    CheckBins --> CheckOK{All exist?}
    CheckOK -->|No| Err3[Print error, exit 1]
    CheckOK -->|Yes| AppendBase[Append base files to list]
    RecFull -->|No| NeedFW

    AppendBase --> NeedFW{full or fw mode?}
    NeedFW -->|Yes| CheckFW[check_file firmware]
    CheckFW --> FWok{Exists?}
    FWok -->|No| Err4[Print error, exit 1]
    FWok -->|Yes| AppendFW[Append firmware to list]
    NeedFW -->|No| Flash

    AppendFW --> Flash[flash: invoke esptool subprocess]
    Flash --> FlashOK{Success?}
    FlashOK -->|Yes| Done([Exit 0])
    FlashOK -->|No| Err5[Exit 1]
```

### Détection automatique du port

Le script utilise `serial.tools.list_ports` (pyserial) et compare les descriptions des adaptateurs USB-série aux chaînes d'identification connues des puces ESP32 :

```
CP210x  •  CH340  •  CH9102  •  FTDI  •  USB Serial  •  USB-SERIAL
```

Si aucune correspondance par mot-clé n'est trouvée, le premier port COM disponible est utilisé en solution de repli. S'il n'existe aucun port, le script se termine et invite l'utilisateur à passer `--port` explicitement.

### Détection automatique de l'offset factory

`find_factory_offset()` recherche les fichiers `partitions*.csv` à l'aide de ces motifs glob :

```
partitions*.csv
boards/*/partitions*.csv
```

Il lit chaque CSV ligne par ligne, en cherchant une ligne dont la troisième colonne (subtype) est égale à `factory` (sans distinction de casse), puis renvoie la quatrième colonne (chaîne d'offset). Si aucune correspondance n'est trouvée dans un CSV, la valeur par défaut codée en dur `0x7A0000` est renvoyée — l'offset factory standard pour une disposition de flash de 8 Mo.

### Disposition du répertoire d'installation

Les scripts attendent cette structure de répertoires relative au répertoire `Factory/` de la carte :

```
boards/<board>/Factory/
├── installer/
│   ├── bootloader.bin       ← Custom bootloader binary
│   ├── partitions.bin       ← Compiled partition table
│   └── factory.bin          ← Factory recovery app binary
└── tools/
    ├── flash_all.py
    └── flash_factory.py
```

---

## `flash_factory.py` — outil de flash de la partition factory

### Aperçu

`flash_factory.py` est un outil ciblé à usage unique destiné à flasher uniquement la partition factory (recovery). Il est utile lorsque :

- L'application factory doit être mise à jour sans perturber le bootloader ni l'emplacement du firmware principal.
- Lors du contrôle qualité (QA) de fabrication, une image de recovery défectueuse doit être remplacée de manière isolée.

### Référence de la ligne de commande

```
flash_factory.py [--port PORT] [--bin FILE] [--baud RATE] [--offset HEX]
```

| Argument | Par défaut | Description |
|---|---|---|
| `--port`, `-p` | détection automatique | Port série |
| `--bin`, `-b` | `installer/factory.bin` | Chemin vers le binaire factory |
| `--baud` | `460800` | Vitesse en bauds |
| `--offset`, `-o` | détection automatique | Offset manuel de la partition factory ; remplace la recherche dans le CSV |

### Déroulement de l'exécution

```mermaid
flowchart TD
    Start([Début]) --> CheckBin{factory.bin existe ?}
    CheckBin -->|Non| Err1[Sortie 1]
    CheckBin -->|Oui| CheckOffset{--offset fourni ?}

    CheckOffset -->|Oui| UseOffset[Utiliser l'offset manuel]
    CheckOffset -->|Non| FindCSV["find_factory_offset\nMotifs :\n  partitions*.csv\n  boards/*/partitions*.csv\n  boards/*/*/partitions*.csv"]
    FindCSV --> OffsetFound{Trouvé ?}
    OffsetFound -->|Non| Err2["Afficher une erreur, suggérer --offset\nSortie 1"]
    OffsetFound -->|Oui| UseOffset

    UseOffset --> DetectPort{Port spécifié ?}
    DetectPort -->|Non| AutoPort[Détection automatique via pyserial]
    DetectPort -->|Oui| UsePort[Utiliser le port spécifié]
    AutoPort --> UsePort

    UsePort --> Print[Afficher le récapitulatif du flash\nbinaire / offset / port / bauds]
    Print --> Run["esptool write_flash offset factory.bin"]
    Run --> OK{Succès ?}
    OK -->|Oui| Done([Sortie 0])
    OK -->|Non| Err3[Sortie avec le code de retour d'esptool]
```

> `flash_factory.py` utilise un motif de recherche CSV plus large que `flash_all.py` — il ajoute un troisième niveau de profondeur (`boards/*/*/partitions*.csv`) pour prendre en charge les cartes qui conservent leur table de partitions imbriquée dans un sous-répertoire.

---

## `gen_ota_initial.py` — générateur de données OTA

> **Spécifique à une carte :** Ce script n'est présent que pour `boards/ESP32_S3_WROOM_CAM/`. Toutes les autres cartes s'appuient sur le [factory_bootloader](factory_bootloader.md) pour gérer les données OTA au démarrage (sauvegarde, effacement et restauration).

### Objectif

Le système OTA d'ESP-IDF utilise une partition `otadata` spéciale (8 Ko = deux secteurs de 4 Ko à `0x10000`) pour suivre quel emplacement d'application (`ota_0` / `ota_1`) doit démarrer. Une partition fraîchement effacée est composée uniquement de `0xFF`, ce qu'ESP-IDF interprète comme « aucune entrée OTA valide — revenir au factory ». Pour diriger l'appareil vers le démarrage de `ota_0` (l'emplacement du firmware principal) après la programmation initiale, une entrée valide doit être écrite à l'avance.

`gen_ota_initial.py` génère `ota_data_initial.bin.bkp` contenant exactement une entrée OTA valide pointant vers `ota_0`. Le script `postbuild.cmake` copie ce fichier dans le paquet d'installation sous le nom `ota_data_initial_16MB.bin`, qui est flashé à `0x10000`.

### Format binaire d'une entrée OTA (`esp_ota_select_entry_t`, 32 octets)

| Octets | Champ | Valeur | Signification |
|---|---|---|---|
| 0–3 | `ota_seq` | `1` (uint32 LE) | Séquence impaire → emplacement 0 = `ota_0` |
| 4–23 | `seq_label[20]` | `0xFF × 20` | Non utilisé |
| 24–27 | `ota_state` | `0xFFFFFFFF` | `OTA_IMG_VALID` |
| 28–31 | `crc32` | calculée | CRC32 (polynôme Ethernet `0xEDB88320`) sur les octets 0–27 |

> **Note sur la disposition :** ESP-IDF 5.x place `ota_state` à l'offset 24, en chevauchement avec le champ nommé `unused[4]` dans la documentation SDK plus ancienne. Les commentaires du script signalent explicitement cette divergence.

### Règle de sélection du slot OTA

| Valeur de `ota_seq` | Slot sélectionné |
|---|---|
| `1` (impair) | `ota_0` — app0 à `0x20000` |
| `2` (pair) | `ota_1` |
| `0xFFFFFFFF` (effacé) | Repli sur la partition factory |

### Structure du fichier de sortie

```
ota_data_initial.bin.bkp  (8192 bytes total)
├── Sector 1  (4096 bytes)
│   ├── Bytes  0–31    valid esp_ota_select_entry_t  (seq=1 → ota_0)
│   └── Bytes 32–4095  0xFF padding
└── Sector 2  (4096 bytes)
    └── Bytes 0–4095   0xFF  (no second entry required)
```

### Flux de génération

```mermaid
flowchart TD
    Start(["python tools/gen_ota_initial.py"]) --> Dirs["Résolution des chemins :\nscript_dir / factory_dir\noutput = factory_dir/ota_data_initial.bin.bkp"]
    Dirs --> Entry["make_ota_entry(seq=1)"]
    Entry --> Pack["struct.pack_into:\n  ota_seq=1 at offset 0\n  ota_state=0xFFFFFFFF at offset 24\n  CRC32(bytes[0:28]) at offset 28"]
    Pack --> Sectors["Construction des secteurs :\n  sector1[0:32] = entry\n  sector1[32:] = 0xFF\n  sector2 = 0xFF x 4096"]
    Sectors --> Write["Écrire 8192 octets dans\nota_data_initial.bin.bkp"]
    Write --> Print["Afficher le chemin, la taille, le slot, la CRC"]
    Print --> Done([Fin])
```

### CRC32 Implementation

Le script implémente en interne le CRC32 standard d'Ethernet (polynôme `0xEDB88320`), sans dépendance externe au-delà de la bibliothèque standard de Python :

```python
def crc32(data: bytes) -> int:
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xEDB88320
            else:
                crc >>= 1
    return crc ^ 0xFFFFFFFF
```

### Utilisation

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py
# Generated: .../ota_data_initial.bin.bkp  (8192 bytes)
# Entry: seq=1 -> ota_0 (app0)
# CRC32: 0xXXXXXXXX
```

> Ce fichier doit exister **avant** d'exécuter `idf.py build`. Le hook `postbuild.cmake` échoue si le fichier est absent.

---

## Dépendances

| Paquet | Rôle |
|---|---|
| `esptool` | Invoqué comme `python -m esptool` via `subprocess`. Doit être installé dans l'environnement Python actif. |
| `pyserial` | `serial.tools.list_ports` pour la détection automatique des ports COM. |
| `argparse` | Bibliothèque standard — analyse des arguments de la CLI. |
| `struct` | Bibliothèque standard — packing binaire (`gen_ota_initial.py` uniquement). |
| `glob`, `csv`, `os`, `sys`, `subprocess` | Bibliothèque standard — découverte de fichiers, invocation de processus. |

### Installation

```bash
pip install esptool pyserial
```

---

## Flux de travail typiques

### 1. Programmation initiale de la carte (production)

```bash
cd boards/esp32s3_8048s043c/Factory
# Binaries must be in installer/ first (see build_system docs)
python tools/flash_all.py --full --fw ../../build/firmware.bin
```

### 2. Infrastructure de récupération uniquement

À utiliser lorsque le slot firmware principal sera programmé séparément (par ex. via OTA sur le terrain) :

```bash
python tools/flash_all.py --recovery
```

### 3. Itération de firmware de développement

Mettre à jour uniquement le slot de l'application ; laisser l'infrastructure de récupération intacte :

```bash
python tools/flash_all.py --fw build/firmware.bin --port /dev/ttyUSB0
```

### 4. Re-flasher uniquement l'application factory

```bash
python tools/flash_factory.py --bin installer/factory.bin --port COM5
```

### 5. Remplacement manuel de l'offset

Lorsque vous travaillez avec une disposition de partitions non standard :

```bash
python tools/flash_factory.py --offset 0x780000 --port /dev/ttyUSB0
```

### 6. Générer les données OTA (ESP32-S3-WROOM-CAM uniquement)

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py   # must run before idf.py build
```

---

## Référence de gestion des erreurs

| Condition | Comportement du script |
|---|---|
| Fichier binaire introuvable | Affiche `Error: <name> not found at <path>` et se termine avec le code 1 |
| Aucun port série détecté | Affiche une erreur de détection, renvoie l'utilisateur vers `--port` ; se termine avec le code 1 |
| Offset factory absent de tous les CSV | `flash_factory.py` se termine avec le code 1 et un indice sur `--offset` ; `flash_all.py` revient à la valeur par défaut `0x7A0000` |
| `--full` sans `--fw` | L'analyseur d'arguments le détecte immédiatement et se termine avec le code 2 |
| `esptool` non installé | `FileNotFoundError` intercepté ; affiche l'indice `pip install esptool` ; se termine avec le code 1 |
| Échec d'écriture esptool | `CalledProcessError` intercepté ; se termine avec le code de retour d'esptool |

---

## Relation avec les autres modules factory

```mermaid
flowchart LR
    BS["build_system\nbuild_one.py / variants.py"] -->|"produit installer/*.bin"| FT

    subgraph FT["factory_tools (ce module)"]
        FA2["flash_all.py\nrecovery / full / fw"]
        FF["flash_factory.py\npartition factory uniquement"]
        GEN["gen_ota_initial.py\ngénérateur de données OTA"]
    end

    FT -->|"bootloader @ 0x1000\npartitions @ 0xC000\nfactory @ 0x7A0000+\nfirmware @ 0x20000"| HW["Matériel ESP32\nSPI Flash"]

    GEN -->|"ota_data_initial.bin.bkp\nvia postbuild.cmake"| FT

    subgraph DEVICE["Écosystème factory sur l'appareil"]
        FB["factory_bootloader\nsauvegarde / restauration OTA\nrécupération par appui long sur le bouton"]
        APP["factory_app\nmenu de mise à jour SD\ntest matériel\ninstantané"]
    end

    HW --> DEVICE
```

| Module associé | Documentation |
|---|---|
| Bootloader personnalisé (sauvegarde OTA, récupération par appui long) | [factory_bootloader.md](factory_bootloader.md) |
| Application factory (menu sur l'appareil, GFX, mise à jour SD) | factory_app.md |


## Documents de conception (dépôt)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
