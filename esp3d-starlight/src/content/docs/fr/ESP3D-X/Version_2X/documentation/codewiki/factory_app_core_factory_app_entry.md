---
title: "Factory App Core — Point d'entrée (`factory_app_core_factory_app_entry`)"
---

# Factory App Core — Point d'entrée (`factory_app_core_factory_app_entry`)

## Introduction

Ce module est le **point d'entrée de l'application ESP-IDF** du firmware de récupération d'usine. Il implémente le seul symbole exporté exigé par ESP-IDF — `app_main` — pour les cinq variantes de carte activement prises en charge du groupe `factory_app_core`. Sa responsabilité est de :

1. Restaurer les informations de suivi des partitions OTA depuis une sauvegarde dans la flash (avant tout autre travail).
2. Activer le matériel d'affichage et d'entrée dans l'ordre propre à chaque carte.
3. Détecter les partitions de flash disponibles et les fichiers de charge utile de la carte SD.
4. Construire et afficher le menu de récupération.
5. Exécuter une boucle d'événements infinie qui accepte les entrées des boutons physiques, d'un encodeur rotatif et de l'écran tactile.

Le module se présente sous la forme de cinq fichiers source quasi identiques, un par carte, qui se compilent en binaires indépendants. Les différences se limitent à l'appel du pilote LCD, aux constantes de géométrie de l'écran et — sur deux cartes — à des étapes d'initialisation supplémentaires du bus/de l'extenseur imposées par des contraintes de partage matériel.

| Fichier source de la carte | Pilote d'affichage | Méthode d'entrée en mode usine |
|---|---|---|
| `boards/esp32s3_8048s070c/Factory/main/main.c` | EK9716 (parallèle RGB, 800 × 480) | Commande logicielle `[ESP444]FACTORY` |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | ST7796 (SPI, 320 × 480) | Commande logicielle `[ESP444]FACTORY` |
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | RM68120 (parallèle i80) | Commande logicielle `[ESP444]FACTORY` |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | ST7796 (parallèle i80) | Commande logicielle `[ESP444]FACTORY` |
| `boards/pibot_pendant_v1_0/Factory/main/main.c` | ILI9341 (SPI, 240 × 320) | Hook de bootloader personnalisé (bouton maintenu au démarrage) **ou** commande logicielle |

---

## Le module dans son contexte

`factory_app_core_factory_app_entry` est une feuille du sous-arbre `factory_core`. Tout le contexte de plus haut niveau se trouve dans [factory_core.md](factory_core.md) et [factory_app.md](factory_app.md). Les sous-modules frères auxquels `app_main` délègue à l'exécution sont :

| Documentation du module frère | Responsabilité |
|---|---|
| [factory_menu_system.md](factory_menu_system.md) | Modèle de données du menu, navigation, rendu |
| [factory_update_actions.md](factory_update_actions.md) | Flash du firmware/des ressources, sélection de la partition OTA |
| [factory_visual_feedback.md](factory_visual_feedback.md) | Barre de progression, écran de flash, affichage du résultat |
| [factory_snapshot.md](factory_snapshot.md) | Capture d'écran de débogage vers la carte SD |
| [factory_input_dispatch.md](factory_input_dispatch.md) | Distribution unifiée boutons/tactile/encodeur |
| [factory_hardware_drivers.md](factory_app.md) | Pilotes LCD, tactile, boutons, encodeur et buzzer de la carte |
| [factory_graphics.md](factory_graphics.md) | Dessin de pixels de bas niveau (`gfx_*`) |
| [factory_sdcard.md](factory_sdcard.md) | Montage / démontage SD, détection de présence des fichiers |
| [factory_logging.md](factory_logging.md) | Utilitaires de silenciation des journaux |

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "factory_app_core_factory_app_entry - app_main"
        A[app_main] --> B[restore_otadata_from_backup]
        A --> C[Initialisation du matériel]
        A --> D[Détection des partitions]
        A --> E[Construction du menu]
        A --> F[Boucle d'événements principale]
    end

    subgraph "Initialisation du matériel - ordonnée"
        C --> C1[factory_log_silence_sd_stack]
        C --> C2["Bus I2C + extenseur E/S TCA9554\nhmi43v3 uniquement"]
        C --> C3[Initialisation du pilote d'affichage]
        C --> C4[Activation du rétroéclairage]
        C --> C5[gfx_init]
        C --> C6[buttons_init]
        C --> C7[encoder_init]
        C --> C8[touch_init]
        C --> C9[buzzer_init]
    end

    subgraph "Boucle d'événements principale"
        F --> F1["snapshot_check()\nsi ENABLE_SNAPSHOT"]
        F --> F2[encoder_read]
        F --> F3["button_wait_press(100 ms)"]
        F --> F4[touch_read]
        F2 --> G[menu_move]
        F3 --> H[dispatch_button]
        F4 --> I[touch_hint_hit_test]
        I --> H
    end

    subgraph "Modules frères"
        H --> J[factory_input_dispatch]
        J --> K[factory_menu_system]
        J --> L[factory_update_actions]
    end
```

---

## Factory Partition Entry Paths

How the device reaches `app_main` in the factory partition differs between the pibot board and all others:

```mermaid
flowchart LR
    subgraph "pibot_pendant_v1_0"
        PB1["Power on\n+ button held"] --> PB2["Custom bootloader hook\nbootloader_before_init in hooks.c"]
        PB2 --> PB3["backup_and_erase_otadata()\nat offset 0xB000"]
        PB3 --> PB4["Set boot → factory partition"]
        PB4 --> PB5["esp_restart()"]
        PB5 --> PB6["app_main - factory partition"]
    end

    subgraph "All other boards"
        OB1["Main firmware running"] --> OB2["User sends\n[ESP444]FACTORY command"]
        OB2 --> OB3["esp444.cpp:\n1. Back up otadata → 0xB000\n2. Erase otadata\n3. Set boot → factory\n4. esp_restart()"]
        OB3 --> OB4["app_main - factory partition"]
    end
```

> **Invariant clé :** Dans les deux chemins, l'appelant sauvegarde l'`otadata` actuel à l'offset de flash `0xB000` *avant* de basculer le pointeur de démarrage vers l'usine. `restore_otadata_from_backup()` dans `app_main` est symétrique des deux chemins.

---

## Restauration des données OTA

La première action de `app_main` — avant l'affichage, avant toute interaction avec l'utilisateur — est `restore_otadata_from_backup()`. Elle restaure le sélecteur de slot OTA d'ESP-IDF afin qu'une coupure d'alimentation depuis la récupération revienne à la partition d'application précédemment active correcte, et non à la partition d'usine.

### Disposition de la flash (zone de sauvegarde)

```
0x00000  Bootloader
         ...
0x0B000  ◄── OTADATA_BACKUP_OFFSET (4 KB sector, below partition table)
         [0x00 – 0x1F]  OTA Entry 1     (32 bytes)
         [0x20 – 0x3F]  OTA Entry 2     (32 bytes)
         [0x40 – 0x43]  BACKUP_MAGIC    = 0xAA55AA55
         ...
0x0C000  Partition table
0x0D000  NVS
         ...
0x10000  ◄── OTADATA_OFFSET (active otadata — two 4 KB sectors)
0x11000
```

> **⚠ `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` requis.** L'offset `0xB000` se situe sous la première partition normale. ESP-IDF interrompt les écritures à cet emplacement par défaut. L'application d'usine est un outil de récupération volontairement privilégié.

### Organigramme de décision de la restauration

```mermaid
flowchart TD
    A[app_main démarre] --> B["esp_flash_read magic\nà 0xB040"]
    B --> C{magic ==\n0xAA55AA55 ?}
    C -- Non --> D[Aucune sauvegarde valide - restauration ignorée]
    C -- Oui --> E["Lire Entry1 de 32 octets depuis 0xB000\nLire Entry2 de 32 octets depuis 0xB020"]
    E --> F{Les deux entrées\nsont-elles toutes à 0xFF ?}
    F -- Oui --> G[Écriture ignorée - flash déjà effacée]
    F -- Non --> H["Effacer le secteur 0x10000\nEffacer le secteur 0x11000"]
    H --> I["Écrire Entry1 → 0x10000 s'il n'est pas vide\nÉcrire Entry2 → 0x11000 s'il n'est pas vide"]
    I --> J[Otadata restaurée]
    J --> K["Effacer le secteur de sauvegarde 0xB000\nempêcher un nouveau déclenchement"]
    G --> K
    D --> L[Poursuivre l'initialisation du matériel]
    K --> L
```

### OTA Constants (identical across all five boards)

| Constant | Value | Purpose |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Active otadata flash address |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB sector size |
| `OTADATA_ENTRY_SIZE` | `32` | Bytes per OTA slot descriptor |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Backup sector address |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset of magic word within backup sector |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel confirming a valid backup exists |

> These constants **must match exactly** the values used in the main firmware's `esp444.cpp` (all boards except pibot) or `hooks.c` (pibot).

---

## Hardware Initialization Sequence

`app_main` initializes hardware in strict order. Deviating from this order causes invisible failures (blank display, unresponsive touch).

### Shared Sequence (All Boards)

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant AM as app_main
    participant LOG as factory_log
    participant FL as esp_flash / OTA API
    participant DISP as Board Display Driver
    participant GFX as gfx layer
    participant HW as Buttons / Encoder / Touch / Buzzer

    RTOS->>AM: app_main() invoked
    AM->>LOG: factory_log_silence_sd_stack()
    AM->>FL: restore_otadata_from_backup()
    FL-->>AM: done (backup found or absent - both safe)
    Note over AM,DISP: Board-specific extras may run here - see next section
    AM->>DISP: <board>_init()
    DISP-->>AM: ESP_OK or abort()
    AM->>DISP: <board>_backlight(true)
    AM->>GFX: gfx_init()
    AM->>HW: buttons_init()
    AM->>HW: encoder_init()
    AM->>HW: touch_init()
    AM->>HW: buzzer_init()
    AM->>AM: partition detect + menu build + draw_menu()
    AM->>AM: enter infinite event loop
```

### Contraintes d'ordre propres à chaque carte

Deux cartes imposent des contraintes d'ordre supplémentaires en raison du partage matériel :

```mermaid
graph LR
    subgraph "esp32s3_hmi43v3"
        H1["bus_i2c_init()\nBus I2C partagé"] --> H2["io_tca9554_configure()\nLe TCA9554 commande :\n• bit de rétroéclairage LCD\n• bit de réinitialisation du contrôleur tactile"]
        H2 --> H3["rm68120_init()\nInitialisation de l'affichage"]
        H3 --> H4["touch_init()\nBus I2C déjà actif"]
    end

    subgraph "esp32s3_zx3d50ce02s_usrc_4832"
        Z1["st7796_i80_init()\nImpulsion de réinitialisation du panneau émise ici"] --> Z2["GPIO TFT_LED à l'état haut\nRétroéclairage en GPIO simple"]
        Z2 --> Z3["touch_init()\nDOIT suivre l'affichage :\nTFT_RST_PIN partagé"]
    end

    subgraph "Toutes les autres cartes"
        O1["<board>_init()\nInitialisation de l'affichage"] --> O2["<board>_backlight(true)"]
        O2 --> O3["touch_init()"]
    end
```

**hmi43v3 rationale:** The TCA9554 IO expander controls both the LCD backlight enable bit and the touch controller's hardware reset line. The expander must be configured before display init (or the display is invisible) and before `touch_init()` (or the touch IC stays in reset).

**zx3d50ce02s_usrc_4832 rationale:** The display panel and the FT6336U touch controller share a single physical `TFT_RST_PIN`. The `st7796_i80_init()` routine issues a reset pulse that simultaneously releases the touch IC from reset. Calling `touch_init()` before display init would conflict with this reset sequence.

---

## Startup Flow

```mermaid
flowchart TD
    Start([ESP-IDF calls app_main]) --> SilenceLog[factory_log_silence_sd_stack]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> BoardInit["board display init\nboard backlight on"]
    BoardInit --> Abort{Init returned\nESP_OK?}
    Abort -- No --> Die["esp3d_log_e error\nvTaskDelay 200 ms\nabort()"]
    Abort -- Yes --> GFX[gfx_init]
    GFX --> Input["buttons_init\nencoder_init\ntouch_init"]
    Input --> Buzzer[buzzer_init]
    Buzzer --> Parts["esp_partition_find_first app1\n→ has_app1 flag"]
    Parts --> BuildMenu[Build menu_items array]
    BuildMenu --> ProbeSD["probe_sd_files()\n→ sd_has_fw / sd_has_res"]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config GPIO_NUM_0\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Main event loop])
```

---

## Détection des partitions et construction du menu

Après l'initialisation du matériel, `app_main` détecte la disposition de la flash et construit le menu en conséquence :

```mermaid
flowchart TD
    A[Début de la construction du menu] --> B["Ajouter : Démarrer app0 - toujours"]
    B --> C{La partition app1\nexiste ?}
    C -- Oui --> D["Ajouter : Démarrer app1"]
    C -- Non --> E
    D --> E["Ajouter : Flasher le firmware SD → app0 - toujours"]
    E --> F{app1 existe ?}
    F -- Oui --> G["Ajouter : Flasher le firmware SD → app1"]
    F -- Non --> H
    G --> H["Ajouter : Flasher les ressources UI SD - toujours"]
    H --> I["probe_sd_files()\nMonter la SD, vérifier la présence de esp3dfw.bin\net ui_resources.bin, démonter"]
    I --> J[draw_menu\nafficher les indicateurs FW / RES dans l'en-tête]
```

`probe_sd_files()` monte la carte SD, teste l'existence des fichiers, puis la démonte immédiatement. Les résultats (`sd_has_fw`, `sd_has_res`) pilotent les indicateurs visuels « FW » et « RES » dans la ligne d'en-tête du menu. Les conventions de nommage des fichiers SD sont documentées dans [factory_sdcard.md](factory_sdcard.md).

---

## Boucle d'événements principale

Après l'initialisation, `app_main` entre dans une boucle d'interrogation infinie. Aucune tâche RTOS supplémentaire n'est créée ; toute l'application d'usine s'exécute au sein de la seule tâche `app_main`.

```mermaid
flowchart TD
    LOOP["while (1)"] --> SNAP{"ENABLE_SNAPSHOT\ndéfini ?"}
    SNAP -- Oui --> SC["snapshot_check()\nGPIO0 / anti-rebond du bouton BOOT\n+ capture vers la carte SD"]
    SNAP -- Non --> ENC
    SC --> ENC

    ENC["encoder_read()\nnon-bloquant"] --> ENC_UP{enc > 0?}
    ENC_UP -- Oui --> MU["menu_move(-1)  défilement vers le haut"]
    ENC_UP -- Non --> ENC_DN{enc < 0?}
    ENC_DN -- Oui --> MD["menu_move(+1)  défilement vers le bas"]
    ENC_DN -- Non --> BTN
    MU --> BTN
    MD --> BTN

    BTN["button_wait_press(100 ms)\nbloquant avec délai d'attente"] --> DB["dispatch_button(btn)"]
    DB --> TCH

    TCH["touch_read()\nnon-bloquant"] --> TP{"pressed &&\n!touch_was_pressed?"}
    TP -- Non --> TWP
    TP -- Oui --> HT["touch_hint_hit_test(x, y)"]
    HT --> VB{vbtn != BTN_NONE?}
    VB -- Non --> TWP
    VB -- Oui --> VFDB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay 80 ms\ndraw_button_hints()"]
    VFDB --> DB2["dispatch_button(vbtn)"]
    DB2 --> TWP
    TWP["touch_was_pressed = touch.pressed"] --> LOOP
```

### Input Sources Unified by `dispatch_button`

All three input sources resolve to `dispatch_button(button_id_t)`:

| Input source | Condition | Maps to |
|---|---|---|
| Physical `BTN_1` | press | `menu_move(-1)` — scroll up |
| Physical `BTN_2` | press | `menu_move(+1)` — scroll down |
| Physical `BTN_3` | press | `execute_selected_action()` — confirm |
| Encoder CW step | `encoder_read() > 0` | `menu_move(-1)` |
| Encoder CCW step | `encoder_read() < 0` | `menu_move(+1)` |
| Touch BTN_1 zone | tap | `menu_move(-1)` |
| Touch BTN_2 zone | tap | `menu_move(+1)` |
| Touch BTN_3 zone | tap | `execute_selected_action()` |

On ESP32-S3 boards without physical hardware, `BUTTON_n_PIN` and `ENCODER_n_PIN` are `GPIO_NUM_NC`. The corresponding init and read calls silently no-op; touch is the only operational input.

For dispatch implementation details see [factory_input_dispatch.md](factory_input_dispatch.md).

### Touch Debounce

A rising-edge detector prevents repeat-triggering while a finger is held:

```c
touch_point_t touch = touch_read();
if (touch.pressed && !touch_was_pressed) {
    /* rising edge only — handle once per press */
    button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
    if (vbtn != BTN_NONE) {
        draw_button_hint_pressed(vbtn);
        buzzer_beep_short();
        vTaskDelay(pdMS_TO_TICKS(80));
        draw_button_hints();
        dispatch_button(vbtn);
    }
}
touch_was_pressed = touch.pressed;
```

La pause de 80 ms entre `draw_button_hint_pressed` et `dispatch_button` fournit un retour visuel de l'appui avant l'exécution de l'action.

### Stratégie de test de collision tactile

Les trois zones de boutons virtuels couvrent la partie inférieure de l'écran. Le test de collision utilise différentes stratégies de limites de colonne selon la largeur du canevas :

| Largeur du canevas | Stratégie |
|---|---|
| ≤ 320 px (portrait) | Tiers simples : `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, sinon BTN_3 |
| ≥ 480 px (paysage / grand) | Limites au point médian entre les coordonnées X réelles des centres de cercle rendus — évite un mauvais mappage des zones sur les écrans larges où un simple partage en tiers ne s'aligne pas avec les icônes rendues |

---

## Sous-système de capture facultatif

Lorsque `ENABLE_SNAPSHOT` est défini, `app_main` configure `GPIO_NUM_0` (bouton BOOT) comme entrée supplémentaire. L'appuyer à tout moment capture l'écran complet dans un fichier `.raw` numéroté sur la carte SD. Il s'agit d'une fonctionnalité de QA/débogage ; les builds de production laissent `ENABLE_SNAPSHOT` non défini.

```mermaid
flowchart LR
    GPIO0["GPIO_NUM_0 pressé"] --> SC["snapshot_check()"]
    SC --> ST["snapshot_take()"]
    ST --> MNT["sdcard_mount()"]
    MNT --> FN["snap_find_next_number()\nparcours de snap000.raw … snap999.raw"]
    FN --> GB["gfx_snapshot_begin(filepath)"]
    GB --> RD{"Clignotement\nen cours ?"}
    RD -- Oui --> RF["draw_flashing_screen()\ndraw_progress(last %)"]
    RD -- Non --> RM["draw_menu()"]
    RF --> GE["gfx_snapshot_end()\nfermer le fichier, démonter"]
    RM --> GE
```

For full detail see [factory_snapshot.md](factory_snapshot.md).

---

## SD File Naming Convention

| Path | Meaning |
|---|---|
| `/sdcard/esp3dfw.bin` | Firmware image to flash |
| `/sdcard/esp3dfw.ok` | Renamed from `.bin` after successful flash |
| `/sdcard/esp3dfw.bad` | Renamed from `.bin` after failed flash |
| `/sdcard/ui_resources.bin` | UI resources partition image |
| `/sdcard/ui_resources.ok` | Renamed after successful flash |
| `/sdcard/ui_resources.bad` | Renamed after failed flash |
| `/sdcard/snap000.raw` … | Debug screen snapshots (`ENABLE_SNAPSHOT` builds only) |

---

## Porting to a New Board

When adding a new board:

1. **Copy** the closest existing `main.c` (match on display bus type: SPI, i80, or RGB).
2. **Replace** the display include and init call (`<board>_init()`, `<board>_backlight()`).
3. **Check reset sharing:** if display and touch share a reset pin, `touch_init()` **must** follow display init (see `zx3d50ce02s_usrc_4832`).
4. **Check IO expander:** if any expander gates backlight or touch reset, add bus + expander init before display init (see `hmi43v3`).
5. **Keep `OTADATA_BACKUP_OFFSET` in sync** with the value in the main firmware's `esp444.cpp` (or `hooks.c` for bootloader-based boards). Recalculate if the new board's bootloader extends past `0xB000`.
6. **Ensure** the factory `sdkconfig` sets `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.
7. **Scale layout constants** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `BTN_CIRCLE_R`, touch column boundaries) for the target resolution. In-source comments in the existing files document the scaling ratios used.

---

## Component Dependency Graph

```mermaid
graph TD
    AM["factory_app_core_factory_app_entry\napp_main()"]

    AM --> ESPAPI["ESP-IDF\nesp_flash · esp_ota_ops\nesp_partition · esp_system"]
    AM --> FLOG["factory_logging\nfactory_log_silence_sd_stack"]
    AM --> DISP["Board display driver\nfactory_hardware_drivers"]
    AM --> GFX["factory_graphics\ngfx_init"]
    AM --> BTN["factory_buttons\nbuttons_init / button_wait_press"]
    AM --> ENC["factory_encoder\nencoder_init / encoder_read"]
    AM --> TCH["factory_touch\ntouch_init / touch_read"]
    AM --> BUZ["factory_buzzer\nbuzzer_init / buzzer_beep_short"]

    AM --> MENU["factory_menu_system\ndraw_menu / menu_move"]
    AM --> UPD["factory_update_actions\nexecute_selected_action"]
    AM --> VIS["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    AM --> SNAP["factory_snapshot\nsnapshot_check"]
    AM --> INP["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    MENU --> GFX
    UPD --> ESPAPI
    SNAP --> GFX
    INP --> MENU
    INP --> UPD

    subgraph "hmi43v3 only"
        AM --> I2C["esp_lcd I2C bus\nbus_i2c_init"]
        AM --> EXPR["TCA9554 IO expander\nio_tca9554_configure"]
    end
```
