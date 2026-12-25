---
title: "Service SSDP — Référence ESP3D-X"
---

# Service SSDP — Référence ESP3D-X

Garde de compilation : `ESP3D_SSDP_FEATURE`  
Option CMake : `SSDP_SERVICE` (par défaut **ON**)  
Instance globale : `esp3d_ssdp_service`

---

## Aperçu

Le module SSDP (Simple Service Discovery Protocol) diffuse la présence de l'appareil sur le réseau local en utilisant la norme SSDP basée sur UPnP, via multicast UDP. Il permet la découverte automatique par l'Explorateur réseau Windows, les clients compatibles UPnP et tout outil écoutant sur l'adresse multicast SSDP (`239.255.255.250:1900`).

Le module est une fine couche d'abstraction au-dessus du composant `SSDP_IDF` (une bibliothèque SSDP native FreeRTOS et compatible IDF). `ESP3Dssdp` configure la bibliothèque à partir des réglages NVS et des macros d'identité du firmware, puis délègue la boucle multicast UDP à une tâche FreeRTOS `SSDP_IDF` autonome. Aucune interrogation n'est nécessaire côté application : `handle()` est une no-op.

SSDP complète [mDNS](mdns.md) en tant que second service d'annonce réseau. Lorsque les deux sont activés, SSDP démarre **après** la fin de l'initialisation de mDNS, avec un délai d'échelonnement configurable, afin de répartir les pics d'allocation de RAM.

---

## Architecture

```mermaid
graph TD
    subgraph Network_Services["ESP3DNetworkServices (WiFi STA/AP)"]
        NS[ESP3DNetworkServices]
        MDNS[ESP3DmDNS]
        SSDP["ESP3Dssdp\nesp3d_ssdp_service"]
    end

    subgraph SSDP_IDF["Composant SSDP_IDF (bibliothèque C)"]
        SI["ssdp_init / ssdp_start / ssdp_stop"]
        ST["ssdp_running_task\n(tâche FreeRTOS)"]
        SC[get_ssdp_schema_str]
    end

    subgraph Config_Sources["Sources de configuration"]
        NVS["ESP3DSettings\n(NVS - http_port, hostname)"]
        EFUSE["esp3d_hal::getEfuseMac()"]
        MACROS["Macros de personnalisation\ncustomizations/ssdp/customizations.h"]
    end

    HTTP["esp3dHttpService\n(gestionnaire de /description.xml)"]

    NS -->|"begin() différé"| SSDP
    MDNS -->|"la fin de l'initialisation déclenche le différé SSDP"| NS
    SSDP -->|ssdp_init + ssdp_start| SI
    SI -->|xTaskCreate| ST
    SSDP -->|get_schema| SC
    SC -->|"chaîne XML"| HTTP
    NVS -->|"port, friendly_name"| SSDP
    EFUSE -->|serial_number| SSDP
    MACROS -->|"champs model / manufacturer"| SSDP
    ST -->|"UDP multicast\n239.255.255.250:1900"| NET(("Réseau\nMulticast UDP"))
```

---

## Couches du composant

| Couche | Fichier(s) | Langage | Rôle |
|---|---|---|---|
| Enveloppe applicative | `main/modules/ssdp/esp3d_ssdp.h` / `.cpp` | C++ | Gestion du cycle de vie, assemblage de la configuration |
| Bibliothèque de protocole | `components/SSDP_IDF/ssdp.c` / `include/ssdp.h` | C | Multicast UDP, NOTIFY, réponse M-SEARCH |
| Personnalisation | `customizations/ssdp/customizations.h` | C (macros) | Remplacement de l'identité carte/produit |
| Orchestration réseau | `main/modules/network/esp3d_network_services.cpp` | C++ | Séquençage différé du démarrage et de l'arrêt |

---

## Séquence de démarrage

SSDP est toujours démarré de manière **différée** afin d'éviter les conflits d'allocation de RAM avec les autres services initialisés plus tôt (HTTP, authentification, mDNS).

```mermaid
sequenceDiagram
    participant NS   as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant SSDP as ESP3Dssdp
    participant LIB  as "SSDP_IDF (ssdp.c)"
    participant TASK as ssdp_running_task

    NS->>NS: begin()
    NS->>NS: begin auth, HTTP, notifications...

    alt mDNS enabled (ESP3D_MDNS_FEATURE)
        NS->>NS: schedule mDNS deferred start
        Note over NS: handle() fires after<br/>ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
        NS->>MDNS: begin()
        MDNS-->>NS: started OK
        NS->>NS: schedule SSDP:<br/>+ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
    else mDNS disabled
        NS->>NS: schedule SSDP:<br/>+ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
    end

    Note over NS: handle() fires when deadline passes
    NS->>SSDP: begin()
    SSDP->>LIB: ssdp_init()
    SSDP->>SSDP: build ssdp_config_t<br/>(NVS + macros + eFuse MAC)
    SSDP->>LIB: ssdp_start(&config)
    LIB->>TASK: xTaskCreate(ssdp_running_task)
    TASK-->>NET: joins 239.255.255.250 multicast group
    TASK-->>NET: sends initial NOTIFY
    SSDP-->>NS: _started = true

    loop Every interval (default 1200 s)
        TASK-->>NET: NOTIFY (periodic re-announcement)
    end

    NET-->>TASK: M-SEARCH received
    TASK-->>NET: HTTP/1.1 200 OK (unicast reply)
```

---

## Comportement de la tâche SSDP_IDF

`ssdp_running_task` s'exécute comme une tâche FreeRTOS indépendante pendant toute la durée de vie du service SSDP. Elle :

1. Crée un socket multicast UDP et rejoint le groupe multicast SSDP (`239.255.255.250:1900`).
2. Entre dans une boucle `select()` avec un délai d'attente de 2 secondes.
3. Lors de la réception d'un datagramme, appelle `onPacket()` :
   - Analyse les requêtes `M-SEARCH` (découverte de l'appareil par les clients).
   - Répond par une réponse unicast `HTTP/1.1 200 OK` contenant les champs de description de l'appareil UPnP.
   - Respecte l'en-tête `MX` en appliquant un délai aléatoire plafonné à `mx_max_delay` (10 000 ms par défaut).
4. Envoie des datagrammes `NOTIFY` périodiques toutes les `interval` secondes (1 200 s par défaut = 20 minutes) pour maintenir l'appareil visible dans les caches des clients.
5. En cas d'erreur de socket, ferme et rouvre automatiquement le socket (boucle auto-réparatrice).

---

## Champs de configuration

La structure `ssdp_config_t` correspond directement aux champs de description de l'appareil UPnP. `SDDP_DEFAULT_CONFIG()` définit des valeurs par défaut sûres ; `ESP3Dssdp::begin()` remplace les champs ci-dessous.

### Champs remplacés à l'exécution par `begin()`

| Champ | Source | Exemple |
|---|---|---|
| `friendly_name` | `esp3dWifiClient.getHostName()` (nom d'hôte NVS) | `"pendant-001"` |
| `serial_number` | `esp3d_hal::getEfuseMac()` sous forme de chaîne décimale | `"3927502938"` |
| `port` | réglage NVS `esp3d_http_port` | `80` |
| `model_name` | macro `ESP3D_MODEL_NAME` **ou** `TFT_TARGET` | `"pibot_pendant_v1_0"` |
| `model_number` | macro `ESP3D_MODEL_NUMBER` **ou** `ESP3D_X_VERSION` | `"2.0.0.a14"` |
| `model_url` | macro `ESP3D_MODEL_URL` **ou** `ESP3D_X_FW_URL` | URL du firmware GitHub |
| `model_description` | macro `ESP3D_MODEL_DESCRIPTION` (facultative) | `"ESP32 CNC Pendant"` |
| `manufacturer_name` | macro `ESP3D_MANUFACTURER_NAME` | `"Espressif Systems"` |
| `manufacturer_url` | macro `ESP3D_MANUFACTURER_URL` | `"https://www.espressif.com"` |
| `device_type` | Codé en dur à `"rootdevice"` | `"rootdevice"` |

### Champs conservés à leurs valeurs par défaut

| Champ | Valeur par défaut | Notes |
|---|---|---|
| `task_priority` | `tskIDLE_PRIORITY + 5` | Priorité de la tâche FreeRTOS |
| `stack_size` | `4096` octets | Taille de la pile de la tâche |
| `core_id` | `tskNO_AFFINITY` | Flotte entre le Core 0 et le Core 1 |
| `ttl` | `2` | TTL IP pour les paquets multicast |
| `interval` | `1200` s | Intervalle de réannonce NOTIFY |
| `mx_max_delay` | `10000` ms | Délai aléatoire maximal de réponse M-SEARCH |
| `schema_url` | `"description.xml"` | Chemin d'URL servi par le service HTTP |
| `presentation_url` | `"/"` | URL de l'interface de l'appareil |
| `server_name` | `"SSDPServer/1.0"` | Valeur de l'en-tête HTTP Server |
| `uuid_root` / `uuid` | `NULL` | Généré automatiquement à partir du MAC par SSDP_IDF |
| `services_description` | `NULL` | Liste des services UPnP (non utilisé) |
| `icons_description` | `NULL` | Liste des icônes UPnP (non utilisé) |

---

## Personnalisation de l'identité de l'appareil

Remplacez les macros dans `customizations/ssdp/customizations.h` pour modifier la façon dont l'appareil s'identifie auprès des clients de découverte. Toutes les macros sont facultatives ; des valeurs de repli sont utilisées lorsqu'elles ne sont pas définies.

```c
// #define ESP3D_MODEL_NAME        "My CNC Pendant"       // fallback: TFT_TARGET
// #define ESP3D_MODEL_NUMBER      "v2.0"                 // fallback: ESP3D_X_VERSION
// #define ESP3D_MODEL_URL         "https://example.com"  // fallback: ESP3D_X_FW_URL
// #define ESP3D_MODEL_DESCRIPTION "ESP32 Pendant"        // optional, Windows ignores it

#define ESP3D_MANUFACTURER_NAME  "Espressif Systems"   // already set in default customizations
#define ESP3D_MANUFACTURER_URL   "https://www.espressif.com"
```

Les remplacements spécifiques à une carte (p. ex. pour `pibot_pendant_v1_0`) se trouvent dans le `customizations/ssdp/customizations.h` propre à cette carte.

---

## Schéma XML

La bibliothèque SSDP_IDF construit une chaîne de description XML de l'appareil (le schéma UPnP) à partir des champs de `ssdp_config_t` au moment de `ssdp_start()`. `ESP3Dssdp::get_schema()` expose cette chaîne afin que le service HTTP puisse la servir sur `/description.xml` lorsqu'un client de découverte récupère l'URL portée par l'en-tête `LOCATION` de la réponse SSDP.

```
ESP3Dssdp::get_schema()
  └── get_ssdp_schema_str()        ← C function from SSDP_IDF
        └── returns pre-built XML string stored in task config buffer
```

Le chemin d'URL (`"description.xml"`) est intégré à la réponse SSDP via le champ de configuration `schema_url` et correspond au gestionnaire enregistré dans `esp3dHttpService`.

---

## Intégration à la compilation

### Option CMake

Définie dans `CMakeLists.txt` :

```cmake
OPTION(SSDP_SERVICE "SSDP service" ON)
```

### Macro de compilation

Définie par `cmake/features.cmake` lorsque `WIFI_SERVICE` et `SSDP_SERVICE` sont tous les deux à ON :

```cmake
if(WIFI_SERVICE)
    if(SSDP_SERVICE)
        add_compile_options(-DESP3D_SSDP_FEATURE=1)
    endif()
endif()
```

SSDP nécessite la présence du WiFi — la macro est imbriquée dans le bloc `WIFI_SERVICE` et n'est **pas** définie lorsque le WiFi est désactivé.

### Exclusion mutuelle avec `SOCKET_CLIENT_SERVICE`

`cmake/sanity_check.cmake` impose une erreur de compilation bloquante si les deux sont activés simultanément :

```cmake
if(WIFI_SERVICE AND SOCKET_CLIENT_SERVICE)
    if(SSDP_SERVICE)
        message(FATAL_ERROR "SSDP_SERVICE cannot be enabled with SOCKET_CLIENT_SERVICE. ...")
    endif()
endif()
```

**Justification :** Lorsque `SOCKET_CLIENT_SERVICE` est à ON, le WiFi STA est réservé exclusivement à la connexion TCP sortante vers la commande CNC (FluidNC / grblHAL sur TCP). Exécuter simultanément le multicast SSDP crée une contention dans la pile lwIP et augmente le risque de réduire le tas minimal libre. Voir [Network_&_Web_Services.md](Network_and_Web_Services.md) et la matrice des ressources des fonctionnalités (`docs/features/feature_resource_matrix.md`) §2.1 pour l'analyse complète.

### Profils de compilation par défaut

| Profil | `SOCKET_CLIENT_SERVICE` | `SSDP_SERVICE` |
|---|---|---|
| CNC série/USB + télécommande WiFi (**par défaut**) | OFF | **ON** |
| CNC WiFi TCP (client socket) | ON | OFF (bloqué par la vérification de cohérence) |

---

## Flux de données — Séquence de découverte

```mermaid
sequenceDiagram
    participant Client as "Client UPnP\n(p. ex. Explorateur Windows)"
    participant MCAST  as "239.255.255.250:1900\n(multicast)"
    participant TASK   as ssdp_running_task
    participant HTTP   as esp3dHttpService

    Client->>MCAST: "M-SEARCH * HTTP/1.1\nST: ssdp:all  MX: 3"

    TASK->>TASK: reçoit un M-SEARCH sur le socket multicast
    TASK->>TASK: "délai aléatoire (0..MX s, max mx_max_delay)"
    TASK-->>Client: "HTTP/1.1 200 OK (unicast)\nUSN / ST / LOCATION: http://device-ip/description.xml"

    Client->>HTTP: "GET /description.xml HTTP/1.1"
    HTTP-->>Client: "200 OK\n(XML UPnP de get_ssdp_schema_str())"

    Note over TASK: 'À chaque intervalle (1200 s par défaut) :'
    TASK->>MCAST: "NOTIFY * HTTP/1.1 ssdp:alive (multicast)"
```

---

## Intégration avec les services réseau

`esp3d_ssdp_service` est possédé et piloté par `ESP3DNetworkServices`. Le flux de contrôle concerné dans `esp3d_network_services.cpp` :

```
ESP3DNetworkServices::begin()
  ├─ ESP3D_MDNS_FEATURE ON  → defers mDNS; after mDNS done, defers SSDP by ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
  └─ ESP3D_MDNS_FEATURE OFF → defers SSDP by ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS

ESP3DNetworkServices::handle()   ← called every 10 ms from networkTask
  └─ _ssdp_defer_pending && millis() >= deadline → esp3d_ssdp_service.begin()

ESP3DNetworkServices::end()
  └─ _ssdp_defer_pending = false        ← cancels any pending deferred start
     esp3d_ssdp_service.end()           ← stops running service if started
```

Le mécanisme de différé évite les pics d'allocation de RAM. Auth, HTTP, mDNS et SSDP allouent chacun des piles de tâches et des tampons dans le tas. Échelonner leurs démarrages permet à l'allocateur de traiter chaque demande à partir d'un tas moins fragmenté. Voir `docs/guides/esp32_memory_constraints.md` pour le modèle général de fragmentation.

---

## API de la classe `ESP3Dssdp`

Déclarée dans `main/modules/ssdp/esp3d_ssdp.h`.

| Méthode | Description |
|---|---|
| `bool begin()` | Initialise SSDP_IDF, assemble `ssdp_config_t`, démarre la tâche multicast. Retourne `true` en cas de succès. Appelle d'abord `end()` si le service est déjà démarré. |
| `void handle()` | **No-op.** La tâche SSDP_IDF est autonome ; aucune interrogation au niveau de l'application n'est requise. |
| `void end()` | Appelle `ssdp_stop()`, définit `_started = false`. Appelée par le destructeur et par `ESP3DNetworkServices::end()`. |
| `const char* get_schema()` | Retourne la chaîne de schéma XML UPnP préconstruite par SSDP_IDF. Utilisée par le service HTTP pour répondre à `GET /description.xml`. |
| `bool started()` | Retourne `_started`. Accesseur en ligne. |

## Documentation associée

| Document | Pertinence |
|---|---|
| [mdns.md](mdns.md) | Service de découverte parallèle; SSDP démarre après mDNS lorsque les deux sont activés |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | Vue d'ensemble du module parent; orchestration des services réseau |
| [network.md](network.md) | `ESP3DNetwork` — cycle de vie du WiFi qui doit être actif avant le démarrage de SSDP |
| [wifi.md](wifi.md) | Couche pilote WiFi STA/AP; fournit l'interface réseau utilisée par SSDP |

---

## Fichiers

| Fichier | Rôle |
|---|---|
| `main/modules/ssdp/esp3d_ssdp.h` | Déclaration de la classe `ESP3Dssdp`; `esp3d_ssdp_service` global |
| `main/modules/ssdp/esp3d_ssdp.cpp` | Implémentation de `begin()` / `end()` / `get_schema()` |
| `customizations/ssdp/customizations.h` | Macros facultatives d'identité produit (`ESP3D_MODEL_NAME`, etc.) |
| `components/SSDP_IDF/include/ssdp.h` | `ssdp_config_t`, `SDDP_DEFAULT_CONFIG()`, déclarations de l'API C |
| `components/SSDP_IDF/ssdp.c` | `ssdp_running_task`, socket multicast, logique NOTIFY / M-SEARCH |
| `main/modules/network/esp3d_network_services.cpp` | Ordonnancement différé du démarrage / de l'arrêt |
| `cmake/features.cmake` | Définition de compilation `ESP3D_SSDP_FEATURE` |
| `cmake/sanity_check.cmake` | Vérification d'exclusion mutuelle avec `SOCKET_CLIENT_SERVICE` |
