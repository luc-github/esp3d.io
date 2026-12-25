---
title: "tools_build_scripts_ui_resources"
---

# tools_build_scripts_ui_resources

Le module **UI Resources Build Scripts** est la chaîne d'outils complète qui convertit les ressources sources brutes (icônes PNG, fichiers `.c` de lv_font_conv, fichiers INI de palettes de thèmes, fichiers `.lng` de packs de langue, l'INI des définitions de sons de l'interface) en la partition flash binaire `ui_resources` consommée par le firmware à l'exécution. Il produit également tous les artefacts dérivés dont dépendent le firmware et les utilisateurs finaux : en-têtes C à ID stables, manifests JSON pour les outils en aval, binaires de mise à jour par carte SD et kits de distribution autonomes — le tout sans aucune gestion manuelle des offsets.

---

## Table des matières

1. [Vue d'ensemble](#1-vue-densemble)
2. [Architecture](#2-architecture)
3. [Référence des composants](#3-référence-des-composants)
   - 3.1 [resources_config.py — Registre des ressources](#31-resources_configpy--registre-des-ressources)
   - 3.2 [generate_resources.py — Générateur de partition à la compilation](#32-generate_resourcespy--générateur-de-partition-à-la-compilation)
   - 3.3 [generate_user_resources.py — Constructeur de mise à jour complète par carte SD](#33-generate_user_resourcespy--constructeur-de-mise-à-jour-complète-par-carte-sd)
   - 3.4 [generate_single_resource.py — Correcteur de slot individuel](#34-generate_single_resourcepy--correcteur-de-slot-individuel)
   - 3.5 [build_ui_resources_from_manifest.py — Constructeur de manifest autonome](#35-build_ui_resources_from_manifestpy--constructeur-de-manifeste-autonome)
   - 3.6 [package_user_resources_kit.py — Emballeur de kit](#36-package_user_resources_kitpy--emballeur-de-kit)
4. [Format binaire de la partition](#4-format-binaire-de-la-partition)
5. [Système de groupes de ressources](#5-système-de-groupes-de-ressources)
6. [Système d'ID de ressources](#6-système-did-de-ressources)
7. [Système de substitution par carte](#7-système-de-surcharge-de-carte)
8. [Flux de données : pipeline de compilation](#8-flux-de-données--pipeline-de-build)
9. [Flux de données : mécanismes de mise à jour SD](#9-flux-de-données--mécanismes-de-mise-à-jour-sd)
10. [Algorithme d'agencement de la partition](#10-algorithme-de-disposition-de-la-partition)
11. [En-têtes C générés](#11-en-têtes-c-générés)
12. [Référence d'utilisation](#12-référence-dutilisation)
13. [Dépendances et relations](#13-dépendances-et-relations)

---

## 1. Vue d'ensemble

Le firmware affiche toute son interface à partir de ressources stockées dans une partition flash dédiée `ui_resources` — icônes, polices, palettes de couleurs de thèmes, packs de langue et définitions de sons de l'interface. Ce module contient tous les outils Python qui :

- **Définissent** quelles ressources existent et quelles combinaisons firmware/transport les incluent (`resources_config.py`).
- **Construisent** la partition binaire au moment de la compilation du firmware (`generate_resources.py`).
- **Reconstruisent** la partition à partir de PNG/polices de substitution fournis par l'utilisateur sans toucher au dépôt (`generate_user_resources.py`, `build_ui_resources_from_manifest.py`).
- **Corrigent** un seul slot d'icône ou de police sans réécrire toute la partition (`generate_single_resource.py`).
- **Emballe** un kit autonome pour l'utilisateur final à partir des sorties de compilation (`package_user_resources_kit.py`).

Le firmware résout chaque ressource grâce à un ID djb2 16 bits stable recherché dans l'annuaire binaire propre à la partition — sans offset compilé — de sorte que l'agencement de la partition peut changer entre les compilations sans nécessiter de recompilation du firmware.

> **Voir aussi :**
> - [Référence de développement des ressources UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — détails du format binaire, API `esp3d_resources.h/.cpp`, tables de partitions.
> - [Guide des ressources UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) — procédures pas à pas pour modifier les icônes/polices, régénérer et flasher.
> - [Référence des palettes de thèmes](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — les 26 jetons de couleurs sémantiques et leur rôle.
> - [Scripts de gestion de la compilation](tools_build_scripts_build_management.md) — `build_mgr.py` qui orchestre ce module.

---

## 2. Architecture

```mermaid
graph TD
    RC["resources_config.py\n(registre des ressources)"]
    GR["generate_resources.py\n(générateur à la compilation)"]
    GUR["generate_user_resources.py\n(constructeur de mise à jour SD complète)"]
    GSR["generate_single_resource.py\n(correcteur de slot unique)"]
    MAN["build_ui_resources_from_manifest.py\n(constructeur de manifest autonome)"]
    PKG["package_user_resources_kit.py\n(emballeur de kit)"]

    RC -->|"IMAGES / FONTS / active_groups()"| GR
    RC -->|"IMAGES / FONTS / active_groups()"| GUR

    GR -->|"ui_resources_manifest_*.json"| MAN
    GR -->|"ui_resources_manifest_*.json"| GSR
    GR -->|"ui_resources_manifest_*.json"| PKG
    GR -->|"esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h\nesp3d_sound_defaults.h"| FW["Firmware\n(main/display/)"]
    GR -->|"ui_resources_*.bin"| FLASH["Partition flash\n(ui_resources)"]

    GUR -->|"ui_resources.bin"| SD["Racine de la carte SD\n(mise à jour complète)"]
    GSR -->|"*.bin / *.fnt"| SDRES["Carte SD /esp3dres/\n(patch de slot)"]
    MAN -->|"ui_resources.bin"| SD

    PKG -->|"defaults/ + scripts"| KIT["Dossier de kit distribuable"]

    subgraph Deps["Modules utilitaires partagés (même répertoire)"]
        LFP["lv_font_c_parser.py"]
        FB["font_blob.py"]
        TP["theme_palettes.py"]
        LP["lang_packs.py"]
        SDF["sound_defs.py"]
        LVGL["LVGLImage.py\n(composant LVGL)"]
    end

    GR --> Deps
    GUR --> Deps
    MAN --> Deps
    GSR --> LFP
    GSR --> FB
```

---

## 3. Référence des composants

### 3.1 `resources_config.py` — Registre des ressources

**File:** `tools/build_scripts/resources_config.py`

**Objectif :** Source unique et faisant foi pour chaque image et chaque police de la partition `ui_resources`. Définit quelles ressources existent, où se trouvent leurs sources, quel format LVGL elles utilisent et quel groupe firmware/transport contrôle leur inclusion.

#### Structures de données

**`ImageConfig`**

```python
@dataclass
class ImageConfig:
    resource_subdir: str          # subfolder under resources/<resolution>/
    source_file:     str          # PNG filename
    format_type:     str          # LVGL color format ('I4', 'RGB565', ...)
    group:           str          # inclusion group (see §5)
    output_name:     Optional[str] = None  # override output symbol name
```

**`FontConfig`**

```python
@dataclass
class FontConfig:
    source_file:     str          # .c filename (lv_font_conv output)
    group:           str          # inclusion group
    output_name:     Optional[str] = None  # override output symbol name
```

Le fichier `.c` est analysé (et non compilé) par `lv_font_c_parser.py`, puis re-sérialisé dans un format de blob indépendant de la position par `font_blob.py` — aucune dépendance à une chaîne d'outils de compilation lors de la compilation.

#### Inventaire des ressources

| Liste | Nombre | Groupes couverts |
|------|-------|----------------|
| `FONTS` | 3 | `shared` |
| `IMAGES` | ~80 | `shared`, `cnc`, `fluidnc`, `grblhal`, `grbl`, `wifi`, `bt`, `sound`, `light`, `emulation` |

**Polices définies :**

```python
FONTS = [
    FontConfig("orbitron_10.c", "shared", output_name="small_font"),
    FontConfig("orbitron_14.c", "shared", output_name="medium_font"),
    FontConfig("orbitron_22.c", "shared", output_name="large_font"),
]
```

**Groupes d'images (extrait) :**

| Groupe | Images exemple |
|-------|---------------|
| `grblhal` | `logo_grblhal/logo.png`, `read_only_s.png` |
| `fluidnc` | `logo_fluidnc/logo.png` |
| `grbl` | `logo_grbl/logo.png` |
| `cnc` | `M3_b`, `M4_b`, `Alarm_s`, `Home_s`, `Jog_s`, `Hold_feed_b`, `Soft_reset_b`, `Status_query_b`, … |
| `shared` | `Settings_m`, `Files_m`, `back_b`, `Ok_b`, `Lock_b`, `Edit_b`, `Play_b`, `Stop_b`, … |
| `wifi` | `Wifi_s`, `No_wifi_s`, `Connect_telnet_b`, `scan_wifi_b`, `scan_server_b` |
| `bt` | `bluetooth_m`, `bluetooth_ble_m`, `Connect_bt_b`, `Disconnect_bt_b`, `scan_m` (déplacé depuis `shared` en a14 : seuls les cas BT de l'écran des paramètres l'utilisent) |
| `sound` | `sound_m`, `no_sound_m` |
| `light` | `light_m` |
| `emulation` | `Arrow_up_b`, `Arrow_down_b`, `Snowflake_mini_b`, `Code_mini_b`, … |

#### Fonction de sélection des groupes

```python
GROUPS_ALWAYS = {"shared", "sound", "light", "emulation"}

GROUPS_BY_FW = {
    "fluidnc": {"fluidnc", "cnc"},
    "grblhal": {"grblhal", "cnc"},
    "grbl":    {"grbl", "cnc"},
}

GROUPS_BY_TRANSPORT = {
    "wifi":      {"wifi"},
    "bt":        {"bt"},
    "bt_serial": {"bt"},
    "bt_ble":    {"bt"},
    "serial":    set(),
}

def active_groups(fw: str, transport: str) -> set:
    groups = set(GROUPS_ALWAYS)
    groups |= GROUPS_BY_FW.get(fw, set())
    groups |= GROUPS_BY_TRANSPORT.get(transport, set())
    return groups
```

---

### 3.2 `generate_resources.py` — Générateur de partition à la compilation

**Fichier :** `tools/build_scripts/generate_resources.py`

**Objectif :** convertit les ressources sources en la partition binaire `ui_resources` complète et en tous les en-têtes C dérivés au moment de la compilation du firmware. Appelée par le `build_scripts/common.py` de chaque carte pendant `idf.py build`.

#### Fonctions principales

| Fonction | Description |
|----------|-------------|
| `main()` | Point d'entrée CLI ; orchestre toutes les phases |
| `parse_variant(variant)` | Analyse `"8mb_wifi_grblhal"` → `{mem, transport, fw}` |
| `convert_png_to_bin(png, fmt, out_dir)` | Appelle `LVGLImage.py --ofmt BIN`, renvoie les octets bruts |
| `parse_lvgl_bin_header(data)` | Lit l'en-tête binaire d'image LVGL 9.x de 12 octets |
| `resolve_board_source(board_root, rel_path, default)` | Résolution de chemin avec priorité à la substitution par carte |
| `read_ui_resources_partition_size(csv_path)` | Lit le budget de la partition depuis `partitions_*.csv` |
| `djb2_id(name)` | ID `uint16_t` stable dérivé du hash djb2 en minuscules |
| `make_variant_key(transport, fw)` | Clé d'en-tête de partition ASCII de 12 octets sans collision |
| `check_id_collisions(names, kind)` | Interrompt la compilation si deux noms partagent un ID djb2 16 bits |
| `align4(offset)` | Arrondit à la limite de 4 octets |
| `symbol_name(name)` | `"ok_b"` → `"OK_B"` pour la génération des symboles C |

#### Phases de traitement

```mermaid
flowchart TD
    A["Analyse CLI : --variant, --resolution\nChargement de resources_config.py\nLecture de la taille de partition depuis le CSV"]
    B["Filtrage de IMAGES et FONTS\nselon active_groups(fw, transport)"]
    C["Phase 1 : conversion des PNG\nLVGLImage.py en .bin par image\nRetrait de l'en-tête LVGL de 12 octets vers pixel_data"]
    D["Phase 2a : sérialisation des polices\nlv_font_c_parser.py analyse le .c\nfont_blob.py produit le blob FNT1"]
    E["Phase 2b : construction des palettes de thèmes\nload_default_palettes(themes_default.ini)\nApplication de la surcharge carte si présente\nbuild_palette_blob() x 4 thèmes"]
    F["Phase 2c : chargement des packs de langue\nload_lang_packs(resources/lang/)\nRéservation de 3 slots fixes en permanence"]
    F2["Phase 2b' : construction du blob de sons\nload_default_sounds(sounds_default.ini)\nApplication de sounds/esp3dsound.ini de la carte s'il est présent\nbuild_sound_blob()"]
    G["Phase 3 : calcul de l'agencement\nImages : compactage serré\nPolices : slots égaux avec remplissage\nLangue, palette, sons : slots réservés fixes\nTrailer de build de 96 octets à la fin"]
    H["Phase 4 : assemblage du binaire\nEn-tête ESP3 + annuaire + section de données\nRemplissage jusqu'à la taille de la partition + trailer de build"]
    I["Écriture des sorties :\nui_resources_*.bin\nesp3d_ui_offsets.h vers main/display/\nesp3d_theme_palettes.h vers main/display/\nesp3d_lang_packs.h vers main/display/\nesp3d_sound_defaults.h vers main/modules/buzzer/\nui_resources_manifest_*.json"]

    A --> B --> C --> D --> E --> F --> F2 --> G --> H --> I
```

#### Sorties

| Fichier de sortie | Destination | Consommateur |
|-------------|-------------|----------|
| `ui_resources_{mem}MB_{transport}_{fw}.bin` | `build/<variant>/` | Programmateur flash |
| `esp3d_ui_offsets.h` | `build/<variant>/` + `main/display/` | Firmware C++ (ID d'images/polices, X-macros) |
| `esp3d_theme_palettes.h` | `build/<variant>/` + `main/display/` | Firmware C++ (valeurs de palette de secours) |
| `esp3d_lang_packs.h` | `build/<variant>/` + `main/display/` | Firmware C++ (ID de slots de langue) |
| `esp3d_sound_defaults.h` | `build/<variant>/` + `main/modules/buzzer/` | Firmware C++ (ID du blob de sons, sons de secours compilés) |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `generate_single_resource.py`, `package_user_resources_kit.py` |

#### Modes de fonctionnement

| Mode | Condition | Comportement |
|------|-----------|----------|
| **Compilation normale** | `--partition-csv` fourni (`--build-name` requis ensuite) | Applique la limite de taille de la partition ; les polices reçoivent des slots égaux avec remplissage qui absorbent tout l'espace restant ; le binaire est rempli jusqu'à la taille complète de la partition et se termine par le trailer de build |
| **Estimation de la taille** | `--partition-csv` omis | Aucune limite de taille appliquée ; polices compactées serré ; la taille du trailer est comptabilisée ; affiche la taille en mode serré et la taille recommandée (+10 %/8 KB, arrondie à 4 KB) |

#### Trailer de build (a14)

Les 96 derniers octets du binaire de partition identifient précisément le build auquel ils appartiennent : la magie `'ESPB'` (4 octets), le nom du build (60 octets, complété par des octets nuls), la version du firmware (32 octets, complétée par des octets nuls). Le nom du build est le nom de la variante d'installation passé avec `--build-name` (le `build_scripts/common.py` de chaque carte passe `build_config_name()`, par exemple `ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grbl`). La version est `ESP3D_X_VERSION`, lue depuis `main/core/includes/esp3d_version.h` (`read_fw_version()`). L'espace est pris dans la marge libre des slots de police, donc rien d'autre ne bouge dans la disposition. `esp3d_ui_offsets.h` reçoit `#define RESOURCES_BUILD_NAME "<build name>"`.

La clé de variante présente dans l'en-tête ne permet pas de distinguer les cartes, les résolutions ou les versions ; le trailer, si. Lors d'une mise à jour par carte SD, le firmware exige que le fichier ait exactement la taille de la partition, avec un trailer dont le nom et la version correspondent à `RESOURCES_BUILD_NAME` et `ESP3D_X_VERSION` ; sinon il refuse la mise à jour et renomme le fichier `ui_resources.bad` (`executeResourcesUpdate()` dans `main/modules/update/esp3d_update_service.cpp`). La disposition est dupliquée dans `build_ui_resources_from_manifest.py` (script autonome du kit) : gardez les deux synchronisés.

#### Utilisation de la CLI

```bash
# Normal build with partition size enforcement
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal

# With board-level asset overrides
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --build-name <installer variant name> \
    --board-resources boards/pibot_pendant_v1_0/resources \
    --out build/4mb_bt_fluidnc/

# Estimate partition size for a new board (no CSV required)
python tools/build_scripts/generate_resources.py \
    --variant 8mb_serial_fluidnc \
    --resolution res_800_480

# List known variants
python tools/build_scripts/generate_resources.py --list-variants

# Dry run: show which images would be included without converting
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 --dry-run
```

---

### 3.3 `generate_user_resources.py` — Constructeur de mise à jour complète par carte SD

**Fichier :** `tools/build_scripts/generate_user_resources.py`

**Objectif :** Génère un `ui_resources.bin` destiné à la distribution par carte SD, avec les remplacements PNG/police/thème fournis par l'utilisateur appliqués par-dessus les valeurs par défaut du dépôt. Le nom du fichier de sortie est exactement celui que le firmware recherche à la racine de la carte SD.

#### Résolution des remplacements

Pour chaque ressource, le script cherche d'abord une correspondance par nom de fichier dans `--overrides` ; s'il n'en trouve pas, il revient à l'arborescence `resources/` du dépôt. Les remplacements de police acceptent soit un `.c` de substitution (sortie de lv_font_conv), soit un blob `.fnt` pré-sérialisé — la correspondance sur la base du nom est essayée en premier (`orbitron_14.fnt` avant `orbitron_14.c`).

```mermaid
flowchart LR
    OVR["--overrides/\n(fichiers utilisateur)"]
    DEF["resources/\n(valeurs par défaut du dépôt)"]

    OVR -->|"correspondance de nom de fichier"| PICK["Utiliser le remplacement"]
    OVR -->|"aucune correspondance"| DEF
    DEF --> PICK2["Utiliser la valeur par défaut du dépôt"]
```

#### Types de surcharge

| Type de ressource | Format de surcharge | Clé de recherche |
|------------|----------------|------------|
| Image | `.png` | `source_file` de `ImageConfig` |
| Police | `.fnt` (bloc pré-sérialisé) | `<stem>.fnt` — essayée en premier |
| Police | `.c` (lv_font_conv) | `source_file` de `FontConfig` |
| Thème | `esp3dtheme.ini` | Nom de fichier fixe ; superposition partielle fusionnée avec les valeurs par défaut |
| Langue | `*.lng` | Associée par numéro de slot cible |
| Sons | `esp3dsound.ini` | Nom de fichier fixe ; superposition partielle fusionnée avec `resources/sounds/sounds_default.ini` |

#### Principales différences avec `generate_resources.py`

| Aspect | `generate_resources.py` | `generate_user_resources.py` |
|--------|------------------------|------------------------------|
| Résolution des sources | Arborescence `resources/` uniquement | `--overrides/` d'abord, puis `resources/` |
| Taille de partition | À partir de `--partition-csv` (requis) | À partir de `--partition-csv` (requis) |
| Nom de build | `--build-name` (requis avec `--partition-csv`) | `--build-name` (requis) : la variante flashée sur l'appareil |
| Nom de sortie | `ui_resources_{mem}MB_{transport}_{fw}.bin` | Toujours `ui_resources.bin` |
| En-têtes C | Écrits + copiés dans `main/display/` | Non écrits |
| Manifeste JSON | Écrit | Non écrit |
| Surcharges de carte | Indicateur `--board-resources` | N/A (le `--overrides` de l'utilisateur remplit ce rôle) |

#### `symbol_name(name)` Helper

```python
def symbol_name(name: str) -> str:
    return name.upper()
```

Convertit un nom de ressource comme `"ok_b"` en `"OK_B"`. Le même utilitaire existe dans `generate_resources.py` ; la copie présente ici sert aux étiquettes de sortie détaillées lors des builds utilisateur.

#### Utilisation de la CLI

```bash
# Rebuild stock binary for a variant (no overrides)
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# With custom icons and a custom font
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# Dry run: show which files are overridden before converting
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --overrides ~/my_icons/ --dry-run
```

---

### 3.4 `generate_single_resource.py` — Correcteur de slot individuel

**Fichier :** `tools/build_scripts/generate_single_resource.py`

**Objectif :** Génère un fichier de patch pour une seule ressource, destiné au mécanisme `/esp3dres/` de la carte SD. Aucun reflash complet de la partition n'est nécessaire — le firmware valide le patch par rapport au répertoire de partition et n'écrit que le slot modifié, en place.

#### Sous-commandes

| Commande | Sortie | Chemin sur la carte SD | Action du firmware |
|---------|--------|--------------|-----------------|
| `list` | Liste dans la console | — | — |
| `image` | `<name>.bin` avec l'en-tête `ESPI` | `/esp3dres/<name>.bin` | Valide l'ID + la taille, écrit les données de pixels, renomme en `.ok`/`.bad` |
| `font` | `<name>.fnt` avec l'en-tête `ESPF` | `/esp3dres/<name>.fnt` | Valide l'ID + la taille du blob par rapport à slot_size, écrit le blob, renomme en `.ok`/`.bad` |

#### En-têtes des fichiers de patch

**En-tête de patch d'image (`ESPI`, 20 octets, little-endian) :**

| Champ | Type | Description |
|-------|------|-------------|
| magic | `4s` | `b'ESPI'` |
| id | `u16` | Hachage djb2 du nom de l'image |
| cf | `u8` | Octet de format de couleur LVGL |
| reserved | `u8` | 0 |
| w | `u16` | Largeur en pixels |
| h | `u16` | Hauteur en pixels |
| stride | `u16` | Pas de ligne en octets |
| reserved2 | `u16` | 0 |
| data_size | `u32` | Nombre d'octets de données de pixels |

**En-tête de patch de police (`ESPF`, 12 octets, little-endian) :**

| Champ | Type | Description |
|-------|------|-------------|
| magic | `4s` | `b'ESPF'` |
| id | `u16` | Hachage djb2 du nom de la police |
| reserved | `u16` | 0 |
| data_size | `u32` | Nombre d'octets du blob de police |

#### Validation de la taille du slot

Le `slot_size` du manifeste est le blob maximal que le firmware acceptera pour une écriture en place :

- **Manifeste avec `slot_size`** : `len(blob) <= slot_size` — permet des polices personnalisées de toute taille, jusqu'à la marge réservée.
- **Ancien manifeste sans `slot_size`** : `len(blob) == data_size` exactement — aucune marge n'avait été réservée dans ce build de partition.

#### Utilisation de la CLI

```bash
# List available resources in a manifest
python tools/build_scripts/generate_single_resource.py list \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate an image patch
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out wifi_client.bin

# Generate a font patch from a lv_font_conv .c file
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14_custom.c \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate a font patch from a pre-serialized .fnt blob
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14.fnt \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
```

---

### 3.5 `build_ui_resources_from_manifest.py` — Constructeur de manifeste autonome

**Fichier :** `tools/build_scripts/build_ui_resources_from_manifest.py`

**Objectif :** Constructeur de partition indépendant du dépôt, entièrement piloté par un manifeste JSON produit au moment de la construction du firmware. N'importe **pas** `resources_config.py`. Conçu pour être distribué au sein de `ui_resources_kit/` — les utilisateurs n'ont pas besoin de cloner le dépôt.

#### Principes de conception

- **Aucune logique de groupe** : le manifeste encode déjà la liste entièrement résolue des ressources pour un build donné.
- **Vérifications de cohérence avant écriture** : les dimensions des PNG sont contrôlées par rapport à ce que le manifeste attend (nécessite Pillow) ; le bpp des polices est validé avant sérialisation. Une divergence interrompt le processus avec une erreur explicite.
- **Disposition recalculée à partir des blobs réels** : même algorithme que `generate_resources.py` (regroupement serré des images, slots de police de taille égale avec remplissage), de sorte qu'une exécution sans remplacement produit une partition identique octet pour octet.
- **Remplacement partiel** : fournissez uniquement les fichiers que vous souhaitez modifier ; tout le reste est repris de `--overrides` vers `--defaults`.

#### Ordre de résolution des sources

```mermaid
flowchart LR
    A["Entrée du manifeste\n(source_file)"]
    OV1["--overrides/base.fnt\n(blob de police pré-sérialisé)"]
    OV2["--overrides/source_file\n(.c ou .png de substitution)"]
    DEF["--defaults/source_file\n(valeurs par défaut du kit)"]

    A -->|"police : essayer d'abord la base .fnt"| OV1
    OV1 -->|"non trouvé"| OV2
    OV2 -->|"non trouvé"| DEF
    A -->|"image : nom de fichier direct"| OV2
```

#### CLI Usage

```bash
# Full rebuild with custom overrides
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides my_custom_files/ \
    --out ui_resources.bin

# Validate sources and print plan without writing
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --dry-run

# Point at an external LVGLImage.py when running outside the repo
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --lvgl-image-script /path/to/LVGLImage.py \
    --out ui_resources.bin
```

---

### 3.6 `package_user_resources_kit.py` — Emballeur de kit

**Fichier :** `tools/build_scripts/package_user_resources_kit.py`

**Objectif :** Assemble un dossier de distribution autonome à partir d'un build terminé. Appelé automatiquement par `build_mgr.py` après la réussite de `generate_resources.py`.

#### Contenu du kit

```
ui_resources_kit/
├── ui_resources_manifest_*.json          <- from generate_resources.py
├── build_ui_resources_from_manifest.py   <- standalone builder
├── generate_single_resource.py           <- slot patcher
├── lv_font_c_parser.py                   <- font .c parser
├── font_blob.py                          <- font blob serializer
├── theme_palettes.py                     <- palette helpers
├── lang_packs.py                         <- language pack helpers
├── sound_defs.py                         <- sound definitions helpers
├── LVGLImage.py                          <- LVGL image converter
├── ttf_to_fnt.py                         <- TTF to .fnt converter
├── font_c_to_fnt.py                      <- .c to .fnt converter
├── image_c_to_bin.py                     <- .c to .bin converter
├── requirements_font_tools.txt           <- deps for font converters
├── README.md                             <- built from docs/user documentation/ui_resources_customization.md
├── LICENSES/                             <- GPL-3.0.txt, MIT-Feather.txt, OFL-1.1-Orbitron.txt, MIT-LVGL.txt
└── defaults/
    ├── ok_b.png, back_b.png, ...         <- all default PNGs for this variant
    ├── orbitron_10.c, ...                <- all default font .c files
    ├── themes_default.ini                <- default (or board-baked) theme palettes
    ├── sounds_default.ini                <- default (or board-baked) sounds
    ├── en.lng, ...                       <- default language packs (if any)
    └── Orbitron-*.ttf, FontAwesome*.ttf  <- source TTFs (discovered from .c Opts: comments)
```

Le kit est écrit dans `installer/<variant>/ui_resources_kit/`. Depuis a14 :

- `defaults/` est vidé d'abord, afin qu'un fichier laissé par un packaging précédent (une image retirée de la variante, une licence déplacée) ne puisse pas être livré.
- Les textes de licence de tout ce que le kit redistribue se trouvent dans `LICENSES/` (le texte OFL d'Orbitron y a été déplacé depuis `defaults/`).
- Le manifeste doit porter `build_name` et `fw_version` (écrits par `generate_resources.py --build-name`) ; sinon le packaging s'arrête. `build_ui_resources_from_manifest.py` refuse également un manifeste aussi ancien, car sa sortie serait refusée par le firmware.
- Le packager lit les OPTIONs CMake du build à partir des fichiers `installer/<variant>/features/<OPTION>.tag` écrits par `cmake/postbuild.cmake`. Sans `TFT_UI_SERVICE`, aucun kit n'est packagé (aucune ressource d'écran).

#### README du kit

`build_readme()` rend le README spécifique à la variante du kit, à partir de la doc utilisateur `ui_resources_customization.md` :

- Un en-tête avec la variante et la version du firmware, le firmware CNC cible, la connexion CNC, la taille de la flash, la résolution de l'écran, les packs de langue et, lorsque les balises de fonctionnalités existent, le slot de carte SD / l'écran tactile / le buzzer (oui / non).
- Un avertissement indiquant que le kit ne fonctionne que pour cette variante et cette version de firmware (sinon le fichier est renommé `ui_resources.bad`), et, sans `SD_CARD_SERVICE`, que le boîtier de commande ne peut pas appliquer le fichier seul.
- Marqueurs dans la doc utilisateur : les blocs `<!-- kit:remove -->` sont supprimés ; le bloc `<!-- kit:images -->` est remplacé par les tables d'images et de polices de cette variante (les descriptions d'images sont reprises de la table de la doc ; les surcharges de carte sont signalées) ; les blocs `<!-- kit:requires OPTION -->` ne sont conservés que lorsque cette OPTION CMake est ON (tous sont conservés lorsque les fonctionnalités sont inconnues).
- Une section Crédits et licences (Font Awesome, Feather, Orbitron, LVGL, ESP3D-X sous GPL-3.0).

#### Incorporation des surcharges de carte

Lorsque le build a utilisé `--board-resources`, la surcharge de thème de la carte est **fusionnée dans** `defaults/themes_default.ini` au lieu d'être livrée comme une couche de surcharge distincte, afin que les utilisateurs voient l'apparence livrée par la carte comme leur base. Le `sounds/esp3dsound.ini` de la carte est incorporé de la même manière dans `defaults/sounds_default.ini` ; le slot `esp3dsound.ini` propre au kit (dans `overrides/`) est laissé à l'utilisateur final.

```mermaid
flowchart TD
    A["generate_resources.py exécuté\navec --board-resources"]
    B{themes/esp3dtheme.ini de la carte\nprésent ?}
    C["load_default_palettes + apply_overrides\nformat_theme_ini() écrit le\ndefaults/themes_default.ini incorporé"]
    D["shutil.copy2 du themes_default.ini du dépôt\nvers defaults/themes_default.ini"]
    E["esp3dtheme.ini de l'utilisateur final\n= ses personnalisations uniquement"]

    A --> B
    B -->|"Oui"| C --> E
    B -->|"Non"| D --> E
```

#### TTF Discovery

Le packager inspecte le commentaire `Opts:` de chaque fichier `.c` de police par défaut (via `font_opts.py`) pour déterminer quels fichiers source TTF/WOFF ont été utilisés, puis copie ces fichiers depuis `resources/fonts/ttf/` ou depuis le répertoire de polices intégré de LVGL vers `defaults/`. Cela permet aux utilisateurs du kit de régénérer n'importe quelle police dans une autre taille ou d'y fusionner une police d'icônes sans avoir à fournir à nouveau des fichiers que le kit contient déjà.

#### CLI Usage

```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant 8mb_wifi_grblhal \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out installer/8mb_wifi_grblhal/ui_resources_kit
```

---

## 4. Format binaire de la partition

La partition `ui_resources` utilise un format binaire personnalisé lu par `esp3d_resources_init()` au démarrage du firmware. Tous les entiers sont **little-endian**.

### Aperçu de la structure

```
Offset 0:
  [0..3]   'ESP3' magic (4 bytes)
  [4..15]  variant_key (12 bytes, ASCII null-padded)

Offset 16 — Directory Header (8 bytes):
  [16..17] num_images (u16)
  [18..19] num_fonts  (u16)  — includes fonts + lang slots + palettes + sounds
  [20..23] data_section_offset (u32)

Offset 24 — Image Directory (N x 20 bytes each)
After images — Font Directory (M x 16 bytes each)
  (covers font blobs, language slots, palette slots, and the sounds slot)

Padding to 4-byte boundary.

Offset data_section_offset — Data Section:
  · Image pixel blobs   (tightly packed, each 4-byte aligned)
  · Font FNT1 blobs     (equal padded slots)
  · Language pack blobs (fixed LANG_SLOT_SIZE slots x 3)
  · Theme palette blobs (fixed slots x 4 themes)
  · Sounds blob        (one fixed SOUNDS_SLOT_SIZE slot)
  · zero padding up to partition_size - 96

Last 96 bytes — Build trailer (normal build):
  'ESPB' magic (4) + build_name (60) + fw_version (32), null-padded
```

### Entrée de l'annuaire des images (20 octets)

| Décalage | Champ | Type | Description |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | hash djb2 du nom de l'image |
| 2 | `cf` | `u8` | octet de format de couleur LVGL |
| 3 | `reserved` | `u8` | — |
| 4 | `w` | `u16` | Largeur en pixels |
| 6 | `h` | `u16` | Hauteur en pixels |
| 8 | `stride` | `u16` | Pas de ligne en octets |
| 10 | `reserved2` | `u16` | — |
| 12 | `data_offset` | `u32` | Décalage par rapport à `data_section_offset` |
| 16 | `data_size` | `u32` | Taille des données de pixels en octets |

Format de structure : `<HBBHHHHII`

### Entrée de l'annuaire des polices/palettes/langues (16 octets)

| Décalage | Champ | Type | Description |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | hash djb2 du nom du slot |
| 2 | `reserved` | `u16` | — |
| 4 | `data_offset` | `u32` | Décalage par rapport à `data_section_offset` |
| 8 | `data_size` | `u32` | Taille réelle du blob (doit être <= `slot_size`) |
| 12 | `slot_size` | `u32` | Nombre total d'octets réservés pour ce slot |

Format de structure : `<HHIII`

### Types de slots dans l'annuaire des polices

| Nom | Contenu | Politique de taille |
|------|---------|-------------|
| `small_font`, `medium_font`, `large_font` | Blob de police FNT1 | Slots de taille égale avec remplissage, absorbant tout l'espace restant après les images, les langues et les palettes |
| `lang1`, `lang2`, `lang3` | Blob de pack de langue ou vide | Un `LANG_SLOT_SIZE` fixe chacun — toujours réservé même lorsqu'aucune source `.lng` n'existe |
| `theme1`, `theme2`, `theme3`, `theme4` | Blob de palette de thème | Un `align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)` fixe chacun |
| `sounds` | Définitions sonores de chaque événement sonore de l'interface web (`sound_defs.build_sound_blob()`) | Un seul slot `SOUNDS_SLOT_SIZE` fixe (1640 octets), dimensionné pour `SLOT_EVENTS_MAX` = 24 événements de jusqu'à `MAX_NOTES` = 16 notes, afin que les événements ajoutés par un firmware ultérieur s'y logent sans nouveau repack |

---

## 5. Système de groupes de ressources

Les groupes déterminent quelles ressources sont incluses dans une variante de build de firmware donnée. La chaîne de variante (`<mem>mb_<transport>_<fw>`) détermine entièrement l'ensemble des groupes actifs.

```mermaid
graph TD
    GS["Toujours inclus :\nshared, sound, light, emulation"]

    FW{"Firmware cible"}
    FW -->|"fluidnc"| GF["+ fluidnc + cnc"]
    FW -->|"grblhal"| GG["+ grblhal + cnc"]
    FW -->|"grbl"| GR["+ grbl + cnc"]

    TR{"Transport"}
    TR -->|"wifi"| TW["+ wifi"]
    TR -->|"bt / bt_serial / bt_ble"| TB["+ bt"]
    TR -->|"serial"| TS["(aucun groupe de transport ajouté)"]

    GS --> MERGE["active_groups(fw, transport)"]
    GF --> MERGE
    TW --> MERGE
    MERGE --> RESULT["Ensemble final de groupes\n→ IMAGES + FONTS filtrés"]
```

### Définitions des groupes

| Groupe | Quand il est inclus | Notes |
|-------|--------------|-------|
| `shared` | Toujours | Éléments d'interface génériques (boutons, icônes, navigation) |
| `cnc` | Tout firmware CNC | Icônes d'état spécifiques CNC, jog, alarme, sonde |
| `fluidnc` | `fw == "fluidnc"` | Logo FluidNC ; icônes spécifiques à FluidNC |
| `grblhal` | `fw == "grblhal"` | Logo grblHAL ; icône d'état en lecture seule |
| `grbl` | `fw == "grbl"` | Ancien logo GRBL |
| `wifi` | Le transport est `wifi` | Icônes d'état WiFi, de scan et de connexion telnet |
| `bt` | Le transport est de type BT quelconque | Icônes Bluetooth classique et BLE |
| `sound` | Toujours | Compilé inconditionnellement ; le firmware le conditionne via `#ifdef BUZZER_SERVICE` |
| `light` | Toujours | Compilé inconditionnellement ; le firmware le conditionne via `#ifdef TFT_BRIGHTNESS_CONTROL` |
| `emulation` | Toujours | Compilé inconditionnellement ; le firmware le conditionne via `#ifdef EMULATE_INPUT_HARDWARE` |

---

## 6. Système d'ID de ressources

Chaque image et chaque police est identifiée à l'exécution par un ID 16 bits stable dérivé de son nom à l'aide du hash djb2. Le firmware résout les ressources par ID — les positions et les tailles des partitions sont lues depuis l'annuaire au démarrage, et non compilées.

```python
def djb2_id(name: str) -> int:
    """Stable uint16_t ID from lowercase djb2 hash of the asset name."""
    h = 5381
    for c in name.lower():
        h = ((h << 5) + h) + ord(c)
    return h & 0xFFFF
```

### Prévention des collisions d'ID

`check_id_collisions()` est exécuté dans `generate_resources.py` séparément pour les images et pour les polices/palettes/langues. Toute collision interrompt le build avec une erreur explicite nommant les deux chaînes en collision. La collision est évitée en renommant l'une des ressources.

### Format de la clé de variante

La clé de variante de 12 octets est intégrée dans l'en-tête binaire de la partition et émise sous `RESOURCES_VARIANT` dans `esp3d_ui_offsets.h`. Le firmware la vérifie au démarrage pour détecter une partition construite pour une autre variante de firmware.

| Condition | Format de la clé | Exemple |
|-----------|-----------|---------|
| `transport_fw` tient dans 12 octets | Utilisée telle quelle | `wifi_grblhal` |
| `transport_fw` plus long que 12 octets | 8 premiers caractères + 4 chiffres hexadécimaux de djb2(full) | `bt_seria3f2a` |

Le suffixe de hash empêche deux chaînes complètes partageant le même préfixe de 8 caractères de recevoir des clés identiques.

---

## 7. Système de surcharge de carte

Des cartes individuelles peuvent fournir leurs propres fichiers de ressources (logo personnalisé, icônes spécifiques à la carte, police différente) sans modifier l'arborescence partagée `resources/`. Le chemin de surcharge est implicitement limité à une résolution, donc une surcharge de `logo.png` dans le sous-dossier FluidNC n'affecte pas le sous-dossier grblHAL.

### Résolution des chemins

```mermaid
flowchart LR
    BR["boards/board/resources/"]
    RES["resources/resolution/"]
    FONTSDEF["resources/fonts/resolution/"]

    BR -->|"resolution/subdir/file.png\n(même chemin relatif que dans le dépôt)"| PICK
    RES -->|"repli si absent de board_root"| PICK
    PICK["resolve_board_source():\nle chemin de la carte l'emporte s'il existe"]

    BR -->|"fonts/resolution/font.c"| PICKF
    FONTSDEF -->|"repli"| PICKF
    PICKF["Résolution du chemin de police"]

    BR -->|"themes/esp3dtheme.ini\n(surcharge partielle)"| PICKT
    THEMES["resources/themes/themes_default.ini\n(palette de base)"]
    THEMES --> PICKT
    PICKT["apply_overrides():\nfusionne l'ini partiel sur les valeurs par défaut de base"]
```

### Portée des chemins de substitution

Le `rel_path` passé à `resolve_board_source()` contient les composantes de résolution et de sous-répertoire :

```
<resolution>/<resource_subdir>/<source_file>
p. ex.  res_320_240/logo_fluidnc/logo.png
```

Ainsi `boards/pibot_pendant_v1_0/resources/res_320_240/logo_fluidnc/logo.png` remplace le logo FluidNC uniquement à la résolution 320×240 et uniquement pour le sous-répertoire FluidNC. Aucune autre variante ni aucune autre résolution n'est affectée.

### CLI Flag

```bash
--board-resources boards/<board>/resources
```

Si le répertoire n'existe pas, l'option est silencieusement ignorée et le build continue avec les valeurs par défaut du dépôt (un avertissement est affiché). Le `build_scripts/common.py` de la carte ne passe l'option que lorsque le répertoire est confirmé comme existant.

---

## 8. Flux de données : pipeline de build

```mermaid
sequenceDiagram
    participant BM as build_mgr.py
    participant GR as generate_resources.py
    participant RC as resources_config.py
    participant LVGL as LVGLImage.py
    participant Font as lv_font_c_parser + font_blob
    participant Theme as theme_palettes.py
    participant Lang as lang_packs.py
    participant PKG as package_user_resources_kit.py
    participant FW as main/display/

    BM->>GR: --variant 8mb_wifi_grblhal --resolution res_480_320 ...
    GR->>RC: active_groups("grblhal", "wifi")
    RC-->>GR: {shared, cnc, grblhal, wifi, sound, light, emulation}
    GR->>GR: Filtrer IMAGES + FONTS par groupes
    loop Chaque PNG
        GR->>LVGL: convert_png_to_bin(png, "I4", tmp/)
        LVGL-->>GR: octets BIN bruts avec un en-tête de 12 octets
        GR->>GR: retirer l'en-tête pour obtenir pixel_data
    end
    loop Chaque police .c
        GR->>Font: parse_font_c_file(text)
        Font-->>GR: objet police analysé
        GR->>Font: build_font_blob(parsed)
        Font-->>GR: octets FNT1
    end
    GR->>Theme: load_default_palettes(themes_default.ini)
    Theme-->>GR: 4 dictionnaires de tokens de palette
    GR->>Lang: load_lang_packs(resources/lang/)
    Lang-->>GR: 3 blobs de slots de langue ou vides
    GR->>GR: check_id_collisions (images, puis polices+lang+palettes)
    GR->>GR: Phase 3 : calcul de la disposition
    GR->>GR: Phase 4 : assemblage du binaire
    GR-->>BM: ui_resources_*.bin écrit
    GR->>FW: esp3d_ui_offsets.h (copie)
    GR->>FW: esp3d_theme_palettes.h (copie)
    GR->>FW: esp3d_lang_packs.h (copie)
    GR-->>BM: ui_resources_manifest_*.json écrit
    BM->>PKG: --manifest ... --out installer/.../ui_resources_kit
    PKG->>PKG: copier les ressources par défaut dans kit/defaults/
    PKG->>PKG: copier les scripts de build dans kit/
    PKG-->>BM: ui_resources_kit/ assemblé
```

## 9. Flux de données : mécanismes de mise à jour SD

Trois chemins de mise à jour indépendants couvrent des compromis différents en matière de portée et de profondeur. Tous sont appliqués automatiquement par le firmware au démarrage — aucune intervention de l'utilisateur au-delà du dépôt du fichier sur la carte SD.

```mermaid
flowchart TD
    subgraph U1["Mise à jour complète de la partition via generate_user_resources.py"]
        A1["generate_user_resources.py\navec le dossier --overrides"]
        A2["ui_resources.bin"]
        A3["racine de la carte SD /"]
        A4["Firmware : ESP3DUpdateService\nvérifie le trailer de build\nécrit toute la partition puis redémarre"]
        A1 --> A2 --> A3 --> A4
    end

    subgraph U2["Mise à jour complète de la partition via le kit (dépôt non nécessaire)"]
        B1["build_ui_resources_from_manifest.py\n--defaults kit/defaults/ --overrides ..."]
        B2["ui_resources.bin"]
        B3["racine de la carte SD /"]
        B4["Même chemin de détection du firmware"]
        B1 --> B2 --> B3 --> B4
    end

    subgraph U3["Patch d'un seul emplacement"]
        C1["generate_single_resource.py\nsous-commande image ou font"]
        C2["fichier de patch *.bin ou *.fnt"]
        C3["carte SD /esp3dres/"]
        C4["Firmware : valide l'ID et la taille\nécrit l'emplacement sur place\nrenomme en .ok ou .bad"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph U4["Mise à jour du thème uniquement"]
        D1["esp3dtheme.ini\n(remplacements partiels de tokens)"]
        D2["racine de la carte SD /"]
        D3["Firmware : fusionne les tokens\ndans les emplacements de palette de la partition"]
        D1 --> D2 --> D3
    end
```

### Comparaison des chemins de mise à jour

| Chemin | Portée | Nécessite le dépôt | Format binaire | Validation |
|------|-------|---------------|---------------|------------|
| `generate_user_resources.py` | Partition entière | Oui | Binaire de partition complète | Vérification de la taille de la partition ; le firmware vérifie le trailer de build |
| `build_ui_resources_from_manifest.py` | Partition entière | Non (kit uniquement) | Binaire de partition complète | Vérifications des dimensions + bpp + taille ; le firmware vérifie le trailer de build |
| `generate_single_resource.py` | Emplacement unique | Manifeste uniquement | Fichier patch `ESPI`/`ESPF` | Vérification ID + slot_size |
| `esp3dtheme.ini` sur SD | Emplacements de palette uniquement | Non | Fichier texte INI | Validation des clés de jeton |
| `esp3dsound.ini` sur SD | Emplacement de sons uniquement | Non | Fichier texte INI | Vérifications du nom d'événement et de la limite |

La mise à jour des sons (`/esp3dsound.ini`) est décrite dans [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) et [buzzer.md](buzzer.md).

---

## 10. Algorithme de disposition de la partition

L'algorithme de disposition est **identique** dans `generate_resources.py`, `generate_user_resources.py` et `build_ui_resources_from_manifest.py`. Cela garantit qu'une build utilisateur sans surcharges produit une partition identique octet par octet à celle produite par la build du firmware.

```mermaid
flowchart TD
    A["data_pos = 0"]
    B["Images: assign data_offset = data_pos\nadvance data_pos = align4(data_pos + pixel_data_size)"]
    C["palette_total = N_palettes x align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)"]
    D["lang_total = LANG_SLOT_COUNT x LANG_SLOT_SIZE"]
    E{"Has fonts?"}
    F["avail_for_fonts =\n  partition_size - data_section_offset\n  - data_pos - palette_total - lang_total\nslot_size = (avail / n_fonts) rounded down to 4 bytes\nClamp: slot_size >= max(align4(each font blob size))"]
    G["Fonts: assign data_offset = data_pos\nadvance data_pos += slot_size per font"]
    H["Lang slots: assign data_offset = data_pos\nadvance data_pos += LANG_SLOT_SIZE per slot"]
    I["Palette slots: assign data_offset = data_pos\nadvance data_pos += palette_slot_size per theme"]

    A --> B --> C --> D --> E
    E -->|"Yes"| F --> G --> H --> I
    E -->|"No"| H --> I
```

### Justification de la conception

| Élément | Stratégie de dimensionnement | Raison |
|---------|----------------|--------|
| Images | Empilement serré | La taille est déterministe à partir des dimensions en pixels + du format ; le remplacement correspond toujours |
| Polices | Emplacements égaux et rembourrés absorbant tout l'espace restant | Un bloc de police personnalisé correspond rarement à la taille en octets de l'original ; la marge permet une mise à jour SD sur place sans repack |
| Emplacements de langue | `LANG_SLOT_SIZE` fixe, réservé avant la découpe des polices | Empêche la découpe des emplacements de polices de consommer l'espace nécessaire aux mises à jour de langue |
| Emplacements de palette | `PALETTE_BLOB_SIZE + THEME_NAME_SIZE` fixe | Les octets supplémentaires permettent à une mise à jour SD `esp3dtheme.ini` ultérieure d'ajouter un nom d'affichage sur place sans repack |

**Cas dégénéré :** si la partition est si serrée que `slot_size < max(font_blob_sizes)`, l'emplacement est réduit au minimum nécessaire et un avertissement `TIGHT (no headroom)` est affiché. Une mise à jour SD de police qui augmenterait ne serait-ce que d'un octet exigerait alors un repack complet de la partition via `generate_user_resources.py` ou `build_ui_resources_from_manifest.py`.

---

## 11. En-têtes C générés

### `esp3d_ui_offsets.h`

Contient des ID d'images/de polices stables et des X-macros. **Aucun offset ni taille brute** — ceux-ci se trouvent dans l'annuaire de la partition et sont lus au démarrage par `esp3d_resources_init()`. Copié automatiquement de `build/<variant>/` vers `main/display/`.

```c
// Variant key — firmware checks this against the partition header at boot.
#define RESOURCES_VARIANT "wifi_grblhal"

// Canonical icon size for this resolution (from generic_img dimensions).
#define RESOURCES_ICON_SIZE 48U

// Image IDs (stable djb2 hash — independent of partition layout).
#define IMG_ID_OK_B    0x3A2FU  // ok_b  48x48  LV_COLOR_FORMAT_I4
#define IMG_ID_BACK_B  0x1C10U  // back_b  48x48  LV_COLOR_FORMAT_I4
// ...

// X-macro — iterate all images:
// #define X(name, SYM, id)  ...
// ESP3D_IMAGES_LIST
// #undef X
#define ESP3D_IMAGES_LIST         \
    X(ok_b, OK_B, IMG_ID_OK_B)   \
    X(back_b, BACK_B, IMG_ID_BACK_B) \
    // ...

// Font IDs.
#define FONT_ID_SMALL_FONT  0x1B7EU
// ...

// X-macro — iterate all fonts:
#define ESP3D_FONTS_LIST                                      \
    XFONT(small_font, SMALL_FONT, FONT_ID_SMALL_FONT) \
    // ...
```

### `esp3d_theme_palettes.h`

Valeurs de palette de secours compilées dans le binaire, utilisées si la partition est absente ou corrompue. Générées à partir du même `themes_default.ini` utilisé pour construire les blocs de palette — les deux ne peuvent jamais diverger.

```c
#define ESP3D_THEME_PALETTE_COUNT  4U
#define ESP3D_THEME_TOKEN_COUNT   26U

#define ESP3D_THEME_PALETTE_ID_THEME1  0x...U
// ...

// Brace initializer for ThemeTokens[4] — field order matches TOKEN_ORDER.
#define ESP3D_THEME_PALETTES_FALLBACK_INIT { \
    { 0xRRGGBBAA, /* ... 26 tokens */ },  /* theme1 */ \
    /* theme2, theme3, theme4 ... */       \
}
```

### `esp3d_sound_defaults.h`

Écrit dans `build/<variant>/` puis copié vers `main/modules/buzzer/`. Généré à partir du même `resources/sounds/sounds_default.ini` que le bloc de la partition, afin que les sons de secours compilés et le bloc ne puissent pas diverger. Les emplacements sont émis selon `sound_defs.EVENT_ORDER`, qui doit correspondre à l'ordre de l'énumération `ESP3DSoundEvent`.

```c
#define ESP3D_SOUND_BLOB_ID 0x...U
#define ESP3D_SOUND_EVENT_COUNT <N>U
#define ESP3D_SOUND_SLOT_EVENTS_MAX 24U

// ESP3DSoundSlot[ESP3D_SOUND_EVENT_COUNT], in ESP3DSoundEvent order:
// { note_count, reserved, { {freq_hz, duration_ms}, ... } }
#define ESP3D_SOUND_DEFAULTS_INIT { ... }
```

### `esp3d_lang_packs.h`

ID djb2 pour les trois positions d'emplacements de langue dans l'annuaire de polices de la partition.

```c
#define ESP3D_LANG_SLOT_COUNT  3U
#define ESP3D_LANG_SLOT_SIZE   <N>U

#define ESP3D_LANG_SLOT_ID_LANG1  0x...U
#define ESP3D_LANG_SLOT_ID_LANG2  0x...U
#define ESP3D_LANG_SLOT_ID_LANG3  0x...U

#define ESP3D_LANG_SLOT_IDS_INIT { \
    ESP3D_LANG_SLOT_ID_LANG1,      \
    ESP3D_LANG_SLOT_ID_LANG2,      \
    ESP3D_LANG_SLOT_ID_LANG3       \
}
```

---

## 12. Référence d'utilisation

### Compilation normale du firmware (automatique via `build_mgr.py`)

```
idf.py build
  └─ board's build_scripts/common.py
       ├─ generate_resources.py   -> partition binary + C headers + manifest
       └─ package_user_resources_kit.py  -> distributable kit folder
```

### Personnaliser les icônes/polices via la carte SD (dépôt requis)

```bash
# Place replacement PNGs (same filename) in ~/my_icons/
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### Personnaliser via le kit distribuable (dépôt non nécessaire)

```bash
# Unzip the ui_resources_kit for your board variant.
# Place replacement files in overrides/
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides overrides/ \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### Patch d'une seule icône (sans recompilation complète)

```bash
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
# Copy wifi_client.bin to SD card /esp3dres/ — firmware patches slot on next boot.
```

### Estimer la taille de la partition pour une nouvelle carte

```bash
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_800_480
# Output: "Recommended size: NNNN bytes (0xNNNN) — use in partitions_*.csv"
```

---

## 13. Dépendances et relations

### Dépendances internes (même répertoire `tools/build_scripts/`)

| Module | Utilisé par | Rôle |
|--------|---------|---------|
| `lv_font_c_parser.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `generate_single_resource.py` | Analyse la sortie `.c` de lv_font_conv en un objet de police structuré |
| `font_blob.py` | Identique à ci-dessus | Sérialise la police analysée en un bloc binaire `FNT1` indépendant de la position |
| `theme_palettes.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Charge, superpose, sérialise et met en forme les palettes de couleurs de thème |
| `lang_packs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py` | Charge et sérialise les fichiers de packs de langue `.lng` ; définit `LANG_SLOT_COUNT` / `LANG_SLOT_SIZE` |
| `sound_defs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Charge `sounds_default.ini`, applique un `esp3dsound.ini` partiel, vérifie les limites, construit le bloc de sons ; définit `EVENT_ORDER`, `MAX_NOTES`, `SLOT_EVENTS_MAX`, `SOUNDS_SLOT_SIZE` |
| `font_opts.py` | `package_user_resources_kit.py` | Analyse les commentaires `Opts:` dans les fichiers `.c` pour découvrir les noms de fichiers TTF sources en vue de leur inclusion dans le kit |
| `build_mgr.py` | — | Appelle `generate_resources.py` et `package_user_resources_kit.py` comme étapes de build |

### Dépendances externes

| Outil | Source | Requis pour |
|------|--------|-------------|
| `LVGLImage.py` | `components/lvgl/scripts/` | Conversion PNG vers BIN LVGL (tous les générateurs) |
| Pillow (Python) | `pip install Pillow` | Validation des dimensions PNG dans `build_ui_resources_from_manifest.py` et `generate_single_resource.py` |
| `partitions_*.csv` | `boards/<board>/` | Budget de taille de partition lu par tous les générateurs de partition |

### Relation avec l'exécution du firmware

Les en-têtes C émis par ce module sont intégrés via `#include` par le chargeur de ressources de l'interface utilisateur. Le binaire de la partition est mappé par `esp3d_resources_init()` au démarrage à l'aide de l'annuaire basé sur les ID.

```mermaid
graph LR
    GR["generate_resources.py"]
    H1["esp3d_ui_offsets.h"]
    H2["esp3d_theme_palettes.h"]
    H3["esp3d_lang_packs.h"]
    BIN["partition flash ui_resources"]
    RES["esp3d_resources.cpp\n(main/display/)"]
    UI["UIManager et Screens\n(main/display/)"]

    GR -->|"émet"| H1
    GR -->|"émet"| H2
    GR -->|"émet"| H3
    GR -->|"écrit"| BIN

    H1 -->|"#include"| RES
    H2 -->|"#include"| RES
    H3 -->|"#include"| RES
    BIN -->|"lecture SPI flash au démarrage\nrecherche dans l'annuaire basé sur les ID"| RES
    RES -->|"lv_img_dsc_t, lv_font_t,\ntokens de thème, chaînes de langue"| UI
```

> **Modules liés :**
> - [Scripts de gestion du build](tools_build_scripts_build_management.md) — `build_mgr.py` et `validate_build_scripts.py` qui englobent ce module.
> - [Génération des ressources des outils](tools_resource_generation.md) — convertisseurs de polices et d'images (`ttf_to_fnt.py`, `font_c_to_fnt.py`, `image_c_to_bin.py`) inclus dans le kit.
> - [Framework UI et écrans](UI_Framework_and_Screens.md) — `esp3d_resources.cpp` qui lit la partition à l'exécution.
> - [Packages de support de carte](Board_Support_Packages.md) — `build_scripts/common.py` par carte qui appelle ce module et fournit `--board-resources`.
