---
title: "Servicio SSDP — Referencia de ESP3D-X"
---

# Servicio SSDP — Referencia de ESP3D-X

Guarda de compilación: `ESP3D_SSDP_FEATURE`  
Opción de CMake: `SSDP_SERVICE` (predeterminado **ON**)  
Instancia global: `esp3d_ssdp_service`

---

## Descripción general

El módulo SSDP (Simple Service Discovery Protocol) difunde la presencia del dispositivo en la red local mediante el estándar SSDP basado en UPnP sobre multidifusión UDP. Permite la detección automática por parte de Windows Network Explorer, de clientes compatibles con UPnP y de cualquier herramienta que escuche en la dirección de multidifusión de SSDP (`239.255.255.250:1900`).

El módulo es una capa fina alrededor del componente `SSDP_IDF` (una biblioteca SSDP nativa de FreeRTOS y compatible con IDF). `ESP3Dssdp` configura la biblioteca a partir de los ajustes de NVS y de las macros de identidad del firmware, y luego delega el bucle de multidifusión UDP en una tarea de FreeRTOS `SSDP_IDF` autocontenida. La aplicación no necesita sondeo: `handle()` es un no-op.

SSDP complementa a [mDNS](mdns.md) como el segundo servicio de anuncio de red. Cuando ambos están activados, SSDP se inicia **después** de que mDNS haya terminado de inicializarse, con un retardo escalonado configurable, para repartir los picos de asignación de RAM.

---

## Arquitectura

```mermaid
graph TD
    subgraph Network_Services["ESP3DNetworkServices (WiFi STA/AP)"]
        NS[ESP3DNetworkServices]
        MDNS[ESP3DmDNS]
        SSDP["ESP3Dssdp\nesp3d_ssdp_service"]
    end

    subgraph SSDP_IDF["Componente SSDP_IDF (biblioteca C)"]
        SI["ssdp_init / ssdp_start / ssdp_stop"]
        ST["ssdp_running_task\n(tarea FreeRTOS)"]
        SC[get_ssdp_schema_str]
    end

    subgraph Config_Sources["Fuentes de configuración"]
        NVS["ESP3DSettings\n(NVS - http_port, hostname)"]
        EFUSE["esp3d_hal::getEfuseMac()"]
        MACROS["Macros de personalización\ncustomizations/ssdp/customizations.h"]
    end

    HTTP["esp3dHttpService\n(manijador de /description.xml)"]

    NS -->|"begin() diferido"| SSDP
    MDNS -->|"la finalización activa el aplazamiento de SSDP"| NS
    SSDP -->|ssdp_init + ssdp_start| SI
    SI -->|xTaskCreate| ST
    SSDP -->|get_schema| SC
    SC -->|"cadena XML"| HTTP
    NVS -->|"port, friendly_name"| SSDP
    EFUSE -->|serial_number| SSDP
    MACROS -->|"campos model / manufacturer"| SSDP
    ST -->|"Multidifusión UDP\n239.255.255.250:1900"| NET(("Red\nMultidifusión UDP"))
```

---

## Capas de componentes

| Capa | Archivo(s) | Lenguaje | Función |
|---|---|---|---|
| Envoltura de aplicación | `main/modules/ssdp/esp3d_ssdp.h` / `.cpp` | C++ | Gestión del ciclo de vida, ensamblado de la configuración |
| Biblioteca de protocolo | `components/SSDP_IDF/ssdp.c` / `include/ssdp.h` | C | Multidifusión UDP, NOTIFY, respuesta a M-SEARCH |
| Personalización | `customizations/ssdp/customizations.h` | C (macros) | Anulación de la identidad de placa/producto |
| Orquestación de red | `main/modules/network/esp3d_network_services.cpp` | C++ | Secuenciación diferida del inicio y del apagado |

---

## Flujo de inicio

SSDP se inicia siempre de forma **diferida** para evitar la contienda por la asignación de RAM con otros servicios que se inicializan antes (HTTP, autenticación, mDNS).

```mermaid
sequenceDiagram
    participant NS   as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant SSDP as ESP3Dssdp
    participant LIB  as "SSDP_IDF (ssdp.c)"
    participant TASK as ssdp_running_task

    NS->>NS: begin()
    NS->>NS: inicio de autenticación, HTTP, notificaciones...

    alt mDNS habilitado (ESP3D_MDNS_FEATURE)
        NS->>NS: programar el inicio diferido de mDNS
        Note over NS: handle() se activa después de<br/>ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
        NS->>MDNS: begin()
        MDNS-->>NS: inicio correcto
        NS->>NS: programar SSDP:<br/>+ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
    else mDNS deshabilitado
        NS->>NS: programar SSDP:<br/>+ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
    end

    Note over NS: handle() se activa cuando se supera el plazo
    NS->>SSDP: begin()
    SSDP->>LIB: ssdp_init()
    SSDP->>SSDP: construir ssdp_config_t<br/>(NVS + macros + MAC de eFuse)
    SSDP->>LIB: ssdp_start(&config)
    LIB->>TASK: xTaskCreate(ssdp_running_task)
    TASK-->>NET: se une al grupo multicast 239.255.255.250
    TASK-->>NET: envía el NOTIFY inicial
    SSDP-->>NS: _started = true

    loop Cada intervalo (1200 s de forma predeterminada)
        TASK-->>NET: NOTIFY (reanuncio periódico)
    end

    NET-->>TASK: M-SEARCH recibido
    TASK-->>NET: HTTP/1.1 200 OK (respuesta unicast)
```

---

## Comportamiento de la tarea SSDP_IDF

`ssdp_running_task` se ejecuta como una tarea independiente de FreeRTOS durante toda la vida útil del servicio SSDP. Realiza lo siguiente:

1. Crea un socket UDP de multidifusión y se une al grupo de multidifusión de SSDP (`239.255.255.250:1900`).
2. Entra en un bucle `select()` con un tiempo de espera de 2 segundos.
3. Al recibir un datagrama, llama a `onPacket()`:
   - Analiza las peticiones `M-SEARCH` (descubrimiento del dispositivo por parte de los clientes).
   - Responde con una respuesta unidifusión `HTTP/1.1 200 OK` que contiene los campos de descripción del dispositivo UPnP.
   - Respeta la cabecera `MX` aplicando un retardo aleatorio limitado por `mx_max_delay` (10 000 ms de forma predeterminada).
4. Envía datagramas `NOTIFY` periódicos cada `interval` segundos (1 200 s = 20 minutos de forma predeterminada) para mantener el dispositivo visible en las cachés de los clientes.
5. Si se produce un error en el socket, lo cierra y lo vuelve a abrir automáticamente (bucle de autocuración).

---

## Campos de configuración

La estructura `ssdp_config_t` se corresponde directamente con los campos de descripción del dispositivo UPnP. `SDDP_DEFAULT_CONFIG()` establece valores predeterminados seguros; `ESP3Dssdp::begin()` sobrescribe los campos siguientes.

### Campos sobrescritos en tiempo de ejecución por `begin()`

| Campo | Fuente | Ejemplo |
|---|---|---|
| `friendly_name` | `esp3dWifiClient.getHostName()` (nombre de host de NVS) | `"pendant-001"` |
| `serial_number` | `esp3d_hal::getEfuseMac()` como cadena decimal | `"3927502938"` |
| `port` | ajuste de NVS `esp3d_http_port` | `80` |
| `model_name` | macro `ESP3D_MODEL_NAME` **o** `TFT_TARGET` | `"pibot_pendant_v1_0"` |
| `model_number` | macro `ESP3D_MODEL_NUMBER` **o** `ESP3D_X_VERSION` | `"2.0.0.a14"` |
| `model_url` | macro `ESP3D_MODEL_URL` **o** `ESP3D_X_FW_URL` | URL del firmware en GitHub |
| `model_description` | macro `ESP3D_MODEL_DESCRIPTION` (opcional) | `"ESP32 CNC Pendant"` |
| `manufacturer_name` | macro `ESP3D_MANUFACTURER_NAME` | `"Espressif Systems"` |
| `manufacturer_url` | macro `ESP3D_MANUFACTURER_URL` | `"https://www.espressif.com"` |
| `device_type` | fijo en `"rootdevice"` | `"rootdevice"` |

### Campos que conservan los valores predeterminados

| Campo | Valor predeterminado | Notas |
|---|---|---|
| `task_priority` | `tskIDLE_PRIORITY + 5` | Prioridad de la tarea de FreeRTOS |
| `stack_size` | `4096` bytes | Tamaño de la pila de la tarea |
| `core_id` | `tskNO_AFFINITY` | Fluctúa entre el núcleo 0 y el núcleo 1 |
| `ttl` | `2` | TTL de IP para los paquetes de multidifusión |
| `interval` | `1200` s | Intervalo de reanuncio NOTIFY |
| `mx_max_delay` | `10000` ms | Retardo aleatorio máximo de la respuesta M-SEARCH |
| `schema_url` | `"description.xml"` | Ruta de URL servida por el servicio HTTP |
| `presentation_url` | `"/"` | URL de la interfaz del dispositivo |
| `server_name` | `"SSDPServer/1.0"` | Valor de la cabecera HTTP Server |
| `uuid_root` / `uuid` | `NULL` | Generadas automáticamente a partir de la MAC por SSDP_IDF |
| `services_description` | `NULL` | Lista de servicios UPnP (no se usa) |
| `icons_description` | `NULL` | Lista de iconos UPnP (no se usa) |

---

## Personalización de la identidad del dispositivo

Sobrescriba las macros en `customizations/ssdp/customizations.h` para cambiar el modo en que el dispositivo se identifica ante los clientes de descubrimiento. Todas las macros son opcionales; si no están definidas se utilizan los valores alternativos.

```c
// #define ESP3D_MODEL_NAME        "My CNC Pendant"       // fallback: TFT_TARGET
// #define ESP3D_MODEL_NUMBER      "v2.0"                 // fallback: ESP3D_X_VERSION
// #define ESP3D_MODEL_URL         "https://example.com"  // fallback: ESP3D_X_FW_URL
// #define ESP3D_MODEL_DESCRIPTION "ESP32 Pendant"        // optional, Windows ignores it

#define ESP3D_MANUFACTURER_NAME  "Espressif Systems"   // already set in default customizations
#define ESP3D_MANUFACTURER_URL   "https://www.espressif.com"
```

Las personalizaciones específicas de cada placa (por ejemplo, para `pibot_pendant_v1_0`) se colocan en el propio `customizations/ssdp/customizations.h` de esa placa.

---

## Esquema XML

La biblioteca SSDP_IDF construye una cadena de descripción XML del dispositivo (el esquema UPnP) a partir de los campos de `ssdp_config_t` en el momento de `ssdp_start()`. `ESP3Dssdp::get_schema()` expone esta cadena para que el servicio HTTP la sirva en `/description.xml` cuando un cliente de descubrimiento obtiene la URL incluida en la cabecera `LOCATION` de la respuesta SSDP.

```
ESP3Dssdp::get_schema()
  └── get_ssdp_schema_str()        ← C function from SSDP_IDF
        └── returns pre-built XML string stored in task config buffer
```

La ruta de la URL (`"description.xml"`) se fija en la respuesta SSDP mediante el campo de configuración `schema_url` y coincide con el manejador registrado en `esp3dHttpService`.

---

## Integración en la compilación

### Opción de CMake

Definida en `CMakeLists.txt`:

```cmake
OPTION(SSDP_SERVICE "SSDP service" ON)
```

### Definición de compilación

Definida por `cmake/features.cmake` cuando tanto `WIFI_SERVICE` como `SSDP_SERVICE` están activados (ON):

```cmake
if(WIFI_SERVICE)
    if(SSDP_SERVICE)
        add_compile_options(-DESP3D_SSDP_FEATURE=1)
    endif()
endif()
```

SSDP requiere que WiFi esté presente — la definición está anidada dentro del bloque `WIFI_SERVICE` y **no** se activa cuando WiFi está deshabilitado.

### Exclusión mutua con `SOCKET_CLIENT_SERVICE`

`cmake/sanity_check.cmake` impone un error de compilación estricto si ambos están activados simultáneamente:

```cmake
if(WIFI_SERVICE AND SOCKET_CLIENT_SERVICE)
    if(SSDP_SERVICE)
        message(FATAL_ERROR "SSDP_SERVICE cannot be enabled with SOCKET_CLIENT_SERVICE. ...")
    endif()
endif()
```

**Justificación:** Cuando `SOCKET_CLIENT_SERVICE` está activado (ON), el STA de WiFi se reserva exclusivamente para la conexión TCP saliente hacia el controlador CNC (FluidNC / grblHAL sobre TCP). Ejecutar SSDP multicast simultáneamente genera contención en la pila lwIP y aumenta el riesgo de heap libre mínimo. Consulte [Network_&_Web_Services.md](Network_and_Web_Services.md) y la matriz de recursos de funcionalidades (`docs/features/feature_resource_matrix.md`) §2.1 para el análisis completo.

### Perfiles de compilación predeterminados

| Perfil | `SOCKET_CLIENT_SERVICE` | `SSDP_SERVICE` |
|---|---|---|
| CNC serie/USB + control remoto WiFi (**predeterminado**) | OFF | **ON** |
| CNC TCP WiFi (cliente socket) | ON | OFF (bloqueado por la comprobación de integridad) |

---

## Flujo de datos — Secuencia de descubrimiento

```mermaid
sequenceDiagram
    participant Client as "Cliente UPnP\n(p. ej. Windows Explorer)"
    participant MCAST  as "239.255.255.250:1900\n(multicast)"
    participant TASK   as ssdp_running_task
    participant HTTP   as esp3dHttpService

    Client->>MCAST: "M-SEARCH * HTTP/1.1\nST: ssdp:all  MX: 3"

    TASK->>TASK: recibe M-SEARCH en el socket multicast
    TASK->>TASK: "retardo aleatorio (0..MX s, máx. mx_max_delay)"
    TASK-->>Client: "HTTP/1.1 200 OK (unicast)\nUSN / ST / LOCATION: http://device-ip/description.xml"

    Client->>HTTP: "GET /description.xml HTTP/1.1"
    HTTP-->>Client: "200 OK\n(XML UPnP de get_ssdp_schema_str())"

    Note over TASK: 'Cada intervalo (1200 s por defecto):'
    TASK->>MCAST: "NOTIFY * HTTP/1.1 ssdp:alive (multicast)"
```

---

## Integración con los servicios de red

`esp3d_ssdp_service` es propiedad de `ESP3DNetworkServices` y está controlado por ella. El flujo de control relevante en `esp3d_network_services.cpp`:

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

El mecanismo de aplazamiento evita picos de asignación de RAM. Auth, HTTP, mDNS y SSDP asignan cada uno sus pilas de tarea y sus búferes del heap. Escalonar sus inicios permite que el asignador atienda cada solicitud desde un heap menos fragmentado. Consulte `docs/guides/esp32_memory_constraints.md` para conocer el modelo general de fragmentación.

---

## API de la clase `ESP3Dssdp`

Declarada en `main/modules/ssdp/esp3d_ssdp.h`.

| Método | Descripción |
|---|---|
| `bool begin()` | Inicializa SSDP_IDF, ensambla `ssdp_config_t` e inicia la tarea de multidifusión. Devuelve `true` si tiene éxito. Llama primero a `end()` si ya se ha iniciado. |
| `void handle()` | **Sin efecto.** La tarea de SSDP_IDF es autónoma; no es necesario ningún sondeo a nivel de aplicación. |
| `void end()` | Llama a `ssdp_stop()` y establece `_started = false`. La llaman el destructor y `ESP3DNetworkServices::end()`. |
| `const char* get_schema()` | Devuelve la cadena con el esquema XML UPnP pregenerado por SSDP_IDF. El servicio HTTP la utiliza para responder a `GET /description.xml`. |
| `bool started()` | Devuelve `_started`. Accesor en línea. |

## Documentación relacionada

| Documento | Relevancia |
|---|---|
| [mdns.md](mdns.md) | Servicio de descubrimiento paralelo; SSDP se inicia después de mDNS cuando ambos están habilitados |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | Descripción general del módulo principal; orquestación de los servicios de red |
| [network.md](network.md) | `ESP3DNetwork` — ciclo de vida de WiFi que debe estar activo antes de que se inicie SSDP |
| [wifi.md](wifi.md) | Capa de controlador WiFi STA/AP; proporciona la interfaz de red que utiliza SSDP |

---

## Archivos

| Archivo | Función |
|---|---|
| `main/modules/ssdp/esp3d_ssdp.h` | Declaración de la clase `ESP3Dssdp`; `esp3d_ssdp_service` global |
| `main/modules/ssdp/esp3d_ssdp.cpp` | Implementación de `begin()` / `end()` / `get_schema()` |
| `customizations/ssdp/customizations.h` | Macros opcionales de identidad de producto (`ESP3D_MODEL_NAME`, etc.) |
| `components/SSDP_IDF/include/ssdp.h` | `ssdp_config_t`, `SDDP_DEFAULT_CONFIG()`, declaraciones de la API de C |
| `components/SSDP_IDF/ssdp.c` | `ssdp_running_task`, socket multicast, lógica de NOTIFY / M-SEARCH |
| `main/modules/network/esp3d_network_services.cpp` | Secuenciación diferida de inicio / parada |
| `cmake/features.cmake` | Definición de compilación `ESP3D_SSDP_FEATURE` |
| `cmake/sanity_check.cmake` | Comprobación de exclusión mutua con `SOCKET_CLIENT_SERVICE` |
