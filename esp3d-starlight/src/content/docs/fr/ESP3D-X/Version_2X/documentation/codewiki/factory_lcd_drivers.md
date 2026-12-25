---
title: "Pilotes LCD d'usine"
---

# Pilotes LCD d'usine

## Aperçu

Le module `factory_lcd_drivers` fournit les pilotes d'affichage propres à chaque carte, utilisés exclusivement par la **Factory Application** — l'application ESP-IDF minimale gravée lors de la fabrication. Chaque pilote est un fichier C mince et autonome qui initialise un contrôleur de panneau, pilote le rétroéclairage et copie des régions rectangulaires de pixels en provenance du rasteriseur [`factory_graphics`](factory_graphics.md) (`gfx.c`) de la Factory App.

Ces pilotes sont **volontairement isolés** de la pile du firmware principal : ils n'ont aucune dépendance à LVGL, aucun appel à `esp3d_log` et aucune couche de pilote constructeur `esp_lcd` lorsqu'un simple maître SPI suffit. Cela maintient le binaire d'usine petit et entièrement amorçable depuis une flash neuve et non initialisée.

Trois familles d'interfaces matérielles distinctes sont couvertes sur l'ensemble des cartes prises en charge :

| Interface | Contrôleur | Cartes |
|---|---|---|
| SPI | ILI9341 | `pibot_pendant_v1_0` |
| SPI | ST7796 | `esp32_3248s035c` · `esp32_3248s035r` · `esp32s3_bzm_tft35_gt911` |
| Intel 8080 (I80) | RM68120 | `esp32s3_hmi43v3` |
| Intel 8080 (I80) | ST7796 I80 | `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB parallèle | ST7262 | `esp32s3_8048s043c` · `esp32s3_8048s050c` |

> **Note sur le périmètre :** Le nœud `factory_lcd_drivers` de l'arborescence des modules liste explicitement les fichiers ST7796-SPI et ST7262. Les pilotes RM68120, ST7796-I80 et ILI9341 sont des éléments de même niveau dans [`factory_hardware_drivers`](factory_app.md), mais ils jouent un rôle architectural identique et sont documentés ici ensemble pour donner une vue complète.

---

## Architecture

```mermaid
graph TD
    subgraph Factory_App["Factory Application"]
        GFX["gfx.c\n(rasteriseur de pixels)"]
        MAIN["main.c\n(app_main)"]
    end

    subgraph LCD_Drivers["Pilotes LCD d'usine"]
        ILI["ili9341.c\nSPI · pibot_pendant_v1_0"]
        ST7796_SPI["st7796.c\nSPI · 3248s035c/r · bzm_tft35"]
        RM["rm68120.c\nI80 · hmi43v3"]
        ST7796_I80["st7796_i80.c\nI80 · zx3d50ce02s"]
        ST7262["st7262.c\nRGB · 8048s043c/050c"]
    end

    subgraph HW_Components["Composants matériels partagés"]
        DISP_ST7262["disp_st7262\nhardware/drivers_video_rgb"]
        BSP_RM68120["disp_rm68120\nhardware/drivers_video_i80"]
        BSP_ST7796_I80["disp_st7796_i80\nhardware/drivers_video_i80"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        SPI_MASTER["pilote spi_master"]
        ESP_LCD["esp_lcd_rgb_panel"]
        GPIO["pilote gpio"]
    end

    GFX -->|"flush(x0,y0,x1,y1,data,len)"| ILI
    GFX -->|"flush(...)"| ST7796_SPI
    GFX -->|"flush(...)"| RM
    GFX -->|"flush(...)"| ST7796_I80
    GFX -->|"flush(...)"| ST7262

    MAIN -->|"*_init() / *_backlight()"| ILI
    MAIN -->|"*_init() / *_backlight()"| ST7796_SPI
    MAIN -->|"*_init() / *_backlight()"| RM
    MAIN -->|"*_init() / *_backlight()"| ST7796_I80
    MAIN -->|"*_init() / *_backlight()"| ST7262

    ILI --> SPI_MASTER
    ST7796_SPI --> SPI_MASTER
    SPI_MASTER --> GPIO

    ST7262 --> DISP_ST7262
    DISP_ST7262 --> ESP_LCD
    ESP_LCD --> GPIO

    RM --> BSP_RM68120
    ST7796_I80 --> BSP_ST7796_I80
```

---

## Familles de pilotes

### 1 · SPI Family (ILI9341 / ST7796)

Tous les panneaux connectés en SPI partagent le même schéma de bas niveau : un `spi_device_handle_t` statique, un GPIO DC (données/commande) et trois primitives construites sur `spi_device_polling_transmit`.

```mermaid
classDiagram
    class SPIDriver {
        <<SPI panel family>>
        -spi_device_handle_t spi_dev
        -lcd_cmd(uint8_t cmd)
        -lcd_data(const uint8_t* data, int len)
        -lcd_data_byte(uint8_t val)
        +init() esp_err_t
        +backlight(bool on)
        +flush(x0,y0,x1,y1,data*,len)
    }

    class ILI9341Driver {
        board: pibot_pendant_v1_0
        reset: software (cmd 0x01)
        inversion: ON (cmd 0x21)
        gamma: minimal (none)
    }

    class ST7796Driver_3248s035c {
        board: esp32_3248s035c
        reset: HW or SW (RST may be NC)
        pin_bit() guard for NC pin
        gamma: extended cmd set
    }

    class ST7796Driver_3248s035r {
        board: esp32_3248s035r
        reset: hardware only (RST wired)
        gamma: extended cmd set
    }

    class ST7796Driver_bzm {
        board: esp32s3_bzm_tft35_gt911
        reset: hardware only (RST wired)
        gamma: extended cmd set
    }

    SPIDriver <|-- ILI9341Driver
    SPIDriver <|-- ST7796Driver_3248s035c
    SPIDriver <|-- ST7796Driver_3248s035r
    SPIDriver <|-- ST7796Driver_bzm
```

#### Primitives internes

| Fonction | État de la broche DC | Rôle |
|---|---|---|
| `lcd_cmd(cmd)` | LOW (0) | Envoie une adresse de registre de commande d'un octet |
| `lcd_data(data, len)` | HIGH (1) | Envoie une charge de données multi-octets |
| `lcd_data_byte(val)` | HIGH (1) | Enveloppe de confort — appelle `lcd_data(&val, 1)` |

Ces trois utilitaires sont `static` dans chaque fichier de pilote et ne sont jamais exposés en dehors de celui-ci.

#### Garde `pin_bit()` — uniquement esp32_3248s035c

La variante de panneau `esp32_3248s035c` n'a pas de ligne RST (`TFT_RST = GPIO_NUM_NC`). Utiliser directement la constante de compilation `GPIO_NUM_NC` (qui vaut `-1`) dans une expression de décalage `1ULL << PIN` déclenche `-Wshift-count-negative`, même à l'intérieur d'une garde d'exécution `GPIO_IS_VALID_GPIO()`. L'utilitaire `pin_bit()` résout ce problème :

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Lorsque RST vaut `GPIO_NUM_NC`, le pilote revient à une commande de réinitialisation logicielle (`0x01`) suivie d'un délai de 150 ms, au lieu de basculer la broche. Les variantes `esp32_3248s035r` et `esp32s3_bzm_tft35_gt911` ont RST câblé et n'ont pas besoin de cette garde.

#### Différences d'initialisation entre ILI9341 et ST7796

| Étape | ILI9341 | ST7796 |
|---|---|---|
| Réinitialisation | Réinitialisation logicielle (0x01) + 150 ms | Broche RST matérielle (10 ms bas / 120 ms haut) |
| Inversion de l'affichage | ON (cmd 0x21) | Inutile |
| Contrôle gamma | Aucun | Commande étendue 0xF0 + tables 0xE0 / 0xE1 |
| Format de pixel | RGB565 (0x55) | RGB565 (0x55) |
| Rotation MADCTL | Table de consultation à 4 entrées | Même table de consultation à 4 entrées |

---

### 2 · Famille Intel 8080 (I80) (RM68120 / ST7796-I80)

Les cartes `esp32s3_hmi43v3` et `esp32s3_zx3d50ce02s_usrc_4832` utilisent des contrôleurs à bus parallèle I80. Le pilote d'usine de ces cartes ne **réimplémente pas** le protocole du panneau ; il délègue plutôt aux composants BSP partagés de `hardware/drivers_video_i80` (voir [`bsp_display_drivers_i80`](bsp_display_drivers_i80.md)) et n'apporte qu'un seul fichier : un callback de fin de flush sûr en ISR.

```mermaid
sequenceDiagram
    participant GFX as gfx.c
    participant Driver as Pilote I80 d'usine
    participant BSP as disp_rm68120 / disp_st7796_i80
    participant ISR as callback IRAM_ATTR

    GFX->>Driver: flush(x0, y0, x1, y1, data, len)
    Driver->>BSP: esp_lcd_panel_draw_bitmap()
    Note over BSP: Le transfert DMA I80 démarre
    BSP-->>ISR: L'interruption de fin de transfert se déclenche
    ISR->>Driver: xSemaphoreGiveFromISR()
    Driver-->>GFX: Sémaphore acquis, le flush se termine
```

Les deux callbacks I80 suivent un schéma identique sûr pour les ISR :

```c
static void IRAM_ATTR rm68120_flush_ready_cb(void) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

> **`IRAM_ATTR` est obligatoire** — ces callbacks s'exécutent dans un contexte d'interruption. Les placer en flash (le comportement par défaut) provoquerait un défaut de cache d'instructions si une erreur de cache survient pendant l'ISR.

---

### 3 · Famille RGB parallèle (ST7262)

Les cartes `esp32s3_8048s043c` et `esp32s3_8048s050c` utilisent une interface RGB parallèle 16 bits pilotée par `esp_lcd_rgb_panel`. Le pilote d'usine est une **enveloppe mince** au-dessus du composant partagé `disp_st7262` de `hardware/drivers_video_rgb` (voir [`bsp_display_drivers_rgb`](bsp_display_drivers_rgb.md)) — le composant identique utilisé par le firmware principal pour ces cartes.

Principales différences avec la famille SPI :

| Propriété | SPI / I80 | RGB parallèle |
|---|---|---|
| Framebuffer | Aucun (données de pixels transmises en flux par commande) | Persistant en PSRAM |
| Mécanisme de transfert | Séquence commande + données par région | `esp_lcd_panel_draw_bitmap()` copie en PSRAM |
| Broche DC | Requise | Non applicable |
| Ordre des octets attendu par le panneau | Big-endian (convention SPI) | Little-endian natif |
| Dépendance au panneau | Autonome (aucun composant partagé) | Réutilise le composant `disp_st7262` |

#### Besoin d'inversion d'octets

`gfx.c` produit toujours des pixels RGB565 big-endian — la convention partagée par tous les panneaux SPI. Le câblage RGB du ST7262 attend un ordre little-endian natif. Le pilote corrige cela dans `st7262_flush()` à l'aide d'un **tampon de travail statique** :

```c
/* Swap into scratch — NOT in place.
 * gfx_hline()/gfx_fill_rect() fill their line buffer once and call
 * flush() once per row with the SAME buffer pointer. Swapping in place
 * would flip the bytes back and forth on every call, producing
 * alternating wrong-colour rows. */
static uint16_t scratch[SCREEN_WIDTH];
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

> La `len` transmise à `flush()` est un **nombre de pixels**, et non un nombre d'octets. C'est cohérent dans l'implémentation `gfx.c` de toutes les cartes.

#### Orientation

`esp32s3_8048s043c` et `esp32s3_8048s050c` sont tous deux montés en orientation paysage native. `DISP_ST7262_ORIENTATION_LANDSCAPE` est un pur passage direct — aucune transformation `swap_xy` ou `mirror` n'est appliquée et les résolutions physiques et logiques sont identiques. Cela contraste avec `esp32s3_4827s043c` (documenté dans le BSP du firmware principal), qui est tourné de 90° et dont les dimensions physiques et logiques diffèrent. Voir [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour le calcul complet de l'orientation et de la rotation.

---

## Correspondance carte-pilote

```mermaid
graph LR
    subgraph SPI_Boards["Interface SPI"]
        B1["pibot_pendant_v1_0\n320x240 ILI9341"]
        B2["esp32_3248s035c\n480x320 ST7796\nRST = NC"]
        B3["esp32_3248s035r\n480x320 ST7796\nRST câblé"]
        B4["esp32s3_bzm_tft35_gt911\n480x320 ST7796\nRST câblé"]
    end

    subgraph I80_Boards["Interface Intel 8080"]
        B5["esp32s3_hmi43v3\n800x480 RM68120"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\n480x320 ST7796-I80"]
    end

    subgraph RGB_Boards["RGB parallèle"]
        B7["esp32s3_8048s043c\n800x480 ST7262"]
        B8["esp32s3_8048s050c\n800x480 ST7262"]
    end

    B1 --> DRV_ILI["ili9341.c"]
    B2 --> DRV_ST7796["st7796.c"]
    B3 --> DRV_ST7796
    B4 --> DRV_ST7796
    B5 --> DRV_RM["rm68120.c"]
    B6 --> DRV_ST7796_I80["st7796_i80.c"]
    B7 --> DRV_ST7262["st7262.c"]
    B8 --> DRV_ST7262
```

---

## Flux d'initialisation

Tous les pilotes SPI et RGB partagent le même cycle de vie, piloté par `app_main` :

```mermaid
flowchart TD
    START([app_main]) --> INIT["driver_init()"]
    INIT --> GPIO_CFG["Configure GPIO\nDC · LED · RST"]
    GPIO_CFG --> BL_OFF["Backlight OFF\ngpio_set_level(TFT_LED, 0)"]
    BL_OFF --> BUS_FREE["spi_bus_free()\nclears stale SPI state from\nprevious firmware SW_RESET"]
    BUS_FREE --> BUS_INIT["spi_bus_initialize()"]
    BUS_INIT --> DEV_ADD["spi_bus_add_device()"]
    DEV_ADD --> RESET{"RST wired?"}
    RESET -->|Yes| HW_RST["HW reset\nRST LOW 10ms then HIGH 120ms"]
    RESET -->|No| SW_RST["SW reset\nlcd_cmd(0x01) + 150ms"]
    HW_RST --> SLEEP_OUT["lcd_cmd(0x11) Sleep Out\n+ 120ms delay"]
    SW_RST --> SLEEP_OUT
    SLEEP_OUT --> MADCTL["MADCTL (0x36)\nrotation from hw_config.h"]
    MADCTL --> COLMOD["COLMOD (0x3A) = 0x55\n16-bit RGB565"]
    COLMOD --> GAMMA["Gamma tables\nST7796 only: 0xF0 / 0xE0 / 0xE1"]
    GAMMA --> DISP_ON["lcd_cmd(0x29) Display ON\n+ 50ms"]
    DISP_ON --> RETURN["Return esp_err_t to app_main"]
    RETURN --> BL_ON["driver_backlight(true)\ngfx_init() proceeds"]

    style BUS_FREE fill:#fff3cd,stroke:#856404
    style RESET fill:#cfe2ff,stroke:#084298
```

> **Libération préalable du bus SPI :** Après une réinitialisation logicielle d'ESP-IDF, le périphérique SPI2 peut conserver sa configuration précédente. Appeler `spi_bus_free()` avant `spi_bus_initialize()` est une no-op défensive lorsque le bus n'a jamais été initialisé lors de ce démarrage, et un nettoyage nécessaire lorsqu'il l'a été.

## Flush Flow (transfert de pixels)

### SPI flush (ILI9341 / ST7796)

```mermaid
flowchart TD
    GFX["gfx.c appelle flush(x0, y0, x1, y1, data, len)"]
    GFX --> COL_CMD["lcd_cmd(0x2A)\nColumn Address Set"]
    COL_CMD --> COL_DATA["lcd_data(col_bytes, 4)"]
    COL_DATA --> ROW_CMD["lcd_cmd(0x2B)\nRow Address Set"]
    ROW_CMD --> ROW_DATA["lcd_data(row_bytes, 4)"]
    ROW_DATA --> MEM_CMD["lcd_cmd(0x2C)\nMemory Write"]
    MEM_CMD --> DC_HIGH["gpio_set_level(DC, 1)"]
    DC_HIGH --> LOOP{"remaining bytes > 0?"}
    LOOP -->|Oui| CHUNK["spi_device_polling_transmit\nbloc jusqu'à 4096 octets"]
    CHUNK --> LOOP
    LOOP -->|Non| DONE([Retour])
```

La limite de 4096 octets par bloc est imposée par les contraintes de taille DMA SPI de l'ESP-IDF. Une trame RGB565 complète de 480×320 fait 307 200 octets, ce qui nécessite au moins 75 blocs.

### Flush parallèle RGB (ST7262)

```mermaid
flowchart TD
    GFX["gfx.c calls flush(x0, y0, x1, y1, data, len)"]
    GFX --> GUARD{"s_panel != NULL?"}
    GUARD -->|No| BAIL([Return early - panel not ready])
    GUARD -->|Yes| SWAP["Byte-swap pixels into scratch[SCREEN_WIDTH]\nbig-endian to native little-endian"]
    SWAP --> DRAW["esp_lcd_panel_draw_bitmap\n(panel, x0, y0, x1+1, y1+1, scratch)"]
    DRAW --> PSRAM["RGB panel DMA copies scratch\ninto PSRAM framebuffer"]
    PSRAM --> DONE([Return])
```

---

## Support de la rotation

Tous les contrôleurs SPI et I80 prennent en charge quatre orientations grâce au registre MADCTL (`0x36`). Les pilotes d'usine utilisent les mêmes valeurs de bits MADCTL que le firmware principal :

| `SCREEN_ROTATION` | Valeur MADCTL | Description |
|---|---|---|
| `0` | `0x28` | Paysage (par défaut) |
| `1` | `0x48` | Portrait |
| `2` | `0xE8` | Paysage inversé |
| `3` | `0x88` | Portrait inversé |

`SCREEN_ROTATION` est défini par carte dans `hw_config.h`. Le masque `& 0x03` appliqué au moment de la recherche empêche tout accès hors limites pour une valeur inattendue.

---

## Relation avec les pilotes du firmware principal

Les pilotes d'usine reproduisent volontairement — mais restent découplés de — la pile d'affichage du firmware principal :

```mermaid
graph TD
    subgraph Main_FW["Firmware principal (chemin BSP / LVGL)"]
        DISP_ST7796_MAIN["disp_st7796/st7796.c\npilote vendor esp_lcd"]
        DISP_ST7262_MAIN["composant disp_st7262\npanneau RGB"]
        DISP_ILI_MAIN["disp_ili9341/disp_ili9341_spi.c\npilote vendor esp_lcd"]
    end

    subgraph Factory_FW["Application d'usine"]
        FACTORY_ST7796["st7796.c d'usine\nspi_master simple, pas d'esp_lcd"]
        FACTORY_ST7262["st7262.c d'usine\nwrapper, réutilise disp_st7262"]
        FACTORY_ILI["ili9341.c d'usine\nspi_master simple, pas d'esp_lcd"]
    end

    DISP_ST7796_MAIN -.->|"séquence d'init reproduite"| FACTORY_ST7796
    DISP_ILI_MAIN -.->|"séquence d'init reproduite"| FACTORY_ILI
    DISP_ST7262_MAIN -->|"réutilisé tel quel"| FACTORY_ST7262

    style FACTORY_ST7262 fill:#d1e7dd,stroke:#0f5132
    style DISP_ST7262_MAIN fill:#d1e7dd,stroke:#0f5132
```

- **Panneaux SPI (ILI9341, ST7796) :** La factory réimplémente la séquence d'initialisation directement sur le pilote brut `spi_master`. Aucune abstraction constructeur `esp_lcd` ni `esp3d_log` n'est incluse. La séquence d'initialisation et les valeurs MADCTL/gamma sont alignées sur celles du pilote principal du firmware afin de produire une sortie visuelle identique dans les deux applications.

- **Parallèle RGB (ST7262) :** La factory **réutilise** `hardware/drivers_video_rgb/disp_st7262` sans modification. Ce composant n'a aucune dépendance à LVGL, ce qui rend sa réutilisation directe sûre.

- **Panneaux I80 (RM68120, ST7796-I80) :** La factory réutilise les composants I80 partagés de `hardware/drivers_video_i80` et n'apporte que le callback ISR de flush prêt.

---

## Intégration avec gfx.c

Les pilotes de la factory sont utilisés exclusivement via l'interface à trois fonctions attendue par [`gfx.c`](factory_graphics.md) :

```c
/* Called once at startup by app_main */
esp_err_t <controller>_init(void);

/* Called after gfx_init() succeeds — turns on the backlight */
void <controller>_backlight(bool on);

/* Called by gfx_flush() — one call per scan line or filled rectangle */
void <controller>_flush(uint16_t x0, uint16_t y0,
                        uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`gfx.c` est le **seul** appelant de `flush()`. Il passe toujours `len` comme un nombre de pixels (et non en octets), de manière cohérente sur toutes les cartes. Le pointeur `data` peut désigner un tampon réutilisé lors de l'appel suivant — les pilotes ne doivent pas le modifier en place. (Le tampon scratch statique du ST7262 existe précisément pour cette raison.)

---

## Contraintes de conception

| Contrainte | Justification |
|---|---|
| Aucune dépendance à LVGL | L'application d'usine n'a pas de pile LVGL ; les pilotes doivent être autonomes |
| Pas de `esp3d_log` | Garde le binaire d'usine indépendant du sous-système de journalisation du firmware principal |
| Pas d'allocation dynamique | Tout l'état du pilote est `static` ; aucun tas n'est utilisé dans la couche pilote |
| Blocs SPI de 4096 octets | Limite de taille par transfert du DMA SPI d'ESP-IDF ; le découpage est obligatoire pour les transferts d'image complète |
| `IRAM_ATTR` sur les callbacks I80 | Appelés depuis un contexte d'ISR ; un placement en flash provoque des défauts de cache d'instructions |
| Tampon scratch statique dans le flush du ST7262 | Empêche l'échange d'octets de corrompre les tampons de ligne partagés de `gfx.c` entre plusieurs appels |
| `spi_bus_free()` avant l'init | Efface l'état des registres du périphérique SPI laissé par le firmware précédent après SW_RESET |
| `& 0x03` sur l'index de rotation | Protège contre les accès hors limites pour des valeurs `SCREEN_ROTATION` inattendues |

---

## Documentation associée

- [`factory_app.md`](factory_app.md) — Point d'entrée de l'application d'usine et structure générale
- [`factory_core.md`](factory_core.md) — Logique centrale de l'application d'usine (menu, actions de mise à jour, retour visuel)
- [`factory_graphics.md`](factory_graphics.md) — Rasteriseur de pixels `gfx.c` qui appelle ces pilotes
- [`factory_touch.md`](factory_touch.md) — Pilotes compagnons des contrôleurs tactiles
- [`factory_hardware_drivers.md`](factory_app.md) — Ensemble complet des pilotes matériels d'usine, incluant ILI9341, RM68120, ST7796-I80, boutons, buzzer et encodeur
- [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — Architecture d'affichage du firmware principal : SPI vs RGB parallèle, résolution physique/logique, calcul d'orientation et de rotation
- [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) — Pilotes de panneaux SPI du firmware principal (ILI9341, ST7796)
- [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) — Pilotes RGB parallèles du firmware principal (ST7262, EK9716, ILI9485)
- [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) — Pilotes de panneaux I80 du firmware principal (RM68120, ST7796-I80)
