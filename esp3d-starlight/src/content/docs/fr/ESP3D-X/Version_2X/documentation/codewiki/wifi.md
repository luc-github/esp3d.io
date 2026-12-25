---
title: "Module WiFi"
---

# Module WiFi

Le module WiFi (`main/modules/wifi/`) gère le cycle de vie du pilote WiFi de bas niveau pour le firmware du boîtier de commande CNC Pibot. Il encapsule à la fois le mode **Station (STA)** — où le boîtier de commande rejoint un point d'accès existant — et le mode **Point d'accès (AP)** — où le boîtier de commande devient lui-même un AP pour des connexions directes de clients. Tous les services réseau de plus haut niveau (HTTP, mDNS, SSDP, WebSocket) sont démarrés et arrêtés par ce module à la suite des événements de connexion.

> **Voir aussi :**
> - [Module réseau](network.md) — orchestre le mode radio actif et appelle ce module
> - [Gestion des connexions](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — cycle de vie global des connexions pour tous les transports
> - [Matrice des fonctionnalités / ressources](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — modèle d'utilisation du WiFi par rapport au transport CNC et contraintes de compilation
> - [Contraintes de mémoire de l'ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — impact sur le tas mémoire de l'exécution du WiFi

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Core_Platform
        ESP3DX["ESP3DX\n(main.cpp)"]
        ESP3DSettings["ESP3DSettings\n(configurazione NVS)"]
        ESP3DValues["ESP3DValues\n(état observable)"]
        ESP3DCommands["ESP3DCommands\n(distribution des messages)"]
    end

    subgraph Network_Layer
        ESP3DNetwork["ESP3DNetwork\norchestrateur"]
        ESP3DXNetwork["ESP3DXNetwork\n(networkTask / FreeRTOS)"]
        ESP3DNetworkServices["ESP3DNetworkServices\n(HTTP, mDNS, SSDP…)"]
    end

    subgraph WiFi_Module["Module WiFi (actuel)"]
        ESP3DWifiClient["ESP3DWifiClient\n(singleton esp3dWifiClient)"]
        STA["Implémentation STA\nesp3d_wifi_sta.cpp"]
        AP["Implémentation AP\nesp3d_wifi_ap.cpp"]
    end

    subgraph ESP_IDF
        esp_wifi["esp_wifi_*\n(pilote radio)"]
        esp_netif["esp_netif_*\n(pile TCP/IP)"]
        esp_event["esp_event\n(boucle d'événements)"]
        freertos_eg["FreeRTOS EventGroup"]
    end

    ESP3DX --> ESP3DXNetwork
    ESP3DXNetwork --> ESP3DNetwork
    ESP3DNetwork --> ESP3DWifiClient

    ESP3DWifiClient --> STA
    ESP3DWifiClient --> AP

    STA --> esp_wifi
    STA --> esp_netif
    STA --> esp_event
    STA --> freertos_eg

    AP --> esp_wifi
    AP --> esp_netif
    AP --> esp_event

    STA --> ESP3DValues
    STA --> ESP3DSettings
    STA --> ESP3DNetworkServices
    STA --> ESP3DCommands
    AP  --> ESP3DSettings
    AP  --> ESP3DNetworkServices
    AP  --> ESP3DCommands

    style WiFi_Module fill:#d4edff,stroke:#0077cc
```

---

## Fichiers clés

| Fichier | Rôle |
|------|---------|
| `main/modules/wifi/esp3d_wifi_client.h` | Déclaration de classe : `ESP3DWifiClient`, `ESP3DIpInfos`, `ESP3DIpMode` |
| `main/modules/wifi/esp3d_wifi_sta.cpp` | Gestionnaire d'événements STA, `connect()`, `disconnect()`, `deinit()` |
| `main/modules/wifi/esp3d_wifi_ap.cpp` | Gestionnaire d'événements AP, `startAP()`, `stopAP()` |

Les trois fichiers ne compilent que si `ESP3D_WIFI_FEATURE` est activé dans la configuration de compilation.

---

## Référence de classe : `ESP3DWifiClient`

Une classe singleton `final` exposée sous la forme `extern ESP3DWifiClient esp3dWifiClient`. Elle gère les deux netifs STA et AP ainsi que le pilote WiFi ESP-IDF sous-jacent.

```mermaid
classDiagram
    class ESP3DWifiClient {
        -bool _useStaticIp
        -bool _auto_reconnect_disabled
        -bool _wifi_sta_active
        -bool _wifi_driver_started
        -bool _need_services_restart
        -esp_netif_t* _wifiApPtr
        -esp_netif_t* _wifiStaPtr
        -EventGroupHandle_t _s_wifi_event_group
        -string _hostname

        +connect() bool
        +disconnect() bool
        +deinit() bool
        +isConnected() bool
        +userDisconnect() void

        +startAP(configMode, limited) bool
        +stopAP() bool

        +hasLostIp() bool
        +getLocalIp(ipInfo) bool
        +getLocalIpString() const char*
        +getSignal(RSSI, filter) int32_t
        +getAPMac() const char*
        +getSTAMac() const char*

        +disableAutoReconnect() void
        +clearAutoReconnectDisabled() void
        +isAutoReconnectDisabled() bool
        +isWifiDriverStarted() bool
        +setNeedServicesRestart(v) void
        +needServicesRestart() bool
        +useStaticIp() bool
        +getEventGroup() EventGroupHandle_t
        +getHostName() const char*
    }

    class ESP3DIpInfos {
        +esp_netif_ip_info_t ip_info
        +esp_netif_dns_info_t dns_info
    }

    class ESP3DIpMode {
        <<enumeration>>
        dhcp = 0
        staticIp = 1
    }

    ESP3DWifiClient --> ESP3DIpInfos : returns via getLocalIp()
    ESP3DWifiClient --> ESP3DIpMode : reads from NVS
```

### Indicateurs d'état

| Indicateur | Signification |
|------|---------|
| `_wifi_sta_active` | La STA est entièrement connectée et les services réseau sont actifs |
| `_wifi_driver_started` | `esp_wifi_start()` a été appelé et n'a pas encore été suivi de `esp_wifi_stop()` |
| `_auto_reconnect_disabled` | L'utilisateur s'est explicitement déconnecté ; la reconnexion automatique est désactivée |
| `_need_services_restart` | Adresse IP reacquise pendant la reconnexion automatique ; les services réseau doivent être redémarrés lors du prochain cycle `handle()` |

---

## Mode STA : cycle de vie de la connexion

### Déroulement de `connect()`

```mermaid
flowchart TD
    A([connect appelé]) --> B{SSID configuré ?}
    B -->|Non| Z([return false])
    B -->|Oui| C[Créer le FreeRTOS EventGroup]
    C --> D{_wifiStaPtr existe ?}
    D -->|Non| E[esp_netif_create_default_wifi_sta]
    D -->|Oui| F{Pilote WiFi initialisé ?}
    E --> F
    F -->|Non| G[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    F -->|Oui| H[Réutiliser le pilote existant]
    G --> I[Enregistrer les gestionnaires d'événements\nWIFI_EVENT + IP_EVENT]
    H --> I
    I --> J[Lire NVS : SSID, mot de passe, mode IP]
    J --> K{Mode IP statique ?}
    K -->|Oui| L[Arrêter le client DHCP\nDéfinir IP / GW / masque / DNS statiques]
    K -->|Non| M[Démarrer le client DHCP]
    L --> N[Configurer wifi_config_t\nSSID, mot de passe, méthode de scan]
    M --> N
    N --> O[Définir le nom d'hôte + init NetBIOS]
    O --> P[esp_wifi_start]
    P --> Q[xEventGroupWaitBits\nmax 45 secondes]
    Q --> R{Bits reçus ?}
    R -->|WIFI_CONNECTED_BIT| S[Lire l'IP depuis le netif]
    R -->|WIFI_FAIL_BIT| T[Journaliser l'échec]
    R -->|Délai dépassé| U[Journaliser le délai dépassé\nmettre le statut à '?']
    S --> V[Diffuser le message IP\nmettre le statut à 'C'\ndémarrer NetworkServices]
    T --> W([return false])
    U --> W
    V --> X([return true])
```

### Machine à états de nouvelle tentative et de reconnexion

Le gestionnaire d'événements STA (`wifi_sta_event_handler`) met en œuvre une stratégie de nouvelle tentative par couches, coordonnée au moyen d'un `EventGroupHandle_t` FreeRTOS.

```mermaid
stateDiagram-v2
    [*] --> Connecting : WIFI_EVENT_STA_START\nclearAutoReconnectDisabled()\nstatus = T

    Connecting --> Associated : esp_wifi_connect() OK
    Associated --> GotIP : IP_EVENT_STA_GOT_IP\nWIFI_CONNECTED_BIT set
    GotIP --> Active : connect() unblocked\nstatus = C\nNetworkServices.begin()

    Connecting --> ConnectFailed : esp_wifi_connect() error\nWIFI_FAIL_BIT set

    Active --> LostIP : IP_EVENT_STA_LOST_IP\nstatus = ?
    LostIP --> Reconnected : IP_EVENT_STA_GOT_IP\nstatus = C\nneedServicesRestart = true
    Reconnected --> Active : NetworkServices restarted\nby networkTask handle()

    Active --> Disconnected : WIFI_EVENT_STA_DISCONNECTED

    Disconnected --> AuthFailed : reason == AUTH_FAIL\nor 4WAY_HANDSHAKE_TIMEOUT\nstatus = A\nauto_reconnect_disabled = true\nWIFI_FAIL_BIT set

    Disconnected --> Retrying : retry_num < 10\nstatus = ?\nesp_wifi_connect()
    Retrying --> Associated : connect OK
    Retrying --> RetryFailed : retry_num >= 10\nWIFI_FAIL_BIT set

    Disconnected --> Stopped : isAutoReconnectDisabled()\ndo not retry

    ConnectFailed --> [*]
    AuthFailed --> [*]
    RetryFailed --> [*]
```

**Codes de raison de déconnexion traités explicitement :**

| Raison | Code | Comportement |
|--------|------|-----------|
| `WIFI_REASON_AUTH_FAIL` | 202 | Arrête immédiatement les tentatives ; statut → `"A"` |
| `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` | 204 | Identique à AUTH_FAIL (indicateur typique d'un mot de passe incorrect) |
| Toute autre raison | — | Nouvelles tentatives jusqu'à `ESP3D_STA_MAXIMUM_RETRY` (10) fois |

**Délai d'attente :** `connect()` attend au maximum `ESP3D_WIFI_CONNECT_TIMEOUT_MS` (45 000 ms) `WIFI_CONNECTED_BIT` ou `WIFI_FAIL_BIT`. Cela évite que la tâche réseau ne se bloque indéfiniment lorsqu'un AP s'associe mais ne répond jamais aux requêtes DHCP.

---

## Correctifs de sécurité (a14)

- **Copie du SSID / du mot de passe :** `wifi_config` est mis à zéro, puis le SSID et le mot de passe sont copiées avec `memcpy(…, strnlen(…, sizeof(field)))` au lieu de `strcpy()` : les champs sont des tableaux de taille fixe, et non des chaînes C, un SSID de 32 octets ou un mot de passe de 64 octets ne peut donc plus les déborder (STA et AP).
- **AP :** le tampon de mot de passe fait 65 octets (il faisait 32 octets, trop peu pour une phrase de passe WPA2 de 64 caractères), et `ap.ssid_len` est calculé à partir du SSID (il était calculé à partir du mot de passe).
- **`getLocalIp()` :** le netif est choisi en fonction du mode radio actif (`wifi_sta` → netif STA ; `wifi_ap`, `wifi_ap_config`, `wifi_ap_limited` → netif AP). Le netif STA est maintenu actif par `disconnect()` (par exemple lorsqu'une connexion STA échouée bascule sur l'AP de configuration), sa simple existence ne signifiait donc pas que STA jouait le rôle actif, et en mode AP de configuration c'est le netif STA (sans adresse) qui était lu au lieu du netif AP.

---

## Mode AP : démarrage et arrêt

### Déroulement de `startAP()`

```mermaid
flowchart TD
    A([startAP appelé]) --> B{_wifiApPtr défini ?}
    B -->|Oui| C[appeler stopAP d'abord]
    C --> D{Pilote WiFi initialisé ?}
    B -->|Non| D
    D -->|Non| E[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    D -->|Oui| F[Réutiliser le pilote existant]
    E --> G[Enregistrer wifi_ap_event_handler]
    F --> G
    G --> H[Lire NVS : SSID, mot de passe,\ncanal, IP statique]
    H --> I[esp_netif_create_default_wifi_ap]
    I --> J[Arrêter le serveur DHCP\nDéfinir les infos IP\nRedémarrer le serveur DHCP]
    J --> K[esp_wifi_set_mode WIFI_MODE_AP]
    K --> L[esp_wifi_set_config]
    L --> M[esp_wifi_start]
    M --> N[Définir le nom d'hôte]
    N --> O[esp_netif_get_ip_info]
    O --> P{Infos IP OK ?}
    P -->|Oui| Q[Construire le message de succès]
    P -->|Non| R[Construire le message d'échec]
    Q --> S[Diffuser le message à tous les clients]
    R --> S
    S --> T{succès ET non limité ?}
    T -->|Oui| U[NetworkServices.begin]
    T -->|Non| V([return success flag])
    U --> V
```

**`configMode` vs normal AP:**

| Drapeau | Passerelle dans le netif | Cas d'usage |
|------|-----------------|---------|
| `configMode = true` | Identique à l'IP de l'AP | Portail de configuration — l'AP agit comme passerelle par défaut |
| `configMode = false` | `0` (aucun) | AP standard — les clients obtiennent une IP mais aucun routage |

**`limited = true`:** l'AP démarre mais `NetworkServices.begin()` est désactivé. Utilisé lorsque seule la couche PHY WiFi est nécessaire, sans démarrer la pile HTTP/mDNS/SSDP complète.

**AP ouvert vs sécurisé :**

| Mot de passe | Mode d'authentification |
|----------|-----------|
| Chaîne vide | `WIFI_AUTH_OPEN` |
| Non-empty | `WIFI_AUTH_WPA_WPA2_PSK` |

---

## Cycle de vie du pilote : arrêt partiel vs arrêt complet

Le pilote WiFi (`esp_wifi_init` / `esp_wifi_deinit`) n'est **pas** appelé à chaque `disconnect()` ou `stopAP()`. Réutiliser le pilote déjà initialisé évite une fragmentation répétée du tas et une latence de démarrage à chaque cycle de reconnexion.

```mermaid
sequenceDiagram
    participant Network as ESP3DNetwork
    participant WifiClient as ESP3DWifiClient
    participant EspWifi as esp_wifi_*
    participant EspNetif as esp_netif_*

    Note over Network,EspNetif: Soft disconnect (STA) - driver stays alive
    Network->>WifiClient: disconnect()
    WifiClient->>EspWifi: esp_wifi_disconnect()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_netif_dhcpc_stop()
    Note right of WifiClient: _wifiStaPtr kept\nDriver not deinited\n_wifi_driver_started = false

    Note over Network,EspNetif: Soft AP stop - driver stays alive
    Network->>WifiClient: stopAP()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiApPtr)
    Note right of WifiClient: _wifiApPtr = nullptr\nDriver not deinited

    Note over Network,EspNetif: Full deinit - when leaving WiFi entirely
    Network->>WifiClient: deinit()
    WifiClient->>WifiClient: stopAP() if AP running
    WifiClient->>WifiClient: disconnect() if event group set
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers(_wifiStaPtr)
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiStaPtr)
    WifiClient->>EspWifi: esp_wifi_deinit()
    Note right of WifiClient: All netifs freed\nDriver fully released
```

| Méthode | Pilote après | netif STA après | netif AP après |
|--------|-------------|-----------------|----------------|
| `disconnect()` | Arrêté (non désinitialisé) | Conservé | Inchangé |
| `stopAP()` | Non désinitialisé | Inchangé | Détruit |
| `deinit()` | Complètement désinitialisé | Détruit | Détruit |

---

## Réglages NVS utilisés

Le module lit les réglages suivants depuis `ESP3DSettings` (stockés dans NVS).

### Réglages STA

| Index de réglage | Type | Description |
|---------------|------|-------------|
| `esp3d_sta_ssid` | string (32) | SSID de l'AP cible |
| `esp3d_sta_password` | string (64) | Passphrase WPA2 |
| `esp3d_sta_ip_mode` | byte | `0` = DHCP, `1` = statique |
| `esp3d_sta_ip_static` | uint32 | IP statique (IPv4 empaquetée) |
| `esp3d_sta_gw_static` | uint32 | Passerelle statique |
| `esp3d_sta_mask_static` | uint32 | Masque de réseau statique |
| `esp3d_sta_dns_static` | uint32 | DNS primaire statique |

### Réglages AP

| Index de réglage | Type | Description |
|---------------|------|-------------|
| `esp3d_ap_ssid` | string (32) | SSID de l'AP à diffuser |
| `esp3d_ap_password` | string (64) | Passphrase WPA2 (vide = réseau ouvert) |
| `esp3d_ap_channel` | byte | Canal WiFi (1–13) |
| `esp3d_ap_ip_static` | uint32 | Adresse IP de l'AP (base du pool DHCP) |

### Commun

| Index de réglage | Type | Description |
|---------------|------|-------------|
| `esp3d_hostname` | string (32) | Nom d'hôte mDNS / NetBIOS (NetBIOS tronqué à 15 caractères) |

---

## Valeurs observables de l'état de connexion

Le module WiFi écrit dans `ESP3DValuesIndex::connection_status` (et, de façon conditionnelle, `server_status`). Ces valeurs pilotent l'interface web via le système observable/abonnement `ESP3DValues`.

| Valeur | Signification | Écrit quand |
|-------|---------|-------------|
| `"U"` | Non initialisé | Démarrage du système |
| `"T"` | Tentative de connexion | `WIFI_EVENT_STA_START` se déclenche |
| `"C"` | Connecté (IP obtenue) | `IP_EVENT_STA_GOT_IP` / chemin de succès de `connect()` |
| `"?"` | Déconnecté / IP perdue | `STA_DISCONNECTED`, `STA_LOST_IP`, délai de connexion dépassé |
| `"A"` | Échec d'authentification | raison `AUTH_FAIL` / `4WAY_HANDSHAKE_TIMEOUT` |

**Garde du lien CNC radio (a14) :** `connection_status` et `server_status` ne sont écrits que lorsque `ESP3DNetwork::radioIsCncLink()` est vrai (le client de sortie CNC est le socket WiFi ou le client WebSocket, ou BT). Le gestionnaire d'événements STA passe par `wifi_sta_set_connection_status()`. Pour les configurations CNC série, UART Ext ou USB, le WiFi ne sert qu'à l'accès distant / au débogage ; écrire ces valeurs ici écraserait l'état du transport CNC à chaque événement WiFi (avant a14, seul `server_status` était protégé, et uniquement pour `socket_client`). Voir [network.md](network.md).

---

## Flux de données : connexion STA

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: connect()
    WIFI->>VAL: connection_status = "?"
    WIFI->>WIFI: création de l'EventGroup\nenregistrement des gestionnaires WIFI + IP

    WIFI->>WIFI: esp_wifi_set_mode(STA)\nesp_wifi_set_config\nesp_wifi_start()

    Note over EVT: WIFI_EVENT_STA_START se déclenche
    EVT->>VAL: connection_status = "T"
    EVT->>WIFI: esp_wifi_connect()

    Note over EVT: IP_EVENT_STA_GOT_IP se déclenche
    EVT->>WIFI: xEventGroupSetBits(WIFI_CONNECTED_BIT)

    WIFI->>WIFI: xEventGroupWaitBits est débloqué
    WIFI->>CMD: dispatch("Connected to SSID\n")
    WIFI->>VAL: connection_status = "C"
    WIFI->>SVC: begin()

    Note over SVC: Démarre HTTP, mDNS, SSDP,\nclient/serveur socket selon la configuration
```

## Flux de données : démarrage de l'AP

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: startAP()
    WIFI->>WIFI: esp_wifi_init if not already done
    WIFI->>WIFI: register wifi_ap_event_handler
    WIFI->>WIFI: esp_netif_create_default_wifi_ap()
    WIFI->>WIFI: configure IP + DHCP server
    WIFI->>WIFI: esp_wifi_set_mode(AP)\nesp_wifi_set_config\nesp_wifi_start()
    WIFI->>WIFI: set hostname
    WIFI->>CMD: dispatch("Access Point SSID started…\n")
    WIFI->>SVC: begin()
```

---

## Interaction avec ESP3DNetwork

`ESP3DWifiClient` n'est pas appelé directement par les écrans de l'application ni par la logique CNC. Toutes les transitions de mode sont demandées via `ESP3DNetwork::setMode()` ou `ESP3DNetwork::setModeAsync()`. Le `networkTask` (cœur 0, `ESP3DXNetwork`) interroge le module toutes les 10 ms via `ESP3DXNetwork::handle()`.

```mermaid
graph LR
    settings["ESP3DSettings\nesp3d_radio_mode"]
    network["ESP3DNetwork\n.setMode()"]
    wificlient["ESP3DWifiClient"]
    sta["Mode STA\n.connect()"]
    ap["Mode AP\n.startAP()"]
    noradio["Pas de radio\n.startNoRadioMode()"]

    settings -->|au démarrage| network
    network -->|WIFI_STA| wificlient
    network -->|WIFI_AP| wificlient
    network -->|NO_RADIO| noradio
    wificlient --> sta
    wificlient --> ap
```

`ESP3DXNetwork::handle()` also monitors:
- `ESP3DWifiClient::hasLostIp()` — déclenche le repli sur l'AP lorsqu'il est configuré
- `ESP3DWifiClient::needServicesRestart()` — redémarre les services réseau après la reacquisition de l'IP lors de la reconnexion automatique

---

## Intégration des commandes ESP

Les réglages WiFi sont exposés via le système de commandes `[ESP...]` acheminé par `ESP3DCommands`.

| Commande | Action |
|---------|--------|
| `ESP100` | Obtenir/définir le SSID STA |
| `ESP101` | Obtenir/définir le mot de passe STA |
| `ESP102` | Obtenir/définir le mode IP STA (DHCP / statique) |
| `ESP103` | Obtenir/définir l'IP statique STA |
| `ESP104` | Obtenir/définir la passerelle statique STA |
| `ESP105` | Obtenir/définir le masque réseau statique STA |
| `ESP106` | Obtenir/définir le DNS statique STA |
| `ESP107` | Obtenir/définir le SSID AP |
| `ESP108` | Obtenir/définir le mot de passe AP |
| `ESP111` | Obtenir l'adresse IP locale actuelle |
| `ESP410` | Analyser les réseaux WiFi disponibles (utilisé par l'écran de scan WiFi) |

---

## Contraintes de compilation

```mermaid
graph TB
    subgraph Mutually_Exclusive["Mutually Exclusive - hardware limit, no PSRAM"]
        WIFI["ESP3D_WIFI_FEATURE\n(WiFi radio)"]
        BT["ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE\n(Bluetooth radio)"]
    end

    WIFI -.->|Cannot coexist| BT

    subgraph WiFi_Role["WiFi Transport Role"]
        WIFI --> REMOTE["Default build\nSERIAL or USB CNC + WiFi remote\nWebUI + SSDP ON"]
        WIFI --> SOCKET["SOCKET_CLIENT_SERVICE ON\nWiFi CNC via TCP\nWebUI + SSDP OFF"]
    end

    SOCKET -.->|sanity_check.cmake forbids| FORBIDDEN["SSDP_SERVICE\nWEBUI_SERVER\nWS_SERVER_SERVICE\nWS_CLIENT_SERVICE"]
```

**Règles clés (imposées par `cmake/sanity_check.cmake`) :**

- `ESP3D_WIFI_FEATURE` et toute fonctionnalité Bluetooth sont **mutuellement exclusifs** — sans PSRAM, les deux piles radio ne peuvent pas coexister.
- Lorsque `SOCKET_CLIENT_SERVICE` est ON (WiFi comme transport CNC), `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` et `WS_CLIENT_SERVICE` sont **interdits**.
- Le **`CMakeLists.txt` par défaut** a `SOCKET_CLIENT_SERVICE` OFF, WebUI et SSDP ON — le WiFi est le transport d'accès distant pendant que le CNC fonctionne en série ou en série USB.

Voir [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2–§4 pour la matrice de compatibilité complète.

---

## Considérations mémoire

La pile WiFi est la plus grande consommatrice de DRAM sur cette plateforme.

| Configuration | Tas disponible (approx.) |
|---------------|--------------------------|
| WiFi actif | ~75 KB |
| Mode Bluetooth | ~10 KB (WiFi doit être OFF) |
| WiFi + services lourds en charge | Peut descendre sous 1 KB en bloc contigu |

Décisions de conception prises pour minimiser la pression sur les allocations :

- `esp_wifi_init()` est appelé **une seule fois** à la première utilisation et le pilote est **réutilisé** au cours des cycles de déconnexion logicielle. `esp_wifi_deinit()` n'est invoqué depuis `deinit()` que lorsqu'on quitte complètement le mode WiFi.
- Les pointeurs `esp_netif_t` de l'AP et du STA sont créés une fois puis réutilisés ; seul `_wifiApPtr` est détruit sur `stopAP()`. `_wifiStaPtr` persiste jusqu'à `deinit()`.
- Les réglages WiFi sont lus dans des tampons de caractères de taille fixe **alloués sur la pile** (65 octets max), jamais dans des `std::string` alloués sur le tas dans les chemins critiques.
- `WIFI_STORAGE_RAM` est défini immédiatement après `esp_wifi_init()` pour empêcher le pilote WiFi de persister la configuration dans la flash (réduit l'usure d'écriture et la latence d'initialisation).

Voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — sous-section *Serial CNC + WiFi remote — fragmentation playbook* — pour l'analyse de la fragmentation sous charges mixtes.

---

## Résumé

```mermaid
mindmap
  root((Module WiFi))
    Mode STA
      connect
        FreeRTOS EventGroup
        délai borné de 45 s
        10 tentatives max
        Échec d'authentification arrête les tentatives
        IP statique ou DHCP
      disconnect
        Arrêt logiciel, pilote conservé
      deinit
        Destruction complète du pilote
      userDisconnect
        Désactive la reconnexion automatique
    Mode AP
      startAP
        variante configMode passerelle
        le mode limité ignore les services
        serveur DHCP géré
      stopAP
        netif détruit, pilote conservé
    Rapport d'état
      observable connection_status
      Valeurs U T C ? A
      server_status protégé par le client de sortie
    Intégration
      ESP3DNetwork orchestre le mode
      ESP3DNetworkServices à la connexion
      ESP3DValues observables de l'interface web
      ESP3DCommands ESP1xx
      ESP3DSettings lectures NVS
    Contraintes de compilation
      WiFi XOR Bluetooth
      SOCKET_CLIENT XOR WebUI
      réutilisation du pilote entre les reconnexions
      WIFI_STORAGE_RAM toujours défini
```
