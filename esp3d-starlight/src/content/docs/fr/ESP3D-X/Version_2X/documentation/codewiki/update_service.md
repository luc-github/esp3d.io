---
title: "Service de mise à jour"
---

# Service de mise à jour

## Aperçu

Le **Service de mise à jour** (`ESP3DUpdateService`) est l'orchestrateur central de toutes les opérations de mise à jour basées sur la carte SD du firmware du boîtier de commande. Il gère six types de mise à jour distincts — firmware (OTA), paramètres de configuration (INI), ressources d'interface (partition images + polices), correctifs de ressources individuels, palettes de couleurs de thème et packs de langues — tous provenant de la carte SD.

Le service s'exécute de manière synchrone et bloquante pendant le démarrage (avant le lancement de la tâche UI LVGL), et expose un callback de progression afin que l'écran de mise à jour puisse afficher un retour en temps réel via le système observable `ESP3DValues`.

Un singleton global `esp3dUpdateService` est déclaré dans l'en-tête et constitue la seule instance utilisée dans tout le firmware.

---

## Architecture

```mermaid
graph TD
    subgraph Boot["Séquence de démarrage (Core 0)"]
        MAIN["main.cpp\napp_main()"] --> DETECT["esp3dUpdateService.detect()"]
        DETECT --> SD["Carte SD\n(ESP3DSD)"]
        SD -->|"Analyse des fichiers"| DETECT
        DETECT -->|"ESP3DUpdateType"| BEGIN["esp3dUpdateService.begin()"]
    end

    subgraph UpdateTypes["Exécution des mises à jour"]
        BEGIN --> FW["executeFirmwareUpdate()\n→ updateFW()"]
        BEGIN --> CFG["executeConfigUpdate()\n→ updateConfig()"]
        BEGIN --> RES["executeResourcesUpdate()\n→ updateResources()"]
        BEGIN --> PATCH["executeResourcePatches()\n→ esp3d_resources_patch_sd()"]
        BEGIN --> THEME["executeThemeColorsUpdate()\n→ esp3d_theme_colors_update_from_sd()"]
        BEGIN --> LANG["executeLangPacksUpdate()\n→ esp3d_lang_packs_update_from_sd()"]
    end

    subgraph Targets["Cibles de flash"]
        FW --> OTA["ESP-IDF OTA\n(partition ota_1)"]
        CFG --> NVS["Paramètres NVS\n(ESP3DSettings)"]
        RES --> UIRES["partition ui_resources\n(écriture brute en flash)"]
        PATCH --> UIRES
        THEME --> UIRES
        LANG --> UIRES
    end

    subgraph Feedback["Retour de progression"]
        BEGIN -->|"callback(percent, msg)"| CB["ESP3DUpdateProgressCallback"]
        CB --> VALUES["ESP3DValues\nupdate_progress\nupdate_status"]
        VALUES --> UI["Écran de mise à jour\n(LVGL)"]
    end

    subgraph PostUpdate["Après la mise à jour"]
        OTA --> RENAME1["renommage .bin → .ok / .bad"]
        CFG --> RENAME2["renommage .ini → .ok / .bad"]
        RES --> RENAME3["renommage .bin → .ok / .bad"]
        THEME --> RENAME4["renommage .ini → .ok / .bad"]
        RENAME1 --> REBOOT["esp_restart()"]
        RENAME2 --> REBOOT
        RENAME3 --> REBOOT
        PATCH --> REBOOT
        RENAME4 --> REBOOT
        LANG --> REBOOT
    end
```

---

## Emplacement du module

| Fichier | Rôle |
|---|---|
| `main/modules/update/esp3d_update_service.h` | Déclaration de classe, énumérations, macros de chemins de fichiers |
| `main/modules/update/esp3d_update_service.cpp` | Toute l'implémentation de la logique de mise à jour |

---

## Types de mise à jour

L'énumération `ESP3DUpdateType` définit l'ensemble des mises à jour, par ordre de priorité, que le service peut détecter et appliquer :

```mermaid
graph LR
    subgraph Priority["Detection Priority (highest → lowest)"]
        direction TB
        P1["① firmware\nesp3dfw.bin"]
        P2["② config\nesp3dcnf.ini"]
        P3["③ resources\nui_resources.bin"]
        P4["④ theme_colors\nesp3dtheme.ini"]
        P5["⑤ language_packs\n/ui_*.lng"]
        P6["⑥ sounds\nesp3dsound.ini"]
        P7["⑦ resource_patches\n/esp3dres/*.bin|*.fnt"]
        P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
    end
```

Un seul **type** de mise à jour est exécuté par cycle de démarrage. Dès qu'un fichier de mise à jour de priorité supérieure est trouvé, les fichiers de priorité inférieure sont ignorés jusqu'au démarrage suivant.

| Valeur d'enum | Priorité | Fichier(s) source | Cible de flash |
|---|---|---|---|
| `firmware` | 1 (la plus haute) | `/esp3dfw.bin` | partition OTA (`ota_1`) |
| `config` | 2 | `/esp3dcnf.ini` | NVS (tous les paramètres) |
| `resources` | 3 | `/ui_resources.bin` | partition de données `ui_resources` |
| `theme_colors` | 4 | `/esp3dtheme.ini` | partition `ui_resources` (emplacements de palette) |
| `language_packs` | 5 | `/ui_*.lng` (tout fichier correspondant) | partition `ui_resources` (emplacements de langue) |
| `sounds` (a14) | 6 | `/esp3dsound.ini` (partiel : les événements qu'il ne mentionne pas conservent leur son) | partition `ui_resources` (emplacement des sons), via `esp3d_sound_update_from_sd()` |
| `resource_patches` | 7 (la plus basse) | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | partition `ui_resources` (entrées individuelles) |
| `none` | — | — | — |

> **Remarque :** les mises à jour `firmware` nécessitent un second slot OTA valide (`ota_1`). Les cartes dont la disposition ne comporte qu'un seul slot d'application ne peuvent pas mettre leur firmware à jour automatiquement — le service le détecte via `canUpdate()` et ignore complètement la vérification du firmware, mais applique quand même les mises à jour de ressources/de configuration/de thème/de langue.

---

## Convention de nommage des fichiers

Après une mise à jour, le service renomme le fichier source pour signaler le résultat. Si un fichier `.ok` ou `.bad` existe déjà d'une exécution précédente, l'ancien fichier est d'abord renommé avec un suffixe numérique (`*.ok1`, `*.ok2`, …) afin de préserver l'historique.

```mermaid
stateDiagram-v2
    [*] --> Detected: Fichier source trouvé sur la carte SD

    Detected --> InProgress: begin() appelé
    InProgress --> Success: Écriture flash vérifiée
    InProgress --> Failure: Erreur à n'importe quelle étape

    Success --> OkFile: renommage → .ok\n(secrets brouillés pour la config)
    Failure --> BadFile: renommage → .bad

    OkFile --> Reboot: esp_restart()
    BadFile --> [*]: Retourne false à l'appelant
```

| Source | En cas de succès | En cas d'échec |
|---|---|---|
| `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| `/esp3dcnf.ini` | `/esp3dcnf.ok` *(secrets brouillés)* | `/esp3dcnf.bad` |
| `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| `/ui_*.lng` | `/ui_*.ok` *(renommé par le service de traduction)* | `/ui_*.bad` |
| `/esp3dsound.ini` | `/esp3dsound.ok` | `/esp3dsound.bad` |

---

## Graphe de dépendances

```mermaid
graph TD
    UPD["ESP3DUpdateService"]

    UPD -->|"accessFS / releaseFS\nopen / stat / rename\nreaddir / closedir"| SD["ESP3DSD\n(filesystem/esp3d_sd.h)"]
    UPD -->|"esp_ota_begin/write/end\nesp_ota_set_boot_partition\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"| IDF["ESP-IDF OTA &\nPartition APIs"]
    UPD -->|"processFile / revokeFile"| CFG["ESP3DConfigFile\n(config_file/esp3d_config_file.h)"]
    UPD -->|"findSettingByIni\nwriteByte / writeString\nwriteUint32 / writeIPString"| SET["ESP3DSettings\n(core/includes/esp3d_settings.h)"]
    UPD -->|"esp3d_resources_patch_sd()"| RLIB["esp3d_resources\n(display/esp3d_resources.cpp)"]
    UPD -->|"esp3d_theme_colors_update_from_sd()"| UIMGR["UIManager / ThemeConfig\n(display/esp3d_ui.cpp)"]
    UPD -->|"esp3d_lang_packs_update_from_sd()"| TRANS["ESP3DTranslationService\n(modules/translations/)"]
    UPD -->|"set_value(update_progress)\nset_value(update_status)"| VAL["ESP3DValues\n(modules/values/esp3d_values.h)"]
    VAL -->|"subscription callback"| SCR["Update Screen\n(display/screens/update_screen.cpp)"]
```

- **[Stockage et configuration — Système de fichiers](filesystem.md)** — L'accès à la carte SD est contrôlé via `sd.accessFS()` / `sd.releaseFS()`. Toutes les E/S de fichiers passent par l'abstraction `ESP3DSD`.
- **[Stockage et configuration — Fichier de configuration](config_file.md)** — L'analyse INI et la génération du fichier `.ok` (avec brouillage des secrets) sont entièrement déléguées à `ESP3DConfigFile`.
- **[Plateforme centrale — Paramètres](config_file.md)** — La validation des paramètres et les écritures NVS passent par `ESP3DSettings`.
- **[Framework UI — Écrans](common_screens.md)** — L'écran de mise à jour s'abonne à `ESP3DValuesIndex::update_progress` et `update_status` pour afficher la barre de progression et le texte d'état en temps réel.
- **[Framework UI — Ressources](ui_core.md)** — `esp3d_resources_patch_sd()` applique des correctifs binaires/polices individuels à la partition `ui_resources`. Voir aussi [Ressources UI — Référence de développement](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Flux de détection

```mermaid
flowchart TD
    A["detect() appelé"] --> B{"Carte SD\naccessible ?"}
    B -->|Non| Z["return none"]
    B -->|Oui| C{"réglage\ncheck_update_on_sd activé ?"}
    C -->|Non| Z
    C -->|Oui| D{"canUpdate() &&\nesp3dfw.bin existe\ntaille valide ?"}
    D -->|Oui| E["_pendingUpdate = firmware"]
    D -->|Non| F{"esp3dcnf.ini\nexiste ?"}
    F -->|Oui| G["_pendingUpdate = config"]
    F -->|Non| H{"ui_resources.bin\nexiste et taille valide ?"}
    H -->|Oui| I["_pendingUpdate = resources"]
    H -->|Non| J{"esp3dtheme.ini\nexiste ?"}
    J -->|Oui| K["_pendingUpdate = theme_colors"]
    J -->|Non| L{"un /ui_*.lng\nà la racine de la SD ?"}
    L -->|Oui| M["_pendingUpdate = language_packs"]
    L -->|Non| SN{"esp3dsound.ini\nexiste ?"}
    SN -->|Oui| SO["_pendingUpdate = sounds"]
    SN -->|Non| N{"/esp3dres/*.bin\nou *.fnt trouvé ?"}
    N -->|Oui| O["_pendingUpdate = resource_patches"]
    N -->|Non| Z

    E --> P["sd.releaseFS()\nretourne le type"]
    G --> P
    I --> P
    K --> P
    M --> P
    SO --> P
    O --> P
```

---

## Flux de mise à jour du firmware

Les mises à jour du firmware utilisent l'API OTA d'ESP-IDF. Le service vérifie qu'un véritable second slot OTA existe (les cartes à slot unique sont rejetées par `canUpdate()`) et que le binaire tient dans la partition avant de toucher à la flash.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant IDF as ESP-IDF OTA

    SVC->>SD: accessFS()
    SVC->>SD: stat("/esp3dfw.bin")
    SVC->>IDF: esp_ota_get_next_update_partition()
    Note over SVC: Validate fileSize > 0 && fileSize ≤ partition.size
    SVC->>IDF: esp_ota_begin(partition, OTA_WITH_SEQUENTIAL_WRITES)
    loop Read 1 KB chunks
        SVC->>SD: fread(chunk, 1024)
        SVC->>IDF: esp_ota_write(handle, chunk, size)
        SVC->>SVC: callback(progress%, "Writing...")
    end
    SVC->>IDF: esp_ota_end(handle)
    SVC->>IDF: esp_ota_set_boot_partition(partition)
    SVC->>SD: rename("esp3dfw.bin", "esp3dfw.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

> **Note mémoire :** le tampon de 1 Ko est alloué sur le tas (`malloc(CHUNK_BUFFER_SIZE)`) plutôt que sur la pile, afin d'éviter un débordement de pile. Il est libéré immédiatement après la boucle d'écriture.

---

## Flux de mise à jour des ressources UI

La partition `ui_resources` contient toutes les images, polices, données de thème et emplacements de langue utilisés par LVGL. Avant d'effacer la partition, le binaire est validé par rapport à un en-tête magique `ESP3` et à la clé `RESOURCES_VARIANT` propre à la carte, afin d'empêcher d'écrire l'image d'une carte incorrecte sur une partition saine.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant PART as partition ui_resources

    SVC->>SD: accessFS()
    SVC->>SD: stat("/ui_resources.bin")
    SVC->>PART: esp_partition_find_first(..., "ui_resources")
    Note over SVC: Valider la taille, lire les 16 premiers octets
    SVC->>SVC: Vérifier la signature "ESP3" (octets 0-3)
    SVC->>SVC: Vérifier RESOURCES_VARIANT (octets 4-15)
    alt En-tête invalide ou variante non correspondante
        SVC->>SD: renommage → .bad
        SVC-->>SVC: retourne false (aucun effacement)
    end
    Note over SVC: a14 : la taille du fichier doit être égale à la taille de la partition
    SVC->>SVC: Lire les 96 derniers octets : 'ESPB' + nom du build + version du firmware
    alt Pas de trailer, ou nom / version différents de RESOURCES_BUILD_NAME / ESP3D_X_VERSION
        SVC->>SD: renommage → .bad
        SVC-->>SVC: retourne false (aucun effacement)
    end
    SVC->>PART: esp_partition_erase_range(0, partition.size)
    loop Lecture de blocs de 1 Ko
        SVC->>SD: fread(chunk, 1024)
        SVC->>PART: esp_partition_write(offset, chunk, size)
        SVC->>SVC: callback(progress%, "Writing resources...")
    end
    SVC->>SD: rename("ui_resources.bin", "ui_resources.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

**Trailer de build (a14) :** la clé de variante ne permet pas de distinguer les cartes, les résolutions ou les versions, donc les 96 derniers octets du fichier portent le build exact (nom de la variante d'installateur et version du firmware). Un fichier sans trailer (« kit provenant d'un firmware plus ancien ? ») échoue avec `Resources file not built for this firmware` ; une non-correspondance avec `Resources file built for another firmware`. Un kit ne fonctionne donc que pour une seule variante et une seule version de firmware ; voir [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

Pour plus de détails sur le format binaire validé par cette vérification d'en-tête, voir [UI Resources — Référence de développement](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Flux de mise à jour de la configuration

Les mises à jour de configuration analysent un fichier au format INI (`/esp3dcnf.ini`) et écrivent chaque paire clé/valeur dans la NVS via `ESP3DSettings`. Après une analyse réussie, `revokeFile()` renomme le fichier INI en `.ok` et brouille les valeurs des clés de sécurité protégées afin que les identifiants ne restent pas en clair sur la carte SD.

```mermaid
flowchart TD
    A["executeConfigUpdate()"] --> B["sd.accessFS()"]
    B --> C["new ESP3DConfigFile\n(path, callback, okPath, protectedKeys)"]
    C --> D["processFile()\n→ pour chaque section/clé/valeur"]
    D --> E{"processSpecialValue?\n(radio_mode, TargetFW, output…)"}
    E -->|Oui| F["string → enum → writeByte()"]
    E -->|Non| G["findSettingByIni(section, key)"]
    G --> H{"Type de\nparamètre ?"}
    H -->|string_t| I["writeString()"]
    H -->|byte_t| J["atoi / analyse bool → writeByte()"]
    H -->|integer_t| K["atol → writeUint32()"]
    H -->|ip_t| L["writeIPString()"]
    H -->|inconnu| M["ignorer (pas une erreur)"]
    F & I & J & K & L & M --> N["revokeFile()\nrenommer .ini → .ok\nbrouiller les clés protégées"]
    N --> O["sd.releaseFS()"]
    O --> P["esp_restart()"]
```

### Clés protégées (brouillées dans le fichier `.ok`)

Les réglages suivants sont automatiquement obfusqués lorsque le `.ini` est renommé en `.ok`, afin que les identifiants sensibles ne soient jamais stockés en clair sur la carte SD après une mise à jour de configuration réussie :

| Clé | Réglage |
|---|---|
| `NOTIF_TOKEN1` | Jeton du service de notification 1 |
| `NOTIF_TOKEN2` | Jeton du service de notification 2 |
| `AP_Password` | Mot de passe du point d'accès Wi-Fi |
| `STA_Password` | Mot de passe Wi-Fi station |
| `ADMIN_PASSWORD` | Mot de passe administrateur HTTP |
| `USER_PASSWORD` | Mot de passe utilisateur HTTP |
| `BT_Pin` | Bluetooth PIN |
| `BLE_Passkey` | BLE passkey |

---

## Correspondance des valeurs spéciales INI

Certains réglages nécessitent une conversion de chaîne en énumération avant d'être écrits dans la NVS. `processSpecialValue()` les traite avant la recherche générique `findSettingByIni()`. Les valeurs égales à la sentinelle de brouillage (`HIDDEN_SETTING_VALUE`) sont ignorées silencieusement.

| Section | Clé | Valeurs de chaîne acceptées |
|---|---|---|
| `network` | `radio_mode` | `BT`, `STA`, `AP`, `SETUP`, `OFF` |
| `network` | `sta_fallback` | `BT`, `WIFI-SETUP`, `OFF` |
| `network` | `STA_IP_mode` | `DHCP`, `STATIC` |
| `system` | `TargetFW` | `GRBL`, `GRBLHAL`, `MARLIN`, `SMOOTHIEWARE`, `REPETIER`, `HP_GL`, `FLUIDNC`, `None` |
| `system` | `output` | `USB-OTG` (`USB` conservé comme alias pour les fichiers INI écrits avant le 2026-10-30), `USB-CDC` (builds d'appareils USB CDC, a14), `SERIAL`, `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |
| `services` | `NOTIF_TYPE` | `None`, `PushOver`, `Email`, `Telegram`, `IFTTT` |

Les chaînes booléennes (`yes`/`no`, `on`/`off`, `true`/`false`, `1`/`0`) sont acceptées pour tous les réglages `byte_t`. Les paires section/clé inconnues sont journalisées puis ignorées silencieusement — elles ne sont pas considérées comme des erreurs.

---

## Retour de progression et intégration à l'interface

Le service communique la progression de la mise à jour à l'écran de mise à jour LVGL par l'intermédiaire de la couche observable `ESP3DValues`, ce qui garde la logique de mise à jour totalement découplée de la pile d'affichage.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant CB as updateCallbackWithDisplay()
    participant VAL as ESP3DValues
    participant SCR as Update Screen (LVGL / Core 1)

    SVC->>CB: callback(percent, statusMsg)
    CB->>VAL: set_value(update_progress, "42")
    CB->>VAL: set_value(update_status, statusMsg)
    VAL-->>SCR: onUpdateValueChange(update_progress, "42")
    SCR->>SCR: lv_bar_set_value(progress_bar, 42)
    SCR->>SCR: lv_label_set_text(percent_label, "42%")
    SCR->>SCR: checkCompletionState()
```

> **Sécurité des polices pendant la mise à jour des ressources :** l'écran de mise à jour utilise uniquement la police intégrée `lv_font_montserrat_14` (embarquée dans le binaire du firmware) pour toutes les étiquettes. Il n'utilise jamais les polices XIP de la partition `ui_resources`, car cette partition peut être partiellement effacée pendant une mise à jour des ressources, ce qui rend ses données mappées en flash dangereuses à lire.

Le hook `ESP3DUpdateWaitBeforeRebootFn` permet à l'écran de mise à jour de conditionner le redémarrage à l'achèvement de son dernier cycle de rendu, au lieu de laisser le service effectuer un `esp3d_hal::wait()` aveugle d'une durée fixe.

---

## Machine à états des statuts

```mermaid
stateDiagram-v2
    [*] --> idle: ESP3DUpdateService construit

    idle --> detecting: detect() appelé
    detecting --> idle: Aucune mise à jour trouvée / type défini dans _pendingUpdate

    idle --> in_progress: begin() / executeXxxUpdate() appelé
    in_progress --> success: Écriture flash vérifiée,\nfichier renommer en .ok
    in_progress --> failed: Toute erreur,\nfichier renommer en .bad (le cas échéant)

    success --> [*]: esp_restart()
    failed --> [*]: Retourne false à l'appelant\n(auto_reboot_on_fail déclenche aussi un redémarrage)

    idle --> idle: end() appelé (réinitialisation à idle)
```

---

## Référence de l'API publique

### `ESP3DUpdateService`

```cpp
// Lifecycle
bool begin(ESP3DUpdateProgressCallback callback = nullptr,
           bool detectType = true,
           bool auto_reboot_on_fail = true,
           uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
void handle();   // reserved for periodic tasks, currently no-op
void end();      // resets status and pendingUpdate to idle/none

// Detection (does NOT execute the update)
ESP3DUpdateType detect();

// Individual executors (called internally by begin())
bool executeFirmwareUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeConfigUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcesUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcePatches(ESP3DUpdateProgressCallback callback = nullptr);
bool executeThemeColorsUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeLangPacksUpdate(ESP3DUpdateProgressCallback callback = nullptr);

// Status queries
ESP3DUpdateType   getPendingUpdate()    const;  // set after detect()
ESP3DUpdateStatus getStatus()           const;
size_t            getFirmwareSize()     const;  // valid after detect() if firmware pending
size_t            getResourcesSize()    const;  // valid after detect() if resources pending
const char*       getErrorMessage()     const;  // last error string

// Partition capability checks
bool   canUpdate();              // safe OTA slot available and distinct from running
bool   canUpdateResources();     // ui_resources partition present in partition table
size_t maxUpdateSize();          // OTA partition size in bytes (0 if none)
size_t maxResourcesUpdateSize(); // ui_resources partition size in bytes (0 if absent)

// INI file processing callback (static; passed to ESP3DConfigFile)
static bool processingFileFunction(const char* section,
                                   const char* key,
                                   const char* value);
```

### Types de callbacks

```cpp
// Progress notification: percent 0–100, human-readable status string
using ESP3DUpdateProgressCallback = std::function<void(uint8_t percent, const char* status)>;

// Optional hook to delay/gate reboot after a successful update
// (e.g. wait for LVGL to render the final completion screen)
using ESP3DUpdateWaitBeforeRebootFn = std::function<void(uint16_t delay_ms)>;
```

### Macros de chemins de fichiers

| Macro | Valeur |
|---|---|
| `ESP3D_FW_FILE` | `/esp3dfw.bin` |
| `ESP3D_FW_FILE_OK` | `/esp3dfw.ok` |
| `ESP3D_FW_FILE_BAD` | `/esp3dfw.bad` |
| `ESP3D_CONFIG_FILE` | `/esp3dcnf.ini` |
| `ESP3D_CONFIG_FILE_OK` | `/esp3dcnf.ok` |
| `ESP3D_CONFIG_FILE_BAD` | `/esp3dcnf.bad` |
| `ESP3D_RESOURCES_FILE` | `/ui_resources.bin` |
| `ESP3D_RESOURCES_FILE_OK` | `/ui_resources.ok` |
| `ESP3D_RESOURCES_FILE_BAD` | `/ui_resources.bad` |
| `ESP3D_THEME_FILE` | `/esp3dtheme.ini` |
| `ESP3D_THEME_FILE_OK` | `/esp3dtheme.ok` |
| `ESP3D_SOUND_FILE` / `_OK` / `_BAD` (a14) | `/esp3dsound.ini` / `.ok` / `.bad` |
| `ESP3D_THEME_FILE_BAD` | `/esp3dtheme.bad` |

---

## Gardes de fonctionnalités à la compilation

Le service de mise à jour est compilé conditionnellement en fonction des options de fonctionnalités de `CMakeLists.txt` :

| Garde | Comportement contrôlé |
|---|---|
| `ESP3D_SD_CARD_FEATURE` | Tous les chemins de mise à jour provenant de la SD (firmware, configuration, ressources, thème, langue, correctifs) |
| `ESP3D_DISPLAY_FEATURE` | Correctifs de ressources, couleurs de thème, packs de langue (nécessitent `esp3d_resources` et `UIManager`) |
| `ESP3D_WIFI_FEATURE` | Clés INI spécifiques au Wi-Fi (`STA_IP_mode`, `sta_fallback`, modes radio `STA`/`AP`/`SETUP`) |
| `ESP3D_NOTIFICATIONS_FEATURE` | Mappage de la clé INI `NOTIF_TYPE` |
| `ESP3D_USB_SERIAL_FEATURE` | Valeur INI du client de sortie `USB` |
| `ESP3D_UART_EXT_FEATURE` | Valeurs INI des clients de sortie `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |

---

## Contraintes de mémoire

- Le tampon de fragments (`CHUNK_BUFFER_SIZE` = 1024 octets) est alloué dans le tas et libéré immédiatement après la boucle d'écriture.  
- Aucune grande allocation sur la pile n'existe dans les chemins de mise à jour.  
- `std::string` n'est utilisé que pour éviter les collisions de suffixe de fichier dans `renameToOk()` / `renameToBad()`, qui s'exécutent après l'écriture flash principale — et non dans le chemin critique.  
- Tous les appels à `malloc()` sont protégés ; un résultat `nullptr` produit une erreur journalisée et retourne `false` immédiatement.  

Pour des recommandations générales sur le budget mémoire, voir [Contraintes de mémoire ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentation associée

- [Stockage et configuration — Système de fichiers](filesystem.md)
- [Stockage et configuration — Fichier de configuration](config_file.md)
- [Plateforme centrale — Paramètres](config_file.md)
- [UI Framework — Noyau](ui_core.md)
- [UI Framework — Écrans communs](common_screens.md)
- [Fonctionnalités — Mise à jour OTA](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
- [UI Resources — Référence de développement](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Guide UI Resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Directives de compilation des cartes](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [Contraintes de mémoire ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
