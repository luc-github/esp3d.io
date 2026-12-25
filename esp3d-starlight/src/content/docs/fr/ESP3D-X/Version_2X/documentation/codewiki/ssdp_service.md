---
title: "SSDP Service"
---

# SSDP Service

Le module SSDP Service fournit une implémentation complète et autonome du **Simple Service Discovery Protocol (SSDP)** pour ESP-IDF. SSDP est la couche de découverte de la pile de protocoles UPnP. Il permet au boîtier de commande de se faire connaître sur le réseau local afin que les outils hôtes, les navigateurs et les panneaux de contrôle puissent découvrir automatiquement le point de terminaison HTTP de l'appareil, sans saisie manuelle de l'adresse IP.

Le module est structuré en deux couches :

- **`components/SSDP_IDF/`** — Un composant ESP-IDF portable en C pur qui implémente le protocole SSDP au niveau des trames, à l'aide de sockets lwIP, de tâches FreeRTOS et de sémaphores.
- **`main/modules/ssdp/esp3d_ssdp.h`** (`ESP3Dssdp`) — Un wrapper C++ léger qui intègre le composant au cycle de vie des services de l'application, lit l'identité de l'appareil depuis ESP3DSettings et coordonne le démarrage via `ESP3DNetworkServices`.

> **Contrainte de compilation :** `SSDP_SERVICE` est activé par défaut pour la configuration à distance série/USB CNC + WiFi. Il est **mutuellement exclusif** avec `SOCKET_CLIENT_SERVICE` — voir `cmake/sanity_check.cmake`. N'activez pas les deux. Consultez [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) avant de modifier la politique de transport.

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    subgraph Application["Couche application"]
        NS["ESP3DNetworkServices\n(esp3d_network_services.h)"]
        SSDP_CPP["ESP3Dssdp\n(esp3d_ssdp.h)"]
    end

    subgraph Component["Composant SSDP_IDF (C)"]
        API["API publique\nssdp_init / ssdp_start / ssdp_stop\nget_ssdp_schema_str"]
        TASK["ssdp_running_task\n(tâche FreeRTOS)"]
        CFG["ssdp_task_config_t\n(état interne à l'exécution)"]
        SOCK["Socket multicast UDP IPv4\n239.255.255.250:1900"]
        SEM["Sémaphores\nssdp_send / ssdp_on_packet"]
    end

    subgraph Network["Couche réseau"]
        NETIF["esp_netif (lwIP)\nWIFI_STA / WIFI_AP / ETH"]
    end

    subgraph Callers["Appelants externes"]
        HTTP["Service HTTP\n(esp3d_http_service)"]
        BROWSER["Client UPnP\n(navigateur / outil hôte)"]
    end

    NS -->|"begin() différé"| SSDP_CPP
    SSDP_CPP -->|"ssdp_init() + ssdp_start()"| API
    API --> TASK
    API --> CFG
    TASK --> SOCK
    TASK --> SEM
    SOCK <-->|"Multicast UDP"| NETIF
    NETIF <-.->|"M-SEARCH / NOTIFY"| BROWSER
    HTTP -->|"GET /description.xml"| BROWSER
    SSDP_CPP -->|"get_schema()"| HTTP
```

---

## Structure du composant

```mermaid
graph LR
    subgraph Header["ssdp.h (Public Interface)"]
        CONFIG["ssdp_config_t"]
        DEFAULT["SDDP_DEFAULT_CONFIG()"]
        FN1["ssdp_init()"]
        FN2["ssdp_start()"]
        FN3["ssdp_stop()"]
        FN4["get_ssdp_schema_str()"]
    end

    subgraph Impl["ssdp.c (Implementation)"]
        RTCFG["ssdp_task_config_t\n(internal runtime struct)"]
        RTASK["ssdp_running_task()"]
        ONPKT["onPacket()"]
        SEND["ssdp_send()"]
        UUID["ssdp_set_UUID()"]
        IP["ssdp_get_LocalIP()"]
    end

    FN1 --> SEM_INIT["Create binary semaphores"]
    FN2 --> RTCFG
    FN2 --> RTASK
    FN3 --> BYEBYE["Send BYEBYE\n+ free all heap memory"]
    FN4 --> SCHEMA_BUILD["Build XML on demand\nvia sprintf into calloc buffer"]

    RTASK --> ONPKT
    RTASK --> SEND
    ONPKT --> SEND
    FN2 --> UUID
    UUID --> IP
```

---

## Conception à deux couches

| Couche | Fichier | Langage | Rôle |
|---|---|---|---|
| **Wrapper application** | `main/modules/ssdp/esp3d_ssdp.h` | C++ | Lit les paramètres, s'intègre avec `ESP3DNetworkServices`, gère le démarrage différé |
| **Composant protocole** | `components/SSDP_IDF/ssdp.c/.h` | C | Implémente le protocole SSDP au niveau des trames, gère la tâche FreeRTOS et le socket |

Le wrapper appelle `ssdp_init()` une seule fois lors du démarrage du firmware, puis `ssdp_start()` lorsque le réseau est prêt, en passant un `ssdp_config_t` rempli. Du point de vue du wrapper, le composant est sans état — tout l'état d'exécution se trouve dans l'allocation tas interne `ssdp_task_config_t`, qui est entièrement libérée par `ssdp_stop()`.

---

## Référence de configuration — `ssdp_config_t`

Défini dans `components/SSDP_IDF/include/ssdp.h`. Tous les champs de chaînes sont **copiés** dans des tampons de tas internes lors de `ssdp_start()`, afin que les chaînes appartenant à l'appelant puissent être libérées immédiatement après le retour de l'appel.

### Paramètres de tâche

| Champ | Type | Par défaut | Description |
|---|---|---|---|
| `task_priority` | `unsigned` | `tskIDLE_PRIORITY + 5` | Priorité de la tâche FreeRTOS |
| `stack_size` | `size_t` | `4096` | Taille de pile en octets pour la tâche SSDP |
| `core_id` | `BaseType_t` | `tskNO_AFFINITY` | Affinité de cœur CPU (`0`, `1` ou `tskNO_AFFINITY`) |

### Paramètres de protocole

| Champ | Type | Par défaut | Description |
|---|---|---|---|
| `ttl` | `uint8_t` | `2` | TTL multicast UDP (sauts) |
| `port` | `uint16_t` | `80` | Port HTTP annoncé dans l'en-tête LOCATION de SSDP |
| `interval` | `uint32_t` | `1200` | Intervalle de NOTIFY périodique en secondes |
| `mx_max_delay` | `uint16_t` | `10000` | Délai de réponse MX maximum en millisecondes |

### Identité de l'appareil

| Champ | Type | Longueur max. | Description |
|---|---|---|---|
| `uuid_root` | `const char*` | 27 caractères | Préfixe racine de l'UUID dérivé de la MAC (doit correspondre exactement à la longueur de `SSDP_UUID_ROOT`) |
| `uuid` | `const char*` | 36 caractères | UUID complet de substitution ; s'il est défini, `uuid_root` est ignoré |
| `device_type` | `const char*` | 64 caractères | Type d'appareil UPnP (par ex. `"Basic"`) |
| `friendly_name` | `const char*` | 64 caractères | Nom lisible de l'appareil affiché dans les résultats de découverte |
| `serial_number` | `const char*` | 32 caractères | Numéro de série de l'appareil |

### URL

| Champ | Type | Longueur max. | Description |
|---|---|---|---|
| `schema_url` | `const char*` | 64 caractères | Chemin vers le schéma XML UPnP (par ex. `"description.xml"`) |
| `presentation_url` | `const char*` | 128 caractères | URL de la page d'accueil dans le navigateur |
| `manufacturer_url` | `const char*` | 128 caractères | Site web du fabricant |
| `model_url` | `const char*` | 128 caractères | URL des informations sur le modèle |

### Détails de l'appareil

| Champ | Type | Longueur max. | Description |
|---|---|---|---|
| `manufacturer_name` | `const char*` | 64 caractères | Nom affiché du fabricant |
| `model_name` | `const char*` | 64 caractères | Nom du modèle |
| `model_number` | `const char*` | 32 caractères | Numéro de modèle / version du firmware |
| `model_description` | `const char*` | 64 caractères | Description courte de l'appareil |
| `server_name` | `const char*` | 64 caractères | Chaîne de l'en-tête SERVER (par ex. `"SSDPServer/1.0"`) |
| `services_description` | `const char*` | 256 caractères | Contenu XML brut `<serviceList>` |
| `icons_description` | `const char*` | 256 caractères | Contenu XML brut `<iconList>` |

**Macro de configuration par défaut :**

```c
ssdp_config_t cfg = SDDP_DEFAULT_CONFIG();
// Override as needed:
cfg.port          = 80;
cfg.friendly_name = "Pibot Pendant";
cfg.model_name    = "PibotCNC";
ssdp_start(&cfg);
```

---

## Cycle de vie et déroulement du processus

```mermaid
sequenceDiagram
    participant NET as ESP3DNetworkServices
    participant CPP as ESP3Dssdp
    participant API as ssdp_init / ssdp_start / ssdp_stop
    participant TASK as ssdp_running_task
    participant SOCK as Socket multicast

    NET->>CPP: begin() [différé une fois le réseau prêt]
    CPP->>API: ssdp_init()
    note over API: Crée deux sémaphores binaires :\nssdp_send + ssdp_on_packet
    API-->>CPP: ESP_OK
    CPP->>API: ssdp_start(&config)
    note over API: Alloue ssdp_task_config_t\nCopie tous les champs de chaînes\nGénère l'UUID à partir de la MAC
    API->>TASK: xTaskCreatePinnedToCore()
    TASK->>SOCK: create_multicast_ipv4_socket()\nbind(:1900), IP_ADD_MEMBERSHIP
    note over TASK: boucle select(), délai d'attente de 2 s

    loop À chaque intervalle de temps
        TASK->>SOCK: ssdp_send(NOTIFY)
        SOCK-->>TASK: SSDP NOTIFY envoyé à 239.255.255.250:1900
    end

    note over NET: À l'arrêt du réseau
    NET->>CPP: end()
    CPP->>API: ssdp_stop()
    API->>SOCK: ssdp_send(BYEBYE)
    API->>TASK: ssdp_running = false
    note over TASK: La boucle se termine -> vTaskDelete(NULL)
    API->>SOCK: shutdown + fermeture du socket
    note over API: Libère ssdp_task_config_t\net tous les tampons de chaînes
```

---

## Architecture interne des tâches

> a14 : le délai de nouvelle tentative de la socket est `vTaskDelay(pdMS_TO_TICKS(10))` (un tick). L'ancien `vTaskDelay(5 / portTICK_PERIOD_MS)` valait 0 tick à `FREERTOS_HZ=100`, une simple cession du processeur, si bien que la boucle de nouvelle tentative tournait à vide.

`ssdp_running_task` est le cœur du composant. Elle exécute une **boucle socket basée sur select** avec un délai d'attente de 2 secondes, traitant à la fois les paquets de découverte entrants et les notifications périodiques sortantes. Si la socket échoue (par ex. réseau indisponible), la boucle la ferme et retente sa création depuis le début.

```mermaid
flowchart TD
    START([ssdp_running_task starts])
    CREATE["create_multicast_ipv4_socket()\nPF_INET / SOCK_DGRAM\nbind :1900\nIP_MULTICAST_TTL\nIP_ADD_MEMBERSHIP"]
    FAIL_CHECK{socket < 0?}
    DELAY5[vTaskDelay 10 ms]
    SELECT["select()\n2 s timeout"]
    RECV_CHECK{data ready?}
    RECV["recvfrom()\nbuffer up to 1401 bytes"]
    ONPKT["onPacket()\nstate machine parse + reply"]
    NOTIFY_CHECK{"notify_time\nexpired?"}
    SEND_NOTIFY["ssdp_send(NOTIFY)\nto multicast group"]
    ERR_CHECK{select error?}
    RESTART["shutdown + close socket\nrestart outer loop"]
    STOP_CHECK{ssdp_running\n== false?}
    DELETE([vTaskDelete NULL])

    START --> CREATE
    CREATE --> FAIL_CHECK
    FAIL_CHECK -->|yes| DELAY5 --> CREATE
    FAIL_CHECK -->|no| SELECT
    SELECT --> RECV_CHECK
    RECV_CHECK -->|yes| RECV --> ONPKT --> NOTIFY_CHECK
    RECV_CHECK -->|no| NOTIFY_CHECK
    NOTIFY_CHECK -->|yes| SEND_NOTIFY --> ERR_CHECK
    NOTIFY_CHECK -->|no| ERR_CHECK
    ERR_CHECK -->|error| RESTART --> STOP_CHECK
    ERR_CHECK -->|ok| SELECT
    STOP_CHECK -->|true| DELETE
    STOP_CHECK -->|false| CREATE
```

### Protection par sémaphore

Deux sémaphores binaires empêchent les opérations d'envoi simultanées ou le traitement simultané de paquets :

| Sémaphore | Protège | Détenu pendant |
|---|---|---|
| `ssdp_send_xSemaphore` | `ssdp_send()` | Construction complète du datagramme + `sendto()` |
| `ssdp_on_packet_xSemaphore` | `onPacket()` | Analyse complète du M-SEARCH + transmission de la réponse |

Les deux sont pris avec un délai d'attente de 10 ticks. En cas d'échec d'acquisition, l'erreur est journalisée et l'opération est silencieusement ignorée pour ce cycle.

---

## Déroulement des messages SSDP

### Découverte M-SEARCH (entrante)

Lorsqu'un client UPnP envoie une datagramme M-SEARCH à `239.255.255.250:1900`, `onPacket()` l'analyse à l'aide d'une machine à états caractère par caractère (`METHOD -> URI -> PROTO -> KEY -> VALUE`) et envoie une réponse HTTP/1.1 unicast à l'hôte qui a interrogé l'appareil.

```mermaid
sequenceDiagram
    participant CLIENT as Client UPnP
    participant SOCK as Socket multicast :1900
    participant PARSER as machine à états de onPacket()
    participant SEND as ssdp_send()

    CLIENT->>SOCK: M-SEARCH * HTTP/1.1\nHOST: 239.255.255.250:1900\nMAN: "ssdp:discover"\nST: ssdp:all\nMX: 3

    SOCK->>PARSER: datagramme brute + adresse/port distant

    alt ST = "ssdp:all" ou "upnp:rootdevice"
        PARSER->>PARSER: stmatch=true, usn_suffix="::upnp:rootdevice"
    else ST correspond au device_type configuré
        PARSER->>PARSER: stmatch=true, usn_suffix="::<device_type>"
    else aucune correspondance
        PARSER->>PARSER: state=ABORT, paquet rejeté
    end

    PARSER->>SEND: ssdp_send(sock, NONE, remote_addr, remote_port)
    SEND->>CLIENT: HTTP/1.1 200 OK\nEXT:\nCACHE-CONTROL: max-age=1200\nSERVER: <server_name> UPNP/1.1 <model>/<version>\nUSN: uuid:<uuid>::upnp:rootdevice\nST: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### NOTIFY périodique (sortant)

Toutes les `interval` secondes, la tâche envoie une annonce `ssdp:alive` non sollicitée au groupe multicast SSDP, ce qui permet à tous les clients UPnP du sous-réseau de rafraîchir leur table d'appareils sans interrogation.

```mermaid
sequenceDiagram
    participant TASK as ssdp_running_task
    participant SEND as ssdp_send(NOTIFY)
    participant MCAST as 239.255.255.250:1900

    note over TASK: notify_time expired (interval seconds elapsed)
    TASK->>SEND: ssdp_send(sock, NOTIFY, 0, 0)
    note over SEND: Sets respond_type = 'upnp:rootdevice'\nusn_suffix = '::upnp:rootdevice'
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:alive\nCACHE-CONTROL: max-age=1200\nSERVER: ...\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### BYEBYE (arrêt)

Envoyé une fois pendant `ssdp_stop()` pour signaler le retrait du réseau avant la fermeture du socket. Cela permet aux clients UPnP de retirer immédiatement l'appareil de leurs listes au lieu d'attendre l'expiration du cache.

```mermaid
sequenceDiagram
    participant APP as ssdp_stop()
    participant SEND as ssdp_send(BYEBYE)
    participant MCAST as 239.255.255.250:1900

    APP->>SEND: ssdp_send(sock, BYEBYE, 0, 0)
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:byebye\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice
    APP->>APP: ssdp_running = false\nvTaskDelay(100 ms)\nlibérer tous les tampons
```

---

## UUID Generation

L'identifiant UUID de l'appareil est dérivé de manière déterministe de l'adresse MAC gravée dans les efuses de l'ESP32. `ssdp_set_UUID()` lit la MAC via `esp_efuse_mac_get_default()` et ajoute les trois octets de poids faible (indices 2, 1, 0) sous forme de chiffres hexadécimaux à un préfixe racine configurable.

```
Default root:  "38323636-4558-4dda-9188-cda0e6"
MAC bytes 2-0:  XX  YY  ZZ
Result UUID:   "38323636-4558-4dda-9188-cda0e6XXYYZZ"
```

Cela garantit que chaque appareil physique possède un UUID unique et stable, sans nécessiter de stockage NVS. Priorité de sélection de l'UUID :

1. `configuration->uuid` défini (exactement 36 caractères) — utilisé tel quel.
2. `configuration->uuid_root` défini (exactement 27 caractères) — combiné au suffixe de la MAC.
3. Aucun des deux défini — préfixe par défaut `SSDP_UUID_ROOT` + suffixe de la MAC.

---

## UPnP XML Schema

`get_ssdp_schema_str()` construit dynamiquement le XML de description de l'appareil UPnP que les clients HTTP récupèrent depuis l'URL LOCATION (généralement `GET /description.xml`). Le XML suit le schéma d'appareil UPnP 1.1 :

```xml
<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>http://<ip>:<port>/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:<device_type>:1</deviceType>
    <friendlyName>...</friendlyName>
    <presentationURL>...</presentationURL>
    <serialNumber>...</serialNumber>
    <modelName>...</modelName>
    <modelDescription>...</modelDescription>
    <modelNumber>...</modelNumber>
    <modelURL>...</modelURL>
    <manufacturer>...</manufacturer>
    <manufacturerURL>...</manufacturerURL>
    <UDN>uuid:...</UDN>
    <serviceList>...</serviceList>
    <iconList>...</iconList>
  </device>
</root>
```

> **Note mémoire :** Le tampon de schéma est alloué à neuf à chaque appel et l'allocation précédente est d'abord libérée. L'appelant **ne doit pas** libérer le pointeur renvoyé et ne doit pas le mettre en cache entre les appels. Vérifiez le tas disponible avant d'appeler dans des conditions de faible mémoire.

---

## Intégration aux services réseau

`ESP3DNetworkServices` possède tous les services de découverte (mDNS et SSDP) et gère leur démarrage différé. Les deux sont marqués comme en attente dans `begin()` et ne sont réellement démarrés qu'une fois que l'interface réseau est confirmée prête.

```mermaid
flowchart LR
    subgraph begin["ESP3DNetworkServices::begin()"]
        MDNS_D["_mdns_defer_pending = true"]
        SSDP_D["_ssdp_defer_pending = true"]
    end

    subgraph handle["ESP3DNetworkServices::handle()\nappelé depuis networkTask"]
        MDNS_CHECK{"échéance mDNS\natteinte ?"}
        SSDP_CHECK{"échéance SSDP\natteinte ?"}
        MDNS_START["ESP3DmDNS::begin()"]
        SSDP_START["ESP3Dssdp::begin()\nssdp_init() + ssdp_start()"]
    end

    MDNS_D --> MDNS_CHECK
    SSDP_D --> SSDP_CHECK
    MDNS_CHECK -->|oui| MDNS_START
    SSDP_CHECK -->|oui| SSDP_START
```

Voir [mdns.md](mdns.md) pour le service mDNS compagnon qui fonctionne aux côtés de SSDP. Pour le cycle de vie réseau complet, voir [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## Contraintes de compilation

| Condition | État SSDP | Remarques |
|---|---|---|
| `SOCKET_CLIENT_SERVICE=OFF` (par défaut) | **Activé** | Configuration CNC série/USB + WiFi à distance |
| `SOCKET_CLIENT_SERVICE=ON` | **Interdit** | `sanity_check.cmake` bloque définitivement cette combinaison |
| Mode Bluetooth actif | **N/A** | Pile WiFi absente ; SSDP ne se compile ni ne démarre |

Lorsque `SOCKET_CLIENT_SERVICE` est à ON, la pile WiFi est entièrement consacrée au lien CNC TCP. Exécuter le multicast SSDP sur la même interface augmente le risque de fragmentation et peut provoquer des erreurs `EAGAIN` sur la pile lwIP. Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour la procédure anti-fragmentation et [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour la matrice complète de compatibilité des fonctionnalités.

---

## Considérations mémoire

Le composant SSDP effectue plusieurs allocations `calloc()` pendant `ssdp_start()` — une par champ de chaîne dans `ssdp_config_t`, plus un tampon de réception UDP de 1401 octets. Toutes sont libérées par `ssdp_stop()`.

| Allocation | Taille approximative |
|---|---|
| Structure `ssdp_task_config_t` | ~200 octets |
| Tampon de réception de datagramme UDP | 1401 octets |
| Tampon UUID | 37 octets |
| Tous les champs de chaînes combinés (typique) | ~600 octets |
| Pile de la tâche FreeRTOS | 4096 octets (configurable via `stack_size`) |
| Tampon de schéma (à la demande, par appel) | ~500–800 octets |
| Tampon de datagramme par envoi | Dynamique ; libéré immédiatement après `sendto()` |

**Règles essentielles :**

- Si une allocation échoue à l'intérieur de `ssdp_start()`, `err_start` devient `ESP_ERR_NO_MEM` et la fonction se termine — mais **les allocations partielles ne sont pas libérées** par `ssdp_start()` elle-même. Appelez toujours `ssdp_stop()` après un `ssdp_start()` en échec afin de libérer l'état partiel.
- Le tampon de schéma est libéré puis réallocationné à chaque appel de `get_ssdp_schema_str()`. Ne mettez pas le pointeur renvoyé en cache entre les appels.

---

## Résumé de l'API

### API C de bas niveau (`components/SSDP_IDF/`)

| Fonction | Renvoie | Description |
|---|---|---|
| `ssdp_init()` | `esp_err_t` | Crée les deux sémaphores binaires. À appeler une fois avant `ssdp_start()`. Renvoie `ESP_ERR_NO_MEM` en cas d'échec d'allocation. |
| `ssdp_start(config)` | `esp_err_t` | Valide et copie tous les champs de configuration, alloue l'état d'exécution, lance la tâche FreeRTOS. Renvoie `ESP_ERR_INVALID_STATE` si elle est déjà en cours d'exécution ou non initialisée. |
| `ssdp_stop()` | `esp_err_t` | Envoie BYEBYE, signale à la boucle de la tâche de se terminer, ferme le socket, libère toute la mémoire allouée. Sans risque après un `ssdp_start()` partiellement en échec. |
| `get_ssdp_schema_str()` | `const char*` | Renvoie la description XML UPnP construite dynamiquement. Renvoie `NULL` si SSDP n'est pas démarré ou si l'allocation échoue. L'appelant ne doit pas libérer le pointeur. |

### Enveloppe C++ de la couche application (`ESP3Dssdp`)

| Méthode | Description |
|---|---|
| `begin()` | Appelle `ssdp_init()` + `ssdp_start()` avec des réglages provenant d'ESP3DSettings |
| `handle()` | Aucune action — le protocole est entièrement piloté par la tâche FreeRTOS interne |
| `end()` | Appelle `ssdp_stop()` |
| `get_schema()` | Délègue vers `get_ssdp_schema_str()` |
| `started()` | Renvoie l'indicateur `_started` |

---

## Documentation associée

| Document | Relation |
|---|---|
| [mdns.md](mdns.md) | Service de découverte homologue géré avec SSDP par `ESP3DNetworkServices` |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie réseau qui conditionne le démarrage de SSDP |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Matrice de compatibilité des fonctionnalités ; modèle d'utilisation WiFi/CNC et conception des « tickets » réseau |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice matériel / connectivité / services × SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Procédure anti-fragmentation du tas ; section fragmentation CNC série + WiFi à distance |
