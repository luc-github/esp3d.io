---
title: "Module tactile Factory"
---

# Module tactile Factory

Le module `factory_touch` fournit une **entrée tactile minimale, par interrogation (polling)** pour l'Application Factory. Il expose une API unifiée unique (`touch_init` / `touch_read`) qui renvoie des coordonnées calibrées en pixels écran, en masquant toutes les différences matérielles derrière une implémentation `.c` propre à chaque carte. Il n'y a aucune tâche FreeRTOS, aucune interruption et aucune dépendance à LVGL — l'application Factory interroge le tactile directement depuis sa boucle principale via [`factory_input_dispatch`](factory_input_dispatch.md).

Ceci est volontairement distinct de la pile tactile BSP du firmware principal du boîtier de commande (voir [`bsp_touch_controllers`](bsp_touch_controllers.md)) : l'application Factory est une application ESP-IDF autonome flashée dans sa propre partition OTA et doit démarrer même si la partition du firmware principal est corrompue ou absente.

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    FA["Application Factory\n(app_main)"]
    FID["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]
    FT["factory_touch\ntouch_init / touch_read"]

    subgraph "Implémentations spécifiques à la carte"
        GT_SIMPLE["GT911 - direct\nesp32_3248s035c\nesp32s3_4827s043c"]
        GT_RESCALE["GT911 - avec mise à l'échelle\nesp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c"]
        XPT_BB["XPT2046 - bit-bang SPI\nesp32_2432s028r"]
        XPT_HW["XPT2046 - SPI matériel partagé\nesp32_3248s035r"]
    end

    subgraph "Pilotes matériels partagés (BSP)"
        GT911["touch_gt911\nhardware/common/drivers/touch_gt911"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
        SPIDRV["ESP-IDF spi_master"]
    end

    FA --> FID
    FID --> FT
    FT --> GT_SIMPLE
    FT --> GT_RESCALE
    FT --> XPT_BB
    FT --> XPT_HW

    GT_SIMPLE --> GT911
    GT_RESCALE --> GT911
    GT911 --> I2C
    XPT_HW --> SPIDRV
```

---

## Position du module dans l'application Factory

`factory_touch` est l'un des plusieurs sous-modules de pilote matériel assemblés par [`factory_app`](factory_app.md). Il est utilisé exclusivement par [`factory_input_dispatch`](factory_input_dispatch.md), qui associe les coordonnées tactiles aux zones cliquables des boutons à l'écran et transmet les événements de menu à [`factory_core`](factory_core.md).

```mermaid
graph LR
    subgraph Factory Application
        FC["factory_core\n(menu, update actions,\nvisual feedback, snapshot)"]
        FID["factory_input_dispatch"]
        FT["factory_touch"]
        FB["factory_buttons"]
        FENC["factory_encoder"]
        FBUZ["factory_buzzer"]
        FLCD["factory_lcd_drivers"]
        FGFX["factory_graphics"]
        FSDCARD["factory_sdcard"]
    end

    FID --> FT
    FID --> FB
    FC --> FID
    FC --> FGFX
    FC --> FLCD
    FC --> FSDCARD
    FC --> FBUZ
```

---

## API publique

Chaque variante de carte expose une interface C identique grâce à son couple de fichiers `touch.h` / `touch.c`.

### `touch_point_t`

```c
typedef struct {
    bool    pressed;   // true when a touch is actively detected
    int16_t x;         // screen X coordinate in pixels, or -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, or -1 if not pressed
} touch_point_t;
```

Toutes les coordonnées sont déjà projetées dans l'espace final des pixels écran (origine en haut à gauche, croissantes vers la droite et vers le bas). Aucun appelant n'a besoin d'appliquer une mise à l'échelle supplémentaire.

### `touch_init(void)`

Initialise le matériel du contrôleur tactile sur la carte actuelle. Doit être appelé une seule fois pendant `app_main`, généralement après l'initialisation du pilote LCD (obligatoire sur les cartes où le tactile partage le bus SPI de l'affichage).

- En cas d'échec (par ex. erreur de bus I2C, erreur d'enregistrement du périphérique SPI), la fonction retourne silencieusement et définit un indicateur interne `s_initialized = false`. Les appels suivants à `touch_read()` renvoient `{ .pressed = false, .x = -1, .y = -1 }`.
- Sur les cartes GT911, la fonction initialise également le bus I2C via `bus_i2c_init()`.

### `touch_read(void) → touch_point_t`

Interroge le contrôleur tactile et renvoie l'état tactile courant.

| Champ renvoyé | Non pressé | Pressé |
|---|---|---|
| `pressed` | `false` | `true` |
| `x` | `-1` | colonne de pixels [0, SCREEN_WIDTH − 1] |
| `y` | `-1` | ligne de pixels [0, SCREEN_HEIGHT − 1] |

La fonction est **non bloquante** et **peut être appelée depuis la boucle principale à n'importe quelle fréquence**. Elle effectue une transaction matérielle synchrone à chaque appel (aucune mise en cache).

---

## Matrice carte → implémentation

| Carte | Contrôleur | Bus | Stratégie de coordonnées |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | SPI bit-bang (dédié) | Calibration gérée dans `touch.c` |
| `esp32_3248s035c` | GT911 | I2C | Interne au pilote (max x/y auto-détectés, aucune mise à l'échelle nécessaire) |
| `esp32_3248s035r` | XPT2046 | SPI matériel partagé (avec ST7796) | Calibration linéaire via `TOUCH_CALIBRATION_X/Y_MIN/MAX` + seuil de pression |
| `esp32s3_4827s043c` | GT911 | I2C | Interne au pilote (max x/y auto-détectés, aucune mise à l'échelle nécessaire) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Avec mise à l'échelle : `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s043c` | GT911 | I2C | Avec mise à l'échelle : `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s050c` | GT911 | I2C | Avec mise à l'échelle : `raw * SCREEN_H / touch_gt911_get_y_max()` |

> **Cartes supplémentaires** (`esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0`) suivent le même schéma et sont regroupées sous [`factory_hardware_drivers`](factory_app.md) dans l'arborescence des modules.

---

## Variantes d'implémentation

### Variante A — GT911 / I2C, passage direct

**Cartes :** `esp32_3248s035c`, `esp32s3_4827s043c`

```mermaid
sequenceDiagram
    participant App as app_main
    participant TH as touch.c
    participant GT as touch_gt911 (partagé)
    participant HW as CI GT911 (I2C)

    App->>TH: touch_init()
    TH->>GT: bus_i2c_init(port, sda, scl, freq)
    TH->>GT: touch_gt911_configure(&config)
    GT->>HW: Sonde I2C + écriture des registres de configuration
    HW-->>GT: ACK
    GT-->>TH: ESP_OK

    loop interrogation de la boucle principale
        App->>TH: touch_read()
        TH->>GT: touch_gt911_read()
        GT->>HW: Lecture I2C des registres d'état et de point
        HW-->>GT: x, y bruts, pressed
        GT-->>TH: touch_gt911_data_t
        TH-->>App: touch_point_t (x, y déjà en pixels écran)
    end
```

Le pilote GT911 applique en interne les drapeaux `swap_xy`, `invert_x` et `invert_y` (provenant de `hw_config.h`). Les coordonnées renvoyées correspondent à la résolution native du panneau, aucun post-traitement n'est donc nécessaire.

La structure `touch_gt911_config_t` utilisée à l'initialisation :

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,  // auto-detected from device registers
    .y_max         = 0,  // auto-detected from device registers
};
```

---

### Variante B — GT911 / I2C, coordonnées remises à l'échelle

**Cartes :** `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`

Initialisation identique à la variante A. La différence se situe dans `touch_read()` :

```c
// GT911 config registers report ~468x253 for an 800x480 physical panel.
// Rescale to actual SCREEN_WIDTH / SCREEN_HEIGHT at read time.
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

```mermaid
flowchart TD
    A["touch_read() appelé"] --> B{s_initialized?}
    B -- Non --> C["return\n{pressed=false, x=-1, y=-1}"]
    B -- Oui --> D["touch_gt911_read()"]
    D --> E{is_pressed?}
    E -- Non --> C
    E -- Oui --> F["pt.x = data.x * SCREEN_WIDTH / get_x_max()\npt.y = data.y * SCREEN_HEIGHT / get_y_max()"]
    F --> G["return {pressed=true, x, y}"]
```

> **Pourquoi une remise à l'échelle est nécessaire :** Le GT911 stocke sa propre résolution maximale dans des registres de configuration internes à la puce. Sur ces panneaux, la valeur programmée (~468 / ~253) ne correspond pas à la résolution physique du panneau RGB (800 × 480). `touch_gt911_get_x_max()` / `get_y_max()` relisent ce que le circuit intégré indique réellement, la remise à l'échelle est donc toujours exacte, quelle que soit la valeur de configuration.

---

### Variante C — XPT2046 / SPI matériel partagé

**Board:** `esp32_3248s035r`

Le XPT2046 est ajouté comme second périphérique SPI sur le même bus `TFT_HOST` utilisé par l'écran LCD ST7796. `touch_init()` doit donc être appelé **après** que `st7796_init()` ait configuré le bus.

```mermaid
sequenceDiagram
    participant App as app_main
    participant ST as st7796_init() [called first]
    participant TH as touch.c
    participant SPI as ESP-IDF spi_master
    participant HW as XPT2046 IC

    App->>ST: st7796_init() - configures TFT_HOST bus
    App->>TH: touch_init()
    TH->>SPI: spi_bus_add_device(TFT_HOST, &dev_cfg, &s_spi_dev)
    SPI-->>TH: s_spi_dev handle

    loop main loop polling
        App->>TH: touch_read()
        TH->>SPI: read_reg12(CMD_Z1_READ)
        TH->>SPI: read_reg12(CMD_Z2_READ)
        TH->>TH: z = z1 + 4095 - z2
        alt z < TOUCH_PRESSURE_THRESHOLD
            TH-->>App: {pressed=false, x=-1, y=-1}
        else touched
            TH->>SPI: read_reg12(CMD_X_READ)
            TH->>SPI: read_reg12(CMD_Y_READ)
            TH->>TH: apply swap_xy / mirror_x / mirror_y flags
            TH->>TH: calibrate(raw, cal_min, cal_max, screen_range)
            TH-->>App: {pressed=true, x, y}
        end
    end
```

#### Protocole de lecture brute du XPT2046 (`read_reg12`)

Chaque transaction SPI est un échange full-duplex de 3 octets. Le résultat ADC 12 bits occupe les bits de poids fort de la réponse 16 bits :

```
TX: [ CMD ][ 0x00 ][ 0x00 ]
RX: [ --- ][ MSB  ][ LSB  ]
result = (MSB << 8 | LSB) >> 3   // 12-bit ADC value [0..4095]
```

Octets de commande XPT2046 utilisés :

| Constante | Valeur | Mesure |
|---|---|---|
| `CMD_X_READ` | `0xD0` | Position X |
| `CMD_Y_READ` | `0x90` | Position Y |
| `CMD_Z1_READ` | `0xB0` | Pression Z1 |
| `CMD_Z2_READ` | `0xC0` | Pression Z2 |

#### Détection de la pression

```c
int16_t z = z1 + 4095 - z2;
if (z < TOUCH_PRESSURE_THRESHOLD) { return; }  // TOUCH_PRESSURE_THRESHOLD = 300
```

Il ne s'agit pas de la formule d'impédance de la documentation technique du XPT2046, mais elle est fiable en pratique pour distinguer une pression réelle du bruit du panneau.

#### Calibration linéaire (`calibrate`)

```c
static int16_t calibrate(int16_t raw, int16_t cal_min, int16_t cal_max, int16_t range)
{
    int32_t clamped = (raw > cal_min) ? (raw - cal_min) : 0;
    return (int16_t)(clamped * range / (cal_max - cal_min));
}
```

`TOUCH_CALIBRATION_X_MIN`, `TOUCH_CALIBRATION_X_MAX`, `TOUCH_CALIBRATION_Y_MIN`, `TOUCH_CALIBRATION_Y_MAX` sont définis dans le `hw_config.h` de chaque carte.

#### Ordre de transformation des axes

Appliqué après les lectures brutes et avant la calibration :

```
1. TOUCH_SWAP_XY_FLAG  → swap raw_x ↔ raw_y
2. TOUCH_MIRROR_X_FLAG → raw_x = 4095 - raw_x
3. TOUCH_MIRROR_Y_FLAG → raw_y = 4095 - raw_y
4. calibrate() to pixel coordinates
```

---

### Variante D — XPT2046 / SPI bit-bang

**Carte :** `esp32_2432s028r`

Utilise un bus SPI bit-bang sur GPIO dédiés (indépendant du bus d'affichage). Les affectations de broches et les constantes de calibration se trouvent dans `hw_config.h`. La structure est équivalente à celle de la variante C, sans l'étape `spi_bus_add_device`. Voir la référence du pilote partagé dans [`bsp_touch_controllers`](bsp_touch_controllers.md) → `touch_xpt2046`.

---

## Flux de données : du tactile au menu Factory

```mermaid
flowchart LR
    HW["CI tactile\n(GT911 / XPT2046)"] -->|interrogation I2C ou SPI| TR["touch_read()\ntouch_point_t"]
    TR -->|pressed + x,y| THT["touch_hint_hit_test()\nfactory_input_dispatch"]
    THT -->|index du bouton touché| DB["dispatch_button()\nfactory_input_dispatch"]
    DB -->|MENU_UP / MENU_DOWN\n/ SELECT| MS["menu_move() / menu_select()\nfactory_menu_system"]
    MS --> EA["execute_selected_action()\nfactory_update_actions"]
```

`touch_hint_hit_test()` compare la coordonnée `(x, y)` aux rectangles des indices de boutons affichés à l'écran par [`factory_graphics`](factory_graphics.md) (`draw_button_hint_at`). Lorsqu'un contact est détecté, `dispatch_button()` déclenche le même chemin de code qu'un appui sur un bouton physique depuis [`factory_buttons`](factory_buttons.md).

## Pattern de garde d'initialisation

Toutes les implémentations utilisent la même expression de garde pour rendre `touch_read()` sûr avant que `touch_init()` n'ait réussi :

```c
static bool s_initialized = false;

void touch_init(void) {
    // ... hardware setup ...
    if (error) { return; }   // s_initialized stays false
    s_initialized = true;
}

touch_point_t touch_read(void) {
    touch_point_t pt = { .pressed = false, .x = -1, .y = -1 };
    if (!s_initialized) {
        return pt;
    }
    // ... hardware poll ...
}
```

Cela signifie que le menu usine continue de fonctionner via les boutons physiques même si le contrôleur tactile échoue à s'initialiser.

---

## Dépendances

| Dépendance | Type | Utilisée par les variantes |
|---|---|---|
| `touch_gt911` (`hardware/common/drivers/touch_gt911`) | Pilote BSP partagé | A, B |
| `bus_i2c` (`hardware/common/drivers/bus_i2c`) | Pilote BSP partagé | A, B |
| `ESP-IDF spi_master` | Composant ESP-IDF | C, D |
| `hw_config.h` | En-tête local à la carte (constantes de broches/calibration) | Toutes |
| `factory_log.h` | Macro de journalisation du menu usine | Toutes |

Pour l'API complète du pilote partagé, voir [`bsp_touch_controllers`](bsp_touch_controllers.md) et [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Disposition des fichiers

```
boards/
├── esp32_2432s028r/Factory/main/
│   └── touch.h                     # touch_point_t; XPT2046 bit-banged SPI
├── esp32_3248s035c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32_3248s035r/Factory/main/
│   ├── touch.h                     # touch_point_t; XPT2046 shared HW SPI
│   └── touch.c                     # Variant C — XPT2046 shared SPI + calibration
├── esp32s3_4827s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32s3_8048_touch_lcd_7/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
├── esp32s3_8048s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
└── esp32s3_8048s050c/Factory/main/
    ├── touch.h                     # touch_point_t; GT911 I2C
    └── touch.c                     # Variant B — GT911 rescaled
```

---

## Modules associés

| Module | Relation |
|---|---|
| [`factory_app`](factory_app.md) | Parent — assemble tous les sous-modules matériels du menu usine |
| [`factory_input_dispatch`](factory_input_dispatch.md) | Consommateur — appelle `touch_read()` et convertit les coordonnées en événements du menu |
| [`factory_buttons`](factory_buttons.md) | Source d'entrée sœur — boutons GPIO physiques, même chemin de distribution |
| [`factory_encoder`](factory_encoder.md) | Source d'entrée sœur — encodeur rotatif pour la navigation dans le menu |
| [`factory_lcd_drivers`](factory_lcd_drivers.md) | Doit être initialisé en premier sur les cartes à SPI partagé (`esp32_3248s035r`) |
| [`factory_graphics`](factory_graphics.md) | Affiche les zones d'indication des boutons dont les coordonnées sont vérifiées par `touch_hint_hit_test()` |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | Fournit les pilotes matériels partagés `touch_gt911` et `touch_xpt2046` |
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Fournit `bus_i2c_init()` utilisé par les variantes GT911 |
