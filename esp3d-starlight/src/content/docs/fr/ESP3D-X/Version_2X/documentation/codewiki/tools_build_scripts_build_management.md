---
title: "Gestion des builds — Scripts de build"
---

# Gestion des builds — Scripts de build

## Introduction

Le module `tools_build_scripts_build_management` est la couche d'orchestration centrale de la compilation, du nettoyage, de la validation et des rapports portant sur toutes les variantes de firmware spécifiques aux cartes du projet Pibot CNC Pendant. Il fournit à la fois une interface en ligne de commande et une interface de terminal interactive pour gérer les builds de firmware ESP-IDF multi-cartes et multi-variantes, imposer la cohérence des options CMake dans tous les scripts de build des cartes et collecter les rapports de mémoire et de taille de flash après compilation.

Ce module fait partie de la boîte à outils plus large [`tools_build_scripts`](tools_build_scripts.md). Pour la génération des ressources de l'interface web, voir [`tools_build_scripts_ui_resources`](tools_build_scripts_ui_resources.md). Pour les autres utilitaires de build, voir [`tools_build_scripts_utilities`](tools_build_scripts_utilities.md).

---

## Architecture

Le module est composé de quatre scripts Python qui travaillent ensemble comme un pipeline :

```mermaid
graph TD
    A["build_mgr.py\nOrchestrateur"] -->|"Valide avant toute compilation"| B["validate_build_scripts.py\nGarde des options CMake"]
    A -->|"Répartit par variante"| C["boards/&lt;board&gt;/build_scripts/build_one.py\nCompilateur par carte"]
    A -->|"Analyse après compilation"| D["size_report.py\nAide aux métriques de taille"]
    A -->|"Après la fin de toutes les compilations"| E["aggregate_size_summary.py\nAgrégateur de résumé"]
    D -->|"Écrit"| F["installer/&lt;variant&gt;/size_report.txt"]
    E -->|"Lit et fusionne"| F
    E -->|"Écrit"| G["installer/size_summary.txt"]
```

### Rôles des composants

| Script | Rôle |
|---|---|
| `build_mgr.py` | Orchestrateur de haut niveau : CLI et mode interactif, découverte des variantes, répartition des builds, génération du résumé |
| `validate_build_scripts.py` | Garde avant build : vérifie que le `ROOT_CMAKE_OPTIONS` du `variants.py` de chaque carte est cohérent avec le `CMakeLists.txt` racine |
| `size_report.py` | Utilitaire post-build : exécute `idf.py size`, analyse les résultats (JSON avec repli sur le texte), écrit des rapports par variante |
| `aggregate_size_summary.py` | Agrégateur autonome : relit tous les fichiers `size_report.txt` depuis le disque et écrit un `size_summary.txt` unifié |

---

## Découverte des variantes

Les variantes de carte ne sont **pas codées en dur** dans `build_mgr.py`. Le gestionnaire les découvre dynamiquement en parcourant le répertoire `boards/` à la recherche du `build_scripts/variants.py` de chaque carte. Cela garde l'orchestrateur découplé des détails propres à chaque carte.

```mermaid
flowchart TD
    Start(["collect_variants()"])
    Start --> ListBoards["List boards/ directory"]
    ListBoards --> ForEachBoard["For each board directory"]
    ForEachBoard --> CheckFiles{"variants.py and\nbuild_one.py exist?"}
    CheckFiles -->|No| Skip["Skip board"]
    Skip --> ForEachBoard
    CheckFiles -->|Yes| LoadMod["Load variants.py module"]
    LoadMod --> MergeVars["Merge FACTORY_VARIANTS + VARIANTS dicts\n(factory entries first)"]
    MergeVars --> RegisterTargets["Register 'board/variant' key\nin targets dict"]
    RegisterTargets --> AliasCheck{"Short alias already\nin aliases?"}
    AliasCheck -->|No| AddAlias["Add short alias → entry"]
    AliasCheck -->|Yes| MarkAmbiguous["Mark alias → None\n(ambiguous)"]
    AddAlias --> ForEachBoard
    MarkAmbiguous --> ForEachBoard
    ForEachBoard --> Return(["Return (targets, aliases)"])
```

Chaque cible découverte est stockée sous deux clés:

- **Clé complète** : `"board_name/variant_name"` — toujours sans ambiguïté, utilisable directement en CLI.
- **Clé d'alias** : `"variant_name"` — un alias sous forme courte. Définie à `None` (ambiguë) si le même nom de variante apparaît sur plusieurs cartes ; l'utilisateur doit alors utiliser la forme complète `board/variant`.

Les fichiers `variants.py` des cartes définissent deux dictionnaires utilisés lors de la découverte :

| Dictionnaire | Objectif |
|---|---|
| `FACTORY_VARIANTS` | Variantes de firmware d'usine (bootloader, partitions, image initiale OTA) |
| `VARIANTS` | Variantes de firmware d'application normales |

Consultez la documentation [Board Support Packages](Board_Support_Packages.md) pour la structure des fichiers `variants.py`, `common.py` et `build_one.py` de chaque carte.

---

## Pipeline de build

### Flux d'orchestration complet

```mermaid
sequenceDiagram
    participant User
    participant build_mgr as build_mgr.py
    participant validate as validate_build_scripts.py
    participant build_one as build_one.py (par carte)
    participant idf as idf.py (ESP-IDF)
    participant size_report as size_report.py
    participant aggregate as aggregate_size_summary.py

    User->>build_mgr: --build_all / --build_board / --build_variant
    build_mgr->>validate: run_validation()
    validate->>validate: Analyse de ROOT_CMAKE_OPTIONS dans tous les fichiers variants.py
    validate->>validate: Analyse des déclarations OPTION() dans CMakeLists.txt
    validate-->>build_mgr: OK (return 0) ou exit(1) en cas de divergence

    build_mgr->>build_mgr: collect_variants() puis résolution des cibles sélectionnées
    build_mgr->>build_mgr: Tri : FACTORY_VARIANTS d'abord, puis par nom de carte/variante

    loop Pour chaque variante sélectionnée
        build_mgr->>build_one: subprocess python build_one.py variant [--dev] [--jobs=N]
        build_one->>idf: idf.py build (configuration CMake + compilation + édition de liens)
        idf-->>build_one: Artefacts ELF et binaires
        build_one-->>build_mgr: returncode 0 = succès

        alt Compilation réussie
            build_mgr->>size_report: run_idf_size_json(build_dir, cwd)
            size_report->>idf: idf.py -B build_dir size --format json --output-file tmp.json
            idf-->>size_report: Métriques JSON (ou solution de repli textuelle)
            size_report-->>build_mgr: Métriques Dict[str, Optional[int]]
            build_mgr->>size_report: write_variant_report(installer_dir, label, metrics)
            size_report-->>size_report: installer/variant/size_report.txt écrit
            Note over build_mgr: Uniquement pour les variantes normales : réinvoquer copy_factory_artifacts()<br/>pour restaurer les fichiers écrasés par la réexécution de idf.py size cmake
        else Échec de la compilation
            build_mgr->>build_mgr: _write_failed_variant_report(installer_dir, label)
            Note over build_mgr: Écrit le marqueur FAILED pour que l'agrégateur détecte l'échec
        end
    end

    build_mgr->>aggregate: aggregate_size_summary.main()
    aggregate->>aggregate: Parcours de installer/ et analyse de tous les fichiers size_report.txt
    aggregate->>size_report: write_summary(repo_root, reports)
    aggregate-->>build_mgr: Chemin installer/size_summary.txt

    build_mgr-->>User: Tableau récapitulatif des compilations et code de sortie du processus
```

### Ordre de tri des variantes

`run_all()` trie les cibles sélectionnées de sorte que **les variantes d'usine soient toujours construites avant les variantes normales**. Cela garantit que les artefacts du bootloader, de la table de partition et de l'image initiale OTA existent avant que n'importe quel installateur normal tente de les inclure.

```python
# Sort key in run_all(): factory variants → 0, others → 1; then board name, then variant name
selected = sorted(selected, key=lambda e: (0 if "factory" in e[2] else 1, e[1], e[2]))
```

---

## Validation des options CMake

Avant toute compilation ou vérification, `build_mgr.py` exécute sans condition `validate_build_scripts.py` (ignoré uniquement pour `--list`). Cela évite de perdre du temps de compilation lorsqu'un script de build référence une option CMake qui n'existe pas dans `CMakeLists.txt`, ce qui produirait silencieusement un firmware mal configuré.

```mermaid
flowchart TD
    A(["validate_build_scripts.main()"])
    A --> B["collect_root_option_table()\nAnalyse de ROOT_CMAKE_OPTIONS = [...]\ndans chaque boards/*/build_scripts/variants.py"]
    B --> C["collect_cmake_options()\nAnalyse des lignes OPTION(NAME ...)\ndans le CMakeLists.txt racine"]
    C --> D{"ROOT_CMAKE_OPTIONS\ncorrespond au CMakeLists.txt ?"}
    D -->|"Options manquantes\ndans CMake mais pas dans la liste"| E["Rapport : manquantes dans ROOT_CMAKE_OPTIONS"]
    D -->|"Options obsolètes\ndans la liste mais pas dans CMake"| F["Rapport : entrées obsolètes"]
    E --> Z["return 1 → build_mgr s'arrête avant toute compilation"]
    F --> Z
    D -->|"Ensembles identiques"| G["collect_build_script_paths()\nTous les *.py dans boards/*/build_scripts/\nexcepté common.py"]
    G --> H["extract_used_options(path)\nRegex : motifs -DOPTION=\ndans chaque script de build"]
    H --> I{"Toutes les options -D\ndans ROOT_CMAKE_OPTIONS ?"}
    I -->|"Options invalides trouvées"| J["Rapport des options CMake non prises en charge\npar fichier de script"]
    J --> Z
    I -->|"Toutes valides"| K["Affichage : OK - cohérent"]
    K --> Return(["return 0"])
```

**Exclusions de la validation** : `PROD_BUILD` est exclu de la vérification. Il est géré directement par `build_mgr.py` lui-même (injecté au moment de la répartition, et non via le `ROOT_CMAKE_OPTIONS` de la carte).

### Ce qui est validé

| Vérification | Source A | Source B | Condition d'erreur |
|---|---|---|---|
| Complétude des options | Noms `OPTION(...)` de `CMakeLists.txt` | Listes `ROOT_CMAKE_OPTIONS` dans tous les `variants.py` | Option présente dans CMake mais absente de toute liste de carte |
| Options obsolètes | `ROOT_CMAKE_OPTIONS` dans `variants.py` | Noms `OPTION(...)` de `CMakeLists.txt` | Option présente dans la liste de carte mais supprimée de CMake |
| Correction des scripts | `-D<OPTION>=` utilisé dans un script de build `*.py` | Ensemble union de `ROOT_CMAKE_OPTIONS` | Le script utilise une option non déclarée dans CMake |

---

## Rapport de taille

Après chaque build réussi, `build_mgr.py` collecte les métriques d'utilisation de la mémoire et de la flash via `size_report.py` et écrit un rapport lisible par un humain.

### Flux de collecte des métriques

```mermaid
flowchart TD
    A["run_idf_size_json(build_dir, cwd)"]
    A --> B["Read IDF_TARGET from\nCMakeCache.txt in build_dir"]
    B --> C["Set IDF_TARGET in subprocess env\nOverrides any stale shell variable"]
    C --> D["Run: idf.py -B build_dir size\n--format json --output-file tmp.json"]
    D --> E{"JSON output\nsuccessfully written?"}
    E -->|Yes| F["_extract_from_json(data)\nParse flat JSON dict"]
    E -->|"No / returncode != 0"| G["Fallback: idf.py -B build_dir size\nplain text output"]
    G --> H["_parse_text_size_output(stdout)\nRegex on ASCII or Unicode table"]
    F --> I["Dict: dram_used, dram_total, dram_free\niram_used, iram_total, iram_free\nflash_code, flash_data"]
    H --> I
    I --> J["write_variant_report(installer_dir, label, metrics)\nWrites installer/variant/size_report.txt"]
```

### Gestion des architectures de puces

Le générateur de rapport de taille gère de manière transparente deux architectures de RAM ESP32 :

| Architecture | Puces représentatives | Clé JSON | Associée à |
|---|---|---|---|
| DRAM + IRAM séparées | ESP32 | `dram_total`, `iram_total` | `dram_*` et `iram_*` séparément |
| DIRAM combinée | ESP32-S3, ESP32-C3 | `diram_total` | Associée à `dram_*` (le budget de tas contraint) |

### Isolation de `IDF_TARGET`

`run_idf_size_json()` lit la puce cible directement dans `CMakeCache.txt` et l'injecte en tant que `IDF_TARGET` dans l'environnement du sous-processus. Cela empêche toute contamination croisée lors de la compilation de plusieurs cartes (qui peuvent cibler des puces différentes) en une seule session, sans avoir à effacer les variables du shell entre les cartes.

### Format du rapport par variante

Écrit dans `installer/<variant>/size_report.txt` :

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
DRAM         used=      80,596  total=     180,736  free=     100,140 (44.59%)
IRAM         used=      65,400  total=     131,072  free=      65,672 (49.90%)
Flash Code         648,880
Flash Data          72,400
======================================================================
```

Lorsqu'une compilation échoue, un marqueur `FAILED` est écrit à la place afin que l'agrégateur puisse le détecter :

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
FAILED
======================================================================
```

### Résumé agrégé

`aggregate_size_summary.py` fonctionne entièrement à partir des fichiers `size_report.txt` présents sur le disque. Il peut être exécuté de manière autonome après une compilation par lots partielle ou interrompue, afin de régénérer `installer/size_summary.txt` sans recompilation.

```mermaid
flowchart TD
    A(["aggregate_size_summary.main()"])
    A --> B["Parcourir le répertoire installer/\npour tous les fichiers size_report.txt"]
    B --> C["parse_size_report(path)\nExtraire le libellé + les métriques DRAM/IRAM/Flash\nvia une regex sur le texte du rapport"]
    C --> D{"Le rapport contient\n'FAILED' ?"}
    D -->|Oui| E["Stocker (label, None)\nligne FAILED dans le tableau"]
    D -->|Non| F["Stocker (label, dict de métriques)\nligne de données dans le tableau"]
    E --> G["size_report.write_summary(repo_root, all_reports)"]
    F --> G
    G --> H["Tri : variantes réussies d'abord,\néchouées en dernier ; les deux en ordre alphabétique"]
    H --> I["Formater le tableau aligné :\nVariante | DRAM utilisée | DRAM libre | DRAM % | IRAM libre | Code flash | Données flash"]
    I --> J["Écrire installer/size_summary.txt"]
    J --> K(["Retourner le chemin du résumé"])
```

```
Firmware size summary
================================================================
              Variant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data
----------------------------------------------------------------
pibot_pendant.../8mb_wifi_fluidnc |    80,596 |   100,140 |  44.6% |    65,672 |    648,880 |     72,400
esp32_3248s035c/4mb_wifi_grbl     |    75,200 |   105,536 |  41.6% |    70,144 |    601,200 |     68,800
================================================================
Generated: 2 ok, 0 failed
```

---

## Mode interactif

Lorsqu'il est invoqué sans argument CLI, `build_mgr.py` affiche une invite interactive numérotée. Les choix de la session précédente sont restaurés par défaut (indiqués par `<-- last` à côté de l'option et par un index par défaut entre crochets dans l'invite).

```mermaid
flowchart TD
    A(["Aucun argument CLI\ninteractive_select()"])
    A --> B["Charger .build_mgr_prefs.json\nDict vide par défaut s'il est absent"]
    B --> C["Invite numérotée :\nSélectionner l'action\nBuild / Clean / Check\nDernier choix surligné"]
    C --> D["Invite numérotée :\nSélectionner la carte\nToutes les cartes ou une carte spécifique\nDernier choix surligné"]
    D --> E{"Toutes les cartes\nsélectionnées ?"}
    E -->|Oui| F["selected = toutes les cibles découvertes"]
    E -->|Non| G["Invite numérotée :\nSélectionner la variante pour cette carte\nToutes les variantes ou une variante spécifique\nDernier choix surligné"]
    G --> H["selected = sous-ensemble correspondant des cibles"]
    F --> I{"action == build?"}
    H --> I
    I -->|Oui| J["Invite Oui/Non : mode dev ?\nConserver logging et snapshot activés"]
    I -->|Non| K["Invite Oui/Non : s'arrêter à la première erreur ?"]
    J --> K
    K --> L["Enregistrer les préférences dans .build_mgr_prefs.json\nClés : action, scope, variant, dev, stop_on_error"]
    L --> M(["run_all(selected, do_clean, do_check,\ndev_mode, stop_on_error)"])
```

Les préférences sont stockées dans `tools/build_scripts/.build_mgr_prefs.json`. Le fichier est créé automatiquement lors de la première exécution interactive et est ignoré par git.

**Assistant (a14) :** les invites sont désormais des étapes de `_run_wizard()`, comme dans `flash_mgr.py` : chaque étape après la première comporte une entrée `B) Back`, et un résumé est toujours affiché en dernier (Entrée lance, un chiffre ne modifie que cette étape, `B` revient à l'étape précédente, `Q` quitte). Modifier une étape repose les étapes ultérieures qu'elle a rendues invalides (par exemple la variante après un changement de carte). Pour une compilation, une étape **Clean first** (oui / non, enregistrée sous `clean_first`) nettoie avant de compiler, c'est-à-dire compile sans cache.

---

## CLI Reference

```bash
python tools/build_scripts/build_mgr.py [MODE FLAG] [MODIFIERS]
```

### Indicateurs de mode (mutuellement exclusifs)

| Indicateur | Description |
|---|---|
| *(aucun indicateur)* | Lance le mode interactif |
| `--list` / `--list-all` | Liste toutes les cartes et variantes découvertes |
| `--build_all` | Compile toutes les variantes de toutes les cartes |
| `--build_board BOARD` | Compile toutes les variantes d'une carte |
| `--build_variant VARIANT` | Compile une variante ; utilisez `board/variant` en cas d'ambiguïté |
| `--clean_all` | Supprime les répertoires build + installer de toutes les variantes (sans recompilation) |
| `--clean_board BOARD` | Nettoie toutes les variantes d'une carte |
| `--clean_variant VARIANT` | Nettoie une variante |
| `--check_all` | Valide les scripts + `idf.py reconfigure` pour toutes les variantes (sans compilation) |
| `--check_board BOARD` | Vérifie toutes les variantes d'une carte |
| `--check_variant VARIANT` | Vérifie une variante |

### Indicateurs modificateurs

| Indicateur | Description |
|---|---|
| `--dev` | Mode dev : garde les outils de dev activés (logging, snapshot). Par défaut : `PROD_BUILD=ON` désactive tous les outils de dev |
| `--stop_on_error` | Quitte immédiatement après le premier échec de compilation |
| `--jobs N` | Transmet `-j N` à `idf.py`/ninja. Réduisez cette valeur si des erreurs internes du compilateur GCC provoquent des plantages sous pression mémoire |
| `--clean_first` (a14) | Avec `--build_*` : nettoie toutes les variantes sélectionnées (répertoires build + installer) **avant** la première compilation, puis les compile (sans cache). Tout est nettoyé d'abord : nettoyer une variante après la compilation d'usine effacerait les artefacts d'installation que la compilation d'usine a déjà copiés |

### Exemples d'utilisation

```bash
# List all available boards and variants
python tools/build_scripts/build_mgr.py --list

# Build all variants in production mode across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board, stop immediately if any variant fails
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --stop_on_error

# Build a variant by short name (only works if unique across all boards)
python tools/build_scripts/build_mgr.py --build_variant 8mb_wifi_fluidnc

# Build a variant on a specific board using the unambiguous full form
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Build with dev tools enabled and 4 parallel compile jobs
python tools/build_scripts/build_mgr.py --build_all --dev --jobs 4

# Clean all boards (removes build + installer dirs; does NOT rebuild)
python tools/build_scripts/build_mgr.py --clean_all

# CMake-only check: validate scripts and reconfigure without compiling
python tools/build_scripts/build_mgr.py --check_all

# Re-aggregate size reports from disk without rebuilding
python tools/build_scripts/aggregate_size_summary.py
```

---

## Conventions de répertoires et de fichiers

```
tools/build_scripts/
├── build_mgr.py                    # Orchestrator (this module)
├── validate_build_scripts.py       # CMake option guard (runs before every build)
├── size_report.py                  # Size reporting helpers (idf.py size wrapper)
├── aggregate_size_summary.py       # Standalone disk-based report aggregator
└── .build_mgr_prefs.json           # Interactive mode preferences (auto-created, gitignored)

boards/
└── <board_name>/
    └── build_scripts/
        ├── variants.py             # Defines FACTORY_VARIANTS, VARIANTS, ROOT_CMAKE_OPTIONS
        ├── common.py               # Board helpers: build_variant, check_variant, installer_dir_for
        └── build_one.py            # Entry point invoked by build_mgr per variant

installer/                          # Generated artifacts (gitignored)
├── <variant_name>/
│   ├── size_report.txt             # Per-variant memory/flash report (or FAILED marker)
│   └── *.bin, *.json, ...          # Flashable firmware files produced by CMake
└── size_summary.txt                # Aggregated table across all variants
```

---

## Décisions de conception clés

### Validation avant chaque compilation

`validate_build_scripts.py` est invoqué sans condition avant toute opération de compilation ou de vérification (mais pas avant `--list`). Cela détecte tôt les écarts de `ROOT_CMAKE_OPTIONS` — avant qu'une variante ne soit compilée — plutôt que de compiler silencieusement avec des indicateurs de fonctionnalités erronés après le renommage d'une option de `CMakeLists.txt`.

### Ordre de compilation : les variantes d'usine d'abord

`run_all()` trie les cibles sélectionnées de sorte que toutes les variantes d'usine soient terminées avant toute variante firmware normale. Les compilations d'usine produisent le binaire du bootloader, la table de partitions et l'image initiale OTA que les installateurs firmware embarquent. Sans cet ordre, un installateur normal pourrait empaqueter des composants d'usine obsolètes ou manquants.

### Restauration des artefacts d'usine après le rapport de taille

L'exécution de `idf.py size` redéclenche en interne CMake, ce qui peut réexécuter les hooks post-compilation du firmware et écraser les artefacts d'usine copiés dans le répertoire d'installation du firmware normal. Uniquement pour les variantes **normales** (celles dont le `cwd` est la racine du dépôt), `build_mgr.py` invoque à nouveau `copy_factory_artifacts()` depuis le `common.py` de la carte après la collecte des tailles afin de les restaurer. Les variantes d'usine elles-mêmes ne doivent jamais appeler cette fonction — leur propre répertoire d'installation n'entretient aucune relation d'artefacts d'usine inter-cartes.

### Isolation de IDF_TARGET dans le rapport de taille

Les sessions multi-cartes compilent successivement différentes puces (ESP32, ESP32-S3, ESP32-C3). Si `IDF_TARGET` est défini dans le shell à partir d'une carte précédente, `idf.py size` refuserait la divergence et échouerait. `size_report.py` lit la cible réelle depuis `CMakeCache.txt` et l'impose dans l'environnement du sous-processus, ce qui rend la collecte des tailles immunisée contre l'état du shell entre les cartes.

### Agrégation basée sur le disque

`aggregate_size_summary.py` lit les fichiers `size_report.txt` depuis le disque plutôt que de collecter des mesures en direct. Cela permet de relancer l'agrégation après une compilation par lots partielle ou interrompue sans tout recompiler, et autorise des compilations partielles où seules certaines variantes sont actualisées, les autres conservant leur dernier rapport écrit.

---

## Relations avec les autres modules

| Module | Relation |
|---|---|
| [Packages de support des cartes](Board_Support_Packages.md) | Le répertoire `build_scripts/` de chaque carte est la source de découverte pour `collect_variants()`. Les fichiers `variants.py`, `common.py` et `build_one.py` définissent le côté carte de ce système de compilation. |
| [tools_build_scripts_ui_resources](tools_build_scripts_ui_resources.md) | Module voisin qui génère les partitions de ressources d'interface (images, polices, thèmes). Utilisé indépendamment des compilations de firmware, mais il écrit les artefacts selon la même convention `installer/`. |
| [tools_build_scripts_utilities](tools_build_scripts_utilities.md) | Module voisin contenant des utilitaires de support : génération de l'image initiale OTA, découpage du sdkconfig et conversion PNG vers LVGL. |
