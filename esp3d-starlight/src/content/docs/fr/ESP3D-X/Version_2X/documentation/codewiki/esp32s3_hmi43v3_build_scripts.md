---
title: "Scripts de build ESP32-S3 HMI43V3"
---

# Scripts de build ESP32-S3 HMI43V3

Le module `esp32s3_hmi43v3_build_scripts` fournit l'orchestration de build Python propre à la carte pour le panneau **ESP32-S3 HMI43V3** — une carte d'affichage de 4,3 pouces, 800×480, utilisant le contrôleur RM68120 sur une interface parallèle Intel 8080 (i80). Ces scripts définissent chaque variante de firmware prise en charge, pilotent la chaîne d'outils ESP-IDF, régénèrent la partition des ressources UI, assemblent les artefacts factory et produisent un répertoire d'installateur prêt à flasher — le tout à partir d'une seule commande.

---

## Aperçu du module

Le module se trouve dans `boards/esp32s3_hmi43v3/build_scripts/` et se compose d'exactement trois fichiers. Cette structure suit le **même schéma** que toutes les cartes du projet (voir [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md), [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md), etc.).

| Fichier | Rôle |
|---|---|
| `build_one.py` | Point d'entrée CLI — analyse les arguments, résout la variante, délègue à `common.py` |
| `common.py` | Moteur d'orchestration du build — toute la logique du pipeline, utilitaires de chemins, appel d'IDF |
| `variants.py` | Registre des variantes — matrices d'options CMake pour chaque configuration de firmware prise en charge |

### Identité de la carte

| Propriété | Valeur |
|---|---|
| MCU | ESP32-S3 |
| Flash | 8 MB |
| Écran | 4.3″ 800×480 RM68120 via Intel 8080 (i80) |
| Touches | Capacitif (I²C) |
| `IDF_TARGET` | `esp32s3` |
| Jeton de résolution | `res_800_480` |
| CSV de partitions | `partitions_8mb.csv` |

La couche BSP qui initialise ce matériel à l'exécution est documentée dans [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md). L'application de récupération factory est documentée dans [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md).

---

## Architecture

```mermaid
graph TD
    subgraph Developer["Développeur / CI"]
        A["build_one.py &lt;variant&gt;"]
        B["build_mgr.py"]
    end

    subgraph BuildScripts["boards/esp32s3_hmi43v3/build_scripts/"]
        C["build_one.py\n(point d'entrée CLI)"]
        D["common.py\n(moteur de pipeline)"]
        E["variants.py\n(registre des variantes)"]
    end

    subgraph ExternalTools["Outils externes"]
        F["tools/build_scripts/generate_resources.py"]
        G["tools/build_scripts/package_user_resources_kit.py"]
        H["tools/flash_scripts/flash_mgr.py"]
        I["ESP-IDF idf.py"]
    end

    subgraph Outputs["Sorties de build"]
        J["build/esp32s3_hmi43v3_&lt;variant&gt;/\n(CMake / ELF / .bin)"]
        K["installer/ESP32S3_HMI43V3_&lt;variant&gt;/\n(artefacts flashables)"]
        L["Factory/installer/ESP3D-FACTORY_8MB/\n(bootloader + partitions)"]
    end

    A --> C
    B --> C
    C --> E
    C --> D
    E --> D
    D --> F
    D --> I
    D --> G
    D --> H
    D --> L
    I --> J
    F --> J
    D --> K
    L --> K
    J --> K
```

---

## Description des fichiers

### `build_one.py` — point d'entrée CLI

Fournit une commande de build directe pour une seule variante. C'est l'interface destinée aux humains ; les builds automatisés multi-variantes utilisent `build_mgr.py` (voir [tools_build_scripts.md](tools_build_scripts.md)).

**Fonction : `main()`**

```
Usage: python build_one.py <variant_name> [--clean] [--check]
```

| Option | Effet |
|---|---|
| _(aucune)_ | Build complet : resources + firmware + étapes post-build |
| `--clean` | Supprime les répertoires de build et d'installateur, puis quitte |
| `--check` | Configuration CMake seule (`idf.py reconfigure`) — aucune compilation |

**Logique de résolution :**

```mermaid
flowchart TD
    Start([build_one.py invoqué]) --> ParseArgs[Analyser sys.argv]
    ParseArgs --> MergeVariants["all_variants = FACTORY_VARIANTS ∪ VARIANTS"]
    MergeVariants --> HasName{Name argument\nfourni ?}
    HasName -- Non --> PrintUsage[Afficher l'aide + la liste des variantes\nsortie 1]
    HasName -- Oui --> KnownVariant{Nom présent dans\nall_variants ?}
    KnownVariant -- Non --> PrintError[Afficher l'erreur\nsortie 1]
    KnownVariant -- Oui --> CheckFlag{--check\ndans les arguments ?}
    CheckFlag -- Oui --> CheckVariant["check_variant(config)"]
    CheckFlag -- Non --> BuildVariant["build_variant(config)"]
    CheckVariant --> Exit([sortie avec le code de retour])
    BuildVariant --> Exit
```

---

### `variants.py` — registre des variantes

Définit toutes les configurations de firmware prises en charge sous forme de dictionnaires Python. Chaque entrée est une **configuration de variante** consommée par `build_variant()`.

#### `make_variant_args(*on_flags)`

L'utilitaire central pour construire des listes d'arguments CMake propres et reproductibles. Il fonctionne selon le principe **tout à OFF puis ON** :

1. `ROOT_CMAKE_OPTIONS` énumère chaque option CMake connue de l'ensemble du projet (cartes, tailles de mémoire, transports, cibles de firmware, services).
2. `DEFAULT_OFF_CMAKE_ARGS` développe chacune d'elles en `-D <OPTION>=OFF`, remettant toutes les options à une référence connue.
3. `make_variant_args(*on_flags)` copie `DEFAULT_OFF_CMAKE_ARGS` et ajoute chaque option demandée sous la forme `-D <FLAG>` (qui doit porter son propre suffixe `=ON`).

```python
# Example internal expansion for 8mb_wifi_fluidnc:
make_variant_args(
    "ESP32S3_HMI43V3=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# Result: [..., -D ESP32S3_HMI43V3=OFF, ..., -D ESP32S3_HMI43V3=ON, ...]
#   All 60+ options forced OFF first, then only the 11 above set ON.
```

Cela garantit qu'aucune valeur obsolète de CMakeCache provenant d'un build précédent ne peut se propager dans une nouvelle configuration.

#### Schéma de configuration de variante

Chaque entrée de `VARIANTS` et `FACTORY_VARIANTS` est un dictionnaire avec quatre clés :

| Clé | Type | Description |
|---|---|---|
| `name` | `str` | Identifiant lisible par un humain, également utilisé comme suffixe du répertoire de build |
| `cmake` | `list[str]` | Liste complète des arguments cmake produite par `make_variant_args()` |
| `cwd` | `str` | Répertoire de travail pour `idf.py` — `REPO_ROOT` pour les variantes régulières, `FACTORY_DIR` pour la factory |
| `build_dir` | `str` | Chemin absolu vers le répertoire de build CMake dédié |

#### Variantes définies

##### Variantes de firmware (`VARIANTS`)

| Nom de la variante | Mémoire | Transport | Firmware CNC | Services supplémentaires |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | série + WiFi | FluidNC | mDNS, Socket Client, Lua |
| `8mb_serial_fluidnc` | 8 MB | série | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | série | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | série + WiFi | grblHAL | mDNS, Socket Client |

Toutes les variantes de firmware partagent : `ESP32S3_HMI43V3=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `UPDATE_SERVICE=ON`.

##### Variante factory (`FACTORY_VARIANTS`)

| Nom de la variante | Objectif | `cwd` |
|---|---|---|
| `factory_8mb` | Application de récupération/test flashée dans la partition factory | `boards/esp32s3_hmi43v3/Factory/` |

Le build factory produit `bootloader_8MB.bin` et les binaires de table de partitions qui sont des **prérequis obligatoires** pour toutes les variantes de firmware régulières (voir [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)).

#### Convention de nommage des variantes

```
{memory_mb}mb_{transport}_{firmware}

Examples:
  8mb_wifi_fluidnc
  8mb_serial_grbl
  8mb_wifi_grblhal
```

La même convention est utilisée par `build_config_name()` dans `common.py` pour dériver le nom du répertoire de sortie de l'installateur (`ESP32S3_HMI43V3_8MB_wifi_fluidnc`, etc.) et par `resource_variant_string()` pour sélectionner la bonne configuration de partition UI.

---

### `common.py` — moteur d'orchestration du build

Contient toute la logique du pipeline. Il est importé à la fois par `build_one.py` et par `build_mgr.py`, utilisé dans l'ensemble du projet.

#### Constantes de chemin

| Constante | Valeur | Objectif |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_hmi43v3/build_scripts/` | Emplacement de ces scripts |
| `BOARD_ROOT` | `boards/esp32s3_hmi43v3/` | Racine de l'arborescence de cette carte |
| `REPO_ROOT` | Racine du dépôt | `cwd` pour les variantes de firmware régulières |
| `IDF_PATH` | variable d'environnement `$IDF_PATH` ou valeur par défaut Windows | Installation d'ESP-IDF |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` | Point d'entrée du build ESP-IDF |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` | Générateur de partition UI |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` | Paquetage du kit |
| `RESOLUTION` | `"res_800_480"` | Jeton de résolution de l'écran de la carte |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Cible IDF imposée pour cette carte |

#### `build_variant(config)` — pipeline de build complet

La fonction publique principale. Elle exécute la séquence complète permettant de produire un répertoire d'installateur flashable :

```mermaid
flowchart TD
    Start([build_variant appelé]) --> CleanCheck{--clean\ndans argv ?}
    CleanCheck -- Oui --> CleanBuildDir[clean_build_dir\nbuild_dir]
    CleanBuildDir --> CleanFactory{cwd !=\nREPO_ROOT ?}
    CleanFactory -- Oui --> CleanParent[Nettoyer aussi le répertoire\nde build parent si CMakeCache présent]
    CleanFactory -- Non --> CleanInstaller[nettoyer installer_dir]
    CleanParent --> CleanInstaller
    CleanInstaller --> ReturnZero([return 0])

    CleanCheck -- Non --> PrepareDir["prepare_build_dir(build_dir)\n→ créer le répertoire + écrire le marqueur .idf_target"]
    PrepareDir --> GenResources["generate_resources(cmake_args, build_dir)\n→ ui_resources_*.bin + esp3d_ui_offsets.h"]
    GenResources --> ResourceOK{result == 0 ?}
    ResourceOK -- Non --> FailResources([ÉCHEC : resources\nreturn rc])
    ResourceOK -- Oui --> CMakeBuild["run_cmake_build(cmake_args, cwd, build_dir)\n→ idf.py -B build_dir &lt;cmake_args&gt; build"]
    CMakeBuild --> BuildOK{result == 0 ?}
    BuildOK -- Non --> FailBuild([ÉCHEC : cmake\nreturn rc])
    BuildOK -- Oui --> SizeReport["_show_size_report()\n→ idf.py size"]
    SizeReport --> IsRegular{cwd ==\nREPO_ROOT ?}
    IsRegular -- Non --> SuccessFactory([OK : variante factory])
    IsRegular -- Oui --> CopyFactory["copy_factory_artifacts(cmake_args)\n→ bootloader + partitions"]
    CopyFactory --> FactoryOK{result == 0 ?}
    FactoryOK -- Non --> FailFactory([ÉCHEC : artefacts factory\nreturn 1])
    FactoryOK -- Oui --> CopyUI["_copy_ui_resources_bin()\n→ ui_resources_*.bin → installer_dir"]
    CopyUI --> PackageKit["_package_user_resources_kit()\n→ installer_dir/ui_resources_kit/"]
    PackageKit --> LogArtifacts["_log_firmware_artifacts()\n→ installer_history.log"]
    LogArtifacts --> FlashMap["generate_flash_map()\n→ flash_map.json"]
    FlashMap --> SuccessRegular([OK : variante régulière])
```

#### `check_variant(config)` — validation de la configuration

Exécute `idf.py reconfigure` (étape de configuration CMake uniquement, sans compilation). Utilisé pour valider rapidement les options CMake sans compilation complète.

```mermaid
sequenceDiagram
    participant CLI as build_one.py --check
    participant CV as check_variant()
    participant IDF as idf.py reconfigure

    CLI->>CV: dictionnaire config
    CV->>CV: prepare_build_dir()
    CV->>IDF: subprocess(idf.py -B build_dir cmake_args reconfigure)
    IDF-->>CV: code de sortie
    CV-->>CLI: code de sortie (0 = OK)
```

#### Référence des fonctions utilitaires

| Fonction | Retourne | Objectif |
|---|---|---|
| `parse_cmake_flags(cmake_args)` | `dict` | Extrait les paires `-D KEY=VALUE` d'une liste d'arguments cmake |
| `build_config_name(cmake_args)` | `str` | Dérive un nom de répertoire d'installateur de type `ESP32S3_HMI43V3_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | `str or None` | Dérive une chaîne de type `8mb_wifi_fluidnc` pour `generate_resources.py --variant` |
| `installer_dir_for(config)` | `str or None` | Retourne le répertoire de sortie de l'installateur (chemin absolu) pour une configuration |
| `prepare_build_dir(build_dir)` | — | Crée le répertoire de build et écrit `.idf_target` ; le vide si la cible a changé |
| `_ensure_clean_build_dir(build_dir)` | — | Vide build_dir si `.idf_target` ne correspond pas à `EXPECTED_IDF_TARGET` |
| `clean_build_dir(build_dir)` | — | Enveloppe autour de `shutil.rmtree` avec journalisation |
| `ensure_idf_py()` | — | Vérifie que `IDF_PY` existe ; quitte avec le code 1 et des instructions sinon |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `int` | Appelle `idf.py -B build_dir … build` avec l'environnement correct |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `int` | Appelle `idf.py -B build_dir … reconfigure` |
| `generate_resources(cmake_args, build_dir)` | `int` | Appelle `generate_resources.py` pour produire le binaire de partition UI |
| `copy_factory_artifacts(cmake_args)` | `int` | Copie les binaires bootloader/partitions depuis le répertoire d'installateur factory ; construit automatiquement la factory si elle est absente |
| `_factory_artifacts_complete(source_dir)` | `bool` | Retourne True uniquement si un `bootloader_*.bin` est présent dans le répertoire d'installateur factory |
| `_build_missing_factory(source_dir)` | `int` | Trouve et reconstruit la variante factory correspondant au répertoire d'installateur donné |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | — | Copie `ui_resources_*.bin` de build_dir vers installer_dir |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | `int` | Exécute `package_user_resources_kit.py` pour assembler le kit de personnalisation autonome |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | — | Ajoute une section FIRMWARE horodatée à `installer_history.log` |
| `_show_size_report(build_dir, cwd)` | — | Exécute `idf.py size` après un build réussi |
| `generate_flash_map(config)` | — | Appelle `flash_mgr.py --generate` pour produire `flash_map.json` |
| `_get_jobs_env_value()` | `str or None` | Lit `--jobs=N` dans argv pour `CMAKE_BUILD_PARALLEL_LEVEL` |

## Flux de données

```mermaid
flowchart LR
    subgraph Inputs
        V["variants.py\n(flags cmake)"]
        ENV["Environnement\nIDF_PATH, --jobs=N"]
        CSV["partitions_8mb.csv"]
        BR["boards/esp32s3_hmi43v3/\nresources/ (facultatif)"]
    end

    subgraph Pipeline["pipeline common.py"]
        GR["generate_resources.py\n--variant --resolution\n--partition-csv"]
        IDF["idf.py build\n(CMake + ninja)"]
        FA["copy_factory_artifacts\nbootloader_8MB.bin\npartitions_8MB.bin"]
        KIT["package_user_resources_kit.py"]
        FM["flash_mgr.py --generate"]
    end

    subgraph BuildDir["build/esp32s3_hmi43v3_&lt;variant&gt;/"]
        UB["ui_resources_8mb_*.bin"]
        OH["esp3d_ui_offsets.h"]
        ELF[".elf"]
        BIN["firmware.bin"]
        UM["ui_resources_manifest_*.json"]
    end

    subgraph InstallerDir["installer/ESP32S3_HMI43V3_8MB_&lt;transport&gt;_&lt;fw&gt;/"]
        BL["bootloader_8MB.bin"]
        PT["partitions_8MB.bin"]
        FW["firmware_8MB.bin"]
        UIB["ui_resources_8mb_*.bin"]
        KD["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
    end

    V --> GR
    CSV --> GR
    BR --> GR
    GR --> UB
    GR --> OH
    GR --> UM
    V --> IDF
    OH --> IDF
    ENV --> IDF
    IDF --> ELF
    IDF --> BIN
    FA --> BL
    FA --> PT
    UB --> UIB
    UM --> KIT
    KIT --> KD
    BIN --> FW
    FM --> FM2
```

---

## Modifications de build a14

- Le nom du répertoire d'installation provient de CMake (`cmake/build_config_name.cmake`, qui ajoute le niveau de log `_LOG_<LEVEL>`) : `installer_config_name(cmake_args, build_dir)` lit `<build_dir>/build_config_name.txt` et revient à `build_config_name()` avant toute configuration ; `copy_factory_artifacts(cmake_args, build_dir)` l'utilise également.
- `build_config_name()` (sans suffixe de log) est transmis à `generate_resources.py` via `--build-name`, afin qu'un binaire de ressources corresponde à la variante avec ou sans logs (trailer de build, voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nouvelle variante `8mb_serial_marlin` (préparation Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` est régénéré pour LVGL 9.6 (voir [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Interaction entre les composants

```mermaid
graph TD
    subgraph build_one["build_one.py"]
        BO_main["main()"]
    end

    subgraph variants["variants.py"]
        MV["make_variant_args()"]
        VDICT["VARIANTS dict"]
        FDICT["FACTORY_VARIANTS dict"]
        MV --> VDICT
        MV --> FDICT
    end

    subgraph common["common.py"]
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        RCC["run_cmake_check()"]
        PBD["prepare_build_dir()"]
        CFA["copy_factory_artifacts()"]
        BMF["_build_missing_factory()"]
        FAC["_factory_artifacts_complete()"]
        CUB["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        GFM["generate_flash_map()"]
        LFA["_log_firmware_artifacts()"]
        BCN["build_config_name()"]
        RVS["resource_variant_string()"]
        PCF["parse_cmake_flags()"]

        BV --> PBD
        BV --> GR
        BV --> RCB
        BV --> CFA
        BV --> CUB
        BV --> PUK
        BV --> LFA
        BV --> GFM
        CV --> PBD
        CV --> RCC
        CFA --> FAC
        CFA --> BMF
        BMF --> BV
        GR --> RVS
        RVS --> PCF
        BCN --> PCF
    end

    BO_main --> VDICT
    BO_main --> FDICT
    BO_main --> BV
    BO_main --> CV
```

---

## Dépendance des artefacts d'usine

Les variantes ordinaires de firmware nécessitent les binaires de bootloader et de partitions produits par la variante d'usine. `common.py` impose cette dépendance automatiquement :

```mermaid
sequenceDiagram
    participant BV as build_variant(regular)
    participant CFA as copy_factory_artifacts()
    participant FAC as _factory_artifacts_complete()
    participant BMF as _build_missing_factory()
    participant BVF as build_variant(factory_8mb)
    participant FS as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CFA: cmake_args (MEMORY_8_MB=ON)
    CFA->>FAC: vérifier source_dir
    FAC-->>CFA: False (absent ou vide)
    CFA->>BMF: source_dir
    BMF->>BVF: compiler la variante d'usine
    BVF->>FS: écrit bootloader_8MB.bin + partitions_8MB.bin
    BMF-->>CFA: 0 (succès)
    CFA->>FAC: revérifier source_dir
    FAC-->>CFA: True
    CFA->>CFA: copier les fichiers vers installer_dir
    CFA-->>BV: 0 (succès)
```

`_factory_artifacts_complete()` valide la présence d'un fichier `bootloader_*.bin` (et non seulement l'existence du répertoire), car CMake crée le répertoire cible lors de la configuration mais ne le remplit qu'après une compilation d'usine réussie.

---

## Garde de la cible IDF

Pour empêcher les builds corrompus lors d'un passage d'une valeur d'`IDF_TARGET` à une autre, `prepare_build_dir()` écrit un fichier marqueur `.idf_target` et le valide à chaque invocation :

```mermaid
flowchart TD
    A["prepare_build_dir(build_dir)"] --> B{build_dir\nexiste ?}
    B -- Non --> Create[mkdir + écriture de .idf_target = 'esp32s3']
    B -- Oui --> C{fichier .idf_target\nprésent ?}
    C -- Non --> D[cached = None]
    C -- Oui --> E[lire la chaîne de cible en cache]
    D --> F{cached ==\n'esp32s3'?}
    E --> F
    F -- Non --> G["shutil.rmtree(build_dir)\npuis mkdir + écriture du marqueur"]
    F -- Oui --> H[build_dir OK tel quel]
```

---

## Structure des sorties de build

Après une compilation complète d'une variante ordinaire, la structure de répertoires suivante est produite :

```
build/
└── esp32s3_hmi43v3_8mb_wifi_fluidnc/        # CMake build artifacts
    ├── .idf_target                            # Target marker ('esp32s3')
    ├── esp3d_ui_offsets.h                     # Generated UI offset header
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI resources partition binary
    ├── ui_resources_manifest_8mb_wifi_fluidnc.json
    ├── firmware.elf
    └── ...

installer/
└── ESP32S3_HMI43V3_8MB_wifi_fluidnc/         # Flashable artifacts
    ├── bootloader_8MB.bin                     # From factory build
    ├── partitions_8MB.bin                     # From factory build
    ├── firmware_8MB.bin                       # Main application binary
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI partition binary
    ├── flash_map.json                         # Flash addresses + offsets
    ├── installer_history.log                  # Timestamped build provenance
    └── ui_resources_kit/                      # Standalone customization kit
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── ...

boards/esp32s3_hmi43v3/Factory/installer/
└── ESP3D-FACTORY_8MB/                         # Factory variant outputs
    ├── bootloader_8MB.bin
    └── partitions_8MB.bin
```

---

## Catégories de flags CMake

`ROOT_CMAKE_OPTIONS` dans `variants.py` énumère toutes les options de niveau projet. Les catégories qui concernent cette carte sont :

| Catégorie | Options utilisées pour cette carte |
|---|---|
| **Sélection de la carte** | `ESP32S3_HMI43V3` |
| **Mémoire flash** | `MEMORY_8_MB` |
| **PSRAM** | _(non utilisée dans les variantes actuelles)_ |
| **Cible firmware CNC** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL` |
| **Communication** | `SERIAL_SERVICE`, `WIFI_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| **Affichage / Toucher** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| **Découverte** | `MDNS_SERVICE` |
| **Scripting** | `LUA_INTERPRETER_SERVICE` |
| **OTA** | `UPDATE_SERVICE` |

Toutes les autres options de `ROOT_CMAKE_OPTIONS` sont forcées à `OFF` par `make_variant_args()` afin d'empêcher un état résiduel du CMakeCache d'affecter le résultat.

Pour la liste complète des options et de leurs interactions (contrôles de cohérence, exclusions mutuelles), voir [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md).

---

## Support du build parallèle

`idf.py` n'a pas d'option native `-j` / `--jobs`. Le parallélisme est transmis par la variable d'environnement `CMAKE_BUILD_PARALLEL_LEVEL`, que l'étape `cmake --build` sous-jacente respecte quel que soit le générateur (Ninja ou Make) :

```python
# _get_jobs_env_value() reads --jobs=N injected by build_mgr.py,
# then sets env["CMAKE_BUILD_PARALLEL_LEVEL"] = N before subprocess.run().
```

`build_mgr.py` (voir [tools_build_scripts.md](tools_build_scripts.md)) injecte `--jobs=N` lorsqu'il invoque en parallèle les scripts de build propres à chaque carte.

---

## Intégration des ressources UI

Avant toute compilation du firmware, `generate_resources()` appelle `generate_resources.py` avec les flags exacts de la variante, ce qui garantit que :

1. Le binaire de partition `ui_resources` correspond à la disposition de flash définie par `partitions_8mb.csv`.
2. L'en-tête `esp3d_ui_offsets.h` généré est présent dans le répertoire de build avant que le compilateur C++ ne le lise.
3. Les remplacements UI propres à la carte (icônes, polices, couleurs du thème) dans `boards/esp32s3_hmi43v3/resources/` sont appliqués lorsque le répertoire existe.

La fonction `resource_variant_string()` fait le lien entre le domaine des flags CMake et la convention de nommage utilisée par `generate_resources.py` :

```
cmake flags                    →    resource variant string
MEMORY_8_MB=ON                 →    "8"  → "8mb"
WIFI_SERVICE=ON                →    "wifi"
TARGET_FW_FLUIDNC=ON           →    "fluidnc"
──────────────────────────────      ──────────────────────────
combined                       →    "8mb_wifi_fluidnc"
```

Pour tous les détails sur le système de ressources UI, le format du binaire de partition et `ui_resources_kit/`, voir [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Compilation complète d'une variante ordinaire : diagramme de séquence

```mermaid
sequenceDiagram
    participant User
    participant BO as build_one.py
    participant VR as variants.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FK as compilation d'usine (si nécessaire)
    participant KT as package_user_resources_kit.py
    participant FM as flash_mgr.py

    User->>BO: python build_one.py 8mb_wifi_fluidnc
    BO->>VR: rechercher la configuration de la variante
    VR-->>BO: dict de configuration (args cmake, build_dir, cwd=REPO_ROOT)
    BO->>CM: build_variant(config)

    CM->>CM: prepare_build_dir() - mkdir + écriture de .idf_target
    CM->>GR: generate_resources --variant 8mb_wifi_fluidnc --resolution res_800_480
    GR-->>CM: ui_resources_8mb_wifi_fluidnc.bin + esp3d_ui_offsets.h

    CM->>IDF: idf.py -B build_dir -D ESP32S3_HMI43V3=ON ... build
    IDF-->>CM: firmware ELF + BIN

    CM->>CM: _show_size_report() - idf.py size

    CM->>CM: copy_factory_artifacts()
    Note over CM,FK: Vérifie Factory/installer/ESP3D-FACTORY_8MB/bootloader_8MB.bin
    alt artefacts manquants ou incomplets
        CM->>FK: build_variant(factory_8mb)
        FK-->>CM: bootloader_8MB.bin + partitions_8MB.bin
    end
    CM->>CM: copier bootloader + partitions → installer_dir

    CM->>CM: _copy_ui_resources_bin() - copier le .bin vers installer_dir
    CM->>KT: package_user_resources_kit --variant 8mb_wifi_fluidnc
    KT-->>CM: installer_dir/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts() - ajouter à installer_history.log
    CM->>FM: flash_mgr.py --generate --variant-dir installer_dir
    FM-->>CM: flash_map.json

    CM-->>BO: return 0
    BO-->>User: exit 0 (OK)
```

---

## Référence d'utilisation rapide

```bash
# Activate ESP-IDF environment first
. $IDF_PATH/export.sh          # Linux / macOS
# or: %IDF_PATH%\export.bat   (Windows)

cd boards/esp32s3_hmi43v3/build_scripts/

# List all available variants
python build_one.py

# Build specific firmware variants
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_fluidnc
python build_one.py 8mb_serial_grbl
python build_one.py 8mb_wifi_grblhal

# Build the factory recovery app
python build_one.py factory_8mb

# Validate CMake configuration without compiling
python build_one.py 8mb_wifi_fluidnc --check

# Full clean then rebuild
python build_one.py 8mb_wifi_fluidnc --clean
python build_one.py 8mb_wifi_fluidnc

# Development build (skips -DPROD_BUILD=ON)
python build_one.py 8mb_wifi_fluidnc --dev

# Build all variants via build manager (parallel)
python tools/build_scripts/build_mgr.py --board esp32s3_hmi43v3 --jobs=4
```

---

## Modules associés

| Module | Relation |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP d'exécution : `board_init()`, configuration LVGL, callback de vidage i80 — construit par les variantes de firmware définies ici |
| [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md) | Application de récupération d'usine construite par `factory_8mb` ; fournit les binaires du bootloader et des partitions requis par toutes les variantes régulières |
| [tools_build_scripts.md](tools_build_scripts.md) | Outils de build partagés : `build_mgr.py` (orchestrateur multi-cartes), `generate_resources.py` (générateur de partition UI), `package_user_resources_kit.py` (assembleur de kit), `flash_mgr.py` (générateur de carte de flash) |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Partition des ressources UI : format binaire, API `esp3d_ui_offsets.h`, nommage des variantes de ressources, remplacements spécifiques à la carte |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Conventions de build au niveau de la carte, interactions entre les options CMake et contrôles de cohérence partagés par tous les BSP |
| [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Scripts de build d'une carte sœur — même schéma à trois fichiers, écran différent (SPI ST7796 + tactile GT911) |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | Scripts de build d'une carte sœur — même schéma à trois fichiers, matériel du boîtier de commande avec ILI9341 |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | Scripts de build d'une carte sœur — panneau RGB (ST7262), écran plus grand de 7″ |
