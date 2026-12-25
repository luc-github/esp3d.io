---
title: "Module de récupération d'usine ESP32S3-ZX3D50CE02S-USRC-4832"
---

# Module de récupération d'usine ESP32S3-ZX3D50CE02S-USRC-4832

## Aperçu

Le module `esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery` est la **logique applicative de récupération** intégrée dans la partition d'usine de la carte ESP32S3-ZX3D50CE02S-USRC-4832. Il fournit un menu minimal, navigable au tactile, qui s'exécute indépendamment du firmware principal et permet une récupération sur site de l'appareil grâce à des mises à jour de firmware et de ressources depuis une carte SD, ainsi qu'à la sélection manuelle des partitions de démarrage.

Ce module est le sous-module de récupération du module parent [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md). Il est implémenté dans deux fichiers :

| Fichier | Rôle |
|---|---|
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | Application de récupération : menu, restauration OTA, flashage SD, rendu de l'interface |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` | Activation conditionnelle des journaux de débogage à la compilation et silencieux de la pile SD |

---

## Contraintes spécifiques à la carte

Cette carte n'a **aucun bouton physique, aucun encodeur et aucun buzzer** — toutes les broches GPIO correspondantes sont `GPIO_NUM_NC`. La navigation est exclusivement **tactile**, avec trois boutons virtuels à l'écran affichés en bas de l'afficheur.

| Matériel | Présent | Détail |
|---|---|---|
| Afficheur | ✅ | ST7796, 480×320, bus parallèle Intel 8080 (I80) |
| Tactile | ✅ | FT5x06, I2C |
| Boutons physiques | ❌ | Toutes en `GPIO_NUM_NC` |
| Encodeur rotatif | ❌ | Toutes en `GPIO_NUM_NC` |
| Buzzer | ❌ | `GPIO_NUM_NC` |
| Carte SD | ✅ | Bus SPI, système de fichiers FAT, monté sur `/sdcard` |
| Snapshot (GPIO0) | Facultatif | Drapeau de compilation `ENABLE_SNAPSHOT` |

> **Ligne de réinitialisation partagée** : `TFT_RST_PIN` réinitialise simultanément le panneau d'affichage ST7796 et le contrôleur tactile FT5x06. `st7796_i80_init()` doit toujours être exécuté **avant** `touch_init()`. Voir le [sous-module d'affichage](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) pour les détails du pilote.

Le code du pilote des boutons/encodeur/buzzer est **identique à celui des autres cartes** (p. ex. `pibot_pendant_v1_0`) et se contente de ne rien faire lorsque la GPIO vaut `GPIO_NUM_NC`, de sorte que la même source firmware compile correctement pour toutes les variantes.

---

## Architecture du module

```mermaid
graph TD
    subgraph Recovery["Module de récupération (main.c + factory_log.h)"]
        APP["app_main()"]
        OTA["restore_otadata_from_backup()"]
        MENU["Système de menu\ndraw_menu / draw_menu_item\nmenu_move / menu_select"]
        DISPATCH["dispatch_button()"]
        ACTIONS["Actions\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        TOUCH_HIT["touch_hint_hit_test()"]
        STATUS["show_status() / clear_status()"]
        PROGRESS["draw_progress() / draw_result()"]
        SNAP["Système Snapshot\nsnapshot_take() / snapshot_check()\nsnap_find_next_number()"]
        LOG["factory_log_silence_sd_stack()"]
    end

    subgraph Display["Sous-module d'affichage"]
        GFX["gfx.c\ngfx_clear / fill_rect / draw_string\ngfx_hline / vline / rect\ngfx_snapshot_begin / end"]
        ST7796["st7796_i80.c\nst7796_i80_init()\nst7796_i80_flush()"]
    end

    subgraph Input["Sous-module d'entrée"]
        BTN["buttons.c\nbuttons_init()\nbutton_wait_press()"]
        ENC["encoder.c\nencoder_init()\nencoder_read()"]
        TCH["touch.c\ntouch_init()\ntouch_read()"]
        BUZ["buzzer.c\nbuzzer_init()\nbuzzer_beep_short()"]
    end

    subgraph Storage["Stockage"]
        SD["sdcard.c\nsdcard_mount()\nsdcard_unmount()"]
        FLASH["Flash ESP-IDF\nesp_ota_begin/write/end\nesp_partition_write\nesp_flash_read/write"]
    end

    APP --> LOG
    APP --> OTA
    APP --> ST7796
    APP --> GFX
    APP --> BTN
    APP --> ENC
    APP --> TCH
    APP --> BUZ
    APP --> MENU
    APP --> DISPATCH

    MENU --> GFX
    MENU --> STATUS
    MENU --> PROGRESS

    DISPATCH --> MENU
    DISPATCH --> ACTIONS

    TOUCH_HIT --> DISPATCH

    ACTIONS --> SD
    ACTIONS --> FLASH
    ACTIONS --> GFX

    OTA --> FLASH
    SNAP --> SD
    SNAP --> GFX
```

---

## Séquence de démarrage

`app_main()` exécute une séquence d'initialisation stricte. L'ordre est critique en raison de la ligne de réinitialisation partagée entre l'écran et le tactile.

```mermaid
sequenceDiagram
    participant OS as FreeRTOS / ESP-IDF
    participant APP as app_main()
    participant LOG as factory_log.h
    participant OTA as OTA Restore
    participant DISP as ST7796 I80
    participant GFX as gfx.c
    participant IN as Buttons / Encoder / Touch / Buzzer
    participant SD as sdcard.c

    OS->>APP: app_main() called
    APP->>LOG: factory_log_silence_sd_stack()
    Note over LOG: Mutes sdmmc / vfs_fat / sdspi tags at runtime
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Reads magic at 0xB040<br/>Restores otadata at 0x10000<br/>Clears backup sector
    APP->>DISP: st7796_i80_init()
    Note over DISP: Resets both display AND touch controller<br/>(shared TFT_RST_PIN)
    APP->>APP: gpio_config(TFT_LED) + gpio_set_level HIGH
    APP->>GFX: gfx_init()
    APP->>IN: buttons_init() - no-op (GPIO_NUM_NC)
    APP->>IN: encoder_init() - no-op (GPIO_NUM_NC)
    APP->>IN: touch_init()
    Note over IN: FT5x06 via I2C<br/>Must run after st7796_i80_init()
    APP->>IN: buzzer_init() - no-op (GPIO_NUM_NC)
    APP->>APP: Detect partitions (app1 present?)
    APP->>APP: Build menu_items[]
    APP->>SD: probe_sd_files()
    Note over SD: Checks /sdcard/esp3dfw.bin<br/>and /sdcard/ui_resources.bin
    APP->>GFX: draw_menu()
    APP->>APP: Enter main event loop
```

---

## Sauvegarde et restauration des données OTA

Il s'agit de la première opération critique effectuée au démarrage. Le firmware principal (`esp444.cpp`) sauvegarde les entrées de la table de partitions OTA dans une région de flash réservée avant de passer à la partition d'usine. L'application de récupération restaure cette sauvegarde au démarrage, afin qu'une coupure d'alimentation depuis la récupération ramène toujours l'appareil vers la slot firmware correcte.

```mermaid
flowchart TD
    START([app_main démarre])
    READ_MAGIC["Lire 4 octets à 0xB000 + 0x40\nOTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET"]
    CHECK_MAGIC{magic == 0xAA55AA55?}
    NO_BACKUP["Journal : aucune sauvegarde trouvée\nRetourne false"]
    READ_ENTRIES["Lire entry1[32] depuis 0xB000\nLire entry2[32] depuis 0xB020"]
    CHECK_EMPTY{Les deux entrées\nremplies à 0xFF ?}
    SKIP["Ignorer la restauration → goto clear_backup"]
    ERASE_OTA["Effacer le secteur otadata 1 à 0x10000\nEffacer le secteur otadata 2 à 0x11000"]
    WRITE_OTA["Écrire entry1 à 0x10000\nÉcrire entry2 à 0x11000\n(si non vide)"]
    CLEAR_BACKUP["Effacer le secteur de sauvegarde à 0xB000"]
    DONE([Poursuivre le démarrage])

    START --> READ_MAGIC --> CHECK_MAGIC
    CHECK_MAGIC -- Non --> NO_BACKUP --> DONE
    CHECK_MAGIC -- Oui --> READ_ENTRIES --> CHECK_EMPTY
    CHECK_EMPTY -- Oui --> SKIP --> CLEAR_BACKUP
    CHECK_EMPTY -- Non --> ERASE_OTA --> WRITE_OTA --> CLEAR_BACKUP
    CLEAR_BACKUP --> DONE
```

**Constantes de mise en page de la flash** — doivent correspondre exactement à `esp444.cpp` dans le firmware principal :

| Constante | Valeur | Description |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Début de la région de données OTA active |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 Ko par secteur d'entrée OTA |
| `OTADATA_ENTRY_SIZE` | `32` | Octets par entrée OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Région de sauvegarde (espace pré-partition, sous `0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage en octets du mot magique dans le secteur de sauvegarde |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valeur sentinelle de présence |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` est requis** dans le sdkconfig d'usine. L'effacement de `0xB000` (sous la première partition à `0xD000`) est interrompu par défaut. L'application d'usine est un outil de récupération privilégié qui gère la flash directement, ce qui rend ce choix volontaire tout à fait intentionnel.

---

## Système de menu de récupération

Le menu est une liste indexée simple avec surlignage de la sélection, rendue directement via la couche GFX — pas de LVGL, aucune dépendance au planificateur FreeRTOS au-delà de `vTaskDelay`. Tout l'état du menu est stocké dans des variables globales au niveau du module.

### Modèle de données du menu

```c
typedef struct {
    const char   *label;    // Display text
    menu_action_t action;   // Action identifier (enum)
    uint16_t      color;    // Text color when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Max 8 items
static int menu_count    = 0;
static int menu_selected = 0;
```

### Éléments de menu construits dynamiquement

| Libellé de l'élément de menu | Condition | Enum d'action |
|---|---|---|
| `Boot app0` | Toujours | `MENU_ACTION_BOOT_APP0` |
| `Boot app1` | Uniquement si la partition `app1` est trouvée | `MENU_ACTION_BOOT_APP1` |
| `SD -> app0` | Toujours | `MENU_ACTION_SD_UPDATE_APP0` |
| `SD -> app1` | Uniquement si la partition `app1` est trouvée | `MENU_ACTION_SD_UPDATE_APP1` |
| `SD -> resources` | Toujours | `MENU_ACTION_SD_UPDATE_RES` |

> Cette carte est livrée avec `app0` uniquement. Les éléments `app1` n'apparaissent que si la table de partitions la contient.

### Disposition de l'écran

```
┌──────────────────────────────────────────────────────────────┐  y=0
│              Recovery vX.Y.Z                                  │
│                                                               │  y=40
├───────────────────────────────────────────────────────────────┤
│              Active: app0                                     │  y=45
│ SD: FW RES                                                    │  y=68
├───────────────────────────────────────────────────────────────┤  y=88
│ ▌ Boot app0           (selected - highlight box)             │  y=94
│   Boot app1                                                   │  y=128
│   SD -> app0                                                  │  y=162
│   SD -> app1                                                  │  y=196
│   SD -> resources                                             │  y=230
├───────────────────────────────────────────────────────────────┤  STATUS_Y-7
│              Power off to cancel                              │  STATUS_Y
├───────────────────────────────────────────────────────────────┤  BTN_HINT_BASE_Y
│           (▲)          (▼)          (✓)                      │
└──────────────────────────────────────────────────────────────┘  y=320
```

**Constantes de disposition** (canvas 480×320, police 8×16) :

| Constante | Valeur | Description |
|---|---|---|
| `SCREEN_WIDTH` | 480 | Provenant de `hw_config.h` |
| `SCREEN_HEIGHT` | 320 | Provenant de `hw_config.h` |
| `MENU_START_Y` | 94 | Coordonnée Y du premier élément de menu |
| `MENU_ITEM_H` | 34 | Pixels par ligne d'élément de menu |
| `MENU_PAD_X` | 20 | Marge gauche/droite |
| `FONT_WIDTH` | 8 | Largeur du glyphe en pixels |
| `FONT_HEIGHT` | 16 | Hauteur du glyphe en pixels |
| `BTN_CIRCLE_R` | 22 | Rayon du cercle du bouton virtuel |
| `BTN_HINT_H` | `2*R+9` | Hauteur totale de la barre d'indication des boutons |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y du texte de pied de page / statut |
| `MENU_HIGHLIGHT` | `RGB565(0,80,160)` | Remplissage bleu foncé de la boîte de sélection |
| `MENU_HIGHLIGHT_TXT` | `RGB565(80,160,255)` | Libellé sélectionné en bleu clair |

---

## Gestion des entrées et boucle d'événements

La boucle principale interroge simultanément trois sources d'entrée : l'encodeur, les boutons physiques et l'écran tactile. Les trois convergent vers `dispatch_button()` avec un `button_id_t`, ce qui conserve une logique d'action unifiée quelle que soit la source d'entrée.

```mermaid
flowchart TD
    LOOP([Itération de la boucle principale])
    SNAP_CHK["snapshot_check()\n#ifdef ENABLE_SNAPSHOT"]
    ENC["encoder_read()"]
    ENC_UP{enc > 0?}
    ENC_DN{enc < 0?}
    BTN["button_wait_press(100ms)"]
    TCH["touch_read()"]
    TCH_PRESS{pressed &&\nnot prev pressed?}
    HIT["touch_hint_hit_test(x, y)"]
    HIT_VALID{vbtn != BTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - aucune action\nvTaskDelay(80ms)\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn / vbtn)"]
    MENU_UP["menu_move(-1) → Haut"]
    MENU_DN["menu_move(+1) → Bas"]
    EXEC["execute_selected_action()"]

    LOOP --> SNAP_CHK --> ENC
    ENC --> ENC_UP
    ENC_UP -- Oui --> MENU_UP --> BTN
    ENC_UP -- Non --> ENC_DN
    ENC_DN -- Oui --> MENU_DN --> BTN
    ENC_DN -- Non --> BTN
    BTN -->|BTN_1| DISPATCH
    BTN -->|BTN_2| DISPATCH
    BTN -->|BTN_3| DISPATCH
    BTN -->|BTN_NONE| TCH
    TCH --> TCH_PRESS
    TCH_PRESS -- Non --> LOOP
    TCH_PRESS -- Oui --> HIT --> HIT_VALID
    HIT_VALID -- Non --> LOOP
    HIT_VALID -- Oui --> FEEDBACK --> DISPATCH
    DISPATCH -->|BTN_1| MENU_UP
    DISPATCH -->|BTN_2| MENU_DN
    DISPATCH -->|BTN_3| EXEC
    EXEC --> LOOP
    MENU_UP --> LOOP
    MENU_DN --> LOOP
```

### Détection tactile des boutons virtuels

Les trois boutons virtuels (haut / bas / ok) sont centrés horizontalement à l'écran. Le test de collision divise l'écran en utilisant les **points médians entre les centres des icônes**, et non des tiers de la largeur de l'écran, afin de tenir correctement compte de l'espacement non uniforme des icônes.

```
Screen width: 480 px

  BTN_HINT_CX1 = 240 - 100 = 140   (▲ up)
  BTN_HINT_CX2 = 240             = 240   (▼ down)
  BTN_HINT_CX3 = 240 + 100 = 340   (✓ ok)

  boundary_1_2 = (140 + 240) / 2 = 190
  boundary_2_3 = (240 + 340) / 2 = 290

  Touch zones (y >= BTN_HINT_BASE_Y only):
    x < 190         -> BTN_1 (up)
    190 <= x < 290  -> BTN_2 (down)
    x >= 290        -> BTN_3 (ok)
```

---

## Flux de flashage du firmware depuis la carte SD

`action_sd_update(target_label)` flash `/sdcard/esp3dfw.bin` dans la partition d'application OTA nommée à l'aide de l'API OTA d'ESP-IDF.

```mermaid
sequenceDiagram
    participant U as Utilisateur (BTN_3)
    participant M as main.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA API
    participant FLASH as SPI Flash

    U->>M: execute_selected_action() -> action_sd_update("app0")
    M->>M: esp_partition_find_first(TYPE_APP, ANY, "app0")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/esp3dfw.bin", "rb")
    M->>M: Valider la taille : > 0 et <= taille de la partition
    M->>M: draw_flashing_screen()
    M->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop Blocs de 1 KB
        M->>M: fread(buf, 1, 1024, file)
        M->>OTA: esp_ota_write(handle, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>OTA: esp_ota_end(handle)
    M->>OTA: esp_ota_set_boot_partition(update_part)
    M->>M: renommer esp3dfw.bin en esp3dfw.ok  (ou .bad en cas d'échec)
    M->>SD: sdcard_unmount()
    alt Succès
        M->>M: draw_result(true, "Success! Rebooting...")
        M->>FLASH: esp_restart()
    else Échec
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

**Conventions de nommage des fichiers SD :**

| Fichier | Rôle |
|---|---|
| `/sdcard/esp3dfw.bin` | Entrée — binaire firmware à flasher |
| `/sdcard/esp3dfw.ok` | Sortie — renommé depuis `.bin` en cas de succès |
| `/sdcard/esp3dfw.bad` | Sortie — renommé depuis `.bin` en cas d'échec |
| `/sdcard/ui_resources.bin` | Entrée — binaire de ressources d'interface à flasher |
| `/sdcard/ui_resources.ok` | Sortie — renommé depuis `.bin` en cas de succès |
| `/sdcard/ui_resources.bad` | Sortie — renommé depuis `.bin` en cas d'échec |

---

## Flux de flashage des ressources de la carte SD

`action_sd_update_res()` flash `/sdcard/ui_resources.bin` dans la partition de données `ui_resources` en utilisant un effacement + une écriture directs de la partition (et non l'API OTA, puisqu'il s'agit d'une partition de données).

```mermaid
sequenceDiagram
    participant M as main.c
    participant SD as sdcard.c
    participant PART as ESP-IDF Partition API

    M->>PART: esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/ui_resources.bin", "rb")
    M->>M: Read 16-byte build header
    Note over M: Bytes 0-3: 'ESP3' magic<br/>Bytes 4-15: 12-char variant string<br/>Log variant or warn if no header
    M->>M: Validate file size: > 0 and <= partition size
    M->>M: draw_flashing_screen()
    M->>PART: esp_partition_erase_range(res_part, 0, res_part->size)
    loop 1 KB chunks
        M->>M: fread(buf, 1, 1024, file)
        M->>PART: esp_partition_write(res_part, offset, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>M: rename ui_resources.bin to .ok or .bad
    M->>SD: sdcard_unmount()
    alt Success
        M->>M: draw_result(true, "Done! Rebooting...")
        M->>M: esp_restart()
    else Failure
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

> **En-tête de build** : les fichiers `ui_resources.bin` générés par `generate_resources.py` comportent un préfixe de 16 octets : les octets 0 à 3 sont `"ESP3"`, les octets 4 à 15 sont une chaîne de variante de 12 caractères complétée par des octets nuls, identifiant le type de firmware et le transport. Cela permet de détecter précocement les binaires d'une variante erronée. Les anciens binaires sans en-tête sont acceptés avec un avertissement dans le journal.

---

## Flux de sélection de la partition de démarrage

`action_boot_partition(label)` utilise `esp_ota_set_boot_partition()` pour rediriger le prochain démarrage, puis redémarre immédiatement.

```mermaid
flowchart LR
    A["L'utilisateur sélectionne\nBoot app0 ou Boot app1"] --> B["show_status('Booting appX...')"]
    B --> C["vTaskDelay(500 ms)"]
    C --> D["esp_partition_find_first(label)"]
    D -- Trouvé --> E["esp_ota_set_boot_partition()"]
    E -- OK --> F["esp_restart()"]
    D -- Non trouvé --> G["show_status('appX not found!', RED)"]
    E -- Échoue --> G
    G --> H[Retour au menu]
```

---

## Sondage SD et indicateurs d'état

`probe_sd_files()` monte la carte SD avant d'afficher le menu initial, vérifie la présence des binaires du firmware et des ressources, puis la démonte. Deux indicateurs globaux stockent le résultat :

```c
static bool sd_has_fw  = false;   // /sdcard/esp3dfw.bin exists
static bool sd_has_res = false;   // /sdcard/ui_resources.bin exists
```

`draw_sd_indicators()` affiche un statut sur une ligne en y=68 — `FW` en vert lorsque le firmware est présent, `RES` en cyan lorsque les ressources sont présentes — offrant à l'utilisateur une confirmation visuelle immédiate avant de sélectionner une action de mise à jour.

---

## Système de capture d'écran (facultatif)

Lorsqu'il est compilé avec `ENABLE_SNAPSHOT`, l'appui sur le bouton BOOT physique (GPIO0) enregistre une capture d'écran brute sur la carte SD. Il s'agit d'un outil de développement et de diagnostic — il fonctionne aussi bien pendant l'affichage du menu que sur les écrans de progression pendant le flashage.

```mermaid
flowchart TD
    CHK["snapshot_check()\napelé à chaque itération de la boucle"]
    GPIO{GPIO0 bas ?}
    DEB1["vTaskDelay(50 ms) anti-rebond"]
    STILL{Toujours bas ?}
    TAKE["snapshot_take()"]
    WAIT["Attente du relâchement de GPIO0\n+ 50 ms d'anti-rebond"]
    SKIP([Retour])

    CHK --> GPIO
    GPIO -- Non --> SKIP
    GPIO -- Oui --> DEB1 --> STILL
    STILL -- Non --> SKIP
    STILL -- Oui --> TAKE --> WAIT --> SKIP

    subgraph TAKE_DETAIL["détails internes de snapshot_take()"]
        SD_MOUNT["sdcard_mount()"]
        FIND_N["snap_find_next_number()\nRecherche de snap000.raw à snap999.raw"]
        GFX_BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nÉcrit l'en-tête : width(u32-LE) + height(u32-LE)\nPré-remplit les octets restants avec des zéros"]
        REDRAW["Redessin complet de l'écran\ndraw_menu() ou draw_flashing_screen()\ndraw_progress() si flashage en cours\nTous les appels gfx_* écrivent aussi via snap_write()"]
        GFX_END["gfx_snapshot_end() - fermeture du fichier"]
    end

    TAKE --> SD_MOUNT --> FIND_N --> GFX_BEGIN --> REDRAW --> GFX_END
```

**Format brut de fichier** : largeur sur 4 octets LE + hauteur sur 4 octets LE + `width × height × 2` octets de données de pixels RGB565 en ordre ligne par ligne (aucune compression ; 480×320 = 300 Ko par fichier).

---

## Système de journalisation de débogage

`factory_log.h` fournit un système de journalisation à deux niveaux avec des contrôles indépendants à la compilation et à l'exécution.

```mermaid
flowchart LR
    COMPILE{"ENABLE_FACTORY_DEBUG_LOG\nset in CMakeLists.txt"}
    LEVEL1["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD maps to ESP_LOGI\nsdkconfig ceiling raised to INFO"]
    LEVEL0["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD is a no-op\nsdkconfig.prod_log suppresses\nIDF startup banners"]
    RUNTIME["factory_log_silence_sd_stack() at runtime\nesp_log_level_set to NONE for:\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common / fatfs\nsdspi / sd_diskio"]

    COMPILE -- ON --> LEVEL1 --> RUNTIME
    COMPILE -- OFF --> LEVEL0 --> RUNTIME
```

> `ESP_LOGW` et `ESP_LOGE` sont **toujours actifs** quel que soit `FACTORY_LOG_LEVEL`. Seuls les journaux info/progression ordinaires (`FACTORY_LOGD`) sont filtrés. Le silencieux de la pile SD est toujours appelé car les builds de debug relèvent globalement le plafond sdkconfig — ce qui rend à nouveau visibles les bavardages SD internes à l'IDF — alors que l'application d'usine ne s'occupe que de sa propre logique.

---

## Relations entre les composants

```mermaid
graph LR
    THIS["esp32s3_zx3d50ce02s_usrc_4832\n_factory_app_recovery\nmain.c + factory_log.h"]

    DISPLAY["Sous-module d'affichage\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display\nst7796_i80.c + gfx.c"]

    INPUT["Sous-module d'entrée\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_input\nbuttons.c + encoder.c\ntouch.c + buzzer.c"]

    FLASH_TOOLS["Sous-module Flash Tools\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_flash_tools\nflash_all.py + flash_factory.py"]

    PARENT["Module parent\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app\nsdcard.c + tous les sous-modules"]

    ESPIDF["APIs ESP-IDF\nesp_ota_ops\nesp_partition\nesp_flash\nesp_vfs_fat / sdmmc"]

    THIS -->|"affiche via"| DISPLAY
    THIS -->|"lit les entrées via"| INPUT
    THIS -->|"lit / écrit la SD"| ESPIDF
    THIS -->|"gère les partitions"| ESPIDF
    THIS -.->|"déployé par"| FLASH_TOOLS
    THIS -->|"fait partie de"| PARENT
```

Voir aussi :
- [Sous-module d'affichage](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — pilote ST7796 I80 et primitives de dessin GFX
- [Sous-module d'entrée](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — pilotes des boutons, du codeur, du tactile et du buzzer
- [Flash Tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — scripts Python pour flasher la partition d'usine sur l'appareil

---

## Référence des fonctions clés

| Fonction | Fichier | Description |
|---|---|---|
| `app_main()` | `main.c` | Point d'entrée de la récupération ; initialisation complète du matériel + boucle d'événements |
| `restore_otadata_from_backup()` | `main.c` | Restaure la table OTA depuis la sauvegarde dans la flash ; premier appel dans `app_main` |
| `boot_partition(label)` | `main.c` | Définit la cible de démarrage OTA par libellé et déclenche `esp_restart()` |
| `action_boot_partition(label)` | `main.c` | Enveloppe UI : affiche un message de statut, appelle `boot_partition()` |
| `action_sd_update(label)` | `main.c` | Flux complet SD → OTA pour les partitions d'application |
| `action_sd_update_res()` | `main.c` | Flux complet SD → écriture directe pour la partition de données `ui_resources` |
| `probe_sd_files()` | `main.c` | Monte la SD, vérifie la présence de `esp3dfw.bin` / `ui_resources.bin`, démonte |
| `draw_menu()` | `main.c` | Redessin complet de l'écran : en-tête + infos de partition + éléments + pied + barre de boutons |
| `draw_menu_item(index)` | `main.c` | Affiche une ligne de menu avec un cadre de surbrillance de sélection facultatif |
| `draw_header()` | `main.c` | Efface l'écran, dessine une double bordure, la chaîne de titre et le séparateur |
| `draw_footer_zone()` | `main.c` | Affiche le message de statut ou le texte par défaut "Power off to cancel" |
| `draw_sd_indicators()` | `main.c` | Affiche les libellés `FW` (vert) / `RES` (cyan) selon l'état de la sonde SD |
| `draw_button_hints()` | `main.c` | Affiche 3 cercles de boutons virtuels avec icônes et ligne de séparation |
| `draw_button_hint_at(cx,cy,btn,color)` | `main.c` | Dessine un cercle de bouton + icône aux coordonnées de centre indiquées |
| `draw_button_hint_pressed(btn)` | `main.c` | Recolor brièvement un bouton virtuel pour le retour d'appui |
| `draw_progress(percent)` | `main.c` | Met à jour la barre de progression pendant les opérations de flashage |
| `draw_result(ok, msg)` | `main.c` | Affiche le résultat de succès ou d'échec après une opération de flashage |
| `draw_flashing_screen()` | `main.c` | Affiche l'avertissement plein écran "Flashing... Do NOT power off!" |
| `menu_move(direction)` | `main.c` | Déplace la sélection de ±1 avec bouclage ; efface le statut |
| `menu_select(index)` | `main.c` | Définit l'index de sélection, efface le statut, redessine les lignes concernées |
| `dispatch_button(btn)` | `main.c` | Mappe BTN_1→haut, BTN_2→bas, BTN_3→exécuter ; point de dispersion unique |
| `execute_selected_action()` | `main.c` | Exécute l'action de l'élément de menu actuellement surligné |
| `touch_hint_hit_test(x, y)` | `main.c` | Convertit les coordonnées tactiles en BTN_1/2/3 virtuels ou BTN_NONE |
| `show_status(msg, color)` | `main.c` | Stocke et affiche un message de statut dans la zone de pied de page |
| `clear_status()` | `main.c` | Efface le message de statut ; le pied revient à "Power off to cancel" |
| `snapshot_take()` | `main.c` | Enregistre une capture d'écran RGB565 brute sur la SD (`#ifdef ENABLE_SNAPSHOT`) |
| `snapshot_check()` | `main.c` | Interrogation non bloquante de GPIO0 ; déclenche `snapshot_take()` à l'appui |
| `snap_find_next_number()` | `main.c` | Recherche sur la SD le prochain nom de fichier `snapNNN.raw` disponible |
| `factory_log_silence_sd_stack()` | `factory_log.h` | Silencie les balises de journal SD/FAT d'ESP-IDF à l'exécution via `esp_log_level_set` |

## Déclenchement du point d'entrée

Contrairement aux cartes dotées d'un bouton physique de maintien de démarrage (par ex. `pibot_pendant_v1_0` avec son hook de bootloader personnalisé), cette carte n'a **aucun bootloader personnalisé**. L'accès à la partition de récupération est déclenché exclusivement par **la commande `[ESP444]FACTORY` du firmware principal** (`esp444.cpp`), qui :

1. Sauvegarde dans la flash, à l'adresse `0xB000`, les entrées actuelles de la table de partitions OTA
2. Appelle `esp_ota_set_boot_partition()` en ciblant la partition d'usine
3. Redémarre l'appareil

Au démarrage suivant, le bootloader ESP-IDF charge l'application d'usine, puis `app_main()` restaure la sauvegarde de la table OTA avant d'afficher le menu de récupération. Un cycle d'alimentation depuis la récupération ramène donc l'appareil à son slot de firmware d'origine, sans aucune action supplémentaire de la part de l'utilisateur.
