---
title: "esp32s3_zx3d50ce02s_usrc_4832 — App d'usine : module de stockage"
---

# esp32s3_zx3d50ce02s_usrc_4832 — App d'usine : module de stockage

## Aperçu

Le sous-module **Storage** de l'application d'usine `esp32s3_zx3d50ce02s_usrc_4832` fournit l'accès à la carte SD au firmware de récupération. Il est implémenté dans un seul fichier source :

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c
```

Ses deux fonctions publiques — `sdcard_mount` et `sdcard_unmount` — constituent la seule passerelle entre l'application d'usine et le système de fichiers FAT monté sur la carte SD. Toute opération qui lit ou écrit sur la carte SD (flashage du firmware, flashage des ressources de l'interface, captures d'écran, détection des fichiers) passe par ce module.

> **Contexte parent :** voir [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) pour l'application d'usine complète, et [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) pour la configuration matérielle de la carte.

---

## Placement du module dans l'application d'usine

```mermaid
graph TD
    subgraph FactoryApp ["Application d'usine - esp32s3_zx3d50ce02s_usrc_4832"]
        MAIN["main.c\n(app_main)"]
        DISPLAY["Affichage\ngfx.c / st7796_i80.c"]
        INPUT["Entrées\nboutons / encodeur / tactile / buzzer"]
        STORAGE["★ Stockage\nsdcard.c"]
        TOOLS["Outils de dev\nflash_all.py / flash_factory.py"]
    end

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN --> DISPLAY
    MAIN --> INPUT

    STORAGE -->|"Chemin VFS /sdcard/"| ESPIDF["ESP-IDF\nesp_vfs_fat\nsdspi_host\nsdmmc_cmd"]
    ESPIDF --> SDCARD[("Carte SD\n(SPI)")]
```

---

## Architecture

### Relations entre les composants

```mermaid
graph LR
    subgraph sdcard_c ["sdcard.c"]
        MOUNT["sdcard_mount()"]
        UNMOUNT["sdcard_unmount()"]
        STATE_CARD["static sdmmc_card_t *card"]
        STATE_BUS["static bool spi_bus_inited"]
        MOUNT --> STATE_CARD
        MOUNT --> STATE_BUS
        UNMOUNT --> STATE_CARD
    end

    subgraph main_c ["main.c - callers"]
        PROBE["probe_sd_files()"]
        ACTION_FW["action_sd_update()"]
        ACTION_RES["action_sd_update_res()"]
        SNAP["snapshot_take()"]
    end

    subgraph hw_config_h ["hw_config.h - board pin constants"]
        PINS["SD_MOSI / SD_MISO\nSD_CLK / SD_CS\nSD_SPI_HOST\nSD_FREQ_KHZ\nSD_MOUNT_POINT"]
    end

    PROBE --> MOUNT
    PROBE --> UNMOUNT
    ACTION_FW --> MOUNT
    ACTION_FW --> UNMOUNT
    ACTION_RES --> MOUNT
    ACTION_RES --> UNMOUNT
    SNAP --> MOUNT

    MOUNT -->|"reads at compile time"| PINS
```

### Dépendances vis-à-vis d'ESP-IDF

| Composant ESP-IDF | Rôle |
|---|---|
| `driver/spi_common.h` | `spi_bus_initialize()` — initialise le bus SPI partagé |
| `driver/sdspi_host.h` | `sdspi_device_config_t`, adaptateur hôte SD-sur-SPI |
| `esp_vfs_fat.h` | `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` — intégration du VFS FAT |
| `sdmmc_cmd.h` | `sdmmc_card_t`, `sdmmc_card_print_info()` |
| `esp_log.h` | `ESP_LOGE` / `ESP_LOGW` pour une journalisation au niveau erreur toujours active |
| `factory_log.h` | `FACTORY_LOGD` — journalisation de débogage protégée par `FACTORY_LOG_LEVEL` |

---

## API publique

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Initialise le bus SPI (uniquement au premier appel) et monte la carte SD en tant que VFS FAT au chemin défini par `SD_MOUNT_POINT` (généralement `/sdcard`).

**Idempotent :** si le pointeur interne `card` est non-NULL, la fonction renvoie immédiatement `ESP_OK` sans remonter la carte.

**Renvoie :**
- `ESP_OK` — la carte est montée ; le chemin VFS est accessible via les appels POSIX standard (`fopen`, `fread`, `fwrite`, `fclose`, `rename`, `remove`).
- Tout code d'erreur `esp_err_t` — l'initialisation du bus SPI a échoué, ou la carte était absente / n'a pas pu être montée.

**Comportement au premier appel :**
1. Construit un `spi_bus_config_t` à partir des constantes de broches de `hw_config.h` et appelle `spi_bus_initialize()`.
2. Configure `sdspi_device_config_t` avec `SD_CS` et `SD_SPI_HOST`.
3. Définit `sdmmc_host_t.max_freq_khz = SD_FREQ_KHZ`.
4. Appelle `esp_vfs_fat_sdspi_mount()` avec `format_if_mount_failed = false`.
5. Stocke la poignée `sdmmc_card_t *` résultante.
6. Imprime éventuellement les informations de la carte sur `stdout` lorsque `FACTORY_LOG_LEVEL` est défini.

**Effets de bord :**
- Définit le drapeau au niveau du module `spi_bus_inited = true`.
- Remplit le pointeur statique `card`.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Démonte le VFS FAT et efface la poignée `sdmmc_card_t`.

**Note :** le bus SPI lui-même est **laissé volontairement initialisé** entre les cycles de démontage/remontage. Le périphérique SPI est partagé avec le pilote d'affichage TFT (`st7796_i80`), ou se trouve à côté de celui-ci ; désinitialiser le bus pourrait le gêner. Le bus est réutilisé de manière transparente lors de l'appel suivant à `sdcard_mount()`.

---

## Machine à états

```mermaid
stateDiagram-v2
    [*] --> Uninitialised : power-on\n(card=NULL, spi_bus_inited=false)

    Uninitialised --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited=true
    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\ncard != NULL
    Mounted --> Mounted : sdcard_mount() called again\nearly return ESP_OK, no-op
    Mounted --> BusReady : sdcard_unmount()\ncard=NULL, bus kept alive
    BusReady --> Mounted : sdcard_mount()\nskips spi_bus_initialize()\ncard != NULL

    Uninitialised --> Uninitialised : sdcard_mount() fails\nbus init error
    BusReady --> BusReady : sdcard_mount() fails\ncard absent or FS error
```

---

## Flux de données

### Firmware / Flash de ressources via carte SD

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORAGE as sdcard.c
    participant VFS as ESP-IDF VFS/FAT
    participant SD as SD Card (SPI)
    participant FLASH as Internal Flash (OTA / Partition)

    MAIN->>STORAGE: sdcard_mount()
    STORAGE->>VFS: spi_bus_initialize() [first call only]
    STORAGE->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
    VFS->>SD: SPI - card init + FAT parse
    VFS-->>STORAGE: ESP_OK
    STORAGE-->>MAIN: ESP_OK

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    loop read 1 KB chunks
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>SD: SPI read
        SD-->>VFS: data
        VFS-->>MAIN: read_len bytes
        MAIN->>FLASH: esp_ota_write(ota_handle, buf, read_len)
        MAIN->>MAIN: draw_progress(percent)
    end
    MAIN->>VFS: fclose(fw_file)
    MAIN->>VFS: rename("esp3dfw.bin", "esp3dfw.ok")

    MAIN->>STORAGE: sdcard_unmount()
    STORAGE->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    Note over STORAGE: SPI bus stays alive (shared with TFT)
    STORAGE-->>MAIN: void
    MAIN->>MAIN: esp_restart()
```

### Détection des fichiers au démarrage

```mermaid
sequenceDiagram
    participant MAIN as main.c (probe_sd_files)
    participant STORAGE as sdcard.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK or error

    alt mount succeeded
        MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        VFS-->>MAIN: FILE* or NULL
        Note over MAIN: sd_has_fw = (f != NULL)

        MAIN->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        VFS-->>MAIN: FILE* or NULL
        Note over MAIN: sd_has_res = (f != NULL)

        MAIN->>STORAGE: sdcard_unmount()
    end

    Note over MAIN: Menu items coloured by sd_has_fw / sd_has_res
```

### Capture d'écran vers la carte SD (`ENABLE_SNAPSHOT` facultatif)

```mermaid
sequenceDiagram
    participant MAIN as main.c (snapshot_take)
    participant STORAGE as sdcard.c
    participant GFX as gfx.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>VFS: fopen(..., "wb")

    MAIN->>GFX: draw_menu() / draw_flashing_screen()
    Note over GFX: Every gfx_flush() also writes pixels to the open .raw file

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>VFS: fclose(raw_file)

    Note over MAIN: SD stays mounted for next snapshot in this session
```

---

## Configuration matérielle

Toutes les affectations de broches et les paramètres du bus sont des constantes propres à la carte, résolues depuis `hw_config.h` à la compilation. Aucun numéro GPIO brut n'apparaît dans `sdcard.c` lui-même.

| Constante | Rôle |
|---|---|
| `SD_MOSI` | GPIO — MOSI SPI vers la carte SD |
| `SD_MISO` | GPIO — MISO SPI depuis la carte SD |
| `SD_CLK` | GPIO — horloge SPI |
| `SD_CS` | GPIO — sélection de la carte SD |
| `SD_SPI_HOST` | Index du périphérique SPI (`SPI2_HOST` ou `SPI3_HOST`) |
| `SD_FREQ_KHZ` | Fréquence d'horloge SPI maximale en kHz |
| `SD_MOUNT_POINT` | Chaîne de chemin de montage VFS, généralement `"/sdcard"` |

> Cette carte pilote le panneau d'affichage ST7796 via une interface parallèle **Intel 8080 (i80)** — et non SPI. La carte SD est le seul périphérique du bus SPI. La garde `spi_bus_inited` garantit que le bus est initialisé une seule fois.

---

## Note de conception : bus SPI partagé

`sdcard_unmount()` omet volontairement tout appel à `spi_bus_free()` :

```c
void sdcard_unmount(void)
{
    if (card) {
        esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card);
        card = NULL;
    }
    /* Keep SPI bus initialized - freeing it can interfere with TFT SPI.
     * The bus will be reused on next mount. */
    FACTORY_LOGD(TAG, "SD card unmounted");
}
```

Justification :
- `spi_bus_free()` est destructeur sur un périphérique actif qui peut être utilisé par un autre pilote.
- Maintenir le bus actif sans poignée de carte active coûte peu.
- Au remontage, `spi_bus_inited = true` est détecté et `spi_bus_initialize()` est ignoré, ce qui réutilise l'enregistrement existant du bus sans aucun coût.

---

## Détail de la configuration du montage

```c
esp_vfs_fat_sdmmc_mount_config_t mount_config = {
    .format_if_mount_failed   = false,  // Never auto-format: protects the user's firmware binary
    .max_files                = 4,      // Small ceiling: only a few files opened at a time
    .allocation_unit_size     = 0,      // Use FAT default cluster size
    .disk_status_check_enable = true,   // Detect card removal between successive mounts
};
```

`format_if_mount_failed = false` est une exigence de sécurité stricte : l'application d'usine ne doit jamais reformater une carte SD contenant le firmware de l'utilisateur ou les images de ressources de l'interface.

---

## Modes d'utilisation dans l'application d'usine

Tous les appelants suivent un schéma strict **montage → opération → démontage**. Chaque appelant doit appeler `sdcard_unmount()` avant de revenir au menu principal.

### Schéma 1 — Détection transitoire (démarrage et après échec)

```c
static void probe_sd_files(void)
{
    sd_has_fw  = false;
    sd_has_res = false;
    if (sdcard_mount() != ESP_OK) { return; }
    FILE *f;
    f = fopen(FW_FILENAME,  "rb"); if (f) { sd_has_fw  = true; fclose(f); }
    f = fopen(RES_FILENAME, "rb"); if (f) { sd_has_res = true; fclose(f); }
    sdcard_unmount();
    // result drives menu item highlighting
}
```

### Schéma 2 — Opération de flashage (action de menu initiée par l'utilisateur)

```c
// action_sd_update() / action_sd_update_res()
if (sdcard_mount() != ESP_OK) {
    show_status("No SD card!", COLOR_RED);
    return;
}
// ... open file, validate size, flash 1 KB chunks, draw progress bar ...
fclose(fw_file);
sdcard_unmount();
if (ok) { esp_restart(); } else { probe_sd_files(); draw_menu(); }
```

### Schéma 3 — Capture d'écran (`ENABLE_SNAPSHOT` facultatif)

```c
// snapshot_take() — triggered by BOOT button (GPIO0)
if (sdcard_mount() != ESP_OK) { return; }
// gfx_snapshot_begin() opens "/sdcard/snapNNN.raw"
// draw_menu() / draw_flashing_screen() writes pixels to both display and file
// gfx_snapshot_end() closes the raw file
// SD intentionally stays mounted for the next snapshot in the same session
```

> **Note :** `snapshot_take()` est le seul appelant qui ne démonte **pas** immédiatement la carte après chaque opération. La carte reste montée afin d'éviter la surcharge de renégociation SPI entre des captures consécutives au sein d'une même session de démarrage.

---

## Inventaire des fichiers de la carte SD

| Nom du fichier | Description |
|---|---|
| `esp3dfw.bin` | Binaire principal du firmware à flasher via OTA |
| `esp3dfw.ok` | Renommé depuis `esp3dfw.bin` après un flashage réussi |
| `esp3dfw.bad` | Renommé depuis `esp3dfw.bin` après un flashage échoué |
| `ui_resources.bin` | Image de la partition des ressources de l'interface (icônes, polices, palettes de thèmes) |
| `ui_resources.ok` | Renommé depuis `ui_resources.bin` après un flashage réussi |
| `ui_resources.bad` | Renommé depuis `ui_resources.bin` après un flashage échoué |
| `snapNNN.raw` | Captures d'écran brutes (480×320, RGB565), numérotées séquentiellement |

La stratégie de renommage en cas de succès / de échec permet à l'opérateur de distinguer une mise à jour réussie (`*.ok`) d'un transfert corrompu (`*.bad`) lors de l'inspection suivante de la carte.

---

## Gestion des erreurs

| Condition d'erreur | Point de détection | Comportement |
|---|---|---|
| Échec de l'initialisation du bus SPI | `sdcard_mount()` — `spi_bus_initialize()` renvoie une erreur | `ESP_LOGE`, renvoi du code d'erreur; l'appelant affiche un statut rouge sur l'écran |
| Carte absente / échec de montage | `sdcard_mount()` — `esp_vfs_fat_sdspi_mount()` renvoie une erreur | `ESP_LOGW`, renvoi du code d'erreur; les appelants conditionnent toutes les E/S de fichiers à la valeur de retour |
| Déjà montée (`card != NULL`) | `sdcard_mount()` — garde anticipée | Renvoi silencieux de `ESP_OK` — totalement idempotent |
| Fichier introuvable après un montage réussi | Appelant — `fopen()` renvoie `NULL` | `sdcard_unmount()` puis message de statut rouge sur l'écran |
| Taille de fichier invalide ou dépassant la partition | Appelant — vérification de plage avant le début de l'écriture | `sdcard_unmount()` puis message de statut rouge; l'écriture ne démarre jamais |
| Erreur de lecture en cours de flashage | Appelant — `fread()` renvoie 0 | `ok = false`; OTA annulée; binaire renommé en `*.bad`; `esp_restart()` ignoré |

---

## Relation avec les autres modules de stockage des cartes

Toutes les cartes de ce dépôt partagent la même interface à deux fonctions `sdcard_mount` / `sdcard_unmount`. La seule variation entre les cartes réside dans les affectations de broches matérielles résolues depuis le `hw_config.h` de chaque carte. Des modules de stockage fonctionnellement équivalents existent pour :

| Carte | Documentation |
|---|---|
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) |
| esp32s3_hmi43v3 | [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) |

Pour le sous-système de carte SD du firmware de production (par opposition à ce module utilisé en phase de fabrication), voir la section [Stockage et configuration](Storage_and_Configuration.md) et `main/modules/filesystem/esp3d_sd.h`.
