---
title: "Point d'entrée de l'application d'usine (`factory_app_entry`)"
---

# Point d'entrée de l'application d'usine (`factory_app_entry`)

Le module `factory_app_entry` est le **point d'entrée de l'application** du firmware de récupération d'usine. Il implémente `app_main()` — la fonction qu'ESP-IDF appelle immédiatement après le démarrage du scheduler RTOS — pour chaque variante de carte prise en charge. Son seul rôle est de relier entre eux tous les sous-systèmes d'usine et d'exécuter la boucle interactive du menu de récupération.

Ce module est une feuille de la hiérarchie `factory_core`. Il dépend de tous les autres sous-modules d'usine mais ne contient aucune logique réutilisable qui lui soit propre ; toute la logique du menu, du flashage, de l'affichage et des entrées se trouve dans les modules frères documentés dans [factory_app.md](factory_app.md).

---

## Hiérarchie des modules

```
Factory_Application_&_Bootloader
└── factory_app
    └── factory_core
        ├── factory_app_entry          ← THIS MODULE (app_main per board)
        ├── factory_menu_system
        ├── factory_update_actions
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

---

## Variantes de carte prises en charge

Chaque carte possède son propre fichier `boards/<board>/Factory/main/main.c` qui compile en un binaire indépendant. La logique du point d'entrée est structurellement identique sur toutes les cartes ; les différences se limitent au pilote LCD, à la géométrie de l'écran et à l'initialisation facultative de l'extenseur d'E/S.

| Carte | Pilote d'affichage | Résolution logique | Matériel spécifique |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 (SPI) | 240 × 320 portrait | — |
| `esp32_3248s035c` | ST7796 (SPI) | 320 × 480 portrait | — |
| `esp32_3248s035r` | ST7796 (SPI) | 320 × 480 portrait | — |
| `esp32s3_4827s043c` | ILI9485 (SPI) | 272 × 480 (verre tourné) | — |
| `esp32s3_8048s043c` | ST7262 (RGB) | 480 × 272 (verre tourné) | — |
| `esp32s3_8048s050c` | ST7262 (RGB) | 480 × 272 (verre tourné) | — |
| `esp32s3_8048s070c` | ST7262 (RGB) | 480 × 272 (verre tourné) | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | 800 × 480 | **Extenseur d'E/S CH422G** (SD_CS via EXIO3) |
| `esp32s3_bzm_tft35_gt911` | ST7796 (SPI) | 320 × 480 portrait | — |
| `esp32s3_hmi43v3` | RM68120 (I80) | variable | Bus parallèle I80 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 (I80) | variable | Bus parallèle I80 |
| `pibot_pendant_v1_0` | ILI9341 (SPI) | 240 × 320 portrait | Boutons physiques + encodeur + potentiomètre |

---

## Comment l'application d'usine est démarrée

L'application de récupération d'usine s'exécute depuis la **partition d'usine** d'ESP-IDF — une région flash dédiée, distincte de `app0`/`app1`. Il existe deux mécanismes d'entrée :

```mermaid
flowchart LR
    A([Mise sous tension / Réinitialisation])
    A --> B{Bootloader personnalisé\nprésent ?}

    B -- "Oui (pibot_pendant_v1_0)" --> C[Hook du bootloader\nvérifie le bouton physique]
    C -- Bouton maintenu --> D[Le bootloader efface l'otadata\n→ l'usine devient le démarrage par défaut]
    C -- Bouton non maintenu --> E[Démarrage normal\n→ firmware principal]

    B -- "Non (toutes les autres cartes)" --> E

    E --> F[Firmware principal en cours d'exécution]
    F -- "L'utilisateur envoie [ESP444]FACTORY" --> G["esp444.cpp:\n1. Sauvegarde de l'otadata → 0xB000\n2. Définit l'usine comme partition de démarrage\n3. esp_restart()"]
    G --> H

    D --> H([app_main de l'application d'usine démarre])
```

> **Invariant principal :** Le firmware principal sauvegarde toujours l'`otadata` actuel à l'offset flash `0xB000` *avant* de basculer la partition de démarrage vers l'usine. Cela garantit qu'un cycle d'alimentation depuis l'intérieur du mode recovery revient au slot OTA correct, et non pas seulement à `app0`.

---

## Sauvegarde / restauration des données OTA

L'une des premières actions de `app_main()` — avant l'affichage, avant toute interaction utilisateur — est `restore_otadata_from_backup()`. Cette fonction lit et écrit directement la flash brute à l'aide des API `esp_flash_*`.

### Disposition de la flash

```
0x0000  ┌──────────────────────────────┐
        │ Bootloader                   │
        │     ...                      │
0xB000  ├──────────────────────────────┤  ← OTADATA_BACKUP_OFFSET (4 KB sector)
        │ [0x00 – 0x1F] OTA Entry 1   │  (32 bytes)
        │ [0x20 – 0x3F] OTA Entry 2   │  (32 bytes)
        │ [0x40 – 0x43] BACKUP_MAGIC  │  = 0xAA55AA55
        │     ...                      │
0xC000  ├──────────────────────────────┤  Partition table
0xD000  ├──────────────────────────────┤  NVS
        │     ...                      │
0x10000 ├──────────────────────────────┤  ← OTADATA_OFFSET
        │ OTA data sector 0 (4 KB)     │  slot 0 descriptor
0x11000 ├──────────────────────────────┤
        │ OTA data sector 1 (4 KB)     │  slot 1 descriptor
        │     ...                      │
```

### Logique de décision de restauration

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{Read magic at\n0xB040}
    B -- "≠ 0xAA55AA55" --> C([No valid backup - return false])
    B -- "== 0xAA55AA55" --> D[Read Entry1 from 0xB000\nRead Entry2 from 0xB020]
    D --> E{Both entries\nall 0xFF?}
    E -- Yes --> F[Skip write - flash already clean]
    E -- No --> G[Erase otadata sectors\n0x10000 and 0x11000]
    G --> H[Write Entry1 → 0x10000\nWrite Entry2 → 0x11000]
    H --> F
    F --> I[Erase backup sector 0xB000\nso it cannot retrigger]
    I --> J([return true])
```

> **⚠ NOTE DE PORTAGE :** `OTADATA_BACKUP_OFFSET` (`0xB000`) doit être aligné sur 4 KB et se situer après le bootloader et avant la table de partitions. Cette valeur **doit correspondre exactement** à la constante utilisée dans le `esp444.cpp` du firmware principal. Le `sdkconfig` d'usine doit inclure `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` car ce secteur se trouve sous la première partition utilisateur.

### Référence des constantes OTA

Toutes les cartes partagent les mêmes valeurs. Elles doivent rester synchronisées avec `esp444.cpp` :

| Constante | Valeur | Description |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse flash de la partition de données OTA active |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Taille d'un secteur de données OTA (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Taille d'un descripteur de slot OTA (octets) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse flash du secteur de sauvegarde |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage dans le secteur de sauvegarde où se trouve le mot magique |
| `BACKUP_MAGIC` | `0xAA55AA55` | Mot magique confirmant l'existence d'une sauvegarde valide |

---

## Séquence d'initialisation

`app_main()` effectue une initialisation stricte et ordonnée. La séquence est structurellement identique sur toutes les cartes ; les appels de pilote propres à la carte apparaissent à l'étape d'initialisation de l'affichage.

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant Entry as app_main()
    participant Flash as esp_flash / API OTA
    participant LCD as Pilote LCD de la carte
    participant GFX as Couche gfx
    participant HW as Boutons / Encodeur / Touches / Buzzer
    participant IO as Extenseur d'E/S CH422G
    participant SD as Carte SD / Menu

    RTOS->>Entry: app_main() est appelée
    Entry->>Entry: factory_log_silence_sd_stack()
    Note over Entry,Flash: Doit être en premier - protège l'otadata avant toute autre action
    Entry->>Flash: restore_otadata_from_backup()
    Flash-->>Entry: sauvegarde restaurée (ou absente - les deux cas sont sûrs)
    Entry->>LCD: <board>_init()
    Note over Entry,LCD: abort() si cela retourne != ESP_OK
    Entry->>LCD: <board>_backlight(true)
    Entry->>GFX: gfx_init()
    Entry->>HW: buttons_init()
    Entry->>HW: encoder_init()
    Entry->>HW: touch_init()
    opt La carte nécessite un extenseur d'E/S (esp32s3_8048_touch_lcd_7)
        Entry->>IO: io_ch422g_configure()
        Note over Entry,IO: Doit s'exécuter après touch_init() (bus I2C) et avant l'accès à la SD
    end
    Entry->>HW: buzzer_init()
    Entry->>Flash: esp_partition_find_first(APP, "app1")
    Entry->>SD: probe_sd_files()
    Entry->>SD: draw_menu()
    opt ENABLE_SNAPSHOT défini
        Entry->>HW: gpio_config(GPIO_NUM_0) - bouton BOOT comme déclencheur de capture
    end
    Entry->>Entry: entre dans la boucle d'événements infinie
```

---

## Résumé du flux de démarrage

```mermaid
flowchart TD
    Start([ESP-IDF calls app_main]) --> SilenceLog[Silence SD stack logs]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> InitLCD[board_init - LCD init + backlight on]
    InitLCD --> Abort{Init OK?}
    Abort -- No --> Die["delay 200 ms → abort()"]
    Abort -- Yes --> InitGFX[gfx_init]
    InitGFX --> InitInput["buttons_init\nencoder_init\ntouch_init"]
    InitInput --> InitIO["io_ch422g_configure()\nif board requires it"]
    InitIO --> InitBuzz[buzzer_init]
    InitBuzz --> DetectParts["esp_partition_find_first('app1')\n→ has_app1 flag"]
    DetectParts --> BuildMenu[Build menu_items array]
    BuildMenu --> ProbeSD[probe_sd_files]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config(GPIO_NUM_0)\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Main event loop - infinite])
```

---

## Boucle d'événements principale

Après l'initialisation, `app_main()` entre dans une boucle d'interrogation infinie. Aucune tâche RTOS supplémentaire n'est créée ; toute l'application d'usine s'exécute au sein de la seule tâche `app_main`.

```mermaid
flowchart TD
    L([Début de la boucle]) --> S{ENABLE_SNAPSHOT?}
    S -- Oui --> SC["snapshot_check()\nAnti-rebond GPIO0 + capture brute vers la SD"]
    S -- Non --> ENC
    SC --> ENC["encoder_read() - non bloquant"]
    ENC -- CW > 0 --> MU["menu_move(-1)  ↑"]
    ENC -- CCW < 0 --> MD["menu_move(+1)  ↓"]
    ENC -- 0 --> BTN
    MU --> BTN
    MD --> BTN
    BTN["button_wait_press(100 ms)"] -- "BTN_1 / BTN_2 / BTN_3" --> DISP["dispatch_button(btn)"]
    BTN -- BTN_NONE --> TCH
    DISP --> TCH
    TCH["touch_read() - non bloquant"] -- "pressed && !was_pressed" --> HIT["touch_hint_hit_test(x, y)"]
    TCH -- aucune nouvelle pression --> DONE
    HIT -- BTN_NONE --> DONE
    HIT -- vbtn --> FB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FB --> VD["dispatch_button(vbtn)"]
    VD --> DONE[Mettre à jour touch_was_pressed]
    DONE --> L
```

### Sources d'entrée et délais

| Source | Méthode d'interrogation | Latence max |
|---|---|---|
| Bouton BOOT (instantané uniquement) | Lecture GPIO directe + rebond logiciel | ~50 ms |
| Encodeur rotatif | `encoder_read()` non bloquant | < 1 ms |
| Boutons physiques | `button_wait_press(100 ms)` bloquant | 100 ms |
| Écran tactile (boutons virtuels) | `touch_read()` non bloquant + test de collision | < 1 ms |

> Les cartes sans boutons physiques ni encodeur appellent quand même `buttons_init()` / `encoder_init()` avec toutes les broches configurées en `GPIO_NUM_NC`, ce qui rend ces appels sans effet en toute sécurité. Cela conserve `app_main()` structurellement identique d'une famille de cartes à l'autre.

---

## Distribution des boutons

Toutes les sources d'entrée passent par un unique appel à `dispatch_button()` qui associe un identifiant de bouton logique à une action de menu :

```mermaid
flowchart LR
    EncCW["Encoder CW → BTN_1"] --> DB["dispatch_button(btn)"]
    EncCCW["Encoder CCW → BTN_2"] --> DB
    PhysBtns["Physical BTN_1 / BTN_2 / BTN_3"] --> DB
    Touch["Touch → hit-test → vbtn"] --> DB

    DB -- BTN_1 --> MU["menu_move(-1)  ↑"]
    DB -- BTN_2 --> MD["menu_move(+1)  ↓"]
    DB -- BTN_3 --> EA["execute_selected_action()"]
    EA --> UpdateActions["factory_update_actions"]
```

Voir [factory_app.md](factory_app.md) → `factory_input_dispatch` et `factory_update_actions` pour la logique des actions en aval.

---

## Construction du menu

La liste des éléments du menu est construite dynamiquement dans `app_main()` en fonction du matériel détecté (OTA à deux slots ou à un seul slot) et des résultats de l'exploration de la carte SD :

```mermaid
flowchart TD
    A([Début de la construction du menu]) --> B["Toujours ajouter : Démarrer app0"]
    B --> C{Partition app1\nexistante ?}
    C -- Oui --> D["Ajouter : Démarrer app1"]
    C -- Non --> E
    D --> E["Toujours ajouter : Flasher le firmware depuis la SD → app0"]
    E --> F{app1 existe ?}
    F -- Oui --> G["Ajouter : Flasher le firmware depuis la SD → app1"]
    F -- Non --> H
    G --> H["Toujours ajouter : Flasher les ressources d'interface depuis la SD"]
    H --> I["probe_sd_files()\n→ définit les indicateurs fw_found / res_found"]
    I --> J["draw_menu() - affiche l'écran complet"]
```

Les indicateurs de présence des fichiers sur la SD (`FW` / `RES`) apparaissent dans l'en-tête du menu. Ils sont réévalués chaque fois que la carte SD est remontée (par exemple après une tentative de flashage échouée).

---

## Différences spécifiques aux cartes

### Initialisation du pilote LCD

Chaque carte appelle une paire de pilotes différente au démarrage :

| Groupe de cartes | Appel `_init()` | Type de bus |
|---|---|---|
| `esp32_2432s028r`, `pibot_pendant_v1_0` | `ili9341_init()` | SPI |
| `esp32_3248s035c/r`, `esp32s3_bzm_tft35_gt911` | `st7796_init()` | SPI |
| `esp32s3_4827s043c` | `ili9485_init()` | SPI |
| `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7` | `st7262_init()` | Parallèle RGB |
| `esp32s3_hmi43v3` | Init RM68120 | Parallèle I80 |
| `esp32s3_zx3d50ce02s_usrc_4832` | Init ST7796 I80 | Parallèle I80 |

Si `<board>_init()` renvoie autre chose que `ESP_OK`, `app_main()` journalise l'erreur, attend 200 ms que le tampon UART se vide, puis appelle `abort()`. Il n'existe aucune voie de récupération en cas d'échec d'affichage dans l'application factory.

### Extenseur d'E/S CH422G (uniquement `esp32s3_8048_touch_lcd_7`)

Cette carte achemine SD_CS par l'intermédiaire d'un extenseur d'E/S I2C CH422G (EXIO3). Le `app_main()` de la factory doit appeler `io_ch422g_configure()` **après** `touch_init()` (qui active le bus I2C partagé) et **avant** le premier accès à la SD via `probe_sd_files()`. Le masque de bits `CH422G_INITIAL_OUTPUT` (`0x2E & ~(1<<3)`) doit correspondre exactement à celui de `board_init.c` dans le firmware principal afin d'éviter les conflits de bus.

### Stratégie de test de collision tactile

Les trois cercles de boutons virtuels (BTN_1 = ↑, BTN_2 = ↓, BTN_3 = ✓) sont dessinés en bas de l'écran. Le test de collision divise la zone tactile en zones :

| Largeur d'écran | Stratégie |
|---|---|
| ≤ 320 px (portrait) | Tiers simples : `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, sinon BTN_3 |
| ≥ 480 px (paysage / grand) | Limites au point médian entre les coordonnées X réelles des centres des boutons — évite un mapping erroné des zones sur les écrans larges, où un simple partage en tiers ne s'alignerait pas avec les cercles affichés |

### Constantes de mise à l'échelle de la disposition

Les constantes de rendu sont mises à l'échelle pour chaque carte afin de maintenir des proportions cohérentes selon la taille de l'écran :

| Carte / Résolution logique | Taille de police | `BTN_CIRCLE_R` | `MENU_START_Y` | `MENU_ITEM_H` |
|---|---|---|---|---|
| 240 × 320 (ILI9341) | 8 × 16 | 20 | par défaut | par défaut |
| 320 × 480 (ST7796 SPI) | 11 × 21 (×4/3) | 27 | 111 | 40 |
| 272 × 480 (ILI9485) | 8 × 16 | 22 | 94 | 34 |
| 480 × 272 / 800 × 480 (ST7262) | 12 × 24 | 30 | spécifique à la carte | spécifique à la carte |

---

## Constantes de chemins de fichiers SD

| Constante | Chemin | État |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Entrée : binaire firmware à flasher |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Renommé après un flashage réussi |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Renommé après un flashage échoué |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Entrée : binaire des ressources d'interface |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Renommé après un flashage réussi |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Renommé après un flashage échoué |

---

## Graphe de dépendance des composants

```mermaid
graph TD
    Entry["factory_app_entry\napp_main()"]

    Entry --> FLog["factory_logging\nfactory_log_silence_sd_stack"]
    Entry --> OTA["ESP-IDF esp_flash / esp_ota_ops\nrestore_otadata_from_backup"]
    Entry --> LCD["Pilotes LCD de la carte\nboard_init / board_backlight"]
    Entry --> GFX["factory_graphics\ngfx_init"]
    Entry --> Btn["factory_buttons\nbuttons_init / button_wait_press"]
    Entry --> Enc["factory_encoder\nencoder_init / encoder_read"]
    Entry --> Tch["factory_touch\ntouch_init / touch_read"]
    Entry --> Buz["factory_buzzer\nbuzzer_init / buzzer_beep_short"]
    Entry --> IOExp["Pilote BSP CH422G\nio_ch422g_configure\nspécifique à la carte uniquement"]

    Entry --> Menu["factory_menu_system\ndraw_menu / menu_move"]
    Entry --> Upd["factory_update_actions\nexecute_selected_action"]
    Entry --> Vis["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    Entry --> Snap["factory_snapshot\nsnapshot_check"]
    Entry --> Inp["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    Menu --> GFX
    Upd --> OTA
    Snap --> GFX
    Inp --> Menu
    Inp --> Upd
```

---

## Documentation associée

| Document | Relation |
|---|---|
| [factory_app.md](factory_app.md) | Module parent — décrit le périmètre complet de l'application factory et tous les sous-modules frères |
| [docs/Factory/](Factory/) | Notes de conception complémentaires de l'application factory et intégration du bootloader |
| [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | S'oppose au modèle d'écrans LVGL du firmware principal ; la factory utilise du GFX bare-metal sans LVGL |
| [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Disposition des partitions et stratégie d'emplacements OTA sur lesquelles repose le mécanisme de sauvegarde/restauration |
| [docs/hardware/pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | Câblage physique des boutons et de l'encodeur pour `pibot_pendant_v1_0` |
