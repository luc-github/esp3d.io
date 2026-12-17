---
title: "pibot_pendant_v1_0_factory_app"
---

# pibot_pendant_v1_0_factory_app

## Aperçu

Le **PiBot Pendant v1.0 Factory App** est un firmware de récupération autonome qui s'exécute depuis une partition flash `factory` dédiée, complètement indépendant des partitions OTA de l'application principale. Il fournit un menu de récupération navigable au tactile et aux boutons, permettant aux utilisateurs de :

- **Démarrer** sur les partitions OTA `app0` ou `app1`
- **Flasher un firmware** depuis une carte SD (`esp3dfw.bin`) vers une partition OTA via l'API OTA ESP-IDF
- **Flasher les ressources d'interface** depuis une carte SD (`ui_resources.bin`) vers la partition `ui_resources`
- **Restaurer otadata** à partir d'une sauvegarde écrite par le bootloader, afin qu'une coupure d'alimentation pendant la récupération revienne toujours à la partition OTA précédemment active

Ce module est volontairement minimal — il utilise des pilotes C légers et autonomes (pas de LVGL, pas de framework esp3d) et communique directement avec le matériel afin de garder la partition de récupération petite et fiable.

> **Modules associés :**
> - [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) — le bootloader personnalisé qui détecte un appui long sur le bouton d'entrée en récupération, sauvegarde et efface `otadata`, puis saute vers cette application factory
> - [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) — le BSP du firmware principal (basé sur LVGL) ; il partage le même matériel, mais constitue un firmware distinct et complet

---

## Aperçu de l'architecture

```mermaid
flowchart TD
    BL["Bootloader personnalisé\n(pibot_pendant_v1_0_bootloader)"]
    FA["Application factory - app_main\npibot_pendant_v1_0_factory_app_main"]
    DISP["Couche d'affichage\npibot_pendant_v1_0_factory_app_display"]
    INPUT["Couche d'entrée\npibot_pendant_v1_0_factory_app_input"]
    STOR["Couche de stockage\npibot_pendant_v1_0_factory_app_storage"]
    TOOLS["Outils Python\npibot_pendant_v1_0_factory_app_tools"]

    BL -->|"BTN3 maintenu au démarrage :\nsauvegarde de otadata → saut"| FA
    FA --> DISP
    FA --> INPUT
    FA --> STOR
    TOOLS -.->|"déploiement via esptool\n(développement / production)"| FA
```

### Partition Layout Context

```mermaid
block-beta
    columns 1
    block:FLASH["ESP32 SPI Flash (8 MB)"]:1
        BL2["Bootloader  0x0001000"]
        BK["otadata Backup (raw)  0x000B000"]
        PT["Partition Table  0x000C000"]
        OD["otadata  0x0010000"]
        NVS["nvs"]
        APP0["app0 (ota_0)  0x0020000"]
        APP1["app1 (ota_1)"]
        RES["ui_resources"]
        FS["flashfs"]
        FAC["factory  0x07A0000"]
    end
```

La partition `factory` se trouve à l'adresse `0x7A0000` dans le layout 8 Mo. À chaque entrée en récupération, le bootloader personnalisé :
1. Lit les deux entrées `otadata` et les sauvegarde telles quelles à l'adresse `0xB000` (un secteur brut en dehors de toutes les partitions), avec le mot magique `0xAA55AA55`
2. Efface `otadata` pour empêcher le ROM de charger une application OTA avant que l'application factory ne puisse la restaurer
3. Saute vers la partition `factory`

Au démarrage, `app_main` **restaure immédiatement** `otadata` à partir de la sauvegarde avant d'initialiser le moindre matériel, afin qu'une coupure d'alimentation depuis le menu de récupération revienne toujours à la dernière partition OTA connue comme valide.

---

## Structure des sous-modules

```mermaid
graph LR
    subgraph pibot_pendant_v1_0_factory_app["Module application factory"]
        MAIN["Application principale\nmain.c\n─────────────────\nSystème de menu\nActions de flash OTA\nRestauration d'otadata\nCapture d'instantané"]
        DISP["Affichage\ngfx.c · ili9341.c\n─────────────────\nPilote SPI ILI9341\nCouche GFX logicielle\nCanal d'instantané"]
        INPUT["Pilotes d'entrée\nbuttons.c · encoder.c\ntouch.c\n─────────────────\nBoutons à anti-rebond\nEncodeur PCNT\nTactile FT6336U I²C"]
        STOR["Stockage\nsdcard.c\n─────────────────\nMontage/démontage SD SPI\nÉcriture de partition OTA"]
        TOOLS["Outils Python\nflash_all.py · flash_factory.py\ngenerate_font.py · snap2png.py\n─────────────────\nFlash · Génération de police\nConversion d'instantané"]
    end

    MAIN --> DISP
    MAIN --> INPUT
    MAIN --> STOR
```

| Sub-module | Source Files | Documentation |
|---|---|---|
| **Main Application** | `main.c`, `factory_log.h` | [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) |
| **Display** | `gfx.c`, `ili9341.c` | [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) |
| **Input Drivers** | `buttons.c`, `encoder.c`, `touch.c/h` | [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) |
| **Storage** | `sdcard.c` | [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md) |
| **Python Tools** | `flash_all.py`, `flash_factory.py`, `generate_font.py`, `snap2png.py` | [pibot_pendant_v1_0_factory_app_tools.md](pibot_pendant_v1_0_factory_app_tools.md) |

---

## Application Startup Flow

```mermaid
sequenceDiagram
    participant BL as Custom Bootloader
    participant APP as app_main
    participant FLASH as ESP Flash
    participant DISP as ILI9341 Display
    participant SD as SD Card

    BL->>FLASH: Read otadata, write backup to 0xB000 + magic 0xAA55AA55
    BL->>FLASH: Erase otadata (both sectors)
    BL->>APP: Jump to factory partition

    APP->>APP: factory_log_silence_sd_stack()
    APP->>FLASH: restore_otadata_from_backup()
    note right of FLASH: Reads 0xB000, checks magic,<br/>restores entries, erases backup
    APP->>DISP: ili9341_init() → backlight on
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init() [PCNT]
    APP->>APP: touch_init() [FT6336U I²C]
    APP->>APP: buzzer_init()
    APP->>SD: sdcard_mount() → probe FW + RES files
    APP->>DISP: draw_menu()

    loop Main Event Loop
        APP->>APP: encoder_read() → menu_move()
        APP->>APP: button_wait_press(100ms) → dispatch_button()
        APP->>APP: touch_read() → touch_hint_hit_test() → dispatch_button()
    end
```

---

## Menu de récupération

Le menu est construit dynamiquement au démarrage en fonction des partitions flash détectées et du contenu de la carte SD :

| Élément de menu | Affiché quand | Action |
|---|---|---|
| **Démarrer app0** | Toujours | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| **Démarrer app1** | La partition `app1` existe | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| **SD → app0** | Toujours | Flasher `esp3dfw.bin` depuis la carte SD vers `app0` via l'API OTA |
| **SD → app1** | La partition `app1` existe | Flasher `esp3dfw.bin` depuis la carte SD vers `app1` via l'API OTA |
| **SD → resources** | Toujours | Flasher `ui_resources.bin` depuis la carte SD vers la partition `ui_resources` |

### Modèle de navigation

```mermaid
flowchart LR
    BTN1["BTN1 ▲ Haut"] --> MoveUp["menu_move(-1)"]
    BTN2["BTN2 ▼ Bas"] --> MoveDown["menu_move(+1)"]
    BTN3["BTN3 ✓ Sélection"] --> Execute["execute_selected_action()"]
    ENC_CW["Encodeur sens horaire"] --> MoveUp
    ENC_CCW["Encodeur sens anti-horaire"] --> MoveDown
    TOUCH["Appui tactile sur la barre de boutons virtuelle"] --> HitTest["touch_hint_hit_test(x,y)"] --> Dispatch["dispatch_button(vbtn)"]
```

### SD File Lifecycle

| SD file | Purpose | On success | On failure |
|---|---|---|---|
| `esp3dfw.bin` | Firmware binary | Renamed → `esp3dfw.ok` | Renamed → `esp3dfw.bad` |
| `ui_resources.bin` | UI resource pack | Renamed → `ui_resources.ok` | Renamed → `ui_resources.bad` |

The rename approach provides a clear audit trail: after a successful flash the original file is preserved with a `.ok` extension, so re-inserting the same SD card does not accidentally trigger another flash.

---

## Key Design Decisions

### No LVGL / No esp3d Framework
The factory app uses a self-contained software GFX layer (`gfx.c`) that writes pixel rows directly to the ILI9341 over SPI polling. This keeps the factory partition small and avoids any dependency on heap-heavy LVGL task infrastructure.

### Otadata Backup/Restore Protocol
The bootloader backs up `otadata` to a raw flash sector at `0xB000` (between the bootloader end and the partition table, outside all partition entries) and marks it with magic word `0xAA55AA55`. The factory app reads this backup on startup and restores `otadata` before doing anything else. Two invariants are maintained:
- **Power-off safety:** a power cycle during recovery returns to the correct OTA partition because `otadata` is restored in the first lines of `app_main`
- **Single-restore:** after restoring, the backup sector is immediately erased so a subsequent cold boot into the factory app does not double-restore

> ⚠️ `OTADATA_BACKUP_OFFSET` (`0xB000`) must be **identical** in both `main.c` and `hooks.c`. When porting to a new board, recalculate this value for the new bootloader size and update both files together.

### Flash Safety Flag
`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` must be set in the factory `sdkconfig`. The factory app erases the `0xB000` backup sector — an address below the first partition entry — which ESP-IDF rejects by default. This is intentional: the factory app is a privileged recovery tool that manages flash directly.

### Snapshot Capture (`ENABLE_SNAPSHOT`)
When compiled with `ENABLE_SNAPSHOT`, pressing GPIO0 (the physical BOOT button) captures the current screen state to a `.raw` file on the SD card. The `gfx.c` layer writes all draw calls to both the display and the open capture file simultaneously (row-by-row as drawing happens), making it possible to capture screens mid-flash-operation. The companion Python tool `snap2png.py` converts `.raw` → `.png` for review. See [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) for file format details.

### Firmware Flashing in 1 KB Chunks
Reading and writing flash happens in 1024-byte static chunks (`uint8_t buf[1024]`). This bounds stack usage, avoids hitting SPI DMA single-transfer limits, and enables incremental progress display.

---

## Hardware Pin Mapping Reference

All pin assignments are defined in `hw_config.h` (board-specific, referenced by every driver). Key assignments for the PiBot Pendant v1.0:

| Signal Group | Pins | Driver |
|---|---|---|
| TFT SPI (ILI9341) | `TFT_MOSI`, `TFT_CLK`, `TFT_CS`, `TFT_DC`, `TFT_LED` | `ili9341.c` |
| SD card SPI | `SD_MOSI`, `SD_MISO`, `SD_CLK`, `SD_CS` | `sdcard.c` |
| Rotary encoder | `ENCODER_A_PIN`, `ENCODER_B_PIN` | `encoder.c` (PCNT) |
| Push buttons | `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | `buttons.c` (active-low, pull-up) |
| Touch I²C | `TOUCH_SDA_PIN`, `TOUCH_SCL_PIN` | `touch.c` (FT6336U, polling) |
| Buzzer | `BUZZER_PIN` | `buzzer.c` (bit-bang square wave) |
| Snapshot trigger | `GPIO_NUM_0` (BOOT button) | `main.c` (`ENABLE_SNAPSHOT` only) |

---

## Component Dependency Graph

```mermaid
graph TD
    MAIN["main.c - app_main"]
    ILI["ili9341.c\nSPI display driver"]
    GFX["gfx.c\nSoftware GFX + snapshot"]
    BTN["buttons.c\nDebounced GPIO"]
    ENC["encoder.c\nPCNT quadrature"]
    TCH["touch.c\nFT6336U I²C polling"]
    BUZ["buzzer.c\nBit-bang square wave"]
    SDC["sdcard.c\nSPI VFS FAT mount"]
    LOG["factory_log.h\nCompile-time log gate"]
    HW["hw_config.h\nPin definitions"]

    MAIN --> GFX
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC
    MAIN --> LOG
    GFX --> ILI
    ILI --> HW
    BTN --> HW
    ENC --> HW
    TCH --> HW
    BUZ --> HW
    SDC --> HW
```

---

## Documentation associée

- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Points d'accroche du bootloader personnalisé : `is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`
- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP du firmware principal : LVGL, système d'événements de contrôle complet, pile de pilotes de production
- [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) — Notes de conception de la factory et détails du layout des partitions
