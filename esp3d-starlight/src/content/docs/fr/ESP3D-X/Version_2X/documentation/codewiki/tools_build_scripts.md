---
title: "Outils — Scripts de build"
---

# Outils — Scripts de build

## Introduction

Le module `tools/build_scripts/` est la chaîne d'outils Python centrale servant à construire, valider, dimensionner et empaqueter le firmware du boîtier de commande Pibot CNC. Il coordonne les builds ESP-IDF multi-cartes et multi-variantes ; garantit la cohérence de la configuration CMake ; mesure et signale les tailles binaires ; et pilote l'ensemble du pipeline de génération des ressources UI qui produit la partition flash `ui_resources` consommée par LVGL à l'exécution.

Le module est conçu pour être exécuté par les développeurs sur la machine hôte — jamais sur l'ESP32 cible. Tous les scripts sont en Python 3 et fonctionnent par appels de sous-processus vers `idf.py` (ESP-IDF 5.x) et les outils LVGL.

---

## Aperçu de l'architecture

Le module se divise en trois couches fonctionnelles qui collaborent via des interfaces de fichiers et de données bien définies :

```mermaid
graph TD
    subgraph Build_Management["Couche de gestion des builds"]
        BM[build_mgr.py\nOrchestrateur de build]
        VBS[validate_build_scripts.py\nGarde des options CMake]
        SR[size_report.py\nMétriques par variante]
        ASS[aggregate_size_summary.py\nRésumé multi-variantes]
    end

    subgraph UI_Resources["Pipeline des ressources UI"]
        RC[resources_config.py\nRegistre des images + polices]
        GR[generate_resources.py\nGénérateur de ressources pour le build du firmware]
        GUR[generate_user_resources.py\nGénérateur de surcharges carte SD]
        GSR[generate_single_resource.py\nFichier de patch d'un seul élément]
        BUM[build_ui_resources_from_manifest.py\nConstructeur autonome piloté par manifeste]
        PUK[package_user_resources_kit.py\nAssembleur de kit distribuable]
    end

    subgraph Utilities["Scripts utilitaires"]
        GDS[gen_dlc32_split_sdkconfig.py\nDiviseur sdkconfig]
        GOI[gen_ota_initial.py\nGénérateur de données OTA]
        PLV[png_to_lvgl_c.py\nConvertisseur PNG vers LVGL .c]
    end

    BM -->|pré-vérification| VBS
    BM -->|build_one.py par carte| BoardScripts[build_scripts/ par carte]
    BM -->|après le build| SR
    SR -->|métriques| ASS
    BM -->|déclenche| GR
    GR -->|lit| RC
    GR -->|produit| Manifest[ui_resources_manifest_*.json]
    GR -->|produit| BIN[ui_resources_*.bin]
    GR -->|produit| Headers[esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h]
    Manifest -->|consommé par| BUM
    Manifest -->|consommé par| GSR
    Manifest -->|consommé par| PUK
    GUR -->|lit| RC
    GUR -->|lit| UserOverrides[Fichiers de surcharge utilisateur]
    GUR -->|produit| SDBin[ui_resources.bin\nracine de la carte SD]
    PUK -->|regroupe| Kit[ui_resources_kit/\ndefaults/ + scripts + README]
    PLV -->|enveloppe| LVGL[LVGLImage.py]
    GR -->|enveloppe| LVGL
```

### Flux de données clés

```mermaid
flowchart LR
    VPY[variants.py\nper board] -->|discover| BM[build_mgr.py]
    BM -->|build_one.py variant| ESP[idf.py build\nESP-IDF]
    ESP -->|ELF + map| SR[size_report.py]
    SR -->|size_report.txt| INST[installer/variant/]
    INST -->|aggregates| SUM[installer/size_summary.txt]

    RC[resources_config.py] --> GR[generate_resources.py]
    PNG[resources/res/*.png] --> GR
    FC[resources/fonts/res/*.c] --> GR
    GR --> BIN[ui_resources_*.bin\nflash]
    GR --> MAN[manifest JSON]
    GR --> HDR[C headers\nfirmware source]
    MAN --> PUK[package_user_resources_kit.py]
    PUK --> KIT[ui_resources_kit/\nzip for end user]
```

---

## Sous-modules

### 1. Gestion des builds

Scripts centraux d'orchestration des builds et de contrôle de la qualité.

| Script | Rôle |
|---|---|
| `build_mgr.py` | Point d'entrée de plus haut niveau. Détecte toutes les paires carte/variante à partir de `boards/*/build_scripts/variants.py`, fournit des modes interactif et CLI, délègue les builds aux `build_one.py` de chaque carte et collecte les métriques de taille. |
| `validate_build_scripts.py` | Exécuté automatiquement avant chaque build. Vérifie que toutes les options CMake utilisées dans les scripts de build des cartes existent dans `CMakeLists.txt` et que `ROOT_CMAKE_OPTIONS` comprend toutes les options qui y sont déclarées. |
| `size_report.py` | Appelle `idf.py size --format json` après chaque build réussi, analyse le JSON (avec un repli en texte brut) et écrit un `size_report.txt` lisible par un humain pour chaque variante sous `installer/`. |
| `aggregate_size_summary.py` | Parcourt tous les fichiers `installer/<variant>/size_report.txt` après une exécution complète et produit un tableau aligné `installer/size_summary.txt` comparant DRAM/IRAM/Flash entre toutes les variantes. |

→ Voir **[tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)** pour tous les détails.

---

### 2. Pipeline des ressources UI

Scripts qui construisent, personnalisent et distribuent la partition flash `ui_resources`. Cette partition stocke des images au format LVGL, des blocs de polices sérialisés, des données de palettes de thèmes et des packs de langue — chargés à l'exécution depuis la flash sans que LVGL ait besoin de les inclure sous forme de tableaux C.

| Script | Rôle |
|---|---|
| `resources_config.py` | Source unique de vérité : déclare chaque entrée `ImageConfig` et `FontConfig` avec son fichier source, son format de couleur LVGL et son filtre de groupe de variantes (`shared`, `cnc`, `fluidnc`, `wifi`, `bt`, …). |
| `generate_resources.py` | Le générateur utilisé au moment du build du firmware. Convertit les PNG via `LVGLImage.py`, sérialise les fichiers `.c` de polices en blocs, assemble la partition binaire avec en-tête ESP3 + répertoire + données, et émet trois en-têtes C. Produit aussi un manifeste JSON pour les outils en aval. |
| `generate_user_resources.py` | Générateur de mise à jour carte SD destiné aux utilisateurs. Reconstruit un `ui_resources.bin` complet avec des PNG/polices personnalisés provenant d'un dossier `--overrides` appliqué par-dessus les valeurs par défaut du dépôt. La sortie est toujours nommée `ui_resources.bin` pour être reconnue par le service de mise à jour du firmware. |
| `generate_single_resource.py` | Produit un fichier de patch carte SD pour un seul élément (`.bin` pour les images, `.fnt` pour les polices). Le chemin de mise à jour `/esp3dres/` du firmware valide, écrit en place puis renomme le fichier en `.ok` ou `.bad`. |
| `build_ui_resources_from_manifest.py` | Constructeur autonome indépendant du dépôt. Ne prend en entrée qu'un manifeste JSON + un dossier de valeurs par défaut (+ un dossier de surcharges optionnel) — aucun `resources_config.py` nécessaire. Conçu pour les utilisateurs finaux qui ont reçu un kit. |
| `package_user_resources_kit.py` | Assemble un kit distribuable autonome : le manifeste, des copies plates de tous les éléments par défaut, les scripts du constructeur autonome, des convertisseurs et un README copié depuis `docs/user documentation/`. |

→ Voir **[tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)** pour tous les détails.

---

### 3. Scripts utilitaires

Utilitaires auxiliaires autonomes qui répondent à des tâches de build ponctuelles et spécifiques.

| Script | Rôle |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Transforme les configurations de base partagées `sdkconfig.8mb.bt` / `.wifi` de l'écran LCD DLC32 MAX en trois variantes spécifiques au transport (`bt_serial`, `bt_ble`, `serial`) en activant/désactivant les sous-piles Bluetooth et le Wi-Fi grâce à une manipulation de clés basée sur des expressions régulières. |
| `gen_ota_initial.py` | Génère le `ota_data_initial.bin` de 8 Ko qui indique au bootloader ESP-IDF de démarrer sur la partition `ota_0` (app0) au premier démarrage, avec un CRC32 valide dans `esp_ota_select_entry_t`. |
| `png_to_lvgl_c.py` | Convertit un ou plusieurs PNG en sources d'images `.c` LVGL v9 (ce n'est pas le chemin de la partition `ui_resources` — c'est le jeu d'icônes compilé statiquement sous `main/display/cnc/<fw>/<resolution>/images/`). Prend en charge la régénération par lot pour une nouvelle résolution d'affichage, avec mise à l'échelle optionnelle. |

→ Voir **[tools_build_scripts_utilities.md](tools_build_scripts_utilities.md)** pour tous les détails.

---

## Format binaire de la partition

Tous les générateurs de ressources (`generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`) produisent un binaire avec une mise en page identique, afin que `esp3d_resources_init()` du firmware accepte n'importe lequel d'entre eux :

```
Offset  Size   Content
------  -----  -------
0       4      Magic: 'ESP3'
4       12     Variant key (ASCII, NUL-padded): e.g. 'wifi_grblhal\0'
16      2      num_images  (uint16_t LE)
18      2      num_fonts   (uint16_t LE, includes palettes + lang slots)
20      4      data_section_offset (uint32_t LE)
24      N×20   Image directory entries (id, cf, flags, w, h, stride, reserved, offset, size)
...     M×16   Font directory entries (id, reserved, offset, size, slot_size)
...     pad    Alignment to 4 bytes
[dso]   ...    Image pixel blobs (4-byte aligned, tightly packed)
...     ...    Font blobs (equal padded slots)
...     ...    Language pack slots (LANG_SLOT_SIZE each, 3 total)
...     ...    Theme palette slots (PALETTE_BLOB_SIZE + THEME_NAME_SIZE each)
```

Les ressources sont résolues à l'exécution **par identifiant djb2 de 16 bits** (calculé par hachage à partir du nom de la ressource), et non par offset en octets — ce qui rend la mise en page sûre lors des mises à niveau, même lorsque les éléments changent de taille.

---

## Workflow de build

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant BM as build_mgr.py
    participant VBS as validate_build_scripts.py
    participant BO as build_one.py (par carte)
    participant IDF as idf.py (ESP-IDF)
    participant SR as size_report.py
    participant GR as generate_resources.py
    participant ASS as aggregate_size_summary.py

    Dev->>BM: python build_mgr.py --build_all
    BM->>VBS: lancer la validation
    VBS-->>BM: succès / échec
    loop Pour chaque carte/variante
        BM->>BO: python build_one.py variant
        BO->>IDF: idf.py build (cmake + ninja)
        IDF-->>BO: artefacts du firmware
        BO->>GR: generate_resources.py (via postbuild)
        GR-->>BO: ui_resources_*.bin + en-têtes
        BO-->>BM: code de retour
        BM->>SR: idf.py size --format json
        SR-->>BM: dictionnaire de métriques
        BM->>BM: écrire installer/variant/size_report.txt
    end
    BM->>ASS: agréger tous les rapports
    ASS-->>BM: installer/size_summary.txt
    BM-->>Dev: tableau récapitulatif + code de sortie
```

---

## Relation avec les autres modules

- **Paquets de support de carte** : Chaque carte sous `boards/*/build_scripts/` fournit `variants.py`, `common.py` et `build_one.py` — utilisés et orchestrés par `build_mgr.py`. Consultez la documentation propre à chaque carte pour les définitions de variantes par carte.
- **UI Framework & Screens** : Les en-têtes C produits par `generate_resources.py` (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h`) sont compilés directement dans le firmware et utilisés par `main/display/esp3d_resources.cpp`. Consultez le module [UI Framework & Screens](UI_Framework_and_Screens.md) pour savoir comment ces ressources sont chargées à l'exécution.
- **Stockage & configuration** : Le binaire de la partition `ui_resources` est écrit dans la flash par `ESP3DUpdateService` (voir `main/modules/update/esp3d_update_service.cpp`) lorsqu'une mise à jour par carte SD est déclenchée. Consultez le module [Storage & Configuration](Storage_and_Configuration.md) pour le service de mise à jour.
- **[Tools — UI Studio](tools_ui_studio.md)** : UI Studio utilise le même `resources_config.py` et le même pipeline de ressources pour l'aperçu en direct et l'export.

---

## Invocations courantes

```bash
# Interactive build (prompts for board, variant, action)
python tools/build_scripts/build_mgr.py

# Build all variants across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build one specific variant (disambiguate with board/variant if needed)
python tools/build_scripts/build_mgr.py --build_variant 4mb_bt_fluidnc

# List all available targets
python tools/build_scripts/build_mgr.py --list

# Validate CMake options without building
python tools/build_scripts/validate_build_scripts.py

# Generate UI resources for a specific variant + board
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv

# Build a customized ui_resources.bin for SD-card flashing
python tools/build_scripts/generate_user_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --overrides my_custom_icons/ \
    --out ui_resources.bin

# Generate a single-asset SD patch file
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png my_wifi_client.png \
    --manifest build/4mb_bt_fluidnc/ui_resources_manifest_4MB_bt_fluidnc.json

# Generate OTA data initial binary
python tools/build_scripts/gen_ota_initial.py --output ota_data_initial_4MB.bin
```

## Documents de conception (dépôt)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
