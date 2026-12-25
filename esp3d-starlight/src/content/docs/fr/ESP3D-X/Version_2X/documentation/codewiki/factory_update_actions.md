---
title: "Actions de mise à jour en usine"
---

# Actions de mise à jour en usine

## Aperçu

Le module `factory_update_actions` implémente les **opérations de récupération et de mise à jour** exécutées par l'application de la partition factory. Il constitue le cœur opérationnel du menu de récupération : il écrit un nouveau firmware ou de nouvelles ressources d'interface depuis une carte SD, bascule entre les partitions d'application OTA et restaure le secteur de données OTA afin qu'un cycle d'alimentation effectué depuis l'environnement de récupération reprenne toujours l'emplacement d'application correct.

Ce module s'exécute sur toutes les variantes de carte prises en charge. La logique est **identique sur toutes les cartes** ; seules les inclusions du pilote d'affichage et les constantes de mise à l'échelle de la disposition (`FONT_WIDTH`, `BTN_CIRCLE_R`, `SCREEN_WIDTH`) diffèrent selon les implémentations. Chaque carte contient sa propre copie dans `boards/<board>/Factory/main/main.c`.

### Position dans l'application factory

L'application factory est une application ESP-IDF autonome stockée dans une partition flash `factory` dédiée, entièrement séparée du firmware principal et indépendante de LVGL. La hiérarchie des modules au sein de l'application factory est la suivante :

```
Factory_Application_&_Bootloader
└── factory_app / factory_app_core
    ├── factory_app_entry        – app_main, hardware init
    ├── factory_menu_system      – menu rendering, navigation
    ├── factory_update_actions   ← THIS MODULE
    ├── factory_visual_feedback  – draw_progress, draw_result, draw_flashing_screen
    ├── factory_snapshot         – GPIO0 screen-capture helper (optional)
    └── factory_input_dispatch   – dispatch_button, touch_hint_hit_test
```

---

## Architecture

```mermaid
flowchart TD
    AppMain["app_main\n(factory_app_entry)"]
    Restore["restore_otadata_from_backup\n(démarrage - avant tout le reste)"]
    Probe["probe_sd_files\n(actualise les indicateurs de disponibilité de la SD)"]
    Menu["factory_menu_system\n(sélection de l'utilisateur)"]
    Dispatch["execute_selected_action"]

    Boot["action_boot_partition\nboot_partition"]
    SDfw["action_sd_update\n(écriture du firmware)"]
    SDres["action_sd_update_res\n(écriture des ressources)"]

    OtaAPI["ESP-IDF OTA API\nesp_ota_begin / write / end\nesp_ota_set_boot_partition"]
    FlashAPI["ESP-IDF Flash API\nesp_flash_read / write / erase\nesp_partition_write"]
    SDCard["Carte SD\nesp3dfw.bin → .ok / .bad\nui_resources.bin → .ok / .bad"]
    Visual["factory_visual_feedback\ndraw_progress / draw_result\ndraw_flashing_screen"]
    Snapshot["factory_snapshot\n(ENABLE_SNAPSHOT uniquement)"]

    AppMain -->|"premier appel"| Restore
    AppMain -->|"menu prêt"| Probe
    Probe --> SDCard

    Menu --> Dispatch
    Dispatch --> Boot
    Dispatch --> SDfw
    Dispatch --> SDres

    Boot --> OtaAPI
    SDfw --> OtaAPI
    SDfw --> SDCard
    SDfw --> Visual
    SDfw -.->|"facultatif"| Snapshot
    SDres --> FlashAPI
    SDres --> SDCard
    SDres --> Visual
    SDres -.->|"facultatif"| Snapshot
    Restore --> FlashAPI
```

---

## Sub-modules

Le module est divisé en trois zones fonctionnelles, chacune documentée en détail séparément.

### 1. [Sauvegarde et restauration des données OTA](factory_update_actions_otadata.md)

Met en œuvre **`restore_otadata_from_backup`**. Appelée une seule fois au démarrage — avant l'initialisation de l'affichage, de la carte SD ou du menu — elle lit une copie de sauvegarde du secteur de données OTA de l'ESP32 depuis une adresse flash réservée située avant la table de partitionnement (`0xB000`), la valide à l'aide d'un nombre magique 32 bits (`0xAA55AA55`), puis la réécrit à l'emplacement réel des données OTA (`0x10000`/`0x11000`). Cela garantit qu'une coupure d'alimentation depuis l'environnement de récupération reprend le bon slot d'application principale sans intervention de l'utilisateur.

Key highlights:
- La sauvegarde est **écrite par le firmware principal** (dans `esp444.cpp`) avant qu'il ne bascule la partition de démarrage sur `factory`.
- Nécessite `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` car `0xB000` se trouve sous la première entrée de la table de partitionnement.
- Après une restauration réussie, le secteur de sauvegarde est immédiatement effacé pour empêcher des restaurations répétées lors des démarrages suivants.
- Retourne `false` (aucune action) lorsqu'aucune sauvegarde valide n'est présente — les démarrages à froid ordinaires passent silencieusement.

### 2. [Opérations flash de la carte SD](factory_update_actions_sd_flash.md)

Implements **`probe_sd_files`**, **`action_sd_update`**, and **`action_sd_update_res`**.

- **`probe_sd_files`** — Monte la carte SD et vérifie la présence de `esp3dfw.bin` et `ui_resources.bin`. Définit les drapeaux booléens `sd_has_fw` et `sd_has_res` que le menu utilise pour afficher ou masquer les indicateurs de disponibilité de la SD. Appelée au démarrage et après le retour d'une mise à jour échouée.

- **`action_sd_update(target_label)`** — Flash OTA complet du firmware : ouvre `esp3dfw.bin`, valide la taille du fichier par rapport à la partition cible, appelle `esp_ota_begin` → boucle sur `esp_ota_write` par blocs de 1 Ko (en mettant `draw_progress` à jour à chaque itération) → appelle `esp_ota_end`, définit la partition de démarrage, renomme le fichier en `esp3dfw.ok`, puis redémarre. En cas d'échec, interrompt via `esp_ota_abort` et renomme en `esp3dfw.bad`.

- **`action_sd_update_res`** — Flash de la partition de ressources : ouvre `ui_resources.bin`, lit son en-tête de build de 16 octets (`"ESP3"` + une chaîne de variante de 12 caractères) afin de journaliser les divergences de variante, efface l'intégralité de la partition de données `ui_resources`, puis écrit par blocs de 1 Ko via `esp_partition_write`. En cas de succès, renomme en `ui_resources.ok` et redémarre ; en cas d'échec, renomme en `ui_resources.bad`.

### 3. [Partition de démarrage et aiguillage des actions](factory_update_actions_dispatch.md)

Implements **`boot_partition`**, **`action_boot_partition`**, and **`execute_selected_action`**.

- **`boot_partition(label)`** — Utilitaire de bas niveau : localise une partition par libellé avec `esp_partition_find_first`, appelle `esp_ota_set_boot_partition`, puis `esp_restart`.

- **`action_boot_partition(label)`** — Enveloppe d'interface : affiche une ligne d'état (par ex. « Booting app0… »), appelle `boot_partition`, et affiche une erreur via `show_status` si la partition n'est pas trouvée.

- **`execute_selected_action`** — Le switch de dispatch central : lit la valeur `menu_action_t` de l'élément de menu sélectionné et transmet à la fonction d'action correspondante.

---

## `menu_action_t` Enum

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,         // Switch boot partition → app0, restart
    MENU_ACTION_BOOT_APP1,         // Switch boot partition → app1, restart
    MENU_ACTION_SD_UPDATE_APP0,    // Flash esp3dfw.bin → app0, restart
    MENU_ACTION_SD_UPDATE_APP1,    // Flash esp3dfw.bin → app1, restart
    MENU_ACTION_SD_UPDATE_RES,     // Flash ui_resources.bin → ui_resources partition, restart
} menu_action_t;
```

`MENU_ACTION_BOOT_APP1` et `MENU_ACTION_SD_UPDATE_APP1` ne sont affichés que lorsque la partition `app1` est détectée à l'exécution par `esp_partition_find_first`.

---

## Constantes principales

| Constante | Valeur | Rôle |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse réelle du secteur de données OTA |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Unité d'effacement de la flash |
| `OTADATA_ENTRY_SIZE` | `32` octets | Taille d'une entrée de données OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse de sauvegarde avant la table de partitions |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage dans le secteur de sauvegarde pour le mot magique |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valide l'existence d'une vraie sauvegarde |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binaire du firmware sur la carte SD |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Cible de renommage en cas de succès |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Cible de renommage en cas d'échec |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binaire des ressources sur la carte SD |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Cible de renommage en cas de succès |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Cible de renommage en cas d'échec |

> ⚠️ `OTADATA_BACKUP_OFFSET` doit correspondre exactement à la valeur utilisée dans le firmware principal (`esp444.cpp`). Une divergence empêche silencieusement la restauration de fonctionner.

### Entrée sdkconfig requise

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

L'application factory écrit volontairement à des adresses flash situées sous la table de partitions (`0xB000`). Ce drapeau est obligatoire pour que la restauration des données OTA fonctionne.

---

## Diagrammes de flux de mise à jour

### Écriture du firmware (`action_sd_update`)

```mermaid
sequenceDiagram
    participant User
    participant D as execute_selected_action
    participant SD as Carte SD (sdcard_mount / fopen)
    participant OTA as ESP-IDF OTA API
    participant V as factory_visual_feedback

    User->>D: Sélectionner « SD → app0 » ou « SD → app1 »
    D->>SD: sdcard_mount()
    SD-->>D: ESP_OK
    D->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>D: FILE* fw_file
    D->>V: draw_flashing_screen()
    D->>OTA: esp_ota_begin(partition, fw_size, &handle)
    loop Blocs de 1 Ko jusqu'à EOF
        D->>SD: fread(buf, 1, 1024, fw_file)
        D->>OTA: esp_ota_write(handle, buf, len)
        D->>V: draw_progress(written * 100 / fw_size)
    end
    D->>OTA: esp_ota_end(handle)
    D->>OTA: esp_ota_set_boot_partition(app0/app1)
    D->>SD: rename("esp3dfw.bin" → "esp3dfw.ok")
    D->>V: draw_result(true)
    D->>OTA: esp_restart()
```

### Ressources Flash (`action_sd_update_res`)

```mermaid
sequenceDiagram
    participant D as action_sd_update_res
    participant SD as SD card
    participant P as ui_resources partition
    participant V as factory_visual_feedback

    D->>SD: sdcard_mount()
    D->>SD: fopen("/sdcard/ui_resources.bin", "rb")
    D->>SD: fread(bin_hdr, 1, 16) - log "ESP3" + variant tag
    D->>V: draw_flashing_screen()
    D->>P: esp_partition_erase_range(0, partition→size)
    loop 1 KB chunks until EOF
        D->>SD: fread(buf, 1, 1024)
        D->>P: esp_partition_write(offset, buf, len)
        D->>V: draw_progress(written * 100 / res_size)
    end
    D->>SD: rename("ui_resources.bin" → "ui_resources.ok")
    D->>V: draw_result(true)
    D->>P: esp_restart()
```

### Restauration des données OTA (`restore_otadata_from_backup`)

```mermaid
flowchart TD
    A[démarrage de app_main] --> B["esp_flash_read(NULL, &magic,\n0xB040, 4)"]
    B --> C{magic ==\n0xAA55AA55?}
    C -->|Non / erreur de lecture| Z[return false - restauration ignorée]
    C -->|Oui| D["Lire entry1 @ 0xB000\nLire entry2 @ 0xB020\n(32 octets chacun)"]
    D --> E{Les deux entrées\nà 0xFF ?}
    E -->|Oui - OTA aux valeurs d'usine| F[Écriture de la partition ignorée]
    E -->|Non| G["esp_flash_erase_region\n(0x10000, 0x1000)\n(0x11000, 0x1000)"]
    G --> H["esp_flash_write entry1 → 0x10000\nesp_flash_write entry2 → 0x11000"]
    H --> I
    F --> I["esp_flash_erase_region\n(0xB000, 0x1000)\nEffacer la sauvegarde"]
    I --> J[return true]
```

---

## Variantes de carte

Toutes les cartes prises en charge partagent une logique de mise à jour identique. Les différences se limitent à l'inclusion du pilote d'affichage et à un appel d'initialisation de l'expander d'E/S pour le chip-select de la carte SD :

| Carte | Pilote LCD | SD CS | Remarques |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | GPIO | Fonctions de base présentes ; éléments de l'emplacement `app1` masqués (emplacement unique) |
| `esp32_3248s035c` | ST7796 | GPIO | Module complet |
| `esp32_3248s035r` | ST7796 | GPIO | Module complet |
| `esp32s3_4827s043c` | ILI9485 | GPIO | Module complet |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | CH422G EXIO3 | Initialisation de l'expander d'E/S CH422G I²C requise avant tout accès à la SD |
| `esp32s3_8048s043c` | ST7262 (RGB) | GPIO | Module complet |
| `esp32s3_8048s050c` | ST7262 (RGB) | GPIO | Module complet |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GPIO | Module complet |
| `esp32s3_hmi43v3` | RM68120 (i80) | GPIO | Module complet |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | GPIO | Module complet |
| `pibot_pendant_v1_0` | ILI9341 | GPIO | Module complet + hook de bootloader personnalisé |

---

## Documentation associée

| Document | Relation |
|---|---|
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Sous-module : sauvegarde et restauration des données OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Sous-module : opérations d'écriture du firmware et des ressources sur la carte SD |
| [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Sous-module : gestion de la partition de démarrage et affectation des actions |
