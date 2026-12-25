---
title: "Module série USB"
---

# Module série USB

Le module `usb_serial` fournit une communication série de bas niveau en mode hôte USB OTG pour le firmware du Pibot CNC Pendant. Il initialise le périphérique USB OTG intégré de l'ESP32-S3 en mode hôte, installe la bibliothèque USB Host d'ESP-IDF et le pilote hôte CDC-ACM, puis enregistre un ensemble de pilotes de puces Virtual COM Port (VCP) qui couvrent collectivement les adaptateurs USB-série les plus courants que l'on trouve sur les cartes de commande CNC. Il est implémenté dans `hardware/drivers_usb_otg/usb_serial/` et est utilisé par le [`ESP3DUsbSerialClient`](Communication_Transports.md) de niveau application, qui gère la mise en mémoire tampon, la reconnexion et l'intégration au pipeline GCode.

---

## Objet et périmètre du module

| Préoccupation | Propriétaire |
|---|---|
| Initialisation de la PHY USB (mode hôte) | Ce module |
| Cycle de vie de la bibliothèque USB Host | Ce module |
| Installation du pilote hôte CDC-ACM | Ce module |
| Enregistrement des pilotes VCP (6 jeux de puces) | Ce module |
| Boucle d'événements de l'hôte USB (`usb_lib_task`) | Ce module |
| Ouverture du périphérique / débit / négociation des lignes de contrôle | Ce module (pilotes VCP) |
| Interrogation de la connexion, mise en mémoire tampon RX, pipeline GCode | [`ESP3DUsbSerialClient`](Communication_Transports.md) |
| Épinglage des broches au niveau de la carte et intégration BSP | [`bsp_usb_serial`](bsp_usb_serial.md) |

---

## Aperçu de l'architecture

```mermaid
graph TB
    subgraph AppLayer["Couche application"]
        USC["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph HWDriver["Pilote matériel série USB (ce module)\nhardware/drivers_usb_otg/usb_serial/"]
        direction TB
        INIT["usb_serial_init()\nusb_serial_create_task()\nusb_serial_deinit()"]
        TASK["usb_lib_task()\nFreeRTOS - Boucle d'événements de l'hôte USB"]
        CDC["Pilote hôte CDC-ACM\ncdc_acm_host_install()"]
        VCPSVC["Service VCP\nesp_usb::VCP"]

        subgraph BUILTIN["Pilotes VCP intégrés (ESP-IDF)"]
            FT["FT23x\n(FTDI)"]
            CP["CP210x\n(Silicon Labs)"]
            CH34["CH34x\n(WCH)"]
        end

        subgraph CUSTOM["Pilotes VCP personnalisés (projet)"]
            PL["PL2303\n(Prolific)\npl2303/"]
            CH91["CH9102\n(WCH)\nch9102/"]
            STM["STM32 VCP\n(STMicroelectronics)\nstm32/"]
        end

        INIT --> TASK
        INIT --> CDC
        CDC --> VCPSVC
        VCPSVC --> BUILTIN
        VCPSVC --> CUSTOM
    end

    subgraph ESPIDF["Pile USB ESP-IDF"]
        PHY["PHY USB OTG\n(Interne, mode hôte)"]
        HOSTLIB["bibliothèque usb_host"]
    end

    INIT --> PHY
    INIT --> HOSTLIB
    HOSTLIB --> TASK
    AppLayer -->|"usb_serial_init/create_task\nVCP::open()"| HWDriver
```

---

## Structure des répertoires

```
hardware/drivers_usb_otg/usb_serial/
├── usb_serial.cpp          ← PHY init, host library install, task creation, VCP registration
├── usb_serial.h            ← Public C API declarations
├── usb_serial_def.h        ← Task stack / priority / core constants
├── ch9102/
│   ├── usb_host_ch9102_vcp.c   ← CH9102 VCP driver (baud algorithm, LCR, modem control)
│   ├── vcp_ch9102.hpp          ← C++ VCP wrapper (auto-detect + open)
│   └── vcp_ch9102.h            ← VID/PID constants
├── pl2303/
│   ├── usb_host_pl2303_vcp.c   ← PL2303 VCP driver
│   ├── vcp_pl2303.hpp
│   └── vcp_pl2303.h
└── stm32/
    ├── usb_host_stm32_vcp.c    ← STM32 native USB CDC driver
    ├── vcp_stm32.hpp
    └── vcp_stm32.h
```

> Les FT23x, CP210x et CH34x sont gérés par les pilotes VCP intégrés au composant `usb_host` de ESP-IDF. Aucun fichier `.c` personnalisé n'est nécessaire pour ces chipsets.

---

## Relations entre composants

```mermaid
graph LR
    subgraph BSP["Hardware Abstraction Layer"]
        BSP_USB["bsp_usb_serial\n(BSP component group)"]
    end

    subgraph MOD["usb_serial module"]
        CORE["usb_serial.cpp\n(init / task / registration)"]
        CH9102["ch9102/\nusb_host_ch9102_vcp.c"]
        PL2303["pl2303/\nusb_host_pl2303_vcp.c"]
        STM32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph TRANS["Communication Transports"]
        CLIENT["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph GCODE["CNC Protocol & GCode Engine"]
        HOST["ESP3DGCodeHostService"]
    end

    BSP_USB --> MOD
    CORE --> CH9102
    CORE --> PL2303
    CORE --> STM32
    CLIENT --> CORE
    CLIENT --> HOST
```

---

## Fonctions principales

### `usb_serial_init()`

Amorce la pile hôte USB. Elle doit être appelée une seule fois avant qu'un périphérique VCP puisse être ouvert.

```c
esp_err_t usb_serial_init();
```

Séquence interne :
```
usb_new_phy()         ← USB_PHY_CTRL_OTG / USB_PHY_TARGET_INT / USB_OTG_MODE_HOST / speed auto
usb_host_install()    ← skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1, no enum filter
```

Le handle de la PHY est stocké dans la variable statique `phy_hdl` privée du module ; `skip_phy_setup = true` empêche la bibliothèque hôte de reconfigurer la PHY déjà initialisée.

---

### `usb_serial_create_task()`

Crée la tâche FreeRTOS `usb_lib` et termine l'initialisation de la pile.

```c
esp_err_t usb_serial_create_task();
```

Étapes effectuées :
1. `xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", ...)` — épinglée à `ESP3D_USB_LIB_TASK_CORE`
2. `cdc_acm_host_install(NULL)`
3. Six appels `VCP::register_driver<T>()` (dans l'ordre : FT23x, CP210x, CH34x, PL2303, CH9102, STM32VCP)

Renvoie `ESP_FAIL` si la tâche ne peut pas être créée ou si l'installation du CDC-ACM échoue.

---

### `usb_lib_task(void *arg)`

Tâche FreeRTOS permanente. Elle se bloque sur `usb_host_lib_handle_events(portMAX_DELAY, &event_flags)` et réagit aux événements de la bibliothèque :

| Indicateur d'événement | Action |
|---|---|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Appelle `usb_host_device_free_all()` pour libérer la mémoire du périphérique lorsqu'aucun client ne détient de handle ouvert |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Journalise l'événement ; continue la boucle afin de prendre en charge la reconnexion à chaud sans redémarrage |

L'appel à `usb_host_lib_handle_events()` est encapsulé dans un bloc `try/catch(...)` afin d'absorber les exceptions C++ spurieuses produites par la pile USB de l'IDF dans certaines situations de concurrence liées au débranchement à chaud. La capture de l'exception empêche la tâche de planter et préserve la capacité de reconnexion.

---

### `usb_serial_deinit()`

Détruit l'ensemble de la pile USB en ordre inverse :

```c
esp_err_t usb_serial_deinit();
```

```
usb_serial_delete_task()    → cdc_acm_host_uninstall() then vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()        ← may return ESP_ERR_INVALID_STATE if device still connected (logged, not fatal)
usb_del_phy(phy_hdl)
phy_hdl = NULL
```

### `usb_serial_delete_task()`

Tente d'abord `cdc_acm_host_uninstall()`. Si cela échoue (par exemple, si le périphérique est toujours actif), elle supprime de force le handle de la tâche et renvoie `ESP_OK` afin de permettre à l'appelant de poursuivre la destruction.

---

## Séquence d'initialisation

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient
    participant Mod as usb_serial.cpp
    participant PHY as PHY USB OTG
    participant Host as Bibliothèque hôte USB
    participant CDC as Pilote CDC-ACM
    participant VCP as Service VCP

    App->>Mod: usb_serial_init()
    Mod->>PHY: usb_new_phy() [mode hôte]
    Mod->>Host: usb_host_install()
    Mod-->>App: ESP_OK

    App->>Mod: usb_serial_create_task()
    Mod->>Host: xTaskCreatePinnedToCore(usb_lib_task)
    Mod->>CDC: cdc_acm_host_install()
    Mod->>VCP: register_driver<FT23x, CP210x, CH34x>()
    Mod->>VCP: register_driver<PL2303, CH9102, STM32VCP>()
    Mod-->>App: ESP_OK

    loop Boucle d'événements de l'hôte USB (usb_lib_task)
        Host-->>Mod: event_flags
        alt NO_CLIENTS
            Mod->>Host: usb_host_device_free_all()
        else ALL_FREE
            Mod->>Mod: journaliser et continuer
        end
    end
```

---

## Interface du pilote VCP

Chaque pilote VCP se branche sur le framework CDC-ACM en remplaçant trois pointeurs de fonction de la poignée `cdc_acm_dev_hdl_t` après avoir appelé `cdc_acm_host_open()` avec succès :

```c
cdc_hdl->intf_func.line_coding_set        = <driver>_line_coding_set;
cdc_hdl->intf_func.set_control_line_state = <driver>_set_control_line_state;
cdc_hdl->intf_func.line_coding_get        = <driver>_line_coding_get; // STM32 only
```

Ce mécanisme de hook signifie que les appels de la couche supérieure à `cdc_acm_host_line_coding_set()` et `cdc_acm_host_set_control_line_state()` sont acheminés de manière transparente vers le protocole propre à la puce correcte, sans aucune modification requise dans `ESP3DUsbSerialClient`.

### Flux d'ouverture VCP (modèle commun)

```mermaid
flowchart TD
    OPEN["xxx_vcp_open(pid, iface_idx, dev_config, &hdl)"]
    AUTO{"pid == PID_AUTO ?"}
    LOOP["Parcourir supported_pids[]\nappeler cdc_acm_host_open() pour chacun"]
    DIRECT["cdc_acm_host_open(VID, pid, ...)"]
    OK{"ESP_OK ?"}
    HOOK["Écrire les callbacks intf_func :\nline_coding_set\nset_control_line_state\n[line_coding_get - STM32 uniquement]"]
    RET_OK["Renvoyer ESP_OK + handle"]
    RET_FAIL["Renvoyer ESP_ERR_NOT_FOUND"]

    OPEN --> AUTO
    AUTO -->|oui| LOOP
    AUTO -->|non| DIRECT
    LOOP --> OK
    DIRECT --> OK
    OK -->|oui| HOOK --> RET_OK
    OK -->|non - tous les PID épuisés| RET_FAIL
```

---

## Pilotes VCP personnalisés

### CH9102 (WCH CH9102F / CH9102X)

**Fichier :** `ch9102/usb_host_ch9102_vcp.c`  
**VID :** `0x1A86` | **PID sondés automatiquement :** `CH9102F_PID`, `CH9102X_PID`

Utilise des requêtes spécifiques au fabricant (`CMD_WRITE = 0x9A`) adressées à une interface de registres — et non des requêtes de classe CDC standard.

#### Encodage du débit

Un prédiviseur d'horloge `b` est sélectionné en fonction de la bande de débit, puis un facteur `a` sur 8 bits est calculé avec un arrondi à l'entier le plus proche :

| Plage de débits | Source d'horloge | Prédiviseur `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 Hz | 3 |
| > 2 941 bps | 750 000 Hz | 2 |
| > 367 bps | 93 750 Hz | 1 |
| ≤ 367 bps | 11 719 Hz | 0 |

Deux cas spéciaux codés en dur : `921 600 bps → (0xF3, 7)`, `307 200 bps → (0xD9, 7)`.

Le résultat est écrit dans le registre `0x1312` sous la forme `(factor << 8) | divisor | 0x80` au moyen d'une requête fabricant `CH9102_CMD_WRITE`.

#### Registre de contrôle de ligne (`0x2518`)

| Bit(s) | Signification |
|---|---|
| `0x80` | Active RX |
| `0x40` | Active TX |
| `0x20` | Sélection de parité mark/space |
| `0x10` | Parité paire |
| `0x08` | Activation de la parité |
| `0x04` | 2 bits de stop (1 bit de stop lorsqu'il est à 0) |
| `0x03/02/01/00` | 8/7/6/5 bits de données |

#### Contrôle du modem

`CMD_MODEM_OUT (0xA4)` — DTR → bit 5 (`0x20`), RTS → bit 6 (`0x40`). Les deux sont écrits en une seule requête fabricant.

---

### PL2303 (famille Prolific PL2303)

**Fichier :** `pl2303/usb_host_pl2303_vcp.c`  
**VID :** `0x067B` | **PID sondés automatiquement :** `PL2303_PID`, `PL2303_PID_HXD`, `PL2303_PID_RSAQ2`, `PL2303_PID_DCU11`

Utilise des requêtes de classe fabricant (type de requête `0x40`) alignées sur le protocole du pilote Linux PL2303 HX.

#### Débit

Le débit sur 32 bits est réparti sur deux champs d'une requête fabricant `SET_LINE_CTL (0x20)` :
- `wValue` = 16 bits de poids fort du débit
- `wIndex` = 16 bits de poids faible du débit

#### Mot de contrôle de ligne

Les bits de données, la parité et les bits de stop sont combinés par OR dans une valeur sur 16 bits, puis écrits au moyen d'une seconde requête `SET_LINE_CTL` :

| Paramètre | Encodage de la valeur |
|---|---|
| Bits de données | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Parité | None/Odd/Even/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Bits de stop | 1→`0x00`, 2→`0x04` |

#### Contrôle du modem

DTR et RTS sont activés et désactivés au moyen de quatre requêtes d'écriture fabricant distinctes :

| Signal | Activation | Désactivation |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (STMicroelectronics)

**Fichier :** `stm32/usb_host_stm32_vcp.c`  
**VID :** `0x0483` | **PID sondés automatiquement :** F4 Discovery, F1 Bluepill, G0/H7/L4 Nucleo

Le firmware STM32 qui active le périphérique VCP USB se présente comme un périphérique CDC standard. Tout le contrôle utilise `USB_BM_REQUEST_TYPE_TYPE_CLASS | USB_BM_REQUEST_TYPE_RECIP_INTERFACE` — aucune commande fabricant.

| Fonction | Requête CDC | Direction |
|---|---|---|
| `stm32_line_coding_set` | `USB_CDC_REQ_SET_LINE_CODING` | Classe, interface OUT |
| `stm32_line_coding_get` | `USB_CDC_REQ_GET_LINE_CODING` | Classe, interface IN |
| `stm32_set_control_line_state` | `USB_CDC_REQ_SET_CONTROL_LINE_STATE` | Bitmap : DTR = bit 0, RTS = bit 1 |

> STM32VCP est le **seul pilote de ce module à implémenter `line_coding_get`**, ce qui permet à l'hôte de relire la configuration en cours du périphérique.

## Résumé des chipsets pris en charge

| Chipset | Fournisseur | VID | Source du pilote | PIDs de détection automatique |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | Intégré à ESP-IDF | Oui |
| CP210x | Silicon Labs | `0x10C4` | Intégré à ESP-IDF | Oui |
| CH34x | WCH | `0x1A86` | Intégré à ESP-IDF | Oui |
| PL2303 | Prolific | `0x067B` | Personnalisé au projet | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Personnalisé au projet | CH9102F, CH9102X |
| STM32 VCP | STMicroelectronics | `0x0483` | Personnalisé au projet | Cartes F1/F4/G0/H7/L4 |

---

## Flux de données de connexion de l'appareil

```mermaid
sequenceDiagram
    participant ConnTask as esp3d_usb_serial_connection_task
    participant Client as ESP3DUsbSerialClient
    participant VCP as Service VCP
    participant Driver as Pilote VCP associé
    participant CDC as Hôte CDC-ACM

    ConnTask->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, iface, config, rx_callback, handle_event)
    VCP->>Driver: xxx_vcp_open(pid, iface, dev_config, &hdl)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: hook intf_func.line_coding_set\nhook intf_func.set_control_line_state
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: Handle CdcAcmDevice (_vcp_ptr)

    Client->>Driver: line_coding_set() - vitesse / bits de données / parité / bits de stop
    Client->>Driver: set_control_line_state() - DTR=true, RTS=true
    Client->>Client: sendInitCommand()

    loop Réception des données RX
        CDC-->>Client: rx_callback(data, data_len)
        Client->>Client: handle_rx() → push vers la file RX → hôte GCode
    end

    alt Déconnexion à chaud
        CDC-->>Client: handle_event(CDC_ACM_HOST_DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
        Note over Client: Destruction différée dans handle() / end()\npour éviter une condition de course avec tx_blocking()
    end
```

---

## Résumé des tâches FreeRTOS

| Nom de la tâche | Fonction | Constante de pile | Constante de priorité | Constante de cœur |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Les trois constantes sont définies dans `usb_serial_def.h`. La tâche s'exécute pendant toute la durée de vie du service série USB. Elle ne doit pas être privée de temps CPU — être bloquée retarde l'énumération des périphériques, la détection des déconnexions et le nettoyage des ressources.

Pour une vue complète de la topologie des tâches concurrentes, consultez [Transports de communication](Communication_Transports.md).

---

## Graphe de dépendances

```mermaid
graph TD
    subgraph This["usb_serial (hardware driver)"]
        core["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["ESP-IDF Components"]
        usb_host["usb/usb_host.h\n(install/uninstall/events)"]
        cdc_acm["usb/cdc_acm_host.h\n(install/open/send)"]
        usb_phy["esp_private/usb_phy.h\n(PHY control)"]
        cdc_common["esp_private/cdc_host_common.h\n(intf_func hook)"]
        usb_types["usb/usb_types_ch9.h\n(request type masks)"]
        vcp_builtin["usb/vcp.hpp + vcp_ftdi / vcp_cp210x / vcp_ch34x"]
        freertos["freertos/task.h"]
    end

    subgraph App["Application"]
        client["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    subgraph Log["Logging"]
        esp3d_log["esp3d_log / esp3d_log_e\n(core_platform)"]
    end

    core --> usb_host
    core --> cdc_acm
    core --> usb_phy
    core --> vcp_builtin
    core --> freertos
    core --> esp3d_log
    core --> ch9102
    core --> pl2303
    core --> stm32

    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types

    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types

    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types

    client --> core
```

### Dépendances externes principales

| En-tête | Composant ESP-IDF | Rôle |
|---|---|---|
| `usb/usb_host.h` | `usb_host` | Installation de la bibliothèque hôte, diffusion des événements, libération de l'appareil |
| `usb/cdc_acm_host.h` | `usb_host` | Pilote de classe CDC-ACM, API de requêtes personnalisées |
| `esp_private/usb_phy.h` | `usb_host` | Cycle de vie du PHY OTG interne |
| `esp_private/cdc_host_common.h` | `usb_host` | Internes de `cdc_acm_dev_hdl_t` pour le hooking de `intf_func` |
| `usb/vcp.hpp` + en-têtes des puces | `usb_host` | Registre du service VCP + pilotes FT23x / CP210x / CH34x |
| `freertos/task.h` | FreeRTOS | Création, épinglage et suppression de tâches |
| `esp3d_log` | Composant `esp3d_log` | Journalisation structurée — voir [logging](esp3d_log.md) |

---

## Modifications a14 (`main/modules/usb_serial/`)

- **Réponses propres envoyées immédiatement.** Les messages reçus passent par `processRxMsg()`, et `process()` appelle d'abord `sendOwnAnswer()` : une réponse longue à une commande reçue sur cette liaison (`[ESP400]`, `[ESP0]`, `[ESP740]`…) est écrite d'un seul coup au lieu de saturer la file TX. L'écriture de transport est factorisée dans `writeTxMsg()`, partagée avec le vidage TX de `handle()`.
- **Admission en faible mémoire et lignes perdues.** Chaque ligne reçue passe d'abord par `rxAdmit()` (une ligne refusée est volontairement ignorée) ; les échecs d'allocation appellent `esp3d_rx_line_lost()`, et une ligne non envoyée à la CNC appelle `esp3d_tx_line_lost()` (son `ok` n'arrivera jamais, S21). Voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets ».
- Les messages plus grands que le tampon de transfert (`ESP3D_USB_SERIAL_TX_BUFFER_SIZE`) sont envoyés par tranches; l'écriture s'effectue sur la tâche qui possède le chemin TX (`handle()` ou le chemin de réponse directe).
- Hôte (ce client OTG) et appareil (le nouveau client USB CDC device) partagent un seul contrôleur OTG et sont exclusifs au moment de la compilation ; voir [Communication_Transports.md](Communication_Transports.md).

---

## Notes de conception

### Gestion des exceptions dans `usb_lib_task`

L'appel à `usb_host_lib_handle_events()` est volontairement encapsulé dans un `try/catch(...)`. Un problème connu de la pile USB d'ESP-IDF peut émettre des exceptions C++ spurieuses lors d'une déconnexion à chaud de l'appareil. Les absorber permet de maintenir la tâche en vie pour la reconnexion, sans nécessiter un redémarrage du firmware.

### Destruction différée de la déconnexion

Lorsque `CDC_ACM_HOST_DEVICE_DISCONNECTED` se déclenche, l'événement arrive dans le contexte de la tâche hôte USB — et non dans la tâche applicative qui possède le mutex TX. `handle_event()` se contente donc de définir `_connected = false` et `_disconnect_pending = true`. Le destructeur de `CdcAcmDevice` est appelé plus tard depuis `handle()` ou `end()`, qui détiennent `_tx_mutex`, ce qui évite une condition de course avec un appel `tx_blocking()` en cours.

### Propriété du PHY

`usb_serial_init()` prend la propriété exclusive du PHY OTG interne via `usb_new_phy()`. Le handle est stocké dans la statique `phy_hdl` privée du module et n'est pas libéré avant `usb_serial_deinit()`. Passer `skip_phy_setup = true` à `usb_host_install()` garantit que la bibliothèque hôte ne reconfigure pas le PHY déjà initialisé.

### Contrainte d'instance unique

`usb_host_install()` est un singleton global dans ESP-IDF. Appeler `usb_serial_init()` une seconde fois sans appeler d'abord `usb_serial_deinit()` renvoie `ESP_ERR_INVALID_STATE`. Le module ne comporte aucune protection contre ce cas ; l'appelant est responsable de la gestion correcte du cycle de vie.

---

## Activation à la compilation

Le pilote série USB est compilé conditionnellement via le système d'indicateurs de fonctionnalités (voir [`Build Toolchain`](Build_and_Development_Tools.md)). L'option de contrôle est généralement `USB_SERIAL_SERVICE` dans le `CMakeLists.txt` de la carte.

**Contrainte de plateforme :** le mode hôte USB OTG nécessite le PHY OTG intégré à l'ESP32-S3. Il n'est pas disponible sur l'ESP32 d'origine. Activer cette fonctionnalité sur une carte non prise en charge provoquera un échec d'initialisation du PHY au démarrage.

**Exclusion mutuelle avec Bluetooth :** sur les variantes sans PSRAM, la pile hôte USB et la pile Bluetooth ne peuvent pas coexister en raison de la pression sur la RAM. Le fichier `cmake/sanity_check.cmake` impose cette exclusion à la compilation (voir [`Hardware Abstraction Layer`](bsp.md) pour la matrice complète des contraintes).

---

## Documentation associée

- [bsp_usb_serial.md](bsp_usb_serial.md) — vue au niveau BSP du groupe de composants de ce module (pilotes voisins, hooks d'initialisation de la carte)
- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient` : la couche applicative qui consomme ce pilote ; couvre la tâche de connexion, la mise en tampon RX/TX, la séquence de commandes d'initialisation et le ping de maintien de connexion
- [bsp.md](bsp.md) — présentation complète de la couche d'abstraction matérielle et des groupes de pilotes voisins
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — séquence d'initialisation de la carte et sélection du transport
- [logging.md](esp3d_log.md) — conventions de macros `esp3d_log` / `esp3d_log_e` utilisées dans l'ensemble de ce module


## Documents de conception (dépôt)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
