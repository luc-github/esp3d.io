---
title: "Module des boutons d'usine"
---

# Module des boutons d'usine

## Aperçu

Le module `factory_buttons` est un pilote de boutons GPIO léger et portable, utilisé exclusivement au sein de l'[Application d'usine](factory_app.md). Il fournit une API minimale basée sur l'interrogation (polling) pour initialiser, interroger et attendre jusqu'à trois boutons-poussoirs physiques sur les cartes ESP32 prises en charge, pendant les tests en usine et les opérations de programmation du firmware.

L'implémentation est **identique sur toutes les cartes prises en charge**. Les affectations de broches propres à chaque carte sont isolées dans le `hw_config.h` de chaque carte, ce qui maintient la logique du pilote entièrement générique. Les cartes qui n'ont pas de boutons physiques (où les broches sont définies comme `GPIO_NUM_NC`) sont gérées en toute sécurité : l'initialisation ne fait alors rien silencieusement et toutes les requêtes renvoient `false`/`BTN_NONE`.

---

## Architecture et position dans l'application d'usine

Le module `factory_buttons` est l'un des nombreux pilotes d'entrée matériels qui alimentent en événements d'entrée la logique centrale de l'application d'usine. Avec les pilotes [Encodeur d'usine](factory_encoder.md) et [Tactile d'usine](factory_touch.md), il fournit la couche d'entrée de navigation physique utilisée par le sous-système de distribution des entrées (Factory Input Dispatch).

```mermaid
graph TD
    subgraph Factory_Application["Application d'usine (factory_app)"]
        CORE["factory_core<br/>(app_main, système de menus)"]
        DISPATCH["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]
        FEEDBACK["factory_visual_feedback<br/>(draw_progress, draw_result…)"]
        ACTIONS["factory_update_actions<br/>(action_sd_update, action_boot_partition…)"]

        subgraph Hardware_Drivers["Pilotes d'entrée matériels"]
            BUTTONS["📦 factory_buttons<br/>(buttons_init, button_is_pressed,<br/>button_wait_press)"]
            ENCODER["factory_encoder<br/>(encoder_init, encoder_read)"]
            TOUCH["factory_touch<br/>(touch_init, touch_read)"]
        end
    end

    BUTTONS --> DISPATCH
    ENCODER --> DISPATCH
    TOUCH --> DISPATCH
    DISPATCH --> CORE
    CORE --> FEEDBACK
    CORE --> ACTIONS

    subgraph Support_Drivers["Pilotes de support"]
        GFX["factory_graphics<br/>(gfx_*)"]
        BUZZER["factory_buzzer<br/>(buzzer_beep_short)"]
        SDCARD["factory_sdcard<br/>(sdcard_mount/unmount)"]
    end

    FEEDBACK --> GFX
    ACTIONS --> SDCARD
    DISPATCH --> BUZZER
```

---

## Composants du module

Le module expose une API à quatre fonctions. Une fonction (`pin_bit`) est un utilitaire interne `static` non visible en dehors de l'unité de traduction ; les trois autres forment l'interface publique déclarée dans `buttons.h`.

```mermaid
classDiagram
    class factory_buttons {
        -gpio_num_t btn_pins[3]
        -uint64_t pin_bit(gpio_num_t pin)
        +void buttons_init()
        +bool button_is_pressed(button_id_t btn)
        +button_id_t button_wait_press(uint32_t timeout_ms)
    }

    class buttons_h {
        <<header>>
        +BTN_NONE
        +BTN_1
        +BTN_2
        +BTN_3
        +button_id_t
    }

    class hw_config_h {
        <<board config>>
        +BUTTON_1_PIN
        +BUTTON_2_PIN
        +BUTTON_3_PIN
    }

    class esp_idf_gpio {
        <<ESP-IDF>>
        +gpio_config()
        +gpio_get_level()
        +GPIO_IS_VALID_GPIO()
    }

    class freertos {
        <<FreeRTOS>>
        +vTaskDelay()
        +pdMS_TO_TICKS()
    }

    factory_buttons --> buttons_h : declares types and API
    factory_buttons --> hw_config_h : reads pin assignments
    factory_buttons --> esp_idf_gpio : configures and reads GPIO
    factory_buttons --> freertos : delays for debounce and polling
```

---

## Référence de l'API

### `static uint64_t pin_bit(gpio_num_t pin)` *(interne)*

Convertit de manière sûre un numéro de GPIO en un masque de 64 bits compatible avec `gpio_config_t.pin_bit_mask`. Renvoie `0ULL` pour toute broche qui échoue à `GPIO_IS_VALID_GPIO()` (y compris `GPIO_NUM_NC = -1`). Cela évite au compilateur de signaler un décalage à gauche d'une valeur négative sur les cartes qui définissent les broches de boutons non utilisées comme `GPIO_NUM_NC`.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

---

### `void buttons_init(void)`

Configure les broches GPIO de `BTN_1`, `BTN_2` et `BTN_3` en entrées avec pull-up interne. Utilise `pin_bit()` pour construire le masque combiné ; **renvoie silencieusement sans appeler `gpio_config()`** si le masque calculé est nul (toutes les broches sont `GPIO_NUM_NC`), ce qui rend la fonction sûre sur les cartes sans boutons physiques.

| Paramètre GPIO           | Valeur                  | Justification                     |
|--------------------------|-------------------------|-----------------------------------|
| `mode`                   | `GPIO_MODE_INPUT`       | Lecture seule                     |
| `pull_up_en`             | `GPIO_PULLUP_ENABLE`    | Câblage actif-bas ; état au repos HIGH |
| `pull_down_en`           | `GPIO_PULLDOWN_DISABLE` | Inutile avec un pull-up           |
| `intr_type`              | `GPIO_INTR_DISABLE`     | Interrogation pure, pas d'ISR     |

**Appelé par :** `app_main` dans [factory_core](factory_app.md) lors de l'initialisation matérielle.

---

### `bool button_is_pressed(button_id_t btn)`

Lecture instantanée et non bloquante du niveau GPIO. Renvoie `true` si le bouton indiqué est actuellement enfoncé.

| Condition                              | Valeur renvoyée |
|----------------------------------------|-----------------|
| `btn` hors de `[BTN_1, BTN_3]`         | `false`         |
| La broche n'est pas un GPIO valide     | `false`         |
| `gpio_get_level(pin) == 0`             | `true`          |
| `gpio_get_level(pin) == 1`             | `false`         |

Convention actif-bas : le bouton ramène la ligne GPIO à GND lorsqu'il est enfoncé ; la résistance de pull-up la maintient à HIGH lorsqu'il est relâché.

**Appelé par :** `button_wait_press()` (en interne) et directement par la couche de distribution des entrées lorsqu'une interrogation immédiate de l'état est nécessaire (par ex. `dispatch_button`).

---

### `button_id_t button_wait_press(uint32_t timeout_ms)`

Interrogation bloquante qui parcourt tous les boutons dans l'ordre (`BTN_1` → `BTN_3`) à intervalle de 20 ms. Lorsqu'un bouton est détecté comme enfoncé, un délai d'antirebond de 50 ms est appliqué et le niveau est revérifié. Renvoie l'identifiant du bouton une fois celui-ci complètement relâché, augmenté d'un délai de stabilisation de 50 ms après relâchement. Renvoie `BTN_NONE` en cas de dépassement de délai.

| Paramètre             | Valeur | Remarques                                        |
|-----------------------|--------|--------------------------------------------------|
| Intervalle d'interrogation | 20 ms | Détermine la latence de réponse au pire cas      |
| Délai d'antirebond    | 50 ms  | Appliqué à la détection de l'appui et à la stabilisation après relâchement |
| Timeout = 0           | —      | Attente infinie ; la boucle tourne jusqu'à ce qu'un bouton soit enfoncé |

**Appelé par :** `app_main` (vérification de la porte d'amorçage initiale) et `dispatch_button` (navigation dans les menus) dans [factory_core](factory_app.md).

---

## Flux de détection d'un appui sur un bouton

```mermaid
flowchart TD
    START([button_wait_press appelé]) --> TIMEOUT_CHECK{timeout_ms == 0\nou elapsed < timeout ?}
    TIMEOUT_CHECK -- Non --> RETURN_NONE([return BTN_NONE])
    TIMEOUT_CHECK -- Oui --> SCAN[Parcourir BTN_1 à BTN_3]
    SCAN --> PRESSED{button_is_pressed ?}
    PRESSED -- Non --> DELAY1[vTaskDelay 20 ms\nelapsed += 20]
    DELAY1 --> TIMEOUT_CHECK
    PRESSED -- Oui --> DEBOUNCE1[vTaskDelay 50 ms\nantirebond]
    DEBOUNCE1 --> RECHECK{button_is_pressed\nà nouveau ?}
    RECHECK -- Non / rebond --> DELAY1
    RECHECK -- Oui --> WAIT_RELEASE[Interroger jusqu'au relâchement\ntoutes les 20 ms]
    WAIT_RELEASE --> DEBOUNCE2[vTaskDelay 50 ms\nstabilisation post-relâchement]
    DEBOUNCE2 --> RETURN_BTN([return button_id_t])
```

---

## Matrice de support des cartes

L'implémentation du pilote est identique sur toutes les cartes. Seules les affectations de broches dans le `hw_config.h` de chaque carte diffèrent. Les cartes dépourvues de boutons physiques définissent les constantes de broches non utilisées à `GPIO_NUM_NC`, ce qui amène `buttons_init()` à ignorer complètement la configuration GPIO.

| Carte | Chemin du fichier de boutons | Notes |
|---|---|---|
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/buttons.c` | Jusqu'à 3 boutons physiques |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/buttons.c` | Jusqu'à 3 boutons physiques |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/buttons.c` | Jusqu'à 3 boutons physiques |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/buttons.c` | Jusqu'à 3 boutons physiques |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/buttons.c` | Jusqu'à 3 boutons physiques |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/buttons.c` | Jusqu'à 3 boutons physiques |

> **Note :** les cartes `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` et `pibot_pendant_v1_0` livrent elles aussi un `buttons.c`, mais sont classées sous `factory_hardware_drivers` / `factory_app_core` dans l'arborescence du module. Leurs implémentations suivent le même schéma identique.

---

## Dependencies

```mermaid
graph LR
    subgraph factory_buttons_mod["factory_buttons (buttons.c)"]
        IMPL[Implementation]
    end

    subgraph Internal_Headers["Board-local headers"]
        BTN_H["buttons.h\n(button_id_t, API declarations)"]
        HW_H["hw_config.h\n(BUTTON_1/2/3_PIN)"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        GPIO["driver/gpio.h\n(gpio_config, gpio_get_level,\nGPIO_IS_VALID_GPIO)"]
    end

    subgraph FreeRTOS_mod["FreeRTOS"]
        TASK["freertos/task.h\n(vTaskDelay, pdMS_TO_TICKS)"]
    end

    IMPL --> BTN_H
    IMPL --> HW_H
    IMPL --> GPIO
    IMPL --> TASK
```

| Dépendance | Type | Rôle |
|---|---|---|
| `buttons.h` | En-tête local | Déclare l'énumération `button_id_t` (`BTN_NONE`, `BTN_1`–`BTN_3`) et les prototypes de fonctions |
| `hw_config.h` | En-tête propre à la carte | Fournit les constantes de numéro de GPIO `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` |
| `driver/gpio.h` (ESP-IDF) | Système | `gpio_config_t`, `gpio_config()`, `gpio_get_level()`, `GPIO_IS_VALID_GPIO()` |
| `freertos/FreeRTOS.h` + `freertos/task.h` | Système | `vTaskDelay()`, `pdMS_TO_TICKS()` pour les délais d'antirebond et d'interrogation |

---

## Notes de conception

**Aucune interruption.**
Le pilote utilise une interrogation pure (`GPIO_INTR_DISABLE`). C'est intentionnel dans le contexte de l'application d'usine, où la simplicité et la prévisibilité l'emportent sur les gains d'efficacité de l'entrée par interruption. L'application d'usine ne fonctionne pas sous des contraintes d'interface temps réel.

**Convention actif-bas.**
Tous les boutons sont câblés pour tirer le GPIO à l'état bas lorsqu'ils sont enfoncés. Les résistances de pull-up internes sont activées afin que l'état au repos soit HIGH, sans nécessiter de composants externes.

**Garde `GPIO_NUM_NC`.**
La fonction utilitaire `pin_bit()` centralise la vérification des broches invalides. Cette conception permet à `buttons_init()` d'assembler un masque combiné pour les trois broches de boutons et d'ignorer complètement `gpio_config()` si la carte n'a pas de boutons physiques, plutôt que d'exiger des conditions par broche dispersées dans le code d'initialisation.

**Attente bloquante avec détection du relâchement.**
`button_wait_press()` attend que le bouton soit complètement relâché avant de renvoyer. Cela empêche le même appui d'être consommé deux fois (une fois à l'intérieur de `button_wait_press()`, une fois par une interrogation ultérieure de `button_is_pressed()` dans l'appelant) et supprime le besoin, pour les appelants, de mettre en place un suivi du relâchement.

**Portée limitée à l'application d'usine.**
Ce module est réservé à l'application d'usine. Le firmware de production utilise un système d'entrée distinct. Voir la [couche d'entrées physiques](Hardware_Peripheral_Drivers.md) du BSP (`phy_buttons_config_t`) et le pipeline des [événements de contrôle](Hardware_Peripheral_Drivers.md) du firmware principal pour la gestion des boutons à l'exécution dans l'application principale.

---

## Modules associés

| Module | Relation |
|---|---|
| [Application d'usine (factory_app)](factory_app.md) | Module parent ; gère l'ordre d'initialisation et appelle `buttons_init()` et `button_wait_press()` |
| [Encodeur d'usine](factory_encoder.md) | Pilote d'entrée de même niveau ; fournit la navigation par encodeur rotatif en alternative aux boutons-poussoirs |
| [Tactile d'usine](factory_touch.md) | Pilote d'entrée de même niveau ; fournit la navigation par écran tactile sur les cartes équipées d'un panneau capacitif |
| [Buzzer d'usine](factory_buzzer.md) | De même niveau ; fournit un retour sonore déclenché par la couche de distribution des entrées sur les événements de bouton |
| [Graphismes d'usine](factory_graphics.md) | De même niveau ; affiche les surcouches d'indication des boutons (`draw_button_hint_at`, `draw_button_hints`) qui correspondent aux boutons physiques traités ici |
| [Couche d'abstraction matérielle](Hardware_Peripheral_Drivers.md) | Fournit le pilote de boutons équivalent à l'exécution (`phy_buttons_config_t`) utilisé dans le firmware de production — non utilisé par l'application d'usine |
