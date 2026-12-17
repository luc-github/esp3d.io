---
title: "Outils de compilation et de développement"
---

# Outils de compilation et de développement

## Objectif

Le module `Build_&_Development_Tools` est la chaîne d'outils côté hôte qui prend en charge l'ensemble du cycle de développement du firmware pour le Pibot CNC Pendant. Il couvre l'orchestration des builds ESP-IDF multi-cartes/multi-variantes, la génération et la personnalisation des ressources de l'interface web, les clients de débogage du transport côté PC, les simulateurs de firmware pour tester sans matériel CNC réel, les utilitaires de conversion d'actifs (polices, images, packs de langue) et un composant de moteur de script Lua intégré. Tous les scripts s'exécutent sur le poste de travail du développeur — rien dans ce module n'est flashé sur l'ESP32.

---

## Architecture

```mermaid
graph TD
    subgraph Build_Management["Gestion de la compilation (tools/build_scripts/)"]
        BM["build_mgr.py\nOrchestrateur"]
        VBS["validate_build_scripts.py\nGarde-fou CMake"]
        SR["size_report.py\nMétriques par variante"]
        ASS["aggregate_size_summary.py\nRésumé inter-variantes"]
    end

    subgraph UI_Resources["Pipeline des ressources UI (tools/build_scripts/)"]
        RC["resources_config.py\nRegistre Images + Polices"]
        GR["generate_resources.py\nGénérateur de compilation du firmware"]
        GUR["generate_user_resources.py\nGénérateur de surcharge carte SD"]
        GSR["generate_single_resource.py\nPatch d'un élément unique"]
        BUM["build_ui_resources_from_manifest.py\nConstructeur autonome"]
        PUK["package_user_resources_kit.py\nAssembleur de kit"]
    end

    subgraph Utilities["Utilitaires (tools/build_scripts/)"]
        GDS["gen_dlc32_split_sdkconfig.py"]
        GOI["gen_ota_initial.py"]
        PLV["png_to_lvgl_c.py"]
    end

    subgraph UI_Studio["UI Studio (tools/ui_studio/)"]
        APP["app.py\nApp Flask + API Colors"]
        KIT["kit_api.py\nBlueprint Images & Polices"]
    end

    subgraph Simulators["Simulateur firmware (tools/fw_simulator/)"]
        FWS["fw_simulator.py\nRépartiteur"]
        FLU["fluidnc.py"]
        MAR["marlin.py"]
        REP["repetier.py"]
        SMO["smoothieware.py"]
    end

    subgraph Comm_Clients["Clients de communication (tools/)"]
        SB["serial_bridge.py\nRelais bidirectionnel"]
        BT["bt_client/*\nBLE + BT SPP"]
        TEL["grblhal_telnet.py\nTCP/Telnet"]
        WST["ws_transfer_test.py\nWebSocket V1"]
    end

    subgraph Resource_Gen["Génération de ressources (tools/)"]
        TTF["ttf_to_fnt.py\nTTF → .fnt"]
        FC2F["font_c_to_fnt.py\n.c → .fnt"]
        IC2B["image_c_to_bin.py\n.c → .bin"]
        R2P["raw2png.py\nCapture → PNG"]
        LANG["build_template.py\naudit_translations.py"]
    end

    subgraph Lua["Moteur Lua (components/EspLuaEngine/)"]
        LUA["Lua 5.4.7\nRuntime embarqué"]
        LUAH["EspLuaEngine.h\nWrapper C++"]
    end

    BM -->|vérification préalable| VBS
    BM -->|compilation par carte| BoardScripts["boards/*/build_scripts/"]
    BM -->|après compilation| SR --> ASS
    BM -->|déclenche| GR
    GR -->|lit| RC
    GR -->|produit| BIN["ui_resources_*.bin"]
    GR -->|produit| HDR["En-têtes C (source firmware)"]
    GR -->|produit| MAN["Manifeste JSON"]
    MAN --> BUM & GSR & PUK
    PUK -->|regroupe| KIT_DIR["ui_resources_kit/ (distribué)"]

    APP --> KIT
    KIT -->|sous-processus| BUM & GSR
    KIT -->|sous-processus| TTF

    FWS --> FLU & MAR & REP & SMO
    FWS <-->|UART| ESP32["ESP32 Pendant"]

    SB & BT & TEL & WST <-->|transports| ESP32

    TTF & FC2F --> FNT["Blobs .fnt → partition ui_resources"]
    IC2B --> IMGBIN["Blobs d'images .bin"]
    R2P --> PNG_OUT["PNG (débogage)"]
    LANG --> LNG["template.lng / packs .lng"]

    LUAH --> LUA
```

---

## Sous-modules

### 1. Gestion des builds (`tools/build_scripts/`)

La couche centrale d'orchestration du build. `build_mgr.py` détecte toutes les paires carte/variante à partir de `boards/*/build_scripts/variants.py`, délègue aux scripts `build_one.py` propres à chaque carte, collecte les métriques de taille des binaires et produit des résumés inter-variantes. `validate_build_scripts.py` impose la cohérence entre les scripts de build des cartes et le `CMakeLists.txt` racine avant chaque build.

| Script | Rôle |
|---|---|
| `build_mgr.py` | Orchestrateur de premier niveau ; modes interactif et CLI |
| `validate_build_scripts.py` | Vérifie croisée les déclarations d'options CMake |
| `size_report.py` | Analyse `idf.py size --format json` par variante |
| `aggregate_size_summary.py` | Produit un tableau DRAM/IRAM/Flash aligné |

### 2. Chaîne des ressources de l'interface web (`tools/build_scripts/`)

Génère la partition flash `ui_resources` contenant des images au format LVGL, des blocs de polices sérialisés, des données de palette de thème et des packs de langue. `resources_config.py` est la source unique de vérité pour tous les actifs ; `generate_resources.py` s'exécute au moment du build du firmware et émet les en-têtes C consommés par le firmware (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h`, et depuis a14 `esp3d_sound_defaults.h` pour le module sonore). Depuis a14, le binaire de partition se termine également par un trailer de build de 96 octets (variante + version du firmware) vérifié par la mise à jour par carte SD ; voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

| Script | Rôle |
|---|---|
| `resources_config.py` | Déclare chaque entrée `ImageConfig` et `FontConfig` |
| `generate_resources.py` | Convertit les PNG et les fichiers `.c` de polices ; assemble le binaire de partition + les en-têtes C |
| `generate_user_resources.py` | Reconstruit `ui_resources.bin` avec les remplacements utilisateur pour le flashage par carte SD |
| `generate_single_resource.py` | Produit des blocs de patch SD pour un seul actif (`.bin` / `.fnt`) |
| `build_ui_resources_from_manifest.py` | Constructeur autonome indépendant du dépôt, n'utilisant qu'un manifeste JSON |
| `package_user_resources_kit.py` | Assemble un `ui_resources_kit/` distribuable et autonome |

### 3. Scripts utilitaires (`tools/build_scripts/`)

| Script | Rôle |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Transforme le sdkconfig DLC32 partagé en variantes propres à chaque transport |
| `gen_ota_initial.py` | Génère le `ota_data_initial.bin` de 8 Ko pour la sélection de partition au premier démarrage |
| `png_to_lvgl_c.py` | Convertit les PNG en sources d'images `.c` LVGL v9 pour le jeu d'icônes compilé statiquement |

### 3b. Gestionnaire de flash (`tools/flash_scripts/`)

`flash_mgr.py` génère le JSON de la carte de flash d'une variante (`--generate`, appelé à la fin de chaque build de carte) et flash une variante depuis `installer/` avec esptool.

| Mode | Commande |
|---|---|
| Interactif | `python flash_mgr.py` |
| Lister les variantes | `python flash_mgr.py --list` |
| Flasher | `python flash_mgr.py --variant NAME --port COM17 [--baud 921600] [--erase-flash]` |
| Générer la carte de flash | `python flash_mgr.py --variant NAME --generate [--flash-params PATH]` ou `--variant-dir DIR --generate` |

- Les offsets de flash proviennent de la table de partitions réelle de la variante (`partitions_<N>mb.bin` analysé à côté des autres fichiers) ; les solutions de repli codées en dur pour la disposition PiBot ne sont utilisées que lorsqu'aucune table n'est trouvée.
- L'offset du bootloader dépend de la puce (`0x1000` sur ESP32 / S2, `0x0` sur S3 / C3 / C6 / H2, `0x2000` sur C5 / H4 / P4).
- **Assistant interactif (a14) :** la variante, le port, le débit et l'effacement sont demandés à tour de rôle, avec les derniers choix enregistrés par défaut (`.flash_mgr_prefs.json`). Chaque étape après la première comporte une entrée `B) Back`. Un résumé est toujours affiché en dernier : Entrée lance, un chiffre ne modifie que cette étape, `B` revient à l'étape précédente, `Q` quitte.
- Les utilitaires `.bat` (`eraseflash.bat`, `flash4mb.bat`, `flash8mb.bat`, `dump.bat`, …) sont des raccourcis locaux ; `eraseflash.bat` utilise désormais `--chip auto`.

### 4. UI Studio (`tools/ui_studio/`)

Une application web Flask locale qui fournit une interface graphique dans le navigateur pour personnaliser les trois types de ressources d'interface web : les couleurs du thème (26 jetons sémantiques), les images (remplacements PNG par icône) et les polices (conversion TTF ou remplacement du `.c`). Elle produit `esp3dtheme.ini`, des patches SD `.bin`/`.fnt` individuels, ou une reconstruction complète de `ui_resources.bin` en appelant les scripts du kit fourni.

### 5. Simulateur de firmware (`tools/fw_simulator/`)

Simulateur série côté PC qui imite le firmware de machines CNC et d'imprimantes 3D sur une UART physique ou virtuelle, ce qui permet de tester de bout en bout la distribution du GCode et les flux de l'interface web du boîtier de commande sans matériel CNC réel. Prend en charge FluidNC (6 axes, statut temps réel Grbl), Marlin, Repetier et Smoothieware avec simulation de la physique des températures.

### 6. Clients de communication (`tools/`)

Des terminaux de débogage autonomes qui reproduisent chaque canal de transport du boîtier de commande :

| Outil | Transport | Module firmware cible |
|---|---|---|
| `serial_bridge.py` | UART (relais deux ports) | `ESP3DSerialClient` |
| `fluidnc_serial.py` | UART (port unique) | `ESP3DSerialClient` |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | `ESP3DBTBleClient` |
| `fluidnc_bt.py` / `grblhal_bt.py` | BT Classic SPP | `ESP3DBTSerialClient` |
| `grblhal_telnet.py` | TCP/Telnet | `ESP3DSocketClient` |
| `ws_transfer_test.py` | WebSocket V1 `/wsdata` | `ESP3DWebsocketClient` |

### 7. Génération des ressources (`tools/`)

Outils de conversion et d'audit hors ligne pour les polices, les images et les packs de langue :

- **`tools/fonts/`** — `ttf_to_fnt.py` (TTF→`.fnt` 100 % Python via FreeType + fontTools) et `font_c_to_fnt.py` (vérification croisée `.c` → `.fnt` de `lv_font_conv`)
- **`tools/images/`** — `image_c_to_bin.py` (convertisseur de référence d'image LVGL `.c` → `.bin`)
- **`tools/images_converter/`** — `raw2png.py` / `raws2pngs.py` (capture d'écran ESP32 → PNG)
- **`tools/language_packs/`** — `build_template.py` (génère `template.lng` à partir des macros `*_defs.inc`) et `audit_translations.py` (détecte les références `ESP3DLabel::` inutilisées ou non définies dans toute la base de code)

### 8. Moteur Lua (`components/EspLuaEngine/`)

Un composant runtime Lua 5.4.7 intégré avec un wrapper C++ (`EspLuaEngine`) pour la prise en charge des scripts sur l'ESP32. Il inclut un script de maintenance côté hôte, `cleanLua.py`. Il s'agit d'un composant firmware ; l'aspect outillage hôte se limite au script de maintenance et à l'intégration dans le build.

---

### 9. Configuration CMake (`CMakeLists.txt`, `cmake/`) — changements a14

| Fichier | Changement |
|---|---|
| `CMakeLists.txt` | Nouvelles options de carte `ESP32_S3_TOUCH_LCD_1_47`, `ESP32_S3_LCD_1_47B` (16 Mo + 8 Mo de PSRAM, petits affichages d'état), `BOARD_DISPLAY_TEST` (démarrage LCD / tactile sans LVGL), option de service `USB_CDC_DEVICE_SERVICE` (client de commandes natif pour périphérique USB CDC) |
| `cmake/build_config_name.cmake` (nouveau) | Calcule `BUILD_CONFIG_NAME` (par exemple `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`, suivi de `_LOG_<LEVEL>` lorsque les journaux sont activés), utilisé pour `installer/<name>/` et compilé en tant que `ESP3D_BUILD_CONFIG_NAME` (rapporté par `[ESP420]`). Inclus depuis `features.cmake` avant `project()`. Il écrit `<build_dir>/build_config_name.txt`, lu par les scripts de build des cartes (`installer_config_name()`) |
| `cmake/features.cmake` | `UI_TIER` provenant de la configuration de la carte : `SMALL` → `ESP3D_UI_SMALL` (tableau de bord autonome `display/small_ui`, polices LVGL intégrées, aucune partition `ui_resources` et **aucun** `ESP3D_DISPLAY_FEATURE` : le cœur traite la carte comme étant sans écran) ; non défini → l'interface web du boîtier de commande. Définit `USB_CDC_DEVICE_SERVICE` et la valeur du backend de journalisation |
| `cmake/dev_tools.cmake` | Backends de journalisation documentés de 0 à 5 (5 = USB CDC #1). `ESP3D_LOG_BACKEND` peut être remplacé par `-DESP3D_LOG_BACKEND=N`. Le backend 3 (telnet) est un **build d'observation** : il force le serveur telnet sur ON et désactive le client socket CNC WiFi ainsi que les services de découverte (mDNS, SSDP) avant que les options ne deviennent des defines, de sorte que la sortie CNC WiFi disparaît ; pour déboguer un CNC WiFi, utilisez 1 (SD) ou 0 (série) |
| `cmake/postbuild.cmake` | Écrit un `installer/<variant>/features/<OPTION>.tag` vide par `OPTION()` racine qui est à ON dans ce build (liste lue depuis `CMakeLists.txt`, dossier recréé à chaque build), lu par `package_user_resources_kit.py`. La cible de l'application dépend du sous-build du bootloader, la copie de `bootloader.bin` ne peut donc plus s'exécuter en premier lors d'un build propre |
| `cmake/sanity_check.cmake` | `USB_CDC_DEVICE_SERVICE` : uniquement ESP32-S2 / S3, activation par la carte (`BOARD_USB_CDC_DEVICE_SUPPORTED`), exclusif avec `USB_SERIAL_SERVICE` ; `ESP3D_LOG_BACKEND=5` nécessite `USB_CDC_DEVICE_SERVICE` |

---

## Flux de données clés

```mermaid
flowchart LR
    VPY["variants.py (par carte)"] -->|détecté par| BM["build_mgr.py"]
    BM -->|variante build_one.py| IDF["idf.py (ESP-IDF)"]
    IDF -->|ELF + map| SR["size_report.py"]
    SR -->|size_report.txt| INST["installer/variant/"]
    INST -->|agrégé par| SUM["installer/size_summary.txt"]

    RC["resources_config.py"] --> GR["generate_resources.py"]
    PNG["resources/*.png"] --> GR
    FC["resources/fonts/**/*.c"] --> GR
    GR --> BIN_PART["ui_resources_*.bin (flash)"]
    GR --> MAN["manifeste JSON"]
    GR --> HDR["en-têtes C (source du micrologiciel)"]
    MAN --> PUK["package_user_resources_kit.py"]
    PUK --> KIT["ui_resources_kit/ (zip utilisateur final)"]
```

---

## Références

### Documentation des composants principaux

- **Aperçu du système de build :** `CLAUDE.md` § Build System, `cmake/features.cmake`, `cmake/sanity_check.cmake`
- **Format binaire des ressources UI et disposition des partitions :** `docs/ui_resources/development.md`
- **Référence des jetons de la palette de thème :** `docs/ui_resources/theme_palette.md`
- **Guide de style UI (LVGL) :** `docs/ui_resources/ui_style_guide.md`
- **Personnalisation des ressources UI (utilisateur final) :** `docs/user documentation/ui_resources_customization.md`
- **Guide du répertoire des outils :** `docs/guides/tools.md`
- **Directives de construction des cartes :** `docs/guides/board_build_guidelines.md`
- **Matrice des ressources par fonctionnalité (contraintes de transport) :** `docs/features/feature_resource_matrix.md`
- **Protocole binaire WebSocket V1 :** `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`
- **Guide de journalisation :** `docs/guides/esp3d_log_guide.md`

### Consommateurs des artefacts générés à l'exécution

- `main/display/esp3d_resources.cpp` — charge la partition `ui_resources` à l'exécution (`IdToFont`, `IdToImg`, `load_font`)
- `main/display/esp3d_ui.cpp` — applique les jetons de la palette de thème (`ThemeColors`, `s_parseThemeIniEntry`)
- `main/modules/update/esp3d_update_service.cpp` — applique les correctifs `ui_resources.bin` de la carte SD
- `main/modules/translations/esp3d_translation_service.cpp` — charge les packs de langue `.lng`

## Documents de conception (dépôt)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)


## Modules associés

- [lua_engine](lua_engine.md)
