---
title: "Module USB CDC Device"
---

# Module USB CDC Device

## Objectif et périmètre du module

Le module **USB CDC device** permet à un PC de dialoguer avec la carte via son port USB natif (ESP32-S2 / S3 uniquement). La carte est le **périphérique** USB : le PC voit deux ports série CDC-ACM. C'est l'inverse du module [USB Serial](usb_serial.md), où la carte est l'**hôte** USB de la puce USB-série d'un contrôleur CNC.

Deux couches :

| Couche | Chemin | Rôle |
|---|---|---|
| Pilote | `hardware/drivers_usb_device/usb_cdc_device/` | Seul propriétaire de TinyUSB (`espressif/esp_tinyusb ^1`) : installation, descripteurs, les deux interfaces CDC, callback RX, lecture / écriture de bas niveau |
| Client | `main/modules/usb_cdc_device/` | `ESP3DUsbCdcDeviceClient` (`usbCdcDeviceClient`) : un `ESP3DClient` sur CDC #0 avec sa propre tâche |

| Port CDC | Constante | Utilisé par |
|---|---|---|
| CDC #0 | `USB_CDC_DEVICE_PORT_COMMAND` | `ESP3DUsbCdcDeviceClient` (cette page) |
| CDC #1 | `USB_CDC_DEVICE_PORT_LOG` | backend de log 5 (`main/modules/log/usb_cdc/`, voir [logging_backends](logging_backends.md)) |

Le client a deux rôles, choisis selon le client de sortie CNC sélectionné :

| Rôle | Quand | Comportement |
|---|---|---|
| **Canal de commande** (par défaut) | Le client de sortie n'est pas `usb_cdc_device` | Un terminal PC envoie des commandes ESP3D et du G-code, reçoit les réponses directes et une copie de surveillance des diffusions `all_clients` tant qu'il garde le port ouvert (DTR). Même modèle que le client `socket_server` de telnet |
| **Lien CNC** | `[ESP950]USB-CDC` (client de sortie `usb_cdc_device`) | L'hôte USB est côté machine. Même contrat que le client `usb_serial` : commande d'initialisation une fois par connexion, cycle ping / inactivité, état de la connexion, chaque ligne de G-code mise en file (aucun rejet par l'observateur). L'hôte doit activer DTR |

Option de fonctionnalité : `ESP3D_USB_CDC_DEVICE_FEATURE` (de l'option racine `USB_CDC_DEVICE_SERVICE`). Cartes qui l'utilisent aujourd'hui : [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) et [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md).

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    PC["PC : terminal ou logiciel hôte\ndeux ports CDC-ACM"]

    subgraph DRV["hardware/drivers_usb_device/usb_cdc_device"]
        TUSB["tâche TinyUSB\nesp_tinyusb"]
        RXCB["usb_cdc_device_rx_cb\ncopie uniquement"]
        RING["tampon de flux statique\n1 KB, CDC #0 uniquement"]
        API["usb_cdc_device_read / write\nusb_cdc_device_connected"]
    end

    subgraph CLI["main/modules/usb_cdc_device"]
        TASK["esp3d_usb_cdc_task\nreadData + handle"]
        CLIENT["ESP3DUsbCdcDeviceClient\nfiles RX / TX"]
    end

    LOG["backend de log 5\nCDC #1"]
    CMD["esp3dCommands"]
    STREAM["ESP3DXStream\nhôte gcode"]

    PC <--> TUSB
    TUSB --> RXCB --> RING
    RING --> API
    API --> TASK
    TASK --> CLIENT
    CLIENT -->|"canal de commande : cible stream"| CMD
    CLIENT -->|"lien CNC : cible all_clients"| STREAM
    CMD -->|"réponses + copies de surveillance"| CLIENT
    STREAM -->|"G-code, rôle lien CNC"| CLIENT
    CLIENT -->|"writeTxMsg"| API
    LOG --> API
```

---

## Structure des répertoires

```
hardware/drivers_usb_device/usb_cdc_device/
├── CMakeLists.txt          # REQUIRES esp3d_log, PRIV_REQUIRES esp_tinyusb
├── idf_component.yml       # espressif/esp_tinyusb: "^1", idf >= 5.0
├── usb_cdc_device.c
└── usb_cdc_device.h

main/modules/usb_cdc_device/
├── esp3d_usb_cdc_device_client.cpp
└── esp3d_usb_cdc_device_client.h
```

`hardware/drivers_usb_device` est ajouté à `EXTRA_COMPONENT_DIRS` par le `board_config.cmake` de la carte uniquement lorsque `USB_CDC_DEVICE_SERVICE=ON` ; `main/CMakeLists.txt` ajoute `modules/usb_cdc_device` sous la même option.

---

## Couche pilote (`usb_cdc_device.c`)

Garde-fous à la compilation : `#error` sans contrôleur USB OTG (`SOC_USB_OTG_SUPPORTED`) ou avec `CONFIG_TINYUSB_CDC_COUNT < 2`.

| Fonction | Comportement |
|---|---|
| `usb_cdc_device_init()` | Idempotent. Crée le tampon de flux RX statique (`USB_CDC_DEVICE_RX_BUFFER_SIZE` 1024 octets), installe TinyUSB avec descripteurs NULL (valeurs par défaut Kconfig : VID Espressif, schéma PID TinyUSB, chaînes issues du sdkconfig de la carte), alimenté par le bus, sans surveillance du VBUS, puis initialise CDC #0 et CDC #1 avec le même callback RX. Jamais désinstallé à l'exécution |
| `usb_cdc_device_connected(port)` | `tud_ready()` (énuméré, non suspendu) **et** `tud_cdc_n_connected(port)` (DTR actif) |
| `usb_cdc_device_read(port, buf, len, timeout_ms)` | CDC #0 uniquement : lit le tampon de flux, attend au plus `timeout_ms` le premier octet. Tout autre port renvoie 0 |
| `usb_cdc_device_write(port, data, len, timeout_ms)` | Renvoie 0 immédiatement si le port n'est pas connecté. Met en file avec `tinyusb_cdcacm_write_queue()`, pousse avec un `tinyusb_cdcacm_write_flush(itf, 0)` non bloquant ; lorsque la file TX est pleine, attend un tick et réessaie jusqu'à `timeout_ms` ou jusqu'à la déconnexion. Renvoie les octets mis en file (écriture partielle possible) |
| `usb_cdc_device_rx_overruns()` | Octets perdus sur CDC #0 parce que le tampon de flux était plein |

Callback RX (contexte de la tâche TinyUSB) : lit des blocs de 64 octets jusqu'à ce que l'interface soit vide ; les octets de CDC #0 vont vers le tampon de flux sans blocage (l'excédent est compté comme des dépassements) ; l'entrée de CDC #1 est vidée et rejetée afin que l'hôte ne se bloque jamais. Aucune allocation, aucun blocage, aucun log dans le callback.

**Propriété du PHY USB.** Une fois TinyUSB installé, il possède le PHY USB : USB-Serial-JTAG et le rétablissement automatique esptool disparaissent, le flashage nécessite BOOT + RESET. Le `sdkconfig.usb_cdc_device` de la carte définit donc `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y` (la console principale reste sur UART0 ; la console n'est jamais acheminée vers un port TinyUSB).

---

## Couche client (`ESP3DUsbCdcDeviceClient`)

### Lifecycle

| Appelant | Quand | Appel |
|---|---|---|
| `ESP3DX::begin()` (`main/core/esp3d_x.cpp`) | après `esp3dXstream.begin()`, si le client n'est pas encore démarré | met `esp3d_usb_cdc_on` sur ON → `usbCdcDeviceClient.begin()` ; OFF → `usb_cdc_device_init()` uniquement (le port CDC #1 de journalisation continue de fonctionner). Un échec ne fait pas échouer le démarrage |
| `ESP3DXStream` (`main/modules/gcode_host/esp3d_x_stream.cpp`) | le client de sortie est `usb_cdc_device` | `begin()` quel que soit ce que dit `[ESP935]` ; `end()` quand le client de sortie change |
| `[ESP935]ENABLE` | client non démarré | stocke ON, puis `begin()` |
| `[ESP935]CLOSE` | | `end()` après l'envoi de la réponse (afin qu'un terminal situé sur le port USB lui-même la reçoive) |

`begin()` : appelle `end()` d'abord, `usb_cdc_device_init()`, limite de la file RX à 4096 octets, mutex RX / TX, puis la tâche `esp3d_usb_cdc_task` (`ESP3D_USB_CDC_DEVICE_TASK_SIZE`, `_PRIORITY`, `_CORE` issus du `tasks_def.h` de la carte : 4096 octets, 5, cœur 0 sur les cartes 1.47"). Chaque chemin d'échec détruit ce qui a été créé.

`end()` : arrête la boucle de la tâche, vide les deux files, attend jusqu'à 1 s que la tâche se termine (suppression forcée ensuite), puis détruit les mutexes. Un appel depuis la tâche du client lui-même (une commande traitée par la tâche elle-même) n'attend pas : la boucle voit `_isRunning == false` et sort. Le pilote TinyUSB reste installé.

### Boucle de la tâche

```mermaid
flowchart TD
    LOOP["esp3d_usb_cdc_task"] --> RD["readData()"]
    RD --> SES{"connected != _session?"}
    SES -->|yes| SC["sessionChanged()"]
    SES -->|no| READ
    SC --> READ["usb_cdc_device_read\n64 bytes, wait 10 ms"]
    READ --> OVR{"new overruns?"}
    OVR -->|yes| LOST["warning + esp3d_rx_buffer_lost()"]
    OVR -->|no| CON
    LOST --> CON{"connected?"}
    CON -->|no| HD
    CON -->|yes| LINE["assemble lines\npush to RX queue"]
    LINE --> HD["handle()\n1 RX message, up to 8 TX messages\nCNC link keep-alive"]
    HD --> LOOP
```

### Assemblage des lignes (`readData()`)

- Tampon statique `_line[ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE + 1]` (512 sur les cartes 1.47") : aucune allocation dans le chemin RX.
- Une ligne se termine sur `\n` ou `\r`, ou lorsque le tampon est plein. Un caractère de fin isolé (seconde moitié de `\r\n`, ligne vide) est ignoré.
- Une ligne partielle sans caractère de fin est poussée après 1500 ms d'inactivité (`RX_FLUSH_TIME_OUT`), comme telnet.
- **Canal de commande uniquement :** un octet temps réel (voir `esp3d_rx_is_line_start_realtime()` : `?` `!` `~` `0x18`, tout octet ≥ `0x80`, liste des cibles) en **début** de ligne est poussé immédiatement comme un message temps réel d'un octet à haute priorité (contourne la file de l'hôte gcode, voir `docs/architecture/esp3d_message_priority_system.md`). À l'intérieur d'une ligne, il reste une donnée (une commande ou un mot de passe peut contenir `!` ou `?`). Dans le rôle lien CNC, ces octets sont une sortie du contrôleur, jamais des commandes.
- Les commandes ne sont acceptées que dans une session (DTR activé).
- Les dépassements du pilote (tampon circulaire statique plein alors que le tas peut être libre) relèvent du cas B du modèle de débordement ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)) : `esp3d_rx_buffer_lost(usb_cdc_device)` purge les commandes en file de cette source ; sur le lien CNC, le flux est réinitialisé et les flux s'arrêtent (une réponse perdue peut être un `ok`).

### Routage des messages RX (`pushMsgToRxQueue()`)

1. Admission en faible mémoire (`rxAdmit()`) avant toute allocation : une ligne refusée est supprimée volontairement.
2. Authentification (uniquement si `ESP3D_AUTHENTICATION_FEATURE` et non `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE`, canal de commande uniquement) : chaque ligne passe par `esp3dCommands.checkCommandChannelLine(_authLevel, ...)`. Un invité ne peut envoyer que des commandes ESP ; une ligne refusée reçoit `error: authentication required, use [ESP500] pwd=<password>`. Le niveau est conservé jusqu'à la fermeture du port, `[ESP500]LOGOUT` (`logout()`) ou un mot de passe incorrect.
3. Cible du message : `stream` sur le canal de commande ; `all_clients` sur le lien CNC (diffusion de la sortie du contrôleur comme pour le client série, afin que l'hôte gcode et les consoles la reçoivent). Origine `usb_cdc_device`, type `unique`.
4. File RX pleine : les messages les plus anciens sont traités immédiatement jusqu'à ce qu'il y ait de la place, puis une nouvelle tentative ; un échec définitif appelle `esp3d_rx_line_lost()`.

### Chemin TX

- `process(msg)` :
  - une réponse à une commande saisie sur ce port est envoyée immédiatement (`sendOwnAnswer()`), une réponse longue ferait déborder la file ;
  - **lien CNC** : mise en file par priorité, jamais rejetée pour sa taille (le contrôle de flux de l'hôte gcode limite le volume) ; un échec de la file appelle `esp3d_tx_line_lost()` ;
  - **canal de commande, invité** : uniquement les réponses de l'origine `command`, aucun flux machine ni autre copie de surveillance ;
  - **canal de commande** : copie de surveillance supprimée lorsqu'elle dépasserait la limite de la file TX (politique de l'observateur, comme telnet), comptée et signalée au plus une fois par seconde (`USB CDC terminal too slow: N message(s) dropped`).
- `writeTxMsg()` : `usb_cdc_device_write(CDC #0, ..., 100 ms)`. Sur le lien CNC, une écriture partielle (l'hôte a cessé de lire, port fermé) appelle `esp3d_tx_line_lost()` : réinitialisation du flux, flux arrêtés, jamais une ligne de G-code tronquée silencieusement.
- `esp3dCommands` (`main/core/esp3d_commands.cpp`) : les diffusions `all_clients` sont copiées vers ce client tant qu'un terminal est connecté, jamais vers son origine, et jamais lorsque `usb_cdc_device` est la sortie CNC (les copies atteindraient le contrôleur en tant que G-code).

### Sessions (`sessionChanged()`)

Un changement d'état de `usb_cdc_device_connected(CDC #0)` (DTR actif / inactif, débranchement, suspension) démarre une session propre : ligne partielle supprimée, authentification remise à l'état invité.

| Rôle | Port ouvert | Port fermé |
|---|---|---|
| Canal de commande | Texte de bienvenue **uniquement dans les builds de développement** (`ESP3D_LOG`) : le logiciel hôte qui ouvre le port ne doit pas recevoir de texte non sollicité | File TX vidée |
| Lien CNC | Minuteurs d'activité réinitialisés, commande d'initialisation envoyée, `connection_status` = `"C"` (`server_status` passe à `"C"` lorsque le contrôleur répond à la commande d'initialisation). Pas de texte de bienvenue | File TX vidée, `connection_status` et `server_status` = `"?"` |

### Keep-alive du lien CNC (`handle()`, builds d'affichage uniquement)

Mêmes valeurs que le client `usb_serial`, car l'hôte USB peut maintenir le port ouvert alors que la machine derrière est hors service :

| Constante | Valeur | Action |
|---|---|---|
| `CNC_PING_INTERVAL` | 10 s sans données reçues | `esp3dGcodeHandler.sendPingCommand()` |
| `CNC_INACTIVITY_TIMEOUT` | 30 s sans données reçues (cycle de retour à zéro de grblHAL : réglage du délai de retour à zéro s'il est plus long, `gcodeHostService.linkSilenceTimeoutMs()`) | `connection_status` et `server_status` = `"?"`, commande d'initialisation réarmée ; les données reçues suivantes la renverront |

`sendInitCommand()` écrit `esp3dGcodeHandler.getInitCommand()` directement dans la file TX (et non via l'hôte gcode), une fois par connexion ; une commande d'init vide est ignorée.

---

## Configuration

| Élément | Où | Valeur / règle |
|---|---|---|
| `USB_CDC_DEVICE_SERVICE` | `CMakeLists.txt` racine | `OFF` par défaut ; ON dans les variantes de carte 1.47" |
| Règles de build | `cmake/sanity_check.cmake` | Cible ESP32-S2 / S3 uniquement ; la carte doit l'activer explicitement (`BOARD_USB_CDC_DEVICE_SUPPORTED`, connecteur USB sur les GPIO19/20 natifs avec ces broches libres) ; exclusif avec `USB_SERIAL_SERVICE` (hôte et périphérique partagent un même contrôleur OTG) ; `ESP3D_LOG_BACKEND=5` le requiert |
| sdkconfig | `sdkconfig.usb_cdc_device` de la carte | ajouté lors de la première configuration (nettoyer le répertoire de build pour le modifier) ; `TINYUSB_CDC_COUNT=2`, tampons RX / TX CDC 512, tâche sur le cœur 0, console secondaire NONE |
| `esp3d_usb_cdc_on` | réglage NVS, par défaut `1` (ON) | canal de commandes au démarrage; `[ESP935]`, également modifiable avec `[ESP400]` / `[ESP401]` |
| `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, `_TASK_SIZE`, `_TASK_PRIORITY`, `_TASK_CORE` | `tasks_def.h` de la carte | 512 / 4096 / 5 / 0 sur les cartes 1.47" |

---

## Commandes et état

| Commande / sortie | Effet |
|---|---|
| `[ESP935]` | Affiche `ENABLED` / `DISABLED` et `Connected` / `Not connected` |
| `[ESP935]ENABLE` | Enregistre ON et démarre le client immédiatement |
| `[ESP935]DISABLE` | Enregistre OFF : le client reste arrêté à partir du prochain démarrage (le pilote reste installé pour le port de log) |
| `[ESP935]CLOSE` | Arrête le client jusqu'au prochain démarrage ou à `ENABLE` |
| `[ESP950]USB-CDC` | Sélectionne le périphérique USB CDC comme client de sortie CNC |
| `[ESP420]` | `usb_cdc` : `ON (connected)`, `ON (not connected)` ou `OFF` |
| `[ESP500]LOGOUT` | Appelle `usbCdcDeviceClient.logout()` |
| mDNS TXT | `usb-cdc=enabled` (même emplacement que `usb`, voir [mdns](mdns.md)) |
| Small UI | l'icône de lien distant affiche **USB** lorsqu'aucun lien WiFi / BT n'est actif et qu'un terminal est connecté (`ESP3DSmallUi`) |

Voir [esp3d_commands](esp3d_commands.md) pour la référence des commandes.

---

## Notes de conception

- **Aucune allocation dans le chemin RX** : l'anneau du pilote et le tampon de ligne sont statiques ; seul l'`ESP3DMessage` est alloué, après la vérification d'admission en mémoire basse.
- **Écritures bornées** : un terminal qui garde le port ouvert sans lire ne bloque jamais la tâche client plus de `TX_TIMEOUT_MS` (100 ms) par message, et au plus 8 messages TX sont envoyés par boucle afin que le RX continue d'être servi.
- **Anneau pilote de 1 Ko** : contient plusieurs lignes de commandes saisies ou collées. Le streaming massif de G-code depuis le PC n'est pas un objectif du canal de commandes.
- **Cycle de vie global du pilote** : TinyUSB est installé une seule fois et reste installé ; `end()` arrête seulement le client.

---

## Documentation associée

- [Communication_Transports](Communication_Transports.md) — tous les transports, contrat partagé
- [usb_serial](usb_serial.md) — transport hôte USB (OTG)
- [logging_backends](logging_backends.md) — backend de log 5 sur CDC #1
- [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — "Native USB Device"
- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md), [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md) — cartes qui l'utilisent

## Documents de conception (dépôt)

- [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
