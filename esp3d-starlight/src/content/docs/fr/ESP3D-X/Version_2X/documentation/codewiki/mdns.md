---
title: "Module mDNS — ESP3D-X"
---

# Module mDNS — ESP3D-X

Le module mDNS (`ESP3DmDNS`) rend le boîtier de commande visible par les autres appareils du réseau local, sans aucune configuration manuelle d'adresse IP. Une fois le WiFi connecté, il enregistre l'appareil sous son nom d'hôte (par ex. `pendant.local`) et annonce tous les services actifs — HTTP, WebSocket, WebDAV, serveur de sockets — sous forme d'enregistrements de service mDNS standard. Il expose également un enregistrement `_device-info._tcp` riche qui encode des métadonnées d'appareil issues de la compilation et de la NVS, utiles pour les outils de découverte et les intégrations. Le module fournit en plus une API de scan permettant au firmware lui-même de découvrir d'autres appareils ESP3D sur le réseau.

**Garde de compilation :** `ESP3D_MDNS_FEATURE`

---

## Aperçu de l'architecture

```mermaid
graph TD
    NW[ESP3DNetwork<br/>network.h] -->|"begin()"| NS[ESP3DNetworkServices<br/>network_services.cpp]
    NS -->|"begin() différé"| MDNS[ESP3DmDNS<br/>esp3d_mdns.cpp]
    NS -->|"begin() différé - après mDNS"| SSDP[ESP3Dssdp<br/>ssdp.h]

    MDNS -->|"mdns_init() / mdns_hostname_set()"| IDF_MDNS[ESP-IDF mdns component]
    MDNS -->|"registerAnnouncedServices()"| SVC_ESP3D["_esp3d._tcp"]
    MDNS -->|"registerDeviceInfoService()"| SVC_DEV["_device-info._tcp"]
    MDNS -->|"conditionnel"| SVC_HTTP["_http._tcp / _https._tcp"]
    MDNS -->|"conditionnel"| SVC_WS["_ws._tcp"]
    MDNS -->|"conditionnel"| SVC_WD["_webdav._tcp"]
    MDNS -->|"conditionnel"| SVC_TEL["_telnet._tcp"]

    CMD[Commandes ESP<br/>ESP120/121/130/131/160/190/401] -->|"refreshAnnouncements()"| MDNS

    SCAN["servicesScan() / getRecord()"] -->|"mdns_query_ptr()"| IDF_MDNS

    style MDNS fill:#1e6ba8,color:#fff
    style IDF_MDNS fill:#444,color:#fff
```

---

## Dépendances du module

```mermaid
graph LR
    subgraph mdns_module [mdns module]
        H("esp3d_mdns.h")
        CPP("esp3d_mdns.cpp")
    end

    CPP --> SETTINGS("esp3d_settings.h<br/>NVS reads at begin")
    CPP --> NETWORK("network/esp3d_network.h<br/>getBTMac")
    CPP --> FLASH("filesystem/esp3d_flash.h<br/>flashFs - FS name and size")
    CPP --> TARGET("esp3d_target.h<br/>ESP3D_TARGET_NAME")
    CPP --> VERSION("esp3d_version.h<br/>ESP3D_X_VERSION")
    CPP --> CUSTOM("customizations/mdns/customizations.h<br/>custom TXT macros")
    CPP --> IDF_MDNS("ESP-IDF mdns.h")
    CPP --> IDF_FLASH("esp_flash.h<br/>flash size")
    CPP --> IDF_PSRAM("esp_psram.h<br/>CONFIG_SPIRAM")

    CPP -.->|optional| WS_SVC("websocket_server/esp3d_ws_service.h<br/>WS URI and subprotocol")
    CPP -.->|optional| WD_SVC("webdav/esp3d_webdav_service.h<br/>WebDAV root path")
    CPP -.->|optional| NOTIF("notifications/esp3d_notifications_service.h<br/>notification type")
    CPP -.->|optional| CAMERA("camera/camera.h")
    CPP -.->|optional| SENSOR("sensors/esp3d_sensor.h")
    CPP -.->|optional| SD_CFG("filesystem/esp3d_sd_config.h<br/>SD interface type")

    style mdns_module fill:#1e6ba8,color:#fff
```

---

## Cycle de vie et séquence de démarrage

mDNS **n'est pas démarré immédiatement** pendant `ESP3DNetworkServices::begin()`. Son démarrage est différé de `ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS` millisecondes afin de laisser lwIP et la pile réseau se stabiliser après l'association WiFi. La boucle `handle()` déclenche le véritable `begin()` une fois l'échéance passée.

SSDP (voir [ssdp.md](ssdp.md)) démarre `ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS` millisecondes plus tard, une fois mDNS terminé, en enchaînant les deux protocoles d'annonce afin d'éviter une pression simultanée sur le tas mémoire.

```mermaid
sequenceDiagram
    participant NT as networkTask
    participant NS as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    NT->>NS: begin()
    NS->>NS: démarrer auth / heure / HTTP / notifications
    NS->>NS: définir _mdns_defer_pending = true<br/>deadline = now + ANNOUNCE_DEFER_MS
    NS-->>NT: retour (services démarrés)

    loop handle() appelé toutes les ~10 ms
        NT->>NS: handle()
        alt échéance atteinte
            NS->>MDNS: begin()
            MDNS->>IDF: mdns_init()
            MDNS->>IDF: mdns_hostname_set(hostname)
            MDNS->>IDF: mdns_instance_name_set(hostname)
            MDNS->>MDNS: registerAnnouncedServices()
            MDNS-->>NS: true
            NS->>NS: planifier le différé SSDP
        end
    end

    Note over NS,MDNS: Sur changement des réglages réseau (commandes ESP)
    NT->>MDNS: refreshAnnouncements()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>MDNS: registerAnnouncedServices()

    Note over NS,MDNS: Sur arrêt du réseau
    NT->>NS: end()
    NS->>MDNS: end()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>IDF: mdns_free()
```

---

## Class API

```mermaid
classDiagram
    class ESP3DmDNS {
        -bool _started
        -mdns_result_t* _scanResults
        -mdns_result_t* _currentresult
        -uint16_t _count

        +begin() bool
        +handle() void
        +end() void
        +refreshAnnouncements() void
        +started() bool
        +getCount() uint16_t
        +servicesScan(service_name, proto) uint16_t
        +getRecord(pos) mdns_result_t*
        +freeServiceScan() void

        -registerAnnouncedServices() bool
        -registerDeviceInfoService() bool
    }
```

### Référence des méthodes

| Méthode | Description |
|---|---|
| `begin()` | Initialise la pile mDNS de l'ESP-IDF, définit le nom d'hôte et le nom d'instance, puis enregistre tous les services. Appelle d'abord `end()` s'il est déjà démarré. |
| `end()` | Supprime tous les services enregistrés, libère la pile mDNS et libère les résultats de scan en attente. Sans danger s'il n'est pas démarré. |
| `handle()` | Espace réservé sans effet — réservé à un futur travail périodique. Appelée par `ESP3DNetworkServices::handle()`. |
| `refreshAnnouncements()` | Appelle `mdns_service_remove_all()` puis relance `registerAnnouncedServices()`, en relisant la NVS. Revenir à un cycle complet `end()`/`begin()` si `remove_all` échoue. |
| `servicesScan(service, proto)` | Interroge le réseau pour un type de service donné (par défaut `_esp3d._tcp`), bloque jusqu'à 3 000 ms et remplit la liste interne de résultats. Retourne le nombre d'enregistrements. |
| `getRecord(pos)` | Retourne l'enregistrement à l'index `pos`, ou l'enregistrement suivant de la séquence lorsque `pos == -1` (mode itérateur). Retourne `nullptr` si hors plage ou s'il n'est pas démarré. |
| `freeServiceScan()` | Libère tous les résultats de scan via `mdns_query_results_free()` et réinitialise l'itérateur. |

---

## Services mDNS enregistrés

```mermaid
graph LR
    subgraph always [Toujours enregistrés]
        S1["_esp3d._tcp<br/>port : ESP3D_MDNS_ESP3D_TCP_PORT par défaut 8080<br/>TXT : firmware, version"]
        S2["_device-info._tcp<br/>port : ESP3D_MDNS_ESP3D_TCP_PORT<br/>TXT : 10 à 21 enregistrements"]
    end
    subgraph conditional [Conditionnel - fonctionnalité + NVS à l'exécution]
        S3["_http._tcp ou _https._tcp<br/>port : http_port depuis la NVS<br/>garde : ESP3D_HTTP_FEATURE + http_on"]
        S4["_ws._tcp<br/>port : http_port<br/>TXT : uri, subprotocol<br/>garde : ESP3D_WS_SERVER_SERVICE_FEATURE + ws_on"]
        S5["_webdav._tcp<br/>port : http_port<br/>TXT : path<br/>garde : ESP3D_WEBDAV_SERVICES_FEATURE + webdav_on"]
        S6["_telnet._tcp<br/>port : socket_port depuis la NVS<br/>garde : ESP3D_SOCKET_SERVER_FEATURE + socket_on"]
    end
```

### Séquence d'appels d'enregistrement

```mermaid
flowchart TD
    A[registerAnnouncedServices] --> B["mdns_service_add _esp3d._tcp<br/>TXT: firmware + version + custom"]
    B --> C[registerDeviceInfoService]
    C --> D["mdns_service_add _device-info._tcp<br/>TXT: fixed + conditional records"]
    D --> E{ESP3D_HTTP_FEATURE AND http_on?}
    E -->|Yes| F["mdns_service_add _http._tcp or _https._tcp"]
    F --> G{ESP3D_WS_SERVER_SERVICE_FEATURE AND ws_on?}
    G -->|Yes| H["mdns_service_add _ws._tcp"]
    G -->|No| I{ESP3D_WEBDAV_SERVICES_FEATURE AND webdav_on?}
    H --> I
    I -->|Yes| J["mdns_service_add _webdav._tcp"]
    I -->|No| K{ESP3D_SOCKET_SERVER_FEATURE AND socket_on?}
    J --> K
    E -->|No| K
    K -->|Yes| L["mdns_service_add _telnet._tcp"]
    K -->|No| M[return true]
    L --> M
```

---

## Enregistrements TXT `_device-info._tcp`

### Enregistrements fixes (toujours présents)

| Clé | Valeur | Source |
|---|---|---|
| `name` | Nom d'hôte de l'appareil | `esp3dWifiClient.getHostName()` |
| `board` | Architecture de la puce | `CONFIG_IDF_TARGET` (par ex. `"esp32"`, `"esp32s3"`) |
| `fw` | Base du firmware | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Version du firmware | `ESP3D_X_VERSION` (par ex. `"2.0.0.a14"`) |
| `target` | Cible du firmware CNC | `ESP3D_TARGET_NAME` (par ex. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | Version de l'ESP-IDF | `IDF_VER` (par ex. `"v5.4.3"`) |
| `flash` | Taille de la puce flash | `esp_flash_get_size()` (par ex. `"16.00 MB"`) |
| `auth` | État de l'authentification | `"enabled"` / `"disabled"` — `ESP3D_AUTHENTICATION_FEATURE` à la compilation |
| `log` | Backend/niveau des journaux | `ESP3D_LOG_BACKEND` + `ESP3D_LOG` à la compilation (par ex. `"serial/debug"`, `"none"`) |
| `fs` | Nom du système de fichiers flash + taille totale | `flashFs.getFileSystemName()` + `getSpaceInfo()` (par ex. `"LittleFS/1.44 MB"`) |

#### Format de la valeur `log`

Format : `"<backend>/<level>"` ou `"none"` lorsque la journalisation est entièrement désactivée (`ESP3D_LOG == 0`).

| Jeton de backend | Condition de compilation |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (par défaut) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Jeton de niveau | Condition de compilation |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |

Voir [esp3d_log.md](esp3d_log.md) pour la référence complète sur la journalisation.

### Enregistrements conditionnels

Un enregistrement est absent lorsque la fonctionnalité n'est pas compilée, ou lorsque le réglage NVS indique qu'elle est inactive.

| Clé | Valeur d'exemple | Condition | Source |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"` / `"email"` / `"pushover"` / `"ifttt"` / `"whatsapp"` / `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **et** type ≠ none (NVS) | réglage `esp3d_notification_type` |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_SERIAL_FEATURE` ou `ESP3D_BT_BLE_FEATURE` | nom d'hôte + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"` / `"BMP280"` / `"BME280"` / `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` (NVS) | `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` (à la compilation) | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` (NVS) | `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` (à la compilation via la configuration de la carte) | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` (à la compilation) | — |
| `usb-cdc` (a14) | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` (à la compilation) | — |

> `usb-cdc` utilise le même emplacement que `usb` : `USB_CDC_DEVICE_SERVICE` et `USB_SERIAL_SERVICE` sont mutuellement exclusifs (`cmake/sanity_check.cmake`), les 21 emplacements intégrés restent donc valides.
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` (à la compilation) | — |

> **`notification`** : absent lorsque le type est `none`. Un enregistrement manquant signifie qu'aucun canal de notification n'est actif — et non que la fonctionnalité est absente.

> **`bt`** : le Bluetooth et le WiFi sont mutuellement exclusifs sur les cartes sans PSRAM. Lorsque le BT est actif, le WiFi est désactivé et mDNS ne fonctionne pas ; cet enregistrement est réservé aux futures cartes capables de double radio. Voir [Network_&_Web_Services.md](Network_and_Web_Services.md) pour le modèle de ressources des fonctionnalités.

---

## Flux de construction des enregistrements TXT

```mermaid
flowchart TD
    A[registerDeviceInfoService appelé] --> B[Réserver les tampons de valeur sur la pile<br/>flash_val fs_val log_val ...]
    B --> C[Calculer la taille de la flash via esp_flash_get_size]
    C --> D[Calculer fs_val depuis flashFs]
    D --> E[Calculer log_val à partir des constantes de compilation]
    E --> F[Déclarer le tableau txt - mdns_txt_item_t txt 21 + CUSTOM_MAX]
    F --> G[Remplir les enregistrements fixes<br/>name board fw ver target sdk flash auth log fs]
    G --> H{Gardes de fonctionnalité}
    H -->|CONFIG_SPIRAM| I[ajouter psram]
    H -->|ESP3D_NOTIFICATIONS_FEATURE| J[lire la NVS - ajouter notification]
    H -->|ESP3D_CAMERA_FEATURE| K[ajouter camera]
    H -->|ESP3D_BT_FEATURE| L[ajouter bt]
    H -->|ESP3D_SENSOR_FEATURE| M[ajouter sensor]
    H -->|UPDATE_FEATURE + SD| N[lire la NVS - ajouter sd-update]
    H -->|UPDATE_FEATURE + HTTP| O[ajouter web-update]
    H -->|ESP3D_TIMESTAMP_FEATURE| P[lire la NVS - ajouter time]
    H -->|ESP3D_SD_CARD_FEATURE| Q[ajouter sd]
    H -->|ESP3D_USB_SERIAL_FEATURE| R[ajouter usb]
    H -->|ESP3D_SSDP_FEATURE| S[ajouter ssdp]
    I & J & K & L & M & N & O & P & Q & R & S --> T{ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT défini ?}
    T -->|Oui| U[Fusionner les enregistrements personnalisés<br/>remplacer les clés existantes ou en ajouter de nouvelles]
    T -->|Non| V[mdns_service_add _device-info._tcp avec n enregistrements]
    U --> V
```

## Personnalisation

Les enregistrements TXT personnalisés au niveau de la carte et au niveau du projet sont injectés à la compilation via `customizations/mdns/customizations.h`. Le même en-tête est présent dans le répertoire `customizations/` de chaque carte, donc les remplacements spécifiques à une carte ont la priorité sur les valeurs par défaut du projet.

### Macros

| Macro | S'applique à | Effet |
|---|---|---|
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT` | `_esp3d._tcp` | Liste d'entrées `{ "key", "value" }`. Les clés déjà présentes dans la liste intégrée remplacent leur valeur ; les nouvelles clés sont ajoutées. |
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT_MAX` | `_esp3d._tcp` | Taille d'allocation sur la pile pour les entrées personnalisées. Doit être égale au nombre d'entrées de `ESP3D_MDNS_CUSTOM_ESP3D_TXT`. Par défaut : `0`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT` | `_device-info._tcp` | Comportement de fusion identique — remplacer ou ajouter. Clés intégrées qui peuvent être remplacées : `name`, `board`, `fw`, `ver`, `target`, `sdk`, `flash`, `auth`, `log`, `fs`, `psram`, `notification`, `camera`, `bt`, `sensor`, `sd-update`, `web-update`, `time`, `sd`, `usb`, `ssdp`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX` | `_device-info._tcp` | Plafond d'allocation sur la pile. Chaque entrée coûte 8 octets sur ESP32 (deux pointeurs). Par défaut : `0`. |
| `ESP3D_MDNS_ESP3D_TCP_PORT` | Les deux services | Port de découverte pour `_esp3d._tcp` et `_device-info._tcp`. Par défaut : `8080`. À remplacer à la compilation si nécessaire ; il n'est pas lié au port d'écoute HTTP. |

### Exemple : ajouter un enregistrement `vendor`

```c
// customizations/mdns/customizations.h
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX 2
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT \
    { "vendor", "MyCompany" },            \
    { "model",  "My Custom Board" },
```

> Toutes les valeurs de chaînes **doivent être des littéraux de chaînes à la compilation**. Aucune allocation sur le tas n'est effectuée lors de l'enregistrement TXT ; tous les tampons sont locaux à la pile dans `registerDeviceInfoService()` et sont consommés par `mdns_service_add()` avant le retour de la fonction.

---

## API de scan : découvrir d'autres périphériques ESP3D

`ESP3DmDNS` sert également d'analyseur client. N'importe quel code peut interroger le réseau local pour détecter d'autres périphériques ESP3D et parcourir les résultats.

```mermaid
sequenceDiagram
    participant Caller
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    Caller->>MDNS: servicesScan("_esp3d", "_tcp")
    MDNS->>MDNS: freeServiceScan() - libère les résultats précédents
    MDNS->>IDF: mdns_query_ptr(service, proto, 3000 ms, MAX_RESULTS)
    IDF-->>MDNS: liste mdns_result_t* ou NULL
    MDNS->>MDNS: compte les résultats - réinitialise _currentresult
    MDNS-->>Caller: nombre

    loop tant que nombre > 0
        Caller->>MDNS: getRecord(-1) - mode itérateur
        MDNS-->>Caller: mdns_result_t* - fait avancer le pointeur interne
    end

    Caller->>MDNS: freeServiceScan()
    MDNS->>IDF: mdns_query_results_free()
```

`getRecord(pos)` prend également en charge l'accès indexé direct : passez un `pos` non négatif pour parcourir la liste chaînée par index.

L'analyse bloque jusqu'à 3 000 ms en attendant les réponses PTR. Les appelants ne doivent pas l'exécuter depuis la tâche LVGL — utilisez plutôt une tâche FreeRTOS en arrière-plan.

---

## Intégration avec les commandes ESP

Plusieurs commandes ESP appellent `refreshAnnouncements()` immédiatement après avoir persisté une modification de paramètre réseau, afin que l'annonce mDNS reste cohérente sans redémarrage complet.

| Commande | Déclencheur |
|---|---|
| `[ESP120]` | Changement de mode WiFi |
| `[ESP121]` | Port HTTP ou HTTP activé/désactivé |
| `[ESP130]` | Changement de SSID / identifiants WiFi |
| `[ESP131]` | Changement de mot de passe WiFi |
| `[ESP160]` | Changement de type de notification |
| `[ESP190]` | Réinitialisation d'usine / changement de nom d'hôte |
| `[ESP401]` | Écriture générique de réglage (nom d'hôte, WS, HTTP, etc.) |

`refreshAnnouncements()` est protégé par `if (esp3dmDNS.started())` dans chaque point d'appel — il ne fait rien lorsque mDNS n'est pas en cours d'exécution (p. ex. lors du démarrage initial, avant que le lancement différé ne se déclenche).

---

## Conception de la mémoire

Tous les tampons de valeurs TXT sont **alloués sur la pile** à l'intérieur de `registerDeviceInfoService()` :

| Tampon | Taille | Objectif |
|---|---|---|
| `flash_val[16]` | 16 B | Chaîne de la taille de la puce flash |
| `fs_val[32]` | 32 B | Chaîne nom + taille du FS |
| `log_val[20]` | 20 B | Chaîne backend/niveau de log |
| `psram_val[16]` | 16 B | Taille PSRAM (conditionnelle) |
| `bt_val[52]` | 52 B | Nom d'hôte BT + MAC (conditionnel) |
| `txt[21 + CUSTOM_MAX]` | variable | Paires de pointeurs `mdns_txt_item_t` |

Tous les tampons sont consommés par `mdns_service_add()` dans la même pile d'appels. La pile mDNS d'ESP-IDF copie les chaînes en interne avant le retour de l'appel, aucune allocation sur le tas n'est donc nécessaire et aucun risque de pointeur dangling n'existe.

Le nombre maximal d'emplacements TXT intégrés est de **21**. Cette valeur doit être incrémentée dans la déclaration du tableau lors de l'ajout de nouveaux enregistrements intégrés.

---

## Relation avec SSDP

mDNS et SSDP remplissent le même objectif de découverte d'appareils pour des protocoles différents (mDNS/DNS-SD pour les clients Bonjour/Avahi ; SSDP/UPnP pour Windows et les autres clients UPnP). Ils sont toujours démarrés en séquence — mDNS d'abord, puis SSDP — afin d'éviter une pression simultanée sur le tas due à deux grandes initialisations réseau. Voir [Network_&_Web_Services.md](Network_and_Web_Services.md) pour la vue d'ensemble du module des services réseau.

```mermaid
timeline
    title Service startup sequence (approximate)
    section Network ready
        WiFi STA connected : netif up
    section ESP3DNetworkServices begin()
        Authentication : started
        HTTP server : started
        Notifications : started
    section Deferred via handle() loop
        mDNS : ANNOUNCE_DEFER_MS after begin()
        SSDP : SSDP_AFTER_MDNS_MS after mDNS
        Socket client : SOCKET_CLIENT_DEFER_MS after begin()
```

---

## Fichiers

| Fichier | Rôle |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Déclaration de la classe `ESP3DmDNS` ; valeur par défaut de `ESP3D_MDNS_ESP3D_TCP_PORT` |
| `main/modules/mdns/esp3d_mdns.cpp` | `begin()`, `end()`, `refreshAnnouncements()`, `registerAnnouncedServices()`, `registerDeviceInfoService()`, API de scan |
| `customizations/mdns/customizations.h` | Macros d'enregistrements TXT personnalisés au niveau du projet (par défaut : toutes désactivées) |
| `boards/<board>/customizations/mdns/customizations.h` | Remplacements spécifiques à une carte — ont la priorité sur le niveau projet |
| `main/modules/network/esp3d_network_services.cpp` | Orchestration du démarrage différé ; appelle `esp3dmDNS.begin()` / `end()` |
| `main/core/commands/esp120.cpp` … `esp401.cpp` | Points d'appel de `refreshAnnouncements()` après des modifications de réglages |


## Documents de conception (dépôt)

- [mdns](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)
