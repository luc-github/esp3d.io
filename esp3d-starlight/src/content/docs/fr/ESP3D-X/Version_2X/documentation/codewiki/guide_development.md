---
title: "Guide de développement"
---

# Guide de développement
Fichiers sources pertinents

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [docs/guides/ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1)
- [docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1)
- [docs/ui_resources/roadmap.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/roadmap.md?plain=1)
- [docs/user documentation/ui_resources_customization.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md?plain=1)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/package_user_resources_kit.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/package_user_resources_kit.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)
- [tools/fonts/font_c_to_fnt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/font_c_to_fnt.py)
- [tools/fonts/requirements.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/requirements.txt)
- [tools/fonts/ttf_to_fnt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/ttf_to_fnt.py)
- [tools/images/image_c_to_bin.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/images/image_c_to_bin.py)

Ce document fournit des conseils pratiques aux développeurs qui étendent ou modifient le firmware du PiBot CNC Pendant. Il couvre les tâches de développement courantes, notamment l'ajout de paramètres, la création d'écrans, l'extension du support du G-code et l'utilisation du système de traduction.

Documentation associée :

- Pour une vue d'ensemble de l'architecture du système, voir [Architecture du système](Board_Support_Packages.md)
- Pour les détails sur la gestion des paramètres, voir [Gestion des paramètres](Communication_Transports.md)
- Pour l'architecture du système d'interface, voir [Système d'interface utilisateur](ui_components.md)
- Pour les détails sur le gestionnaire de G-code, voir [Service du gestionnaire de G-code](UI_Framework_and_Screens.md)

---

## Modèles d'architecture principaux

Avant d'aborder les tâches de développement spécifiques, il est essentiel de comprendre ces modèles fondamentaux afin de maintenir la qualité et la cohérence du code.

### Modèle X-macro pour les paramètres

Le firmware utilise des X-macros pour définir les paramètres en un seul endroit, ce qui génère à la fois les valeurs d'enum et les tables de métadonnées au moment de la compilation. Cela garantit la cohérence entre les identifiants de paramètres et leurs clés de stockage.

Titre : Flux de génération des paramètres

```mermaid
flowchart TD
    DEFS["esp3d_settings_defs.inc Macros ESP3D_SET_DEF"]
    TARGET_DEFS["esp3d_target_settings_defs.inc Macros spécifiques à la cible"]
    ENUM_GEN["Génération de l'enum #include dans esp3d_settings.h"]
    TABLE_GEN["Génération de la table #include dans esp3d_settings.cpp"]
    ENUM["Enum ESP3DSettingIndex Identifiants de l'API publique"]
    TABLE["ESP3DSettingsData#91;#93; Table de métadonnées"]
    VALIDATION["Validation à la compilation Vérification de la longueur des clés NVS"]
    DEFS --> ENUM_GEN
    DEFS --> TABLE_GEN
    TARGET_DEFS --> ENUM_GEN
    TARGET_DEFS --> TABLE_GEN
    ENUM_GEN --> ENUM
    TABLE_GEN --> TABLE
    TABLE --> VALIDATION
```

Sources : [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#108-119](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L108-L119), [main/core/esp3d_settings.cpp#125-144](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L125-L144)

### Gestion des ressources de l'UI

Les icônes et les polices ne sont pas compilées dans le firmware mais se situent dans une partition flash dédiée `ui_resources`. Cela permet une personnalisation sans avoir à réécrire entièrement le firmware.

Titre : Flux de génération des ressources de l'UI

```mermaid
flowchart LR
    PNG["PNG Sources resources/resolution/"]
    FNT["Font Sources resources/fonts/"]
    CFG["resources_config.py Metadata"]
    GEN["generate_resources.py"]
    BIN["ui_resources.bin Flash Partition"]
    HDR["esp3d_ui_offsets.h Compiled Offsets"]
    PNG --> GEN
    FNT --> GEN
    CFG --> GEN
    GEN --> BIN
    GEN --> HDR
```

Sources : [docs/guides/ui_resources_guide.md#46-56](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1#L46-L56), [docs/ui_resources/development.md#13-28](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1#L13-L28), [tools/build_scripts/generate_resources.py#156-159](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/generate_resources.py#L156-L159)

### Modèle de cycle de vie des composants

Tous les composants de l'interface suivent un modèle de destruction strict en deux phases afin d'éviter les conditions de concurrence provoquées par des événements matériels ou des callbacks arrivant tardivement.

Titre : Cycle de vie des composants de l'interface

Sources : [main/display/cnc/fluidnc/screens/files_screen.cpp#104-107](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L104-L107), [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)

---

## Système de compilation et options de fonctionnalités

Le firmware utilise un système de compilation basé sur CMake intégré à ESP-IDF. La sélection des fonctionnalités est gérée par des options `OPTION()` dans le `CMakeLists.txt` racine, puis traduites en macros de préprocesseur C++ dans `cmake/features.cmake`.

- Cibles de firmware : une seule cible de firmware (par ex. `TARGET_FW_FLUIDNC`) peut être active à la fois [cmake/sanity_check.cmake#43](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L43-L43).
- Fonctionnalités matérielles : des options comme `HARDWARE_ENCODER` ou `HARDWARE_BUTTONS` contrôlent l'inclusion de pilotes d'entrée spécifiques [boards/pibot_pendant_v1_0/board_config.cmake#92-95](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L92-L95).
- Contraintes de ressources : WiFi et Bluetooth sont mutuellement exclusifs sur les cartes ESP32 sans PSRAM afin d'éviter les conflits de mémoire [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).
- Backends de journalisation : l'option `ESP3D_LOG_BACKEND` (0=Serial, 1=SD, 2=UART2, 3=Telnet, 4=WebSocket) détermine quel module de sortie est lié [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33).

Pour plus de détails, voir [Système de compilation et options de fonctionnalités](guide_build_system.md).

Sources : [CMakeLists.txt#6-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L55), [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64), [cmake/sanity_check.cmake#68-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L68-L77), [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)

---

## Ajout de nouveaux écrans

Les écrans sont les conteneurs principaux de l'interface. Ajouter un nouvel écran consiste à étendre la classe `GenericScreen` et à enregistrer le nouveau type dans le `UIManager`.

1. Définition de l'enum : ajoutez une nouvelle valeur à `ESP3DScreenType`[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61).
2. Implémentation : créez une nouvelle classe/espace de noms reprenant les modèles de `GenericScreen`.
3. Enregistrement : mettez à jour la fonction centralisée `createScreen()` pour instancier votre classe [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232).

Pour plus de détails, voir [Ajout de nouveaux écrans](guide_adding_screens.md).

Sources : [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61), [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)

---

## Ajout de nouveaux paramètres

Les paramètres sont des valeurs de configuration persistantes stockées dans la NVS. Le système utilise un modèle X-macro défini dans des fichiers `.inc` pour gérer les métadonnées, la validation et les valeurs par défaut.

- Définition : modifiez `esp3d_settings_defs.inc` ou `esp3d_target_settings_defs.inc`.
- Validation : implémentez une logique personnalisée dans `isValidIntegerSetting()` ou des fonctions similaires dans `esp3d_settings.cpp`.
- Accès : utilisez `esp3dTftsettings.readUint32()` ou `esp3dTftsettings.readString()`.

Pour plus de détails, voir [Ajout de nouveaux paramètres](guide_adding_settings.md).

Sources : [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#699-737](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L699-L737)

---

## Ajout de valeurs en temps réel

Le service `esp3dTftValues` gère l'état du système en temps réel (par ex. les positions, l'état).

- Index : ajoutez un nouvel index à `ESP3DValuesIndex`.
- Propagation : mettez à jour l'analyseur d'état du G-code pour extraire et définir la valeur.
- Abonnement : les écrans peuvent s'abonner aux mises à jour en utilisant `add_callback()`[main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150).

Pour plus de détails, voir [Ajout de valeurs en temps réel](guide_adding_realtime_values.md).

Sources : [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150), [main/display/cnc/fluidnc/screens/files_screen.cpp#170-171](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L170-L171)

---

## Extension du support du G-code

Le traitement du G-code est centralisé dans le `ESP3DGcodeHandlerService`.

- Commandes : étendez `sendGcode()` pour prendre en charge de nouvelles commandes personnalisées.
- Analyse : modifiez la logique d'analyse pour gérer les nouveaux champs du rapport d'état du contrôleur (par ex. `MPos`, `WCO` ou des champs propres au firmware).

Pour plus de détails, voir [Extension du support du G-code](guide_extending_gcode.md).

Sources : [main/display/cnc/fluidnc/screens/files_screen.cpp#159-160](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L159-L160)

---

## Utilisation des traductions

Le système de traduction utilise des X-macros pour compiler les traductions directement dans le firmware, ce qui évite les dépendances vis-à-vis de fichiers externes pour les chaînes principales de l'interface.

- Libellés : ajoutez de nouvelles entrées `ESP3D_TR_DEF` dans `esp3d_translations_defs.inc`[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47).
- Secours en anglais : mettez à jour la table anglaise dans `esp3d_translations_init.cpp`[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37).
- Utilisation : récupérez les chaînes avec `esp3dTranslationService.translate(ESP3DLabel::my_label)`.

Pour plus de détails, voir [Travailler avec les traductions](guide_translations.md).

Sources : [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37), [main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47), [tools/language_packs/template.lng#11-122](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L122)

---

## Création de composants d'interface personnalisés

Les composants réutilisables doivent hériter des schémas de cycle de vie standard afin d'assurer la stabilité.

- Cycle de vie : implémentez `prepareForDestruction()` pour nettoyer les objets LVGL et les minuteurs [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145).
- Enregistrement : utilisez `ComponentType` pour identifier le composant [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76).

Pour plus de détails, voir [Création de composants d'interface personnalisés](guide_custom_ui_components.md).

Sources : [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145), [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)

---

## Débogage et tests

Le firmware inclut plusieurs outils pour le développement :

- Journalisation : utilisez `esp3d_log()` pour les messages de débogage uniquement [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187).
- Options de fonctionnalités : activez ou désactivez des fonctionnalités dans `CMakeLists.txt` pour isoler les composants [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79).
- Contrôles de sécurité : le script `cmake/sanity_check.cmake` empêche les combinaisons matériel/logiciel invalides au moment de la compilation [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).

Pour plus de détails, voir [Débogage et tests](guide_debugging.md).

Sources : [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187), [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79), [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)

## Documents de conception (dépôt)

- [lua_interpreter](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md)
- [lua_scripting](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md)
