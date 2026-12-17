---
title: "Module BSP USB Serial"
---

# Module BSP USB Serial

Le module `bsp_usb_serial` fournit le pilote hôte USB OTG de bas niveau pour la communication USB-série sur le firmware du Pibot CNC Pendant. Fonctionnant sur le périphérique USB OTG intégré de l'ESP32-S3, il initialise la pile hôte USB, gère une tâche d'événements FreeRTOS dédiée et enregistre un ensemble de pilotes Virtual COM Port (VCP) qui couvrent les chipset d'adaptateurs USB-série les plus courants que l'on trouve sur les contrôleurs CNC et leurs accessoires.

Ce module se situe au bas de la pile de transport série USB. La couche supérieure — `ESP3DUsbSerialClient` (voir [serial_transports.md](Communication_Transports.md)) — s'appuie sur ce pilote pour mettre en œuvre le cycle de vie complet de la connexion, la mise en mémoire tampon RX/TX, la négociation du débit et l'intégration avec l'hôte GCode.

---

## Aperçu de l'architecture

```mermaid
graph TB
    subgraph HAL["Couche d'abstraction matérielle (bsp_usb_serial)"]
        direction TB
        PHY["USB OTG PHY\n(Interne, mode hôte)"]
        HOST["Bibliothèque hôte USB ESP-IDF\nusb_host_install / usb_host_uninstall"]
        TASK["usb_lib_task\n(FreeRTOS - usb_lib)"]
        CDC["Pilote hôte CDC-ACM\ncdc_acm_host_install"]
        VCP_SVC["Service VCP\nesp_usb::VCP"]

        subgraph BUILTIN["Pilotes VCP intégrés (ESP-IDF)"]
            FT["FT23x (FTDI)"]
            CP["CP210x (Silicon Labs)"]
            CH34["CH34x (WCH)"]
        end

        subgraph CUSTOM["Pilotes VCP personnalisés (projet)"]
            PL["PL2303 (Prolific)"]
            CH91["CH9102 (WCH)"]
            STM["STM32 VCP\n(STMicroelectronics)"]
        end

        PHY --> HOST
        HOST --> TASK
        HOST --> CDC
        CDC --> VCP_SVC
        VCP_SVC --> BUILTIN
        VCP_SVC --> CUSTOM
    end

    subgraph APP["Couche applicative"]
        USB_CLIENT["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    CUSTOM --> USB_CLIENT
    BUILTIN --> USB_CLIENT
    USB_CLIENT -->|"connectDevice() / VCP::open()"| VCP_SVC
```

---

## Composants du module

### Carte des fichiers

| Fichier | Rôle |
|------|------|
| `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` | Init/désinit de l'hôte, tâche USB lib, enregistrement des pilotes VCP |
| `hardware/drivers_usb_otg/usb_serial/ch9102/usb_host_ch9102_vcp.c` | Pilote VCP personnalisé — WCH CH9102(F/X) |
| `hardware/drivers_usb_otg/usb_serial/pl2303/usb_host_pl2303_vcp.c` | Pilote VCP personnalisé — Prolific PL2303 |
| `hardware/drivers_usb_otg/usb_serial/stm32/usb_host_stm32_vcp.c` | Pilote VCP personnalisé — VCP USB natif STM32 |

---

## Fonctions principales

### `usb_serial.cpp` — Cycle de vie de l'hôte

#### `usb_serial_init()`

Initialise le PHY USB OTG interne en mode hôte, puis installe la bibliothèque hôte USB ESP-IDF.

```
usb_new_phy()          — USB_PHY_CTRL_OTG, USB_PHY_TARGET_INT, USB_OTG_MODE_HOST
usb_host_install()     — skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1
```

Doit être appelé avant `usb_serial_create_task()`. Retourne `ESP_FAIL` si l'hôte ne peut pas être installé.

#### `usb_serial_create_task()`

Crée la tâche FreeRTOS `usb_lib` et réalise le démarrage complet de la pile CDC+VCP :

1. Épingle `usb_lib_task` au cœur configuré avec `ESP3D_USB_LIB_TASK_PRIORITY` / `ESP3D_USB_LIB_TASK_SIZE`.
2. Appelle `cdc_acm_host_install(NULL)`.
3. Enregistre les six pilotes VCP (voir [Enregistrement des pilotes VCP](#enregistrement-des-pilotes-vcp) ci-dessous).

Retourne `ESP_FAIL` si la tâche ne peut pas être créée ou si l'installation de CDC-ACM échoue.

#### `usb_lib_task(void *arg)`

Tâche FreeRTOS permanente (s'exécute sur `ESP3D_USB_LIB_TASK_CORE`). Elle appelle `usb_host_lib_handle_events()` dans une boucle bloquante — encapsulée dans un `try/catch` pour absorber les exceptions sporadiques qui peuvent survenir lors de la déconnexion d'un appareil. Elle réagit à deux indicateurs d'événement :

| Indicateur | Action |
|------|--------|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Appelle `usb_host_device_free_all()` |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Journalise, continue (prend en charge la reconnexion) |

#### `usb_serial_deinit()`

Détruit la pile dans l'ordre inverse :

```
usb_serial_delete_task()   →  cdc_acm_host_uninstall / vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()
usb_del_phy()
```

> **Remarque :** `usb_host_uninstall()` retourne `ESP_ERR_INVALID_STATE` si un appareil est toujours connecté ; l'erreur est journalisée mais la désinitialisation continue.

#### `usb_serial_delete_task()`

Tente d'abord `cdc_acm_host_uninstall()`. Si cela échoue, supprime de force la poignée de tâche et retourne `ESP_OK` afin de permettre à l'appelant de poursuivre la destruction dans tous les cas.

---

### Enregistrement des pilotes VCP

Les six pilotes sont enregistrés pendant `usb_serial_create_task()` via le modèle `esp_usb::VCP::register_driver<T>()` :

```mermaid
graph LR
    REG["Service VCP\nesp_usb::VCP"]
    REG --> FT["FT23x - FTDI\n(intégré à ESP-IDF)"]
    REG --> CP["CP210x - Silicon Labs\n(intégré à ESP-IDF)"]
    REG --> CH34["CH34x - WCH\n(intégré à ESP-IDF)"]
    REG --> PL["PL2303 - Prolific\n(projet personnalisé)"]
    REG --> CH91["CH9102 - WCH\n(projet personnalisé)"]
    REG --> STM["STM32VCP - STMicroelectronics\n(projet personnalisé)"]
```

Lorsque `VCP::open()` est appelé par la couche supérieure, le service sonde les pilotes enregistrés dans l'ordre et sélectionne le premier dont le VID/PID correspond à l'appareil connecté. Les pilotes personnalisés branchent leurs propres callbacks `line_coding_set` / `set_control_line_state` (et éventuellement `line_coding_get`) directement dans la table de fonctions d'interface `cdc_acm_dev_hdl_t` au moment de l'ouverture.

---

## Détails des pilotes VCP personnalisés

### CH9102 (`usb_host_ch9102_vcp.c`)

Cible les chipsets WCH CH9102F et CH9102X (VID `0x1A86`). Ces puces utilisent une interface de registres spécifique au fabricant (`CMD_WRITE = 0x9A`) plutôt que les requêtes de classe CDC standard.

#### PIDs pris en charge (ordre de sondage automatique)

| PID | Variante |
|-----|---------|
| `CH9102F_PID` | CH9102F |
| `CH9102X_PID` | CH9102X |

#### Algorithme de débit

Une valeur de registre sur 16 bits est calculée à partir d'une formule personnalisée de diviseur d'horloge. La source d'horloge est sélectionnée par bandes :

| Plage de débit | Source d'horloge | Octet diviseur `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 | 3 |
| > 2 941 bps | 750 000 | 2 |
| > 367 bps | 93 750 | 1 |
| ≤ 367 bps | 11 719 | 0 |

Cas particuliers : 921 600 bps → `(0xF3, 7)` et 307 200 bps → `(0xD9, 7)`.

La valeur obtenue est écrite dans le registre `0x1312` avec le bit 7 à 1 : `wValue = (factor << 8) | divisor | 0x80`.

#### Registre de contrôle de ligne (LCR — `0x2518`)

| Champ de bits | Signification |
|---|---|
| `0x80` | Activation RX |
| `0x40` | Activation TX |
| `0x20` | Sélection de parité mark/space |
| `0x10` | Parité paire |
| `0x08` | Activation de la parité |
| `0x04` | 2 bits de stop |
| `0x03/02/01/00` | 8/7/6/5 bits de données |

#### Contrôle du modem (`CMD_MODEM_OUT = 0xA4`)

DTR → bit 5 (`0x20`), RTS → bit 6 (`0x40`). Les deux signaux sont écrits dans une seule requête fabricant.

---

### PL2303 (`usb_host_pl2303_vcp.c`)

Cible les Prolific PL2303 et leurs variantes (VID `0x067B`).

#### PIDs pris en charge (ordre de sondage automatique)

| Constante PID | Variante |
|---|---|
| `PL2303_PID` | Standard |
| `PL2303_PID_HXD` | Variante HXD |
| `PL2303_PID_RSAQ2` | RSAQ2 |
| `PL2303_PID_DCU11` | DCU11 |

#### Débit

Le débit est réparti entre les champs `wValue` (16 bits de poids fort) et `wIndex` (16 bits de poids faible) d'une requête fabricant `SET_LINE_CTL (0x20)`, conformément au protocole du pilote Linux PL2303 HX.

#### Contrôle de ligne

Tous les paramètres de ligne (bits de données, parité, bits de stop) sont encodés dans une valeur sur 16 bits puis écrits au moyen d'une seconde requête `SET_LINE_CTL` :

| Paramètre | Encodage |
|---|---|
| Bits de données | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Parité | None/Odd/Even/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Bits de stop | 1→`0x00`, 2→`0x04` |

#### Contrôle du modem

DTR et RTS sont activés/désactivés au moyen de requêtes fabricant distinctes :

| Signal | Requête d'activation | Requête de désactivation |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (`usb_host_stm32_vcp.c`)

Cible les microcontrôleurs STM32 configurés en VCP USB (VID `0x0483`). Contrairement aux puces WCH et Prolific, le firmware STM32 met en œuvre les requêtes de classe CDC standard — aucune commande fabricant n'est nécessaire.

#### PIDs pris en charge (ordre de sondage automatique)

| Constante PID | Carte |
|---|---|
| `STM32F4_DISCOVERY_PID` | STM32F4 Discovery |
| `STM32F1_BLUEPILL_PID` | STM32F1 Blue Pill |
| `STM32G0_NUCLEO_PID` | STM32G0 Nucleo |
| `STM32H7_NUCLEO_PID` | STM32H7 Nucleo |
| `STM32L4_NUCLEO_PID` | STM32L4 Nucleo |

#### Requêtes de classe CDC utilisées

| Fonction | Requête CDC | Direction |
|---|---|---|
| `stm32_line_coding_set` | `SET_LINE_CODING` | classe, interface OUT |
| `stm32_line_coding_get` | `GET_LINE_CODING` | classe, interface IN |
| `stm32_set_control_line_state` | `SET_CONTROL_LINE_STATE` | bitmap : DTR=bit0, RTS=bit1 |

STM32VCP est le seul pilote de ce module qui fournit également `line_coding_get`.

---

## Récapitulatif des appareils pris en charge

| Chipset | Fabricant | VID | Source du pilote | Remarques |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | Intégré à ESP-IDF | Pont USB-UART courant |
| CP210x | Silicon Labs | `0x10C4` | Intégré à ESP-IDF | Très courant sur les cartes de développement |
| CH34x | WCH | `0x1A86` | Intégré à ESP-IDF | Séries CH340/CH341 |
| PL2303 | Prolific | `0x067B` | Personnalisé au projet | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Personnalisé au projet | Pont WCH plus récent |
| STM32 VCP | STMicroelectronics | `0x0483` | Personnalisé au projet | Cartes F1/F4/G0/H7/L4 |

---

## Séquence d'initialisation et de destruction

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient<br/>(Couche application)
    participant Init as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as Bibliothèque hôte USB
    participant Task as usb_lib_task
    participant CDC as Pilote CDC-ACM
    participant VCP as Service VCP

    App->>Init: usb_serial_init()
    Init->>PHY: usb_new_phy() - mode hôte
    Init->>Host: usb_host_install()
    Init-->>App: ESP_OK

    App->>Init: usb_serial_create_task()
    Init->>Task: xTaskCreatePinnedToCore(usb_lib_task)
    Init->>CDC: cdc_acm_host_install()
    Init->>VCP: enregistre FT23x, CP210x, CH34x
    Init->>VCP: enregistre PL2303, CH9102, STM32VCP
    Init-->>App: ESP_OK

    loop Boucle d'événements USB
        Task->>Host: usb_host_lib_handle_events()
        Host-->>Task: event_flags
        alt NO_CLIENTS
            Task->>Host: usb_host_device_free_all()
        else ALL_FREE
            Task->>Task: journalisation & poursuite (prise en charge de la reconnexion)
        end
    end

    App->>Init: usb_serial_deinit()
    Init->>CDC: cdc_acm_host_uninstall()
    Init->>Task: vTaskDelete(usb_serial_xHandle)
    Init->>Host: usb_host_device_free_all()
    Init->>Host: usb_host_uninstall()
    Init->>PHY: usb_del_phy()
```

---

## Flux de connexion de l'appareil

```mermaid
sequenceDiagram
    participant Conn as Tâche de connexion<br/>(esp3d_usb_serial_connection_task)
    participant Client as ESP3DUsbSerialClient
    participant VCP as Service VCP
    participant Driver as Pilote VCP correspondant<br/>(CH9102 / PL2303 / STM32 / …)
    participant CDC as Hôte CDC-ACM

    Conn->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, interface, config)
    VCP->>Driver: xxx_vcp_open(pid, interface, config)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: Branchement des callbacks intf_func\n(line_coding_set, set_control_line_state)
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: Poignée CdcAcmDevice

    Client->>Driver: line_coding_set() - vitesse / format
    Client->>Driver: set_control_line_state() - DTR / RTS

    loop Données RX
        CDC-->>Client: rx_callback(data, len)
        Client->>Client: handle_rx() → insertion dans la file RX
    end

    alt Événement de déconnexion du périphérique
        CDC-->>Client: handle_event(DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
    end
```

---

## Dépendances

```mermaid
graph TD
    subgraph This["bsp_usb_serial"]
        usb_serial["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

subgraph IDF["Composants ESP-IDF"]
        usb_host_lib["usb/usb_host.h"]
        cdc_acm["usb/cdc_acm_host.h"]
        usb_phy["esp_private/usb_phy.h"]
        cdc_common["esp_private/cdc_host_common.h"]
        usb_types["usb/usb_types_ch9.h"]
        vcp_idf["usb/vcp.hpp\nvcp_ch34x / vcp_cp210x / vcp_ftdi"]
    end

    subgraph App["Couche applicative"]
        usb_client["ESP3DUsbSerialClient\nserial_transports"]
    end

    subgraph Log["Journalisation"]
        esp3d_log["esp3d_log\nPlateforme principale"]
    end

    usb_serial --> usb_host_lib
    usb_serial --> cdc_acm
    usb_serial --> usb_phy
    usb_serial --> vcp_idf
    usb_serial --> ch9102
    usb_serial --> pl2303
    usb_serial --> stm32
    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types
    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types
    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types
    usb_serial --> Log
    App --> usb_serial
```

### Dépendances externes

| Dépendance | Source | Rôle |
|---|---|---|
| `usb/usb_host.h` | ESP-IDF | Bibliothèque hôte USB (installation, boucle d'événements, gestion des appareils) |
| `usb/cdc_acm_host.h` | ESP-IDF | Pilote hôte de classe CDC-ACM |
| `esp_private/usb_phy.h` | ESP-IDF | Contrôle du PHY USB OTG interne |
| `esp_private/cdc_host_common.h` | ESP-IDF | Internes de `cdc_acm_dev_hdl_t` pour accrocher `intf_func` |
| `usb/vcp.hpp` + en-têtes des puces | ESP-IDF | Abstraction VCP + FT23x, CP210x, CH34x intégrés |
| `freertos/task.h` | ESP-IDF | Création, épinglage et suppression de tâche |
| `esp3d_log` | Core Platform | Journalisation structurée (voir [logging.md](esp3d_log.md)) |

---

## Résumé de la tâche FreeRTOS

| Nom de la tâche | Fonction | Pile | Priorité | Cœur |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Les constantes de la tâche sont définies dans `usb_serial_def.h`. La tâche s'exécute pendant toute la durée de vie du service série USB et ne doit pas être privée de temps CPU, car elle pilote tous les événements de l'hôte USB, y compris l'énumération et la déconnexion des appareils.

---

## Notes de conception

### Gestion des exceptions dans `usb_lib_task`

L'appel à `usb_host_lib_handle_events()` est encapsulé dans un `try/catch(...)`. C'est volontaire : un problème connu d'ESP-IDF peut produire des exceptions C++ fantaisistes lors des événements de débranchement à chaud d'un appareil. Les intercepter évite que la tâche ne s'arrête brutalement et préserve la capacité de reconnexion.

### Déconnexion différée

`ESP3DUsbSerialClient::handle_event()` ne détruit pas directement le `CdcAcmDevice` lorsque `CDC_ACM_HOST_DEVICE_DISCONNECTED` se déclenche (cet événement provient du contexte de la tâche hôte USB). Il définit plutôt `_connected = false` et `_disconnect_pending = true`. La destruction réelle de l'appareil est différée jusqu'à `handle()` ou `end()`, qui possèdent le mutex TX et peuvent libérer l'objet en toute sécurité, sans concurrence avec le chemin bloquant `tx_blocking()`.

### Propriété du PHY

`usb_serial_init()` prend la propriété exclusive du PHY USB OTG interne via `usb_new_phy()` et passe `skip_phy_setup = true` à `usb_host_install()` afin d'empêcher la bibliothèque hôte de reconfigurer le PHY. Le handle est stocké dans la statique `phy_hdl` privée du module et n'est libéré que dans `usb_serial_deinit()`.

### Modèle d'accrochage des pilotes personnalisés

Les trois pilotes personnalisés du projet partagent le même modèle d'intégration :

1. Ouvrir l'appareil CDC-ACM via `cdc_acm_host_open()` en utilisant le VID et le PID spécifiques à la puce.
2. Obtenir le `cdc_acm_dev_hdl_t` brut.
3. Remplacer `intf_func.line_coding_set` et `intf_func.set_control_line_state` (et `line_coding_get` pour STM32) par des implémentations spécifiques à la puce.

Cela signifie que les appels publics `cdc_acm_host_line_coding_set()` et `cdc_acm_host_set_control_line_state()` de la couche hôte CDC-ACM sont acheminés de manière transparente vers le protocole de la puce correcte, sans aucune modification dans la couche supérieure.

---

## Documentation associée

- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient` : le client série USB de niveau application qui consomme ce pilote
- [bsp.md](bsp.md) — Vue d'ensemble complète du module BSP et des modules de pilotes voisins
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Séquence d'initialisation de la carte qui détermine quel transport est actif
- [logging.md](esp3d_log.md) — Référence des macros `esp3d_log` / `esp3d_log_e`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Cycle de vie de la connexion entre transports et codes d'état
