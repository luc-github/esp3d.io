---
title: "tools_build_scripts_utilities"
---

# tools_build_scripts_utilities

## Introduction

Le module `tools_build_scripts_utilities` est une collection ciblée de trois scripts utilitaires autonomes exécutés au moment du build, qui traitent des préoccupations spécifiques et orthogonales de la chaîne de publication du firmware. Ils se situent à côté — mais sont indépendants de — du système de gestion du build plus vaste (voir [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)) et de la chaîne de ressources de l'interface web (voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).

| Script | Objectif |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Dérive, à partir d'une configuration BT/WiFi maîtresse, les variantes `sdkconfig` par transport pour la carte LCD DLC32 MAX |
| `gen_ota_initial.py` | Génère le binaire `otadata` de 8 Ko qui indique au bootloader ESP-IDF de démarrer sur `ota_0` au premier allumage |
| `png_to_lvgl_c.py` | Convertit des fichiers d'icônes PNG en sources d'images C LVGL v9 (`.c`) pour les jeux d'icônes **compilés statiquement** |

Les trois scripts sont écrits en Python 3 pur, n'exigent aucun environnement de build du firmware et peuvent être invoqués directement depuis la ligne de commande ou appelés par des pipelines CI et des wrappers `build_scripts/` au niveau de la carte (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Build_and_Development_Tools["Outils de build &amp; de développement"]
        BM["tools_build_scripts_build_management<br/>(build_mgr.py, size_report.py, …)"]
        UIR["tools_build_scripts_ui_resources<br/>(generate_resources.py, resources_config.py, …)"]
        UTIL["tools_build_scripts_utilities<br/><b>← ce module</b>"]
    end

    subgraph UTIL_scripts["Scripts utilitaires"]
        DLC["gen_dlc32_split_sdkconfig.py"]
        OTA["gen_ota_initial.py"]
        PNG["png_to_lvgl_c.py"]
    end

    UTIL --> UTIL_scripts

    DLC -->|lit/écrit| SDKCFG["boards/dlc32_max_lcd/sdkconfig.*"]
    OTA -->|écrit| OTABIN["ota_data_initial_*.bin"]
    PNG -->|lit| RESCFG["resources_config.py<br/>(liste IMAGES)"]
    PNG -->|appelle| LVGL_SCRIPT["components/lvgl/scripts/LVGLImage.py"]
    PNG -->|produit| C_FILES["main/display/cnc/fw/res/images/*.c<br/>main/display/res/images/*.c"]
    RESCFG -.->|partagé avec| UIR

    OTABIN -->|utilisé par| FLASH["Déploiement Flash / OTA"]
    SDKCFG -->|utilisé par| BM
    C_FILES -->|compilé dans| FW["Binaire firmware"]
```

---

## Relations entre les composants

```mermaid
graph LR
    subgraph gen_dlc32_split_sdkconfig["gen_dlc32_split_sdkconfig.py"]
        PARSE["parse()"]
        TRANSFORM["transform()"]
        SET_OR_UNSET["set_or_unset()"]
        REMOVE_KEYS["remove_keys()"]
        BLE_KEYS["BLE_ONLY_KEYS (constant set)"]
        CLASSIC_KEYS["CLASSIC_ONLY_KEYS (constant set)"]
    end

    subgraph gen_ota_initial["gen_ota_initial.py"]
        CRC32["crc32()"]
        MAKE_ENTRY["make_ota_entry()"]
        GEN_OTA["generate_ota_initial()"]
        MAIN_OTA["main()"]
    end

    subgraph png_to_lvgl_c["png_to_lvgl_c.py"]
        RESIZE["resize_png()"]
        CONVERT_ONE["convert_one()"]
        LOAD_IMG_CFG["load_image_configs()"]
        FIND_SRC["find_source_png()"]
        BATCH_CNC["batch_cnc_images()"]
        BATCH_SHARED["batch_shared_images()"]
        CONVERT_DIR["_convert_dir()"]
        MAIN_PNG["main()"]
    end

    TRANSFORM --> PARSE
    TRANSFORM --> SET_OR_UNSET
    TRANSFORM --> REMOVE_KEYS
    TRANSFORM --> BLE_KEYS
    TRANSFORM --> CLASSIC_KEYS

    MAIN_OTA --> GEN_OTA
    GEN_OTA --> MAKE_ENTRY
    MAKE_ENTRY --> CRC32

    MAIN_PNG --> CONVERT_ONE
    MAIN_PNG --> BATCH_CNC
    MAIN_PNG --> BATCH_SHARED
    BATCH_CNC --> CONVERT_DIR
    BATCH_SHARED --> CONVERT_DIR
    CONVERT_DIR --> FIND_SRC
    CONVERT_DIR --> CONVERT_ONE
    FIND_SRC --> LOAD_IMG_CFG
    CONVERT_ONE --> RESIZE
```

---

## Référence des scripts

### 1. `gen_dlc32_split_sdkconfig.py`

**Emplacement :** `tools/build_scripts/gen_dlc32_split_sdkconfig.py`

#### Objectif

La carte LCD DLC32 MAX prend en charge trois modes de transport radio distincts — Bluetooth série classique, BT BLE et série/WiFi simple. Chaque mode nécessite un `sdkconfig` ESP-IDF différent, car les options de la pile du contrôleur Bluetooth sont mutuellement exclusives et représentent un coût en RAM significatif. Maintenir trois fichiers `sdkconfig` séparés modifiés à la main provoquerait des dérives ; ce script dérive programmatiquement les variantes `bt_serial`, `bt_ble` et `serial` à partir d'un unique fichier source faisant foi.

#### Entrées et sorties

| Fichier source | Argument de mode | Fichier de sortie |
|---|---|---|
| `sdkconfig.8mb.bt` | `bt_serial` | `sdkconfig.8mb.bt_serial` |
| `sdkconfig.8mb.bt` | `bt_ble` | `sdkconfig.8mb.bt_ble` |
| `sdkconfig.8mb.wifi` | `serial` | `sdkconfig.8mb.serial` |

Tous les chemins sont relatifs à `boards/dlc32_max_lcd/`.

#### Modes de transformation

```mermaid
flowchart TD
    SRC["sdkconfig source<br/>(analyse en lignes + dict de clés)"]
    SRC --> MODE{mode ?}
    MODE -->|bt_serial| BS["Désactiver les clés BLE<br/>Définir le contrôleur : BR/EDR uniquement<br/>Supprimer les lignes BLE_ONLY_KEYS"]
    MODE -->|bt_ble| BB["Désactiver les clés BT classique<br/>Définir le contrôleur : BLE uniquement<br/>Supprimer les lignes CLASSIC_ONLY_KEYS"]
    MODE -->|serial| SER["Désactiver BT entièrement<br/>Désactiver WiFi<br/>Désactiver la pile de coexistence"]
    BS --> OUT["Écrire le sdkconfig de sortie"]
    BB --> OUT
    SER --> OUT
```

#### Fonctions principales

**`parse(path: Path) → (lines, keys)`**
Lit le fichier sdkconfig et le charge dans une liste de lignes brutes et un dictionnaire associant chaque clé `CONFIG_*` à son tuple `(state, value, line_index)`. Reconnaît les deux formes `KEY=value` et `# CONFIG_KEY is not set`.

**`transform(source, mode, out)`**
Point d'entrée de haut niveau. Appelle `parse`, applique les mutations propres au mode via `set_or_unset` et `remove_keys`, puis écrit le résultat dans `out`.

**`set_or_unset(lines, keys, key, enable)`**
Modifie une seule ligne sur place : la définit à `KEY=y` lorsque `enable=True`, ou à `# KEY is not set` lorsque `False`. Ne fait rien si la clé est absente — sans risque pour les options de configuration qui peuvent ne pas exister dans les anciennes versions d'IDF.

**`remove_keys(lines, keys, key_set)`**
Renvoie une liste de lignes filtrée, privée des lignes correspondant aux membres de `key_set`. Sert à retirer les clés qui n'ont aucun sens pour le mode de contrôleur sélectionné (par ex. `CONFIG_BT_GATTS_ENABLE` lorsque le BT classique est désactivé).

#### Ensembles de clés constantes

| Constante | Contenu |
|---|---|
| `BLE_ONLY_KEYS` | ~50 clés `CONFIG_BT_*` / `CONFIG_BTDM_BLE_*` / `CONFIG_GATTS_*` qui ne s'appliquent que lorsque BLE est actif |
| `CLASSIC_ONLY_KEYS` | ~40 clés `CONFIG_BT_SPP_*` / `CONFIG_BT_A2DP_*` / `CONFIG_BTDM_CTRL_BR_EDR_*` qui ne s'appliquent que lorsque le BT Classic est actif |

#### Invocation directe

```bash
# Regenerate all three dlc32_max_lcd variants from their sources
python tools/build_scripts/gen_dlc32_split_sdkconfig.py
```

Lancer le script directement exécute les trois transformations canoniques présentées dans le tableau ci-dessus (le bloc `if __name__ == "__main__"` en bas du fichier).

---

### 2. `gen_ota_initial.py`

**Emplacement :** `tools/build_scripts/gen_ota_initial.py`

#### Objectif

Lorsqu'une carte n'a pas de partition d'usine (le cas le plus courant dans les tables de partitions de ce projet), le bootloader ESP-IDF doit trouver un secteur `otadata` valide pour savoir quel slot d'application démarrer. Ce script synthétise un binaire `otadata` minimal et correct de 8 KB qui pointe vers `ota_0` (`app0`). Sans ce fichier, le bootloader retombe dans un état indéfini.

#### Format binaire des données OTA

La région `otadata` d'ESP-IDF est constituée de deux secteurs de 4 KB, chacun contenant une entrée `esp_ota_select_entry_t` (32 octets, little-endian) :

```
Offset  Size  Field          Notes
------  ----  -----------    -----------------------------------------------
 0       4    ota_seq        Sequence number. 1 → ota_0 (odd = slot 0)
 4      20    seq_label      Unused, filled 0xFF
24       4    ota_state      OTA_IMG_VALID = 0xFFFFFFFF
28       4    crc            CRC32 of bytes [0:28], Ethernet polynomial
```

Seul le secteur 1 (offset 0) reçoit une entrée valide (`seq=1`) ; le secteur 2 reste à `0xFF`.

#### Flux de données

```mermaid
sequenceDiagram
    participant CLI as Ligne de commande
    participant main as main()
    participant gen as generate_ota_initial()
    participant entry as make_ota_entry()
    participant crc as crc32()
    participant fs as Système de fichiers

    CLI->>main: --output path [--template path]
    alt modèle fourni et existant
        main->>fs: shutil.copyfile(template, output)
    else générer un nouveau
        main->>gen: generate_ota_initial(output_path)
        gen->>entry: make_ota_entry(seq=1)
        entry->>crc: crc32(entry[0:28])
        crc-->>entry: somme de contrôle uint32
        entry-->>gen: 32 octets d'entrée
        gen->>gen: Construire le secteur 1 de 4096 octets (entrée à l'offset 0)
        gen->>gen: Construire le secteur 2 de 4096 octets (tout à 0xFF)
        gen->>fs: écrire secteur 1 + secteur 2 (8192 octets)
    end
```

#### Fonctions principales

**`crc32(data: bytes) → int`** Implémente le CRC32 Ethernet standard (polynôme `0xEDB88320`) utilisé par la vérification d'intégrité OTA d'ESP-IDF. Python pur ; aucune dépendance externe.

**`make_ota_entry(seq: int) → bytes`** Construit la structure `esp_ota_select_entry_t` de 32 octets. Définit `ota_state` à `0xFFFFFFFF` (`OTA_IMG_VALID`) et ajoute le CRC des 28 premiers octets.

**`generate_ota_initial(output_path: str)`** Assemble les deux secteurs de 4 Ko et écrit le binaire de 8192 octets obtenu. Crée automatiquement les répertoires parents manquants.

**`main()`** Point d'entrée de la CLI. Accepte `--output`/`-o` (requis) et un chemin `--template`/`-t` facultatif. Le chemin du modèle est utile lorsqu'un fabricant de carte fournit une image `otadata` pré-validée qui doit être utilisée telle quelle au lieu d'une image générée.

#### Usage

```bash
# Generate a fresh otadata binary
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin

# Use a board-specific template if present, fall back to generation otherwise
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin \
    --template boards/esp32_3248s035r/ota_data_template.bin
```

#### Logique de sélection du slot

| Valeur de `seq` | Slot de démarrage |
|---|---|
| Impair (1, 3, …) | `ota_0` / `app0` |
| Pair (2, 4, …) | `ota_1` / `app1` |

Définir `seq=1` démarre toujours `ota_0`, ce qui est le comportement par défaut attendu après un flashage en usine.

---

### 3. `png_to_lvgl_c.py`

**Emplacement :** `tools/build_scripts/png_to_lvgl_c.py`

#### Objectif

Le firmware intègre deux ensembles distincts d'images d'icônes :

- **Icônes statiques (compilées)** — de petits ensembles d'icônes intégrés directement dans l'image du firmware, stockés sous `main/display/cnc/<fw>/<resolution>/images/` et `main/display/<resolution>/images/`. Ils sont référencés depuis les fichiers source C++ sous la forme `extern const lv_image_dsc_t icon_name;`.
- **Ressources dynamiques (partition)** — de grands ensembles gérés par le pipeline de partition `ui_resources` (`generate_resources.py` / `resources_config.py`).

Ce script ne gère **que** les ensembles d'icônes statiques. C'est un wrapper léger autour de l'outil LVGL officiel `components/lvgl/scripts/LVGLImage.py`, qui ajoute une conversion par lots tenant compte de la résolution et un redimensionnement optionnel basé sur PIL.

> ⚠️ N'utilisez **pas** ce script pour ajouter des icônes à la partition `ui_resources`. Utilisez `generate_resources.py` / `resources_config.py` pour cela (voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).

#### Modes pris en charge

```mermaid
flowchart LR
    CLI["main()"] --> SINGLE["--png + --out-dir<br/>(fichier unique)"]
    CLI --> BATCH_CNC["--batch-cnc-images<br/>+ --from-resolution<br/>+ --to-resolution"]
    CLI --> BATCH_SHARED["--batch-shared-images<br/>+ --from-resolution<br/>+ --to-resolution"]

    SINGLE --> CONV["convert_one()"]
    BATCH_CNC --> BCNC["batch_cnc_images()"]
    BATCH_SHARED --> BSHARED["batch_shared_images()"]
    BCNC --> CDIR["_convert_dir()"]
    BSHARED --> CDIR
    CDIR --> FIND["find_source_png()"]
    CDIR --> CONV
    FIND --> LOAD["load_image_configs()<br/>(resources_config.IMAGES)"]
    CONV --> RESIZE["resize_png() - Pillow<br/>(uniquement si --scale != 1.0)"]
    CONV --> LVGL["LVGLImage.py<br/>(sous-processus)"]
```

#### Arborescence produite

```
main/display/
├── <to_resolution>/images/           ← --batch-shared-images target
│   ├── icon_a.c
│   ├── icon_b.c
│   └── conditionals/<group>/
│       └── icon_c.c
└── cnc/
    ├── <to_resolution>/images/       ← shared CNC icons
    │   └── alarm_off_b.c
    ├── fluidnc/<to_resolution>/images/
    ├── grbl/<to_resolution>/images/
    └── grblhal/<to_resolution>/images/
```

#### Fonctions principales

**`convert_one(png_path, out_dir, cf, scale) → Path`**
Étape de conversion principale. Redimensionne éventuellement le PNG dans un répertoire temporaire (via `resize_png`), puis appelle `LVGLImage.py` dans un sous-processus avec `--ofmt C --cf <cf>`. Retourne le chemin du fichier `.c` produit. Quitte avec une erreur si le script LVGL est introuvable ou si la conversion échoue.

**`resize_png(src, dst, scale)`**
Ouvre le PNG source en RGBA, le met à l'échelle selon `scale` à l'aide de `Image.LANCZOS`, puis écrit le résultat dans `dst`. Nécessite `Pillow`.

**`load_image_configs() → list[ImageConfig]`**
Importe `resources_config.IMAGES` depuis le fichier `resources_config.py` situé dans le même répertoire. Retourne la liste de configuration des images partagée avec le pipeline `ui_resources`. Utilisée uniquement pour la résolution du chemin du PNG source — elle n'écrit pas dans la partition.

**`find_source_png(stem, from_resolution, image_configs) → Path | None`**
Associe le nom de base d'un fichier `.c` (par ex. `alarm_off_b`) à son PNG d'origine sous `resources/<from_resolution>/` en le comparant au nom de base de `output_name` ou `source_file` dans `image_configs`. Insensible à la casse. Retourne `None` (avec un avertissement) si aucune correspondance n'est trouvée.

**`batch_cnc_images(from_resolution, to_resolution, scale)`**
Parcourt tous les fichiers `*.c` situés dans les répertoires d'images CNC correspondant à la résolution source, résout leurs PNG sources et les régénère pour la résolution cible. Le nom de base `logo` est ignoré (il s'agit d'une image de démarrage de taille fixe traitée séparément).

**`batch_shared_images(from_resolution, to_resolution, scale)`**
Identique à `batch_cnc_images`, mais opère sur l'arborescence `main/display/<resolution>/images/` au niveau racine, y compris les sous-dossiers `conditionals/<group>/` (analyse récursive).

**`_convert_dir(src_dir, dst_dir, from_resolution, image_configs, scale, skip_stems, recursive)`**
Utilitaire interne. Énumère les fichiers `.c` dans `src_dir` (récursivement si `recursive=True`), résout le PNG source de chacun et appelle `convert_one`. Conserve la structure des sous-dossiers relative à `src_dir`.

#### Référence CLI

```bash
# Single file, no resize
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out

# Single file, scale 2x before conversion
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out \
    --scale 2

# Batch: regenerate CNC static icons for a new resolution
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-cnc-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2

# Batch: regenerate shared (non-CNC) static icons
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-shared-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2
```

#### Dépendances

| Dépendance | Requise pour | Remarques |
|---|---|---|
| `Pillow` (PIL) | `--scale != 1.0` | Non nécessaire pour une conversion simple en taille native |
| `components/lvgl/scripts/LVGLImage.py` | Toutes les conversions | Doit être présent dans le dépôt cloné |
| `resources_config.py` | Modes par lots | Lecture seule ; partage la liste `IMAGES` avec le pipeline de ressources UI |

---

## Carte des dépendances des modules

```mermaid
graph TD
    UTIL["tools_build_scripts_utilities"]

    UTIL --> DLC["gen_dlc32_split_sdkconfig.py"]
    UTIL --> OTA["gen_ota_initial.py"]
    UTIL --> PNG["png_to_lvgl_c.py"]

    DLC -- "lit/écrit" --> DLC_CFG["boards/dlc32_max_lcd/sdkconfig.*"]
    DLC_CFG --> BSP["Board_Support_Packages<br/>(build_scripts/build_one.py)"]
    BSP --> BUILD_MGR["tools_build_scripts_build_management"]

    OTA -- "écrit" --> OTA_BIN["ota_data_initial_*.bin"]
    OTA_BIN --> BUILD_MGR

    PNG -- "importe" --> RES_CFG["resources_config.py<br/>(tools_build_scripts_ui_resources)"]
    PNG -- "sous-processus" --> LVGL_PY["components/lvgl/scripts/LVGLImage.py"]
    PNG -- "produit" --> C_ICONS["main/display/**/*.c<br/>(UI_Framework_and_Screens)"]
```

---

## Flux de traitement

### Flux de fractionnement de la configuration DLC32

```mermaid
sequenceDiagram
    participant DEV as Developer / CI
    participant SCRIPT as gen_dlc32_split_sdkconfig.py
    participant FS as boards/dlc32_max_lcd/

    DEV->>SCRIPT: python gen_dlc32_split_sdkconfig.py
    SCRIPT->>FS: parse(sdkconfig.8mb.bt)
    FS-->>SCRIPT: lines[], keys{}

    SCRIPT->>SCRIPT: transform(..., "bt_serial", ...)
    note right of SCRIPT: Disable BLE, set BR/EDR only,<br/>remove BLE_ONLY_KEYS
    SCRIPT->>FS: write sdkconfig.8mb.bt_serial

    SCRIPT->>SCRIPT: transform(..., "bt_ble", ...)
    note right of SCRIPT: Disable Classic BT, set BLE only,<br/>remove CLASSIC_ONLY_KEYS
    SCRIPT->>FS: write sdkconfig.8mb.bt_ble

    SCRIPT->>FS: parse(sdkconfig.8mb.wifi)
    FS-->>SCRIPT: lines[], keys{}
    SCRIPT->>SCRIPT: transform(..., "serial", ...)
    note right of SCRIPT: Disable BT + WiFi,<br/>disable coexistence stack
    SCRIPT->>FS: write sdkconfig.8mb.serial
```

### Flux de génération du binaire OTA

```mermaid
flowchart TD
    START([gen_ota_initial.py --output path]) --> HAS_TPL{--template<br/>fourni ?}
    HAS_TPL -->|oui, fichier présent| COPY["shutil.copyfile(template, output)"]
    HAS_TPL -->|non / fichier absent| GEN["generate_ota_initial(output)"]
    GEN --> S1["Alloue le secteur1 de 4096 octets (0xFF)"]
    S1 --> ENTRY["make_ota_entry(seq=1)"]
    ENTRY --> CRC["crc32(entry[0:28])"]
    CRC --> PACK["Empaque l'entrée dans sector1[0:32]"]
    PACK --> S2["Alloue le secteur2 de 4096 octets (0xFF)"]
    S2 --> WRITE["Écrit sector1 + sector2 en 8192 octets"]
    WRITE --> DONE([Sortie : ota_data_initial_*.bin])
    COPY --> DONE
```

### Flux de conversion par lots PNG vers LVGL

```mermaid
flowchart TD
    START([png_to_lvgl_c.py --batch-cnc-images]) --> LOAD_CFG["load_image_configs()<br/>(resources_config.IMAGES)"]
    LOAD_CFG --> ENUM["Enumerate *.c in<br/>main/display/cnc/from_res/..."]
    ENUM --> NEXT{Next .c file}
    NEXT -->|stem in skip_stems| SKIP[Skip]
    SKIP --> NEXT
    NEXT -->|not skipped| FIND["find_source_png(stem, from_res, configs)"]
    FIND -->|not found| WARN[Log warning, skip]
    WARN --> NEXT
    FIND -->|found| MAYBE_RESIZE{scale != 1.0?}
    MAYBE_RESIZE -->|yes| RESIZE["resize_png() via Pillow<br/>into temp dir"]
    MAYBE_RESIZE -->|no| PASS[Use original PNG]
    RESIZE --> CONV
    PASS --> CONV["subprocess: LVGLImage.py<br/>--ofmt C --cf I4"]
    CONV --> PLACE[".c file written to<br/>main/display/cnc/to_res/..."]
    PLACE --> NEXT
    NEXT -->|done| END([All icons converted])
```

## Intégration au pipeline de build

Ces utilitaires sont invoqués à des points précis et peu fréquents du cycle de vie global du build :

```mermaid
timeline
    title Firmware Build Lifecycle - Utility Script Touch Points
    section Preparation (per master-config change)
        Developer or CI : run gen_dlc32_split_sdkconfig.py
    section Asset Generation (per new resolution)
        Developer : run png_to_lvgl_c.py --batch-cnc-images
    section Per-Variant Build
        build_mgr.py : invokes board build_scripts/build_one.py
                     : build_one.py calls idf.py build
    section Flash Bundle Assembly (per variant)
        build_mgr.py / CI : run gen_ota_initial.py --output ota_data_initial.bin
        esptool : flashes firmware + otadata binary
```

`gen_dlc32_split_sdkconfig.py` et `png_to_lvgl_c.py` sont **exécutés rarement** (uniquement lorsque leurs sources faisant autorité changent). `gen_ota_initial.py` est exécuté **par variante de build** lors de l'assemblage du bundle flash, piloté par `build_mgr.py` (voir [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)).

---

## Documentation associée

| Document | Relation |
|---|---|
| [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md) | Orchestre les builds multi-variantes ; consomme le binaire OTA produit par `gen_ota_initial.py` et les sdkconfigs de `gen_dlc32_split_sdkconfig.py` |
| [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md) | Gère le pipeline de la partition `ui_resources` ; partage `resources_config.IMAGES` lu par `png_to_lvgl_c.py` |
| [Board_Support_Packages.md](Board_Support_Packages.md) | Les wrappers `build_scripts/` de chaque carte déclenchent la chaîne de build qui dépend de ces sorties utilitaires |
| [dlc32_max_lcd.md](dlc32_max_lcd.md) | Carte DLC32 MAX LCD — la seule carte qui utilise `gen_dlc32_split_sdkconfig.py` |
| [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) | Consomme les fichiers d'icônes `.c` statiques produits par `png_to_lvgl_c.py` |
