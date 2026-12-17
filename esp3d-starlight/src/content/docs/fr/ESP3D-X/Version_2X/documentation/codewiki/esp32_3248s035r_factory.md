---
title: "esp32_3248s035r_factory"
---

# esp32_3248s035r_factory

## Aperçu

Le module `esp32_3248s035r_factory` est l'**application de la partition d'usine/secours** pour la carte ESP32-3248S035R — une carte d'affichage 3,5″ 320×480 avec un **écran tactile résistif XPT2046** (le suffixe `-r` la distingue de la variante capacitive `-c`). Elle s'exécute comme une application C ESP-IDF indépendante et autonome, sans dépendance à LVGL, occupe le slot OTA `factory` dans la flash et fournit un menu de secours navigable au tactile.

L'application de secours est accessible exclusivement via un **déclencheur logiciel** depuis le firmware principal (commande `[ESP444]FACTORY`). Contrairement à la carte [pibot_pendant_v1_0](pibot_pendant_v1_0_factory_app.md), l'ESP32-3248S035R n'a **aucun bouton physique maintenu au démarrage**, il n'y a donc aucun hook personnalisé de bootloader. Le firmware principal sauvegarde `otadata` avant de changer de partition, et l'application d'usine la restaure au démarrage.

Ses quatre responsabilités principales sont :

1. **Restaurer le pointeur OTA** au démarrage, afin qu'une coupure d'alimentation depuis le mode secours revienne toujours à la partition d'application correcte.
2. **Flasher le firmware** (`esp3dfw.bin`) depuis la carte SD vers `app0` ou `app1`.
3. **Flasher les ressources d'interface** (`ui_resources.bin`) depuis la carte SD vers la partition `ui_resources`.
4. **Sélection de la partition de démarrage** — basculer manuellement entre `app0` et `app1`.

---

## Architecture

```mermaid
graph TD
    subgraph "Disposition de la flash ESP32"
        BL["Bootloader\n0x1000"]
        PT["Table de partitions\n0xC000"]
        BACKUP["Secteur de sauvegarde OTA\n0xB000"]
        OTA["otadata\n0x10000"]
        FACTORY["partition factory\n(cette application)"]
        APP0["app0"]
        APP1["app1 (facultatif)"]
        UIRES["ui_resources"]
    end

    subgraph "Application esp32_3248s035r_factory"
        MAIN["main.c\napp_main()"]
        GFX["gfx.c\nGraphismes minimaux"]
        ST7796["st7796.c\nPilote TFT SPI"]
        TOUCH["touch.c\nPilote XPT2046"]
        BTN["buttons.c\nBoutons GPIO"]
        ENC["encoder.c\nEncodeur PCNT"]
        BUZ["buzzer.c\nBuzzer bit-bang"]
        SD["sdcard.c\nMontage SD SPI"]
        LOG["factory_log.h\nGestion du débogage"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> ST7796

    MAIN -->|"restaurer otadata"| BACKUP
    MAIN -->|"écrire le firmware"| APP0
    MAIN -->|"écrire le firmware"| APP1
    MAIN -->|"écrire les ressources"| UIRES
    MAIN -->|"définir la partition de démarrage"| OTA
```

### Décisions architecturales clés

| Décision | Justification |
|---|---|
| Aucune dépendance à LVGL | Le mode secours doit démarrer même si le firmware principal ou la partition `ui_resources` est corrompu. L'indépendance totale est obligatoire. |
| Bus SPI partagé (affichage + tactile) | Le XPT2046 est câblé sur le même bus SPI matériel que le ST7796 sur cette carte, avec sa propre broche CS. Le pilote d'usine reproduit exactement le câblage du firmware principal. |
| Toutes les broches périphériques valent `GPIO_NUM_NC` par défaut | Les chemins de code des boutons, de l'encodeur et du buzzer sont identiques à pibot_pendant_v1_0. Les gardes sur `GPIO_IS_VALID_GPIO()` rendent ces sous-systèmes inactifs en silence, sans accumulation de `#ifdef`. |
| Secteur de sauvegarde des données OTA à `0xB000` | Sous la table de partitions (0xC000), aligné sur 4 Ko, sans chevauchement de partition. Nécessite `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` car ESP-IDF refuse par défaut les écritures situées sous la table de partitions. |
| Navigation uniquement au tactile | Des boutons virtuels Haut/Bas/OK sont dessinés en bas de l'écran; `touch_hint_hit_test()` associe des colonnes de toucher pleine largeur à des identifiants de bouton, ce qui les rend faciles à toucher sur le petit écran. |

---

## Graphe de dépendance des composants

```mermaid
graph LR
    subgraph "Couche application"
        MAIN["main.c"]
    end

    subgraph "Couche interface"
        GFX["gfx.c\nPrimitives de dessin\nCapture"]
        ST7796["st7796.c\nPilote SPI ST7796\nContrôle du rétroéclairage"]
        FONT["font11x21\n(bitmap intégrée)"]
    end

    subgraph "Couche entrées"
        TOUCH["touch.c\nInterrogation XPT2046\n(SPI partagé)"]
        BTN["buttons.c\nGPIO + anti-rebond\n(NC sur cette carte)"]
        ENC["encoder.c\nQuadrature PCNT\n(NC sur cette carte)"]
    end

    subgraph "Couche périphériques"
        BUZ["buzzer.c\nOnde carrée en bit-bang\n(NC sur cette carte)"]
        SD["sdcard.c\nVFS FAT / SPI"]
    end

    subgraph "Support"
        LOG["factory_log.h\nVerrou de journalisation à la compilation"]
        HW["hw_config.h\nConstantes de broches et d'étalonnage"]
    end

    subgraph "Services ESP-IDF"
        OTA_API["esp_ota_ops\nesp_partition\nesp_flash"]
        SPI["Pilote spi_master"]
        GPIO["Pilote gpio"]
        PCNT["Pilote pulse_cnt"]
        VFS["esp_vfs_fat / sdmmc"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> OTA_API

    GFX --> ST7796
    GFX --> FONT

    ST7796 --> SPI
    ST7796 --> GPIO
    ST7796 --> HW

    TOUCH --> SPI
    TOUCH --> HW

    BTN --> GPIO
    BTN --> HW

    ENC --> PCNT
    ENC --> GPIO
    ENC --> HW

    BUZ --> GPIO
    BUZ --> HW

    SD --> VFS
    SD --> SPI
    SD --> HW
```

---

## Structure des fichiers

```
boards/esp32_3248s035r/Factory/main/
├── main.c            ← Recovery menu, OTA logic, input dispatch
├── st7796.c          ← ST7796 SPI display driver (standalone, no esp_lcd)
├── gfx.c             ← Minimal graphics: fill, lines, text, snapshot
├── touch.c           ← XPT2046 resistive touch (shared SPI bus)
├── touch.h           ← touch_point_t struct, API declarations
├── buttons.c         ← GPIO button driver with debounce
├── encoder.c         ← PCNT-based rotary encoder
├── buzzer.c          ← Bit-bang buzzer (short feedback beep)
├── sdcard.c          ← SPI SD card VFS FAT mount/unmount
└── factory_log.h     ← Compile-time debug log gate (FACTORY_LOGD)
```

---

## Composants du module

### `main.c` — Application de secours

L'application de plus haut niveau. Elle orchestre la séquence de démarrage, construit le menu, pilote la boucle d'entrée principale et implémente toutes les opérations de flash.

#### Séquence de démarrage

```mermaid
flowchart TD
    START(["app_main()"])
    SIL["factory_log_silence_sd_stack()\nDésactive les balises de log SD/FAT à l'exécution"]
    RESTORE["restore_otadata_from_backup()\nVérifie la valeur magic à 0xB000+0x40"]
    DISP["st7796_init()\nst7796_backlight(true)"]
    INPUTS["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PROBE_PART["Sonder la table de partitions\n(drapeau has_app1)"]
    PROBE_SD["probe_sd_files()\nMonter la SD, vérifier esp3dfw.bin\net ui_resources.bin"]
    BUILD_MENU["Construire menu_items[]\nDessiner le menu initial"]
    SNAP_GPIO["ENABLE_SNAPSHOT uniquement :\nConfigure GPIO0 comme déclencheur de capture"]
    LOOP(["Boucle principale d'entrées"])

    START --> SIL --> RESTORE --> DISP --> INPUTS --> PROBE_PART --> PROBE_SD --> BUILD_MENU --> SNAP_GPIO --> LOOP
```

**Restauration des données OTA** (`restore_otadata_from_backup`) : lit le mot magique `0xAA55AA55` à l'offset `+0x40` à l'intérieur du secteur de sauvegarde situé à `0xB000`. S'il est trouvé, il recopie les deux entrées `otadata` de 32 octets vers `0x10000` (en effaçant d'abord ces secteurs), puis efface le secteur de sauvegarde. Cela s'exécute avant l'initialisation de l'affichage — même un échec d'affichage après la restauration laisse la flash dans un état cohérent.

#### Système de menu

Le menu est un tableau statique de structures `menu_item_t` construit au démarrage. Les éléments sont ajoutés conditionnellement en fonction de la carte des partitions et du contenu de la carte SD détectés au démarrage :

| Élément de menu | Condition | Action |
|---|---|---|
| Boot app0 | toujours | `MENU_ACTION_BOOT_APP0` |
| Boot app1 | partition `app1` présente dans la flash | `MENU_ACTION_BOOT_APP1` |
| SD → app0 | toujours | `MENU_ACTION_SD_UPDATE_APP0` |
| SD → app1 | partition `app1` présente dans la flash | `MENU_ACTION_SD_UPDATE_APP1` |
| SD → resources | toujours | `MENU_ACTION_SD_UPDATE_RES` |

La navigation appelle `menu_move(±1)`, qui boucle aux limites de la liste. L'élément sélectionné est mis en évidence par un cadre bleu (`MENU_HIGHLIGHT`) et un texte bleu vif (`MENU_HIGHLIGHT_TXT`). Les indicateurs de fichiers SD (`FW` / `RES`) apparaissent dans la zone d'en-tête.

#### Distribution des entrées

Les trois sources d'entrée convergent vers un unique appel à `dispatch_button()` :

```mermaid
flowchart LR
    BUTTONS["button_wait_press(100ms)\n(sans effet : broches NC)"] --> DISPATCH
    ENCODER["encoder_read()\n(sans effet : broches NC)"] -->|"enc>0 → BTN_1\nenc<0 → BTN_2"| DISPATCH
    TOUCH["touch_read()\n+ touch_hint_hit_test()"] --> DISPATCH

    DISPATCH["dispatch_button(btn_id)"]
    DISPATCH -->|"BTN_1"| UP["menu_move(-1)\nHaut"]
    DISPATCH -->|"BTN_2"| DOWN["menu_move(+1)\nBas"]
    DISPATCH -->|"BTN_3"| EXEC["execute_selected_action()"]
```

**Retour tactile** : au toucher, `draw_button_hint_pressed(vbtn)` recolore le cercle en violet, `buzzer_beep_short()` fournit un retour sonore (inactif ici), un délai de 80 ms donne un temps de perception visuelle, puis `draw_button_hints()` redessine la barre avec les couleurs normales avant que `dispatch_button()` n'exécute l'action.

#### Machine à états du flashage du firmware

```mermaid
stateDiagram-v2
    [*] --> Mount: action_sd_update(label)
    Mount --> OpenFile: sdcard_mount() OK
    Mount --> ErrorSD: Échec du montage
    OpenFile --> ValidateSize: fopen /sdcard/esp3dfw.bin
    OpenFile --> ErrorNoFile: Fichier introuvable
    ValidateSize --> DrawFlashing: 0 < size ≤ partition.size
    ValidateSize --> ErrorSize: Taille invalide
    DrawFlashing --> OtaBegin: draw_flashing_screen()
    OtaBegin --> WriteLoop: esp_ota_begin()
    OtaBegin --> ErrorOta: Échec de begin
    WriteLoop --> WriteLoop: fread(1024B) → esp_ota_write\ndraw_progress(%)
    WriteLoop --> OtaEnd: written == fw_size
    WriteLoop --> ErrorWrite: Erreur E/S
    OtaEnd --> SetBoot: esp_ota_end()
    SetBoot --> Rename: set_boot_partition()\nrename → esp3dfw.ok
    Rename --> Reboot: vTaskDelay(2s)\nesp_restart()
    ErrorSD --> [*]: show_status red
    ErrorNoFile --> [*]: show_status red
    ErrorSize --> [*]: show_status red
    ErrorOta --> [*]: show_status red
    ErrorWrite --> AbortOta: esp_ota_abort()\nrename → esp3dfw.bad
    AbortOta --> [*]: draw_menu()
```

Le flashage des ressources (`action_sd_update_res`) suit le même schéma en utilisant `esp_partition_erase_range` + `esp_partition_write` au lieu de l'API OTA, en ciblant par son nom la partition de données `ui_resources`. Les deux opérations renomment le fichier source sur la carte SD une fois terminées : `.bin` → `.ok` (succès) ou `.bin` → `.bad` (échec).

#### Disposition de l'écran (320×480 portrait)

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════╗    │
│  ║    Recovery vX.Y.Z          ║    │  title at y=13
│  ╚══════════════════════════════╝    │
│  ─────────────────────────────────  │  y=40
│  Active: app0                        │  y=53
│  SD: FW  RES                         │  y=81
│  ─────────────────────────────────  │  y=104
│                                      │
│  ┌──────────────────────────────┐   │  MENU_START_Y=111
│  │ ▶  Boot app0                 │   │  item height=40px
│  └──────────────────────────────┘   │
│     SD -> app0                       │
│     SD -> resources                  │
│  ─────────────────────────────────  │  STATUS_Y-7
│        Power off to cancel           │  STATUS_Y (or status msg)
│  ─────────────────────────────────  │  BTN_HINT_BASE_Y
│   ⬆ (Up)    ⬇ (Down)    ✓ (OK)    │  virtual touch buttons
└──────────────────────────────────────┘  y=480
```

Police : bitmap embarqué 11×21 px (`font11x21`). Les cercles des boutons virtuels ont un rayon de 27 px, mais les zones de toucher couvrent la **pleine largeur en trois colonnes égales** (~107 px chacune) pour faciliter la visée au doigt.

#### Fonctionnalité Snapshot (`ENABLE_SNAPSHOT`)

Lors de la compilation avec `ENABLE_SNAPSHOT`, appuyer sur le bouton BOOT (GPIO0) déclenche une capture brute de l'écran vers la carte SD. `gfx_snapshot_begin(filepath)` ouvre le fichier et écrit un en-tête de 8 octets (largeur + hauteur en uint32 little-endian), pré-rempli de noir. Tous les appels `gfx_flush()` suivants écrivent les données de pixels (permutées d'octets pour retrouver le RGB565 natif) dans le fichier, en parallèle de l'affichage. `gfx_snapshot_end()` ferme le fichier. Les fichiers sont nommés `snap000.raw`, `snap001.raw`, etc., et peuvent être convertis en PNG avec `tools/images_converter/raw2png.py`.

---

### `st7796.c` — Pilote d'affichage SPI ST7796

Un pilote maître SPI autonome et minimal pour le contrôleur TFT ST7796. Il **n'utilise** pas `esp_lcd` ni aucune journalisation ESP3D — volontairement autonome afin que l'application d'usine n'ait aucune dépendance vis-à-vis des composants du firmware principal.

| Fonction | Description |
|---|---|
| `st7796_init()` | Libère et réinitialise le bus SPI (TFT_HOST), attache le périphérique, réinitialisation matérielle via la broche RST, envoie la séquence d'init : sleep-out, MADCTL, format de pixel 0x55, réglage gamma |
| `st7796_backlight(bool on)` | Place la GPIO `TFT_LED` à l'état haut (activé) ou bas (désactivé) |
| `st7796_flush(x0,y0,x1,y1,data,len)` | Définit les fenêtres d'adresse de colonne (0x2A) et de ligne (0x2B), envoie les données de pixel 0x2C en blocs DMA de 4096 octets |
| `lcd_cmd(uint8_t cmd)` | Met DC à l'état bas, transmet une commande d'un octet en polling SPI |
| `lcd_data(uint8_t *data, int len)` | Met DC à l'état haut, transmet N octets en polling SPI |
| `lcd_data_byte(uint8_t val)` | Enveloppe commode pour un seul octet de `lcd_data` |

**Correspondance d'orientation MADCTL** : La carte nécessite MADCTL `0x88` (portrait, miroir-Y uniquement). La séquence d'init choisit dans un `rotation_map[]` à 4 entrées indexé par `SCREEN_ROTATION` provenant de `hw_config.h`. Cela correspond à la correction du BSP principal : `esp_lcd_panel_mirror(handle, false, true)` appliqué après `st7796_spi_configure()`.

**Nettoyage du bus SPI à la réentrée** : `spi_bus_free(TFT_HOST)` est appelé avant `spi_bus_initialize()` pour écarter l'état laissé par l'image firmware précédente. C'est sans danger si le bus n'a jamais été initialisé.

> **Voir aussi :** [`display_spi_drivers.md`](display_spi_drivers.md) pour le pilote fournisseur partagé `disp_st7796` utilisé par le firmware principal. La séquence d'init du pilote d'usine est dérivée de cette source mais réimplémentée sans l'abstraction de panneau `esp_lcd`.

---

### `gfx.c` — Bibliothèque graphique minimale

Une bibliothèque graphique orientée ligne, sans framebuffer. Tout le dessin envoie les données de pixel directement à `st7796_flush()` ligne par ligne, en utilisant un seul `line_buf[SCREEN_WIDTH]` statique — aucune allocation sur le tas.

#### API de dessin

| Fonction | Description |
|---|---|
| `gfx_init()` | Sans effet (conception sans framebuffer ; l'instantané est pris à la demande) |
| `gfx_clear(color)` | Remplit tout l'écran 320×480 avec une seule couleur, ligne par ligne |
| `gfx_fill_rect(x,y,w,h,color)` | Rectangle plein avec écrêtage aux limites de l'écran |
| `gfx_rect(x,y,w,h,color)` | Rectangle en contour via 4 appels `hline`/`vline` |
| `gfx_hline(x,y,w,color)` | Ligne horizontale utilisant `line_buf` |
| `gfx_vline(x,y,h,color)` | Ligne verticale, un appel `flush` par pixel |
| `gfx_draw_char(x,y,c,fg,bg)` | Affiche un caractère 11×21 à partir de la police de bits intégrée |
| `gfx_draw_string(x,y,str,fg,bg)` | Affiche une chaîne terminée par NUL, s'arrête au bord de l'écran |
| `gfx_snapshot_begin(path)` | Ouvre le fichier SD, écrit un en-tête de 8 octets, pré-remplit en noir |
| `gfx_snapshot_end()` | Ferme le fichier d'instantané |
| `gfx_snapshot_is_capturing()` | Renvoie `true` tant qu'un fichier d'instantané est ouvert |

**Encodage des couleurs** : Les couleurs sont passées en RGB565 natif, dans l'endianness de l'hôte. La bibliothèque échange les octets en interne (`swapped = (c >> 8) | (c << 8)`) avant de les envoyer au SPI. La macro `GFX_RGB565(r,g,b)` emballe 5/6/5 bits.

**Chemin d'écriture des pixels d'instantané** (`snap_write`) : Reçoit des données de pixel avec octets inversés (comme envoyées au SPI), les remet dans l'ordre natif RGB565 pixel par pixel, puis fait un `fseek` à la bonne position dans le fichier (`8 + row × SCREEN_WIDTH × 2 + col × 2`) et écrit. Cela permet de capturer tout en pilotant simultanément l'affichage.

---

### `touch.c` / `touch.h` — Pilote tactile résistif XPT2046

Contrairement à [`esp32_2432s028r`](esp32_2432s028r.md) qui utilise un bus SPI bit-bangé dédié pour le XPT2046, l'ESP32-3248S035R achemine le XPT2046 vers le **même bus SPI matériel** que le ST7796, avec sa propre broche CS (`TOUCH_SPI_CS_PIN`). Le périphérique tactile est ajouté comme second esclave SPI via `spi_bus_add_device()` après que `st7796_init()` a initialisé le bus.

#### Types de données

```c
typedef struct {
    bool    pressed;   // true if touch detected above pressure threshold
    int16_t x;         // calibrated screen X coordinate [0, SCREEN_WIDTH)
    int16_t y;         // calibrated screen Y coordinate [0, SCREEN_HEIGHT)
} touch_point_t;
```

#### Flux de lecture tactile

```mermaid
sequenceDiagram
    participant Main as boucle main.c
    participant Touch as touch.c
    participant SPI as Maître SPI (TFT_HOST)
    participant XPT as CI XPT2046

    Main->>Touch: touch_read()
    Touch->>SPI: read_reg12(0xB0) Z1
    SPI->>XPT: [0xB0, 0x00, 0x00] (TOUCH_CS activé)
    XPT-->>SPI: rx[1:2] → z1 = (rx[1]<<8 | rx[2]) >> 3
    Touch->>SPI: read_reg12(0xC0) Z2
    XPT-->>SPI: z2
    Touch->>Touch: z = z1 + 4095 - z2\nz < 300 → non pressé, retour
    Touch->>SPI: read_reg12(0xD0) X
    XPT-->>SPI: raw_x (ADC 12 bits)
    Touch->>SPI: read_reg12(0x90) Y
    XPT-->>SPI: raw_y (ADC 12 bits)
    Touch->>Touch: appliquer les drapeaux SWAP_XY / MIRROR\ncalibrate() → coordonnées pixel
    Touch-->>Main: touch_point_t {pressed=true, x, y}
```

**Détection de la pression** : Utilise la formule `z = Z1 + 4095 − Z2`. Un seuil de 300 discrimine les vraies touches du bruit.

**Calibration** (`calibrate()`) : Mappage linéaire de la plage ADC brute 12 bits `[TOUCH_CALIBRATION_X_MIN, TOUCH_CALIBRATION_X_MAX]` vers les pixels de l'écran `[0, SCREEN_WIDTH]`. Les constantes et les drapeaux d'échange/miroir sont définis dans `hw_config.h`.

**`read_reg12(cmd)`** : Une transaction full-duplex de 24 bits — un octet de commande suivi de deux octets fictifs — fait entrer la réponse de 16 bits, puis `>> 3` extrait la valeur ADC de 12 bits. Cela correspond à la convention utilisée par `touch_xpt2046_def.h::touch_xpt2046_spi_read_reg12` du BSP principal.

> **Résistif vs capacitif** : La variante résistive `-r` nécessite des constantes de calibration et une détection de pression. La variante capacitive `-c` ([esp32_3248s035c_factory.md](esp32_3248s035c_factory.md)) renvoie directement des coordonnées en pixels et ne nécessite aucune calibration.

---

### `buttons.c` — Pilote de boutons GPIO

Prend en charge jusqu'à trois boutons (`BTN_1`, `BTN_2`, `BTN_3`) mappés à des broches GPIO provenant de `hw_config.h`. Sur l'ESP32-3248S035R, toutes les broches de boutons valent `GPIO_NUM_NC`.

| Fonction | Description |
|---|---|
| `buttons_init()` | Calcule `pin_mask` ; saute entièrement la configuration GPIO si le masque vaut 0 |
| `button_is_pressed(btn)` | Renvoie `true` si le niveau GPIO est BAS (actif bas) ; protège contre les broches invalides |
| `button_wait_press(timeout_ms)` | Interroge à intervalles de 20 ms ; anti-rebond de 50 ms ; attend le relâchement ; renvoie l'ID ou `BTN_NONE`. `timeout_ms=0` signifie infini. |
| `pin_bit(gpio_num)` | Renvoie `1ULL << pin` si la broche est valide, sinon `0ULL` — évite un UB par décalage négatif sur `GPIO_NUM_NC` |

Le timeout de 100 ms utilisé dans la boucle principale garde l'interrogation de l'encodeur et du tactile réactive même lorsqu'aucun bouton n'est pressé.

---

### `encoder.c` — Pilote d'encodeur rotatif

Utilise le périphérique **PCNT** (compteur d'impulsions) de l'ESP-IDF pour le décodage quadraturaire. Deux canaux sont configurés :
- **Canal A** : les bords sur `ENCODER_A_PIN`, le niveau depuis `ENCODER_B_PIN`
- **Canal B** : les bords sur `ENCODER_B_PIN`, le niveau depuis `ENCODER_A_PIN`

Décodage quadraturaire : le canal A augmente sur un front montant quand B est bas, diminue sur un front descendant ; le canal B inverse cela. Un filtre anti-glitch de 1000 ns correspond à la configuration PCNT du firmware principal.

`encoder_read()` renvoie les **clics de crant** accumulés (`raw_count / PULSES_PER_DETENT`, 4 par défaut) depuis le dernier appel, puis remet le compteur à zéro. Dans la boucle principale, la rotation horaire correspond à `menu_move(-1)` (haut) et la rotation antihoraire à `menu_move(+1)` (bas).

Sur l'ESP32-3248S035R, les deux broches de l'encodeur valent `GPIO_NUM_NC` : `encoder_init()` renvoie `ESP_OK` immédiatement et `encoder_read()` renvoie toujours 0.

---

### `buzzer.c` — Buzzer bit-bangé

Génère un bip court en onde carrée par basculement direct des GPIO (pas de PWM/LEDC). Paramètres : 2700 Hz, durée de 40 ms (~108 cycles de demi-période). `buzzer_beep_short()` utilise `esp_rom_delay_us()` — un **appel bloquant (~40 ms)**, utilisé uniquement pour le retour de pression tactile, où une brève suspension est acceptable.

Sur l'ESP32-3248S035R, `BUZZER_PIN` vaut `GPIO_NUM_NC` — les deux fonctions sont protégées par `GPIO_IS_VALID_GPIO()` et deviennent des no-op silencieux.

---

### `sdcard.c` — Pilote de carte SD en SPI

Monte un système de fichiers FAT sur la carte SD via `sdspi_host`. Le bus SPI est initialisé une seule fois (drapeau `spi_bus_inited`) et réutilisé à travers les cycles de montage/démontage. L'hôte SPI SD (`SD_SPI_HOST`) est distinct de l'hôte d'affichage (`TFT_HOST`).

| Fonction | Description |
|---|---|
| `sdcard_mount()` | Initialise le bus SPI (une seule fois), configure la CS du périphérique + la fréquence, appelle `esp_vfs_fat_sdspi_mount()` sur `/sdcard` |
| `sdcard_unmount()` | Appelle `esp_vfs_fat_sdcard_unmount()`, met `card = NULL` ; le bus SPI reste initialisé pour ne pas gêner le SPI du TFT |

Après un montage réussi, les E/S de fichiers POSIX standard fonctionnent sur `/sdcard/`. C'est ainsi que tous les fichiers firmware et ressources sont accédés.

---

### `factory_log.h` — Porte de journalisation de débogage

Une porte de journalisation au moment de la compilation, contrôlée indépendamment des niveaux de journalisation de `sdkconfig` via l'option CMake `ENABLE_FACTORY_DEBUG_LOG`.

```c
// Enabled only when ENABLE_FACTORY_DEBUG_LOG=ON
#if FACTORY_LOG_LEVEL
    #define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
    #define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`factory_log_silence_sd_stack()` met en silence 8 balises de journalisation SD/FAT/SDMMC à l'exécution via `esp_log_level_set(..., ESP_LOG_NONE)`. C'est nécessaire dans les versions de débogage (`FACTORY_LOG_LEVEL=1` relève le plafond de journalisation du sdkconfig) pour empêcher la verbosité interne de la pile SD de masquer les propres journaux de l'application d'usine. Appelée comme toute première opération dans `app_main()`.

---

## Mécanisme de sauvegarde / restauration des données OTA

L'invariant le plus critique du système de récupération. L'interaction entre le firmware principal et l'application d'usine doit être parfaitement symétrique.

```mermaid
sequenceDiagram
    participant Main as Firmware principal\n(esp444.cpp)
    participant Flash as Mémoire Flash SPI
    participant Factory as Application usine\n(restore_otadata_from_backup)

    Note over Main: L'utilisateur déclenche [ESP444]FACTORY
    Main->>Flash: Lire les entrées otadata actuelles (0x10000, 64B)
    Main->>Flash: Écrire l'entrée 1 dans le secteur de sauvegarde (0xB000, 32B)
    Main->>Flash: Écrire l'entrée 2 dans le secteur de sauvegarde (0xB000+32, 32B)
    Main->>Flash: Écrire la valeur magique 0xAA55AA55 en (0xB000+0x40)
    Main->>Flash: esp_ota_set_boot_partition("factory")
    Main->>Main: esp_restart()

    Note over Factory: app_main() - première opération
    Factory->>Flash: Lire la valeur magique en (0xB000+0x40)
    Flash-->>Factory: 0xAA55AA55 → sauvegarde existante
    Factory->>Flash: Lire l'entrée 1 (0xB000, 32B)
    Factory->>Flash: Lire l'entrée 2 (0xB000+32, 32B)
    Factory->>Flash: Effacer le secteur otadata 0 (0x10000, 4KB)
    Factory->>Flash: Effacer le secteur otadata 1 (0x11000, 4KB)
    Factory->>Flash: Écrire l'entrée 1 → 0x10000
    Factory->>Flash: Écrire l'entrée 2 → 0x11000
    Factory->>Flash: Effacer le secteur de sauvegarde (0xB000, 4KB)
    Note over Factory: otadata entièrement restauré - sans risque en cas de coupure d'alimentation
```

**Liste de contrôle de la contrainte `OTADATA_BACKUP_OFFSET` (`0xB000`)** :
- Après la fin du bootloader ✓
- Avant la table de partitions (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`) ✓
- Aucun chevauchement de partition (première partition = NVS à 0xD000) ✓
- Aligné sur 4 Ko ✓

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** doit être défini dans le `sdkconfig` de l'usine. `esp_flash_erase_region(NULL, 0xB000, ...)` cible une adresse située sous la première partition — l'ESP-IDF interrompt cette opération par défaut.

> **Note de portage :** Lorsque vous adaptez cette application d'usine à une nouvelle carte, `OTADATA_BACKUP_OFFSET` doit être recalculé pour la disposition de flash de cette carte, et la **même valeur** doit apparaître à la fois dans ce fichier et dans le `esp444.cpp` du firmware principal.

---

## Différences avec la variante capacitive (`esp32_3248s035c`)

| Aspect | `esp32_3248s035r` (ce module) | `esp32_3248s035c` |
|---|---|---|
| Contrôleur tactile | XPT2046 (résistif, SPI) | Capacitif (I²C ou SPI dédié) |
| Bus SPI tactile | **Partagé** avec l'afficheur (TFT_HOST, 2e broche CS) | Interface séparée |
| Calibration tactile | `calibrate()` : remise à l'échelle linéaire à partir des constantes ADC de `hw_config.h` | Non requise |
| Détection de pression | `z = Z1 + 4095 − Z2`, seuil 300 | Non applicable |
| `touch_init()` | `spi_bus_add_device()` sur TFT_HOST | Initialisation différente |
| Pilote d'afficheur (`st7796.c`) | MADCTL `0x88`, miroir-Y via `rotation_map[]` | Même logique d'orientation |
| Bootloader personnalisé | Aucun | Aucun |
| `main.c`, `gfx.c`, `buttons.c`, `encoder.c`, `buzzer.c`, `sdcard.c` | Identique à `esp32_3248s035c` | Identique à `esp32_3248s035r` |

> **Voir aussi :** [`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)

---

## Intégration au système de build

> **Voir aussi :** [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) pour le système de build complet de la variante.

L'application d'usine est construite depuis `boards/esp32_3248s035r/Factory/` en tant que projet ESP-IDF distinct via `build_scripts/build_one.py`. Options CMake principales :

| Option CMake | Défaut | Effet |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON : définit `FACTORY_LOG_LEVEL=1`, active `FACTORY_LOGD` et relève le plafond de log du sdkconfig |
| `ENABLE_SNAPSHOT` | OFF | ON : active le déclenchement de snapshot sur GPIO0 et toutes les fonctions `gfx_snapshot_*` ; nécessite une carte SD |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Doit rester OFF — cette carte n'a pas de bouton physique à maintenir enfoncé au démarrage |

`build_variant()` dans `common.py` exécute CMake, génère les ressources de l'interface, copie les artefacts d'usine dans le répertoire de l'installateur, empaquette le `ui_resources_kit` et journalise les tailles des binaires.

---

## Relation avec les autres modules

```mermaid
graph TD
    FACTORY["esp32_3248s035r_factory\n(ce module)"]

    BSP["esp32_3248s035r_bsp\nBSP du firmware principal :\nboard_init, LVGL, événements de contrôle"]
    BUILD["esp32_3248s035r_build_scripts\nGénérateur de variante"]
    SIBLING_C["esp32_3248s035c_factory\nVariante tactile capacitif\n(même logique menu/gfx)"]
    PIBOT["pibot_pendant_v1_0_factory_app\nImplémentation de référence\n(boutons physiques/encodeur/buzzer)"]
    DISP_DRV["display_spi_drivers\nPilote fournisseur disp_st7796 partagé\n(firmware principal uniquement)"]
    TOUCH_DRV["touch_drivers\nPilote fournisseur touch_xpt2046\n(firmware principal uniquement)"]
    DOCS_FACTORY["docs/Factory/\nDocs de l'application Factory et du bootloader"]

    FACTORY -->|"reproduit la config\nbroches/calibrage"| BSP
    FACTORY -->|"généré par"| BUILD
    FACTORY -->|"menu/gfx identiques,\npilote tactile différent"| SIBLING_C
    FACTORY -->|"dérivé de\n(ajoute la nav tactile seule)"| PIBOT
    FACTORY -.->|"réimplémentation autonome de"| DISP_DRV
    FACTORY -.->|"réimplémentation autonome de"| TOUCH_DRV
    FACTORY -->|"référence"| DOCS_FACTORY
```

- **[`esp32_3248s035r_bsp.md`](esp32_3248s035r_bsp.md)** : le BSP du firmware principal pour le même matériel — il inclut LVGL, `board_init()`, `touch_calibrate()` et `control_events_init()`. L'application d'usine évite délibérément cette dépendance.
- **[`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)** : l'application d'usine de la carte sœur à tactile capacitif. Seul `touch.c` (ainsi que quelques détails mineurs d'orientation) diffère.
- **[`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md)** : l'implémentation de référence qui a établi le schéma de récupération partagé. Les boutons physiques, l'encodeur et le buzzer sont présents sur cette carte ; la version 3248S035R conserve ces chemins de code sous forme de no-ops silencieux grâce aux gardes `GPIO_IS_VALID_GPIO()`.
- **[`display_spi_drivers.md`](display_spi_drivers.md)** : le pilote fournisseur ESP-LCD partagé `disp_st7796` utilisé par le firmware principal. Le `st7796.c` de l'application d'usine réimplémente la même séquence d'initialisation sans ce framework.
- **[`touch_drivers.md`](touch_drivers.md)** : le pilote fournisseur `touch_xpt2046` utilisé par le BSP principal. Le `touch.c` de l'application d'usine est une réimplémentation plus simple reposant sur un `spi_master` ordinaire.
