---
title: "esp32s3_8048s070c_factory_app_main"
---

# esp32s3_8048s070c_factory_app_main

## Aperçu

Le module `esp32s3_8048s070c_factory_app_main` est le **point d'entrée de l'application de restauration** pour la carte ESP32-S3 8048S070C. Il s'exécute depuis la partition OTA dédiée `factory` et fournit un menu navigable au tactile qui permet aux opérateurs de :

- Démarrer une partition d'application OTA spécifique (`app0` ou `app1`)
- Flasher un nouveau firmware principal depuis une carte SD (`esp3dfw.bin`)
- Flasher de nouvelles données de ressources d'UI depuis une carte SD (`ui_resources.bin`)
- (Facultatif, débogage uniquement) Capturer des instantanés d'écran RGB565 bruts vers la SD via GPIO0

Ce module est l'équivalent direct de [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — il partage la même architecture de menu, le même mécanisme de restauration OTA et le même ensemble d'actions, mais cible une **carte tactile uniquement** : le 8048S070C n'a **aucun bouton physique et aucun hook de bootloader personnalisé**. Toute la navigation est gérée par trois boutons virtuels affichés en bas de l'écran, actionnés par appui sur l'écran tactile capacitif GT911. Un encodeur rotatif et des boutons physiques sont pris en charge au niveau de l'architecture, mais ne sont pas peuplés (`GPIO_NUM_NC`) sur la carte livrée ; leurs chemins de code comportent des gardes et deviennent des no-op à l'exécution.

---

## Contexte matériel de la carte

| Propriété | Valeur |
|---|---|
| MCU | ESP32-S3 |
| Écran | 800 × 480, RGB parallèle (contrôleur EK9716) |
| Orientation physique de la vitre | Paysage |
| Montage dans le boîtier de commande | Pivoté de 90° |
| Canvas logique | 480 de large × 272 de haut (portrait) |
| Contrôleur tactile | GT911 capacitif, I2C |
| Boutons physiques | Aucun — `BUTTON_n_PIN = GPIO_NUM_NC` |
| Encodeur | Aucun — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Buzzer | Aucun — `BUZZER_PIN = GPIO_NUM_NC` |
| Carte SD | SPI (FATFS, montée sur `/sdcard`) |
| Déclencheur d'instantané | GPIO0 (bouton BOOT) — uniquement lorsque `ENABLE_SNAPSHOT` est défini |

Comme cette carte n'a pas de bouton de démarrage physique, il n'y a **pas de bootloader personnalisé** pour l'application factory. L'accès à la partition factory se fait exclusivement par la commande logicielle `[ESP444]FACTORY` émise par le firmware principal (voir `esp444.cpp`).

---

## Architecture

### Structure du module

```
boards/esp32s3_8048s070c/Factory/main/
├── main.c              ← This module: app entry, menu, OTA actions
├── factory_log.h       ← Compile-time log gate (FACTORY_LOGD macro)
├── gfx.c / gfx.h       ← Pixel drawing layer, snapshot capture
├── buttons.c           ← GPIO button polling (no-op on this board)
├── encoder.c           ← PCNT quadrature decoder (no-op on this board)
├── touch.c / touch.h   ← GT911 I2C capacitive touch driver
├── buzzer.c            ← GPIO square-wave buzzer (no-op on this board)
└── sdcard.c            ← SPI FATFS SD mount / unmount
```

### Position dans l'arborescence des modules

```
esp32s3_8048s070c_factory_app
├── esp32s3_8048s070c_factory_app_main      ← THIS MODULE
├── esp32s3_8048s070c_factory_app_display   (gfx.c)
├── esp32s3_8048s070c_factory_app_input     (buttons, encoder, touch, buzzer)
├── esp32s3_8048s070c_factory_app_storage   (sdcard.c)
└── esp32s3_8048s070c_factory_app_tools     (flash scripts)
```

Le BSP (`esp32s3_8048s070c_bsp`) n'est **pas utilisé** par l'application factory. L'application factory pilote le matériel directement grâce à ses propres pilotes légers, au lieu de la couche BSP intégrée à LVGL utilisée par le firmware principal.

---

## Architecture des composants

```mermaid
graph TD
    subgraph Factory["Application Factory - esp32s3_8048s070c"]
        MAIN["main.c\n─────────────\napp_main()\nrestore_otadata_from_backup()\nboot_partition()\nMachine à états du menu\nActions de flashage OTA\nCoordinateur de captures"]

        GFX["gfx.c\n─────────────\ngfx_init / gfx_clear\ngfx_draw_string / gfx_hline\ngfx_fill_rect / gfx_rect\ngfx_flush\ngfx_snapshot_begin/end"]

        TOUCH["touch.c\n─────────────\ntouch_init() - GT911 I2C\ntouch_read() → touch_point_t"]

        BTN["buttons.c\n─────────────\nbuttons_init()\nbutton_wait_press()\n[sans effet : GPIO_NUM_NC]"]

        ENC["encoder.c\n─────────────\nencoder_init()\nencoder_read()\n[sans effet : GPIO_NUM_NC]"]

        BUZ["buzzer.c\n─────────────\nbuzzer_init()\nbuzzer_beep_short()\n[sans effet : GPIO_NUM_NC]"]

        SD["sdcard.c\n─────────────\nsdcard_mount()\nsdcard_unmount()"]

        LOG["factory_log.h\n─────────────\nmacro FACTORY_LOGD\nfactory_log_silence_sd_stack()"]
    end

    subgraph HW["Matériel / ESP-IDF"]
        FLASH["esp_ota_ops\nesp_flash\nesp_partition"]
        GT911["GT911 Tactile\nI2C"]
        EK9716_HW["Pilote EK9716\nRGB parallèle"]
        SDSPI["SPI FATFS\n/sdcard"]
        GPIO0["GPIO0\nDéclenchement de capture"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> FLASH

    GFX --> EK9716_HW
    TOUCH --> GT911
    SD --> SDSPI
```

---

## Structures de données principales

### `menu_item_t`

Décrit une entrée unique du menu de restauration.

```c
typedef struct {
    const char *label;       // Display string
    menu_action_t action;    // Enum identifying the action to execute
    uint16_t color;          // RGB565 foreground color when not selected
} menu_item_t;
```

**Actions du menu (`menu_action_t`) :**

| Valeur d'énumération | Effet |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Définit la partition de démarrage sur `app0` et redémarre |
| `MENU_ACTION_BOOT_APP1` | Définit la partition de démarrage sur `app1` et redémarre |
| `MENU_ACTION_SD_UPDATE_APP0` | Flash `esp3dfw.bin` depuis la SD vers `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | Flash `esp3dfw.bin` depuis la SD vers `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | Flash `ui_resources.bin` depuis la SD vers la partition `ui_resources` |

### `touch_point_t`

Retourné par `touch_read()` après mise à l'échelle des coordonnées brutes GT911 vers les coordonnées logiques de l'écran.

```c
typedef struct {
    bool    pressed;   // True when a touch contact exists
    int16_t x;         // Scaled X in [0, SCREEN_WIDTH)
    int16_t y;         // Scaled Y in [0, SCREEN_HEIGHT)
} touch_point_t;
```

---

## Carte des adresses de flash (restauration OTA)

Le firmware principal (via `esp444.cpp`) écrit une sauvegarde du secteur de données OTA dans une zone réservée avant de basculer la partition de démarrage sur factory. Au démarrage, ce module lit la sauvegarde et restaure la configuration OTA d'origine, puis efface le secteur de sauvegarde afin que l'opération ne se répète pas.

```
Flash address map (relevant region)
────────────────────────────────────────
0x00000  Bootloader
   ...
0x0B000  OTADATA_BACKUP_OFFSET   ← 4 KB backup sector (written by main firmware)
           [entry1 — 32 bytes]
           [entry2 — 32 bytes]
           [zeros until...]
   0x40:  BACKUP_MAGIC (0xAA55AA55)
0x0C000  Partition table
0x0D000  NVS partition
   ...
0x10000  OTADATA_OFFSET          ← Live OTA data (2 × 4 KB sectors)
0x11000
   ...
[app partitions]
```

> **Note de portage :** `OTADATA_BACKUP_OFFSET` (0xB000) doit se situer après la fin du bootloader et avant la table de partitions (0xC000), et doit être aligné sur 4 Ko. Lors du portage vers une autre carte, recalculez cette valeur et maintenez-la identique à la fois dans `factory/main/main.c` et dans l'`esp444.cpp` du firmware principal.

> **Exigence de compilation :** `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` est requis dans le `sdkconfig` de la factory, car l'offset de sauvegarde se situe en dessous de la première frontière de partition. C'est volontaire — l'application factory est un outil de restauration privilégié qui gère la flash directement.

---

## Séquence de démarrage

```mermaid
sequenceDiagram
    participant POR as Mise sous tension / Réinitialisation
    participant BL as Bootloader
    participant FM as Firmware principal (app0/app1)
    participant FA as Application usine (app_main)
    participant Flash as Mémoire flash SPI

    POR->>BL: Démarrage
    BL->>BL: Lit otadata, sélectionne la partition active
    BL->>FM: Lance le firmware principal

    note over FM: [ESP444]commande FACTORY reçue
    FM->>Flash: Écrit la sauvegarde otadata à 0xB000
    FM->>Flash: esp_ota_set_boot_partition("factory")
    FM->>FM: esp_restart()

    BL->>FA: Lance l'application usine

    FA->>Flash: restore_otadata_from_backup()
    note over FA: Lit la magic à 0xB040,<br/>restaure les entrées vers 0x10000,<br/>efface le secteur de sauvegarde

    FA->>FA: factory_log_silence_sd_stack()
    FA->>FA: ek9716_init() + gfx_init()
    FA->>FA: buttons_init() [sans effet]
    FA->>FA: encoder_init() [sans effet]
    FA->>FA: touch_init() [GT911 via I2C]
    FA->>FA: buzzer_init() [sans effet]
    FA->>FA: Vérifie l'existence de la partition app1
    FA->>FA: probe_sd_files()
    FA->>FA: draw_menu()
    FA->>FA: Entre dans la boucle principale de saisie
```

---

## Boucle principale — Distribution des entrées

Les trois sources d'entrée (boutons physiques, encodeur et tactile) sont unifiées dans une seule fonction `dispatch_button()`. Comme les boutons physiques et l'encodeur ne sont pas peuplés sur cette carte, le chemin tactile est le **seul mécanisme d'entrée actif à l'exécution**.

```mermaid
flowchart TD
    LOOP([Tick de la boucle principale])

    LOOP --> SNAP{{"ifdef ENABLE_SNAPSHOT\nsnapshot_check()"}}
    SNAP --> ENC_READ["encoder_read()\nrenvoie 0 - pas d'encodeur"]
    ENC_READ --> ENC_ACT{enc != 0?}
    ENC_ACT -- "Sens horaire : positif" --> UP["menu_move(-1)\ndéfilement vers le haut"]
    ENC_ACT -- "Sens anti-horaire : négatif" --> DOWN["menu_move(+1)\ndéfilement vers le bas"]
    ENC_ACT -- "0" --> BTN_WAIT["button_wait_press(100 ms)\nrenvoie BTN_NONE"]
    UP --> BTN_WAIT
    DOWN --> BTN_WAIT
    BTN_WAIT --> DISPATCH1["dispatch_button(BTN_NONE)\naucune action"]
    DISPATCH1 --> TOUCH_READ["touch_read() - GT911 actif"]
    TOUCH_READ --> TOUCH_PRESS{"pressé ET\npas déjà\npressé ?"}
    TOUCH_PRESS -- Oui --> HIT["touch_hint_hit_test(x, y)"]
    HIT --> VBTN{vbtn != BTN_NONE?}
    VBTN -- Oui --> FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - aucune action\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FEEDBACK --> DISPATCH2["dispatch_button(vbtn)"]
    DISPATCH2 --> ACTION{bouton}
    ACTION -- BTN_1 --> MU["menu_move(-1)"]
    ACTION -- BTN_2 --> MD["menu_move(+1)"]
    ACTION -- BTN_3 --> EXE["execute_selected_action()"]
    VBTN -- Non --> LOOP
    TOUCH_PRESS -- Non --> LOOP
    MU --> LOOP
    MD --> LOOP
    EXE --> LOOP
```

---

## Disposition de l'écran

Le canvas logique mesure 480 px de large × 272 px de haut (orientation portrait dans le boîtier). Toutes les constantes de coordonnées Y sont mises à l'échelle ×0,85 par rapport aux cartes de référence en portrait de 320 px de large (par ex. `esp32_3248s035r`).

```
┌─────────────────────────────────────────────────────────────────────────┐  y=0
│  ╔═══════════════════════════════════════════════════════════════════╗   │
│  ║         Recovery v1.2.3              (title, cyan)               ║   │  y=13
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=40
│  ║  Active: app0                        (yellow)                    ║   │  y=45
│  ║  SD: FW RES             (gray label / green FW / cyan RES)       ║   │  y=68
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=88
│  ║                                                                  ║   │
│  ║  ██████████████████  Boot app0  (selected — blue highlight box)  ║   │  y=94
│  ║                       SD → app0                (green)           ║   │  y=128
│  ║                       SD → resources           (cyan)            ║   │  y=162
│  ║                                                                  ║   │
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║       Power off to cancel   (or transient status message)        ║   │  STATUS_Y
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║                                                                  ║   │
│  ║    ◎ Up         ◎ Down       ✓ OK                               ║   │  BTN_HINT_CY
│  ╚═══════════════════════════════════════════════════════════════════╝   │  y=271
└─────────────────────────────────────────────────────────────────────────┘
```

### Géométrie de la barre de boutons virtuels

Trois cibles tactiles circulaires sont dessinées en bas de l'écran. La détection des collisions divise l'écran aux **points médians entre les centres des icônes** plutôt qu'en tiers de la largeur de l'écran, car les icônes sont regroupées autour du centre de l'écran sur ce canvas large.

| Bouton virtuel | Constante centre X | Icône | Action |
|---|---|---|---|
| BTN_1 (Haut) | `SCREEN_WIDTH/2 − 100` | Flèche ↑ | `menu_move(-1)` |
| BTN_2 (Bas) | `SCREEN_WIDTH/2` | Flèche ↓ | `menu_move(+1)` |
| BTN_3 (OK) | `SCREEN_WIDTH/2 + 100` | Coche ✓ | `execute_selected_action()` |

---

## Référence des fonctions

### `app_main()`

Point d'entrée de l'application ESP-IDF. Orchestre toute la séquence de démarrage et exécute indéfiniment la boucle d'entrée principale. Ne revient jamais.

### `restore_otadata_from_backup()`

```c
static bool restore_otadata_from_backup(void);
```

Appelé comme première opération dans `app_main()`, avant toute initialisation matérielle. Lit le mot magic de 4 octets à `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`. Si le magic correspond à `0xAA55AA55` :

1. Lit les deux entrées de données OTA de 32 octets depuis le secteur de sauvegarde.
2. Efface la zone de données OTA active (deux secteurs de 4 Ko à `OTADATA_OFFSET`).
3. Réécrit toute entrée non vide.
4. Efface le secteur de sauvegarde afin que la restauration ne se répète pas au prochain redémarrage.

Retourne `true` si une sauvegarde a été trouvée et traitée.

### `boot_partition(const char *label)`

Recherche la partition d'application nommée, appelle `esp_ota_set_boot_partition()`, puis appelle `esp_restart()`. Journalise une erreur et revient sans redémarrer si la partition est introuvable ou si l'appel OTA échoue.

### `probe_sd_files()`

Monte la carte SD, recherche `esp3dfw.bin` et `ui_resources.bin`, puis la démonte. Définit les indicateurs de niveau module `sd_has_fw` et `sd_has_res` utilisés par `draw_sd_indicators()` pour afficher des indices sur le contenu SD dans l'en-tête du menu.

### `touch_hint_hit_test(int x, int y)`

Retourne le `button_id_t` virtuel (`BTN_1` / `BTN_2` / `BTN_3` / `BTN_NONE`) correspondant à une coordonnée tactile. Ne se déclenche que si `y >= BTN_HINT_BASE_Y`. Les limites de colonnes sont calculées comme les points médians entre `BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`.

### `dispatch_button(button_id_t btn)`

Gestionnaire unifié pour toutes les sources d'entrée. Associe `BTN_1` → `menu_move(-1)`, `BTN_2` → `menu_move(+1)`, `BTN_3` → `execute_selected_action()`. Ignore `BTN_NONE`.

### `execute_selected_action()`

Lit `menu_items[menu_selected].action` et appelle la fonction d'action appropriée (`action_boot_partition`, `action_sd_update` ou `action_sd_update_res`).

---

## Actions de mise à jour par carte SD

### `action_sd_update(const char *target_label)`

Transfère `esp3dfw.bin` de la carte SD vers la partition d'application OTA nommée à l'aide de l'API OTA d'ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Lit et écrit par blocs de 1 Ko ; appelle `draw_progress()` à chaque changement de pourcentage. En cas de succès :

- Définit la partition de démarrage sur la cible mise à jour.
- Renomme `esp3dfw.bin` → `esp3dfw.ok`.
- Redémarre après 2 secondes.

En cas d'échec :
- Renomme `esp3dfw.bin` → `esp3dfw.bad`.
- Revient au menu de récupération après 3 secondes.
- Recherche à nouveau les fichiers SD pour actualiser les indicateurs de l'en-tête.

### `action_sd_update_res()`

Transfère `ui_resources.bin` de la carte SD directement vers la partition de données `ui_resources` à l'aide de `esp_partition_erase_range` + `esp_partition_write`. Lit et journalise l'en-tête de build de 16 octets (`"ESP3"` + une chaîne de variante de 12 caractères) afin de détecter les incompatibilités de variante avant le flashage. En cas de succès :

- Renomme `ui_resources.bin` → `ui_resources.ok`.
- Redémarre après 2 secondes.

En cas d'échec :
- Renomme `ui_resources.bin` → `ui_resources.bad`.
- Revient au menu de récupération.

---

## Convention de nommage des fichiers SD

| Chemin | Rôle |
|---|---|
| `/sdcard/esp3dfw.bin` | Image firmware principale à flasher |
| `/sdcard/esp3dfw.ok` | Renommé depuis `.bin` après un flashage réussi |
| `/sdcard/esp3dfw.bad` | Renommé depuis `.bin` après un flashage échoué |
| `/sdcard/ui_resources.bin` | Image de la partition de ressources UI |
| `/sdcard/ui_resources.ok` | Renommé après un flashage réussi |
| `/sdcard/ui_resources.bad` | Renommé après un flashage échoué |
| `/sdcard/snap%03d.raw` | Instantanés de débogage (si `ENABLE_SNAPSHOT` est défini) |

---

## Flashage du firmware par SD — Diagramme de séquence

```mermaid
sequenceDiagram
    participant User as Utilisateur (toucher)
    participant MAIN as main.c
    participant GFX as gfx.c
    participant SD as sdcard.c
    participant OTA as esp_ota_ops

    User->>MAIN: Appuyez sur OK (BTN_3) avec "SD vers app0" sélectionné
    MAIN->>GFX: draw_flashing_screen()
    MAIN->>SD: sdcard_mount()
    SD-->>MAIN: ESP_OK
    MAIN->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>MAIN: FILE*
    MAIN->>OTA: esp_ota_begin(app0_part, fw_size, &handle)
    OTA-->>MAIN: ESP_OK

    loop Chaque bloc de 1 Ko
        MAIN->>SD: fread(buf, 1, 1024, file)
        MAIN->>OTA: esp_ota_write(handle, buf, read_len)
        MAIN->>GFX: draw_progress(percent)
    end

    MAIN->>OTA: esp_ota_end(handle)
    MAIN->>OTA: esp_ota_set_boot_partition(app0_part)
    MAIN->>GFX: draw_result(true, "Succès ! Redémarrage...")
    MAIN->>SD: renommer esp3dfw.bin en esp3dfw.ok
    MAIN->>SD: sdcard_unmount()
    MAIN->>MAIN: vTaskDelay(2000 ms) + esp_restart()
```

---

## Sous-système d'instantané (facultatif — `ENABLE_SNAPSHOT`)

Lors de la compilation avec `ENABLE_SNAPSHOT`, appuyer sur GPIO0 (le bouton BOOT sur les modules ESP32-S3) déclenche une capture plein écran vers la carte SD.

```mermaid
flowchart LR
    GPIO0["Bouton BOOT GPIO0\nenfoncé"] --> SC["snapshot_check()\nanti-rebond 50 ms"]
    SC --> SN["snap_find_next_number()\ntrouve le prochain\nsnap###.raw libre sur la SD"]
    SN --> MT["sdcard_mount()"]
    MT --> BEG["gfx_snapshot_begin(path)\nouvre le fichier .raw\nécrit l'en-tête : largeur+hauteur en u32 LE\nremplit l'image en noir"]
    BEG --> RD["Redessin complet de l'écran :\ndraw_menu() OU\ndraw_flashing_screen() + draw_progress()"]
    RD --> SW["snap_write() appelé par chaque primitive gfx\npendant le redessin - pixels\nécrits dans le .raw au bon décalage ligne x colonne"]
    SW --> END["gfx_snapshot_end()\nferme le fichier, incrémente le compteur"]
    END --> WAIT["Attente du relâchement de GPIO0\n+ anti-rebond 50 ms"]
```

**Format du fichier brut :** `[width: u32 LE][height: u32 LE][RGB565 pixels, row-major, native byte order]`

Convertissez les fichiers `.raw` en PNG à l'aide de `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`.

Les variables d'état `s_snap_in_flash` et `s_flash_last_percent` garantissent que l'instantané redessine l'écran correct (flashage en cours ou menu au repos), même lorsqu'il est déclenché en pleine mise à jour.

---

## Système de journalisation

### Macro `FACTORY_LOGD` (`factory_log.h`)

Un **verrou de journalisation à la compilation**, indépendant du niveau de journalisation principal de `sdkconfig` :

```c
#if FACTORY_LOG_LEVEL          // Controlled by ENABLE_FACTORY_DEBUG_LOG in CMakeLists.txt
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`ESP_LOGW` et `ESP_LOGE` sont toujours actifs, quel que soit `FACTORY_LOG_LEVEL`.

### `factory_log_silence_sd_stack()`

Appelé comme première instruction dans `app_main()`. Supprime à l'exécution les balises de journalisation internes trop détaillées d'ESP-IDF SD/FATFS afin d'empêcher la verbosité de la pile SD de masquer la logique de l'application factory dans les builds de débogage :

```
sdmmc  vfs_fat_sdmmc  sdmmc_periph  sdmmc_req
sdmmc_common  fatfs  sdspi  sd_diskio
```

---

## Comparaison avec les modules des cartes sœurs

Ce module est architecturalement identique aux modules main de l'application factory des cartes sœurs. Principales différences par rapport à l'implémentation de référence :

| Fonctionnalité | pibot_pendant_v1_0 | esp32s3_8048s070c |
|---|---|---|
| Pilote d'affichage | ILI9341 (SPI) | EK9716 (RGB parallèle) |
| Contrôleur tactile | Résistif / aucun | GT911 capacitif (I2C) |
| Boutons physiques | Oui (GPIO) | Non — `GPIO_NUM_NC` |
| Encodeur | Oui (PCNT) | Non — `GPIO_NUM_NC` |
| Buzzer | Oui (GPIO) | Non — `GPIO_NUM_NC` |
| Bootloader personnalisé | Oui (maintien d'un bouton physique) | Non — déclenchement logiciel uniquement |
| Barre de boutons virtuels | Oui (secours tactile) | Oui (entrée principale et unique) |
| Résolution logique de l'écran | 320 × 480 portrait | 480 × 272 portrait (pivoté) |
| Échelle Y de la mise en page | 1,0× (référence) | ~0,85× de la référence |

Les cartes présentant un profil similaire (panneau RGB, tactile uniquement, aucun point d'accroche du bootloader) incluent `esp32s3_8048s043c`, `esp32s3_8048s050c` et `esp32s3_8048_touch_lcd_7`. Leurs modules main de l'application factory suivent le même schéma.

---

## Configuration de build

### Options de fonctionnalité (CMakeLists.txt)

| Option | Effet |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Définit `FACTORY_LOG_LEVEL=1` ; active la sortie `FACTORY_LOGD` |
| `ENABLE_SNAPSHOT` | Active la capture d'instantané sur GPIO0 ; ajoute des appels à `snapshot_check()` dans toute la boucle principale et les actions de flashage |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Non défini** pour cette carte — l'entrée en mode factory est déclenchée par logiciel uniquement |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | **Requis** dans le sdkconfig factory pour autoriser les écritures directes en flash dans la région pré-partition utilisée par la restauration de la sauvegarde OTA |

### Constantes principales de compilation (`main.c`)

| Constante | Valeur | Description |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse flash des données OTA actives |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 Ko par secteur |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse du secteur de sauvegarde écrite par le firmware principal |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage du mot magic dans le secteur de sauvegarde |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelle confirmant l'existence d'une sauvegarde valide |
| `MENU_START_Y` | `94` | Pixel Y du premier élément du menu |
| `MENU_ITEM_H` | `34` | Hauteur de chaque élément du menu en pixels |
| `BTN_CIRCLE_R` | `30` | Rayon des cercles des boutons virtuels |
| `BTN_HINT_CX1/2/3` | `SW/2−100`, `SW/2`, `SW/2+100` | Centres X des trois boutons virtuels |

---

## Documentation associée

- [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) — Couche de dessin GFX et écrivain de fichier d'instantané (`gfx.c`)
- [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) — Pilotes tactile (GT911), boutons, encodeur, buzzer
- [`esp32s3_8048s070c_factory_app_storage`](esp32s3_8048s070c_factory_app_storage.md) — Montage/démontage FATFS SPI de la carte SD (`sdcard.c`)
- [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) — Scripts utilitaires de flashage et convertisseur d'instantanés
- [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) — Board Support Package (utilisé uniquement par le firmware principal, pas par cette application factory)
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — Implémentation de référence (boutons physiques, écran ILI9341 SPI)
- `docs/Factory/` — Documentation de conception de l'application factory et du bootloader
- `docs/architecture/display_drivers.md` — Pilote du panneau RGB EK9716, sémantique d'orientation et de rotation
