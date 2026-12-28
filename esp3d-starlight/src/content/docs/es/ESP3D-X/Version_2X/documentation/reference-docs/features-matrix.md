---
title: "Matriz de características × SKU (hardware y servicios)"
---

> Última actualización: 2026-03-22  
> Firmware: ESP3D-X / ESP-IDF 5.4.x  

Este documento lista las capacidades **no relacionadas con la interfaz** — silicio, periféricos, transportes, red, almacenamiento, selección de destino CNC y **G-code / control de la máquina** — frente a los **SKU de producto** (columnas). Las **pantallas TFT / LVGL y la experiencia de usuario** están en **[features_ui.md](ui-features-matrix.md)**.

También es la **lista maestra de trabajo futuro**: los elementos que **aún no** están en las matrices anteriores (o solo como **—**) se siguen en **§9 Backlog de implementación** (HTTPS, WSS, mejoras de hora, etc.). Cuando una capacidad se lance, **añada una fila a la matriz** y **recorte o cierre** la línea del backlog.

Significado de las celdas: **✓** / **opt** / **N/A** / **—** / **🚧** — consulte la [Leyenda de la matriz](#leyenda-de-la-matriz-valores-de-celda) más abajo. La columna **Requiere / depende** explica las restricciones (hardware, CMake, política).

**Opciones de compilación autoritativas:** **`CMakeLists.txt`** raíz, **`cmake/sanity_check.cmake`**.  
**Contención y exclusiones:** [feature_resource_matrix.md](feature-resource-matrix.md).  
**Protocolos:** [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [websocket_client.md](../codewiki/websocket_client.md) (WebSocket saliente hacia la CNC).  
**Orden de revisión de módulos y trabajo posterior:** [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) (inventario de `main/modules/`, fases 1–2).  
**Herramientas del repositorio:** [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) (`tools/` — CLI de WebSocket, `wsterm.html`, scripts de grabación, …).

**Interfaz (pantallas, navegación, diseños CNC vs 3D):** [features_ui.md](ui-features-matrix.md).

---

## Modelo de producto — tres ejes (lea esto primero)

El firmware separa las responsabilidades para que **la misma placa de clase ESP32 + TFT** pueda lanzarse en distintos roles:

| Eje | Qué es | CMake / árbol típico |
|------|------------|----------------------|
| **1. Conectividad** | Cómo se comunica el mando con la **máquina**: UART, Bluetooth o IP (TCP / WebSocket). | `SERIAL_SERVICE`, `BT_SERVICE`, `WIFI_SERVICE`, cliente de socket / WS, etc. |
| **2. Placa / entradas** | Periféricos **físicos**: TFT, táctil, codificador rotatorio, botones, zumbador, SD, etc. | Archivo `board_config.cmake` de la placa, `HARDWARE_*` → `ESP3D_HARDWARE_*_FEATURE`, `ESP3D_EMULATE_HARDWARE` opcional |
| **3. Perfil de máquina (CNC vs 3D)** | Para qué **firmware de controlador** está ajustada la interfaz: principalmente **árboles LVGL diferentes**, no silicio diferente. | `TARGET_FW_FLUIDNC` vs `TARGET_FW_MARLIN` (etc.) → `main/display/cnc/…` vs `main/display/3dprinter/…` |

**Implicaciones**

- Las pilas **serie / BT / WiFi** son en gran medida **reutilizables** entre diseños de mando: una compilación **mínima** (solo TFT + táctil) y una compilación **completa** estilo PiBot (codificador + botones + zumbador) pueden exponer los **mismos** modos de salida *cuando* la radio y la memoria lo permitan (p. ej. WiFi sigue siendo **BUILD⊥** con BT en ESP32 sin PSRAM).
- La **interfaz** es lo que **se adapta** al hardware ausente: menos entradas físicas ⇒ más controles en pantalla, emulación o flujos simplificados — consulte **Hardware de entrada y navegación de la interfaz** en [features_ui.md](ui-features-matrix.md).
- **CNC vs impresora 3D** **no** es una división de hardware para mandos de clase ESP32: la **misma placa** puede tener como destino Marlin o FluidNC cambiando **`TARGET_FW_*`**; la **diferencia visible es la interfaz** (y la semántica de los comandos) — consulte **CNC vs 3D: mismo hardware, interfaz diferente** en [features_ui.md](ui-features-matrix.md).

```text
  Connectivity (serial / BT / WiFi IP)
           │
           ▼
  Shared core (G-code host, settings, commands)
           │
     ┌─────┴─────┐
     ▼           ▼
 Board BSP    Target FW persona
 (inputs)     (CNC vs 3D UI)
     │           │
     └─────┬─────┘
           ▼
      LVGL UI  ← features_ui.md
```

---

## Perfiles de entrada de hardware (ejemplos)

Estas son **columnas ilustrativas**, no SKUs de firmware separados: combine un perfil con una **columna de conectividad** de la tabla siguiente mediante CMake + BSP.

| Periférico | PiBot V1 (placa de referencia) | Mando táctil mínimo (ejemplo) | Requiere / depende |
|------------|:----------------------------:|:-------------------------------:|-----------------|
| TFT + LVGL | ✓ | ✓ | `TFT_UI_SERVICE`, `TFT_TARGET` / BSP |
| Táctil | ✓ | ✓ | BSP |
| Codificador rotatorio | ✓ | — | `HARDWARE_ENCODER` en el `board_config.cmake` de la placa |
| Botones físicos | ✓ | — | `HARDWARE_BUTTONS` |
| Interruptor multiestado | ✓ | — | `HARDWARE_SWITCH` |
| Potenciómetro | ✓ | — | `HARDWARE_POTENTIOMETER` |
| Zumbador | ✓ | opt | `BUZZER_SERVICE` + pin del BSP |
| Tarjeta SD | ✓ | opt | `SD_CARD_SERVICE` |
| Sensor ambiental (DHT11/22, BMP280/BME280, analógico) | — | opt | `SENSOR_SERVICE` + uno de `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — consulte [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md); no está en PiBot V1 |
| Entradas virtuales / emuladas | — | ✓ | Si algún `HARDWARE_*` está desactivado → `ESP3D_EMULATE_HARDWARE` (consulte `cmake/features.cmake`) |

Los valores de **PiBot V1** se definen en `boards/pibot_pendant_v1_0/board_config.cmake`. Otro archivo de placa puede definir un perfil **solo táctil** reutilizando el **mismo** conjunto de funciones WiFi/BT/serie.

---

## Columnas de SKU (horizontal) — nivel de conectividad y silicio

| Columna | Significado |
|--------|---------|
| **PiBot-WiFi** | PiBot CNC Pendant **V1**, **ESP32** (sin PSRAM), `CMakeLists.txt` raíz **predeterminado**: `WIFI_SERVICE=ON`, `BT_SERVICE=OFF`. Usa el **perfil de entrada completo** de `board_config.cmake` + **`TARGET_FW_FLUIDNC`** predeterminado (la interfaz sigue en [features_ui.md](ui-features-matrix.md)). |
| **PiBot-BT** | **Mismo PCB**, imagen con **`WIFI_SERVICE=OFF`**, **`BT_SERVICE=ON`**. Sin IP → la mayoría de HTTP/nube **N/A**. El perfil de entrada no cambia salvo que modifique el archivo de placa. |
| **S3-PSRAM** | **Marcador de posición** de silicio futuro (**ESP32-S3 + PSRAM**). Habilita opciones (p. ej. política WiFi+BT, USB, cámara) independientes del **perfil de entrada TFT**. |

---

## Leyenda de la matriz (valores de celda)

| Celda | Significado |
|:----:|---------|
| **✓** | Implementado **y** aplicable para este SKU (imagen de referencia o subsistema siempre activo). |
| **opt** | Implementado en el código; CMake **opcional** / **desactivado** en la imagen de producto predeterminada de **PiBot-WiFi**: actívelo solo cuando la política y la memoria lo permitan. |
| **N/A** | **No posible** en este SKU (hardware ausente, o sin IP / sin radio según se define para esa columna). |
| **—** | **No implementado** en el firmware (o no previsto para esa columna); una celda vacía equivale a **—**. |
| **🚧** | Comportamiento parcial / en progreso. |

La última columna, **Requiere / depende**, explica **por qué** (sustituye a un vago «hors scope»): *requiere PSRAM*, *depende de un MCU con USB*, *es mutuamente excluyente con…*, etc.

---

## 1. Silicio y hardware de la placa

| Capacidad | PiBot-WiFi | PiBot-BT | S3-PSRAM | Requiere / depende |
|------------|:----------:|:--------:|:--------:|-----------------|
| SoC ESP32 (clásico) | ✓ | ✓ | N/A | Destino PiBot en producción |
| SoC ESP32-S3 | N/A | N/A | ✓ | SKU futuro; BSP diferente |
| PSRAM | N/A | N/A | opt | Clase S3; **PiBot V1 no tiene PSRAM** → WiFi+BT concurrentes **N/A** en PiBot |
| Memoria flash de 8 MB (imagen predeterminada) | ✓ | ✓ | opt | `MEMORY_8_MB` |
| Memoria flash de 4 MB | opt | opt | opt | `MEMORY_4_MB` |
| TFT + táctil (clase ST7789) | ✓ | ✓ | opt | Depende del archivo de placa |
| Botones / codificador / interruptor / potenciómetro | ✓ | ✓ | opt | BSP de PiBot |
| Zumbador | ✓ | ✓ | opt | BSP |
| PWM de brillo | ✓ | ✓ | opt | BSP |
| Tarjeta SD (SPI) | ✓ | ✓ | opt | BSP |
| SDIO SD | N/A | N/A | N/A | **Requiere** un enrutado compatible con SDIO; no está en PiBot V1 |
| CDC **de dispositivo** USB (`USB_SERIAL_SERVICE`) | N/A | N/A | opt | **Depende de** un MCU con dispositivo USB nativo + BSP (el ESP32 clásico usa **USB–UART externo** hacia RJ11; no es un enlace CNC TinyUSB en PiBot). **Revisar** cuando exista una placa de mando con USB. |
| **Host** USB OTG (mando como host) | N/A | N/A | opt | **Requiere** USB host + alimentación; no en PiBot V1 |
| Sensor ambiental (DHT11/22, BMP280/BME280, analógico) | — | — | opt | `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG`; un tipo por compilación; no está en PiBot V1; controlador en `hardware/common/drivers/sensor_*/`; consulte [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Cámara | N/A | N/A | opt | **Requiere** PSRAM + BSP; no está en PiBot |
| OLED (pantalla secundaria) | — | — | — | No implementado |
| Pin/strap de recuperación | — | — | — | No implementado |

---

## 2. Comunicación — enlaces CNC y locales

| Capacidad | PiBot-WiFi | PiBot-BT | S3-PSRAM | Requiere / depende |
|------------|:----------:|:--------:|:--------:|-----------------|
| Serie UART (RJ11 / CNC) | ✓ | ✓ | ✓ | `SERIAL_SERVICE` |
| Bluetooth Classic SPP (CNC) | N/A | ✓ | opt | **PiBot-WiFi:** **N/A** — **BUILD⊥** WiFi vs BT (sin PSRAM). **PiBot-BT:** ruta CNC principal cuando WiFi está desactivado |
| Bluetooth LE GATT (CNC) | N/A | ✓ | opt | Igual que la columna SPP |
| WiFi STA / AP | ✓ | N/A | ✓ | **PiBot-BT:** **N/A** — la pila WiFi está desactivada en ese SKU |
| **Cliente** de socket TCP → CNC | opt | N/A | opt | **Requiere** WiFi; `SOCKET_CLIENT_SERVICE`; **BUILD⊥** con cliente WS, WebUI, SSDP y servidor WS |
| **Servidor** de socket TCP ← CNC | opt | N/A | opt | **Requiere** WiFi; **BUILD⊥** con cliente de socket |
| **Cliente** WebSocket → CNC (`ws://`) | ✓ | N/A | opt | **Requiere** WiFi + `WEB_SERVICES`; ON de forma predeterminada en la plantilla; **BUILD⊥** con `SOCKET_CLIENT_SERVICE` |
| Serie específica de MKS / impresora | — | — | — | No previsto |
| Intercambio de pines RX/TX (ajuste) | ✓ | ✓ | ✓ | |

---

## 3. Red y servicios (requieren IP)

| Capacidad | PiBot-WiFi | PiBot-BT | S3-PSRAM | Requiere / depende |
|------------|:----------:|:--------:|:--------:|-----------------|
| mDNS | ✓ | N/A | opt | **Requiere** `WIFI_SERVICE` |
| SSDP | ✓ | N/A | opt | **Requiere** WiFi; prohibido con `SOCKET_CLIENT_SERVICE` (comprobación de coherencia) |
| Servidor HTTP (`WEB_SERVICES`) | ✓ | N/A | opt | **Dentro** de `if(WIFI_SERVICE)` en CMake — **N/A** en la imagen solo BT |
| Paquete WebUI + `/ws` (webui-v3) | ✓ | N/A | opt | **Requiere** WiFi + `WEBUI_SERVER` |
| **Datos** WebSocket `/wsdata` (esp3d-v1, binario V1) | opt | N/A | opt | `WS_SERVER_SERVICE`; **OFF** de forma predeterminada en la plantilla de PiBot (memoria / SKU); consulte [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) |
| WebDAV | opt | N/A | opt | `WEBDAV_SERVICES` |
| Servidor FTP | — | — | — | **No previsto** — use WebDAV + `/wsdata` (**esp3d-v1**); consulte [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| Servicio NTP / de hora | opt | N/A | opt | `TIME_SERVICE` |
| Autenticación HTTP (en tiempo de compilación) | opt | N/A | opt | `ESP3D_AUTHENTICATION` |

---

## 4. Notificaciones (principalmente HTTP)

| Capacidad | PiBot-WiFi | PiBot-BT | S3-PSRAM | Requiere / depende |
|------------|:----------:|:--------:|:--------:|-----------------|
| Estructura + toast en TFT | ✓ | ✓ | opt | Interfaz local |
| WebUI `NOTIFICATION:` | ✓ | N/A | opt | **Requiere** WiFi + WebUI |
| Email / Pushover / IFTTT / Telegram / HA / WhatsApp | ✓ | N/A | opt | **Requiere** `NOTIFICATIONS_SERVICE` + **IP saliente** (WiFi) |

---

## 5. Almacenamiento y actualización

| Capacidad | PiBot-WiFi | PiBot-BT | S3-PSRAM | Requiere / depende |
|------------|:----------:|:--------:|:--------:|-----------------|
| LittleFS en memoria flash | ✓ | ✓ | ✓ | |
| FAT en memoria flash | opt | opt | opt | `USE_FAT_INSTEAD_OF_LITTLEFS` |
| Sistema de archivos SD | ✓ | ✓ | opt | `SD_CARD_SERVICE` |
| GlobalFS (unión WebDAV) | opt | N/A | opt | **Requiere** WebDAV + IP |
| Actualización de firmware desde SD | ✓ | ✓ | ✓ | `UPDATE_SERVICE` |
| OTA mediante WebUI | ✓ | N/A | opt | **Requiere** WiFi |
| Actualización de bootloader/partición desde SD | — | — | — | Por diseño: solo la partición de la aplicación |

---

## 6. **Destinos** de firmware CNC (elección en tiempo de compilación)

Un destino por imagen; todos están **implementados** en el árbol — marque **✓** = seleccionable en CMake para **PiBot-WiFi** / **PiBot-BT**; lo mismo para **S3**.

| Destino | PiBot-WiFi | PiBot-BT | S3-PSRAM | Requiere / depende |
|--------|:----------:|:--------:|:--------:|-----------------|
| FluidNC | ✓ (predeterminado) | ✓ | ✓ | `TARGET_FW_FLUIDNC` |
| grblHAL / GRBL | opt | opt | opt | Otros `TARGET_FW_*` |
| Marlin / Repetier / Smoothieware | opt | opt | opt | Rutas de la interfaz 3D — [features_ui.md](ui-features-matrix.md) |

Pantallas, navegación, CNC frente a UI 3D: **[features_ui.md](ui-features-matrix.md)**.

---

## 7. G-code / control de la máquina

| Capacidad | PiBot-WiFi | PiBot-BT | S3-PSRAM | Necesidades / depende de |
|------------|:----------:|:--------:|:--------:|-----------------|
| Pipeline de prioridad, jog, overrides, espacio de trabajo, homing, trabajo en SD, controles orientados a FluidNC | ✓ | ✓ | opt | **Depende de** el `TARGET_FW_*` seleccionado |
| Flujo de G-code del host (grbl / sin SD / macros locales) | 🚧 | 🚧 | 🚧 | Solo serie/USB/BT; los trabajos en SD de FluidNC/grblHAL usan `$SD/Run` / `$F=` — consulte [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) |
| Script automático al inicio | opt | opt | opt | `ESP3D_LUA_AUTOSTART_SCRIPT` en `customizations/lua/customizations.h` |
| Scripting Lua 5.4 / GPIO | opt | opt | opt | `LUA_INTERPRETER_SERVICE=ON` — consulte [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) |

---

## 8. Cómo leer esto para la **planificación de producto**

- **✓** en **PiBot-WiFi** = lo que el **CMake comprometido predeterminado** debe incluir en el mando WiFi.  
- **opt** = ingeniería puede activarlo, pero debe validar la **memoria** ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)) y la **política** ([feature_resource_matrix.md](feature-resource-matrix.md)).  
- **N/A** = **no** planifique esa función en esa columna de SKU sin **cambiar el hardware o la elección de radio**.  
- **—** = backlog / no implementado; **Necesidades / depende de** indica qué haría falta (silicio, PSRAM, USB, segundo producto).

---

## 9. Backlog de implementación

**Flujo de trabajo:** elegir un elemento → diseño (memoria, CMake, documentación) → implementación → promover a **fila de la matriz** (§1–§7) con **✓** / **opt** → actualizar o eliminar la línea aquí.

| Tema | Estado | Notas / dependencias |
|-------|--------|------------------------|
| **HTTPS** (TLS para el servidor HTTP integrado) + compresión **Brotli** | 🚧 Implementado (opción `HTTPS_SERVICE`) | **Se requiere SKU con PSRAM** — consulte [https_tls_setup.md](https-tls-setup.md) para la generación y la subida del certificado |
| **WSS** (`wss://`) — lado del servidor `/ws`, `/wsdata` de WebUI | 🚧 Implementado | Gratuito cuando `HTTPS_SERVICE=ON`: los controladores de WebSocket pasan a `wss://` automáticamente mediante `esp_https_server`. El **cliente CNC** WS (`wss://` saliente) es aparte — implementado sin verificación de certificado (`skip_cert_common_name_check`, LAN + CNC con certificado autofirmado); la **verificación de CA** sigue pendiente — consulte [websocket_client.md](../codewiki/websocket_client.md#tls--wss-support) |
| **Servicio de hora** — ampliar más allá de la opción actual `TIME_SERVICE` / NTP | Parcial | Hoy: NTP opcional vía CMake. Backlog: pulido de la interfaz, casos límite de zonas horarias, **hardware RTC** si alguna placa lo incorpora |
| **Scripting Lua 5.4** / GPIO / CNC bidireccional | ✅ Implementado | `LUA_INTERPRETER_SERVICE=ON`; ~32 KB de heap; usar con precaución en modo BT (heap reducido); consulte [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) y [lua_scripting.md](lua-scripting-guide.md) |
| **Servidor FTP** | No previsto | Sustituido por WebDAV + canal de datos WebSocket; la política está en [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| **Autenticación WebSocket** (sesión / token en el upgrade) | Hecho (V1) / borrador V2 | Autenticación del flujo V1 alineada con ESP3D — [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). Señal de autenticación explícita antes del inicio de sesión (byte `auth` `IH`) en el borrador `esp3d-v2` — [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| **Autenticación por clave de API** (claves de administrador / usuario = HMAC de la contraseña + secreto por dispositivo; HTTPS `Bearer` / `X-Api-Key`, `pwd=<key>` en serie, BT, `wss`; `[ESP560]`) | Previsto (a15), solo diseño | Compartida con ESP3D. Copia maestra: `esp3d.io/esp3d-starlight/docs/roadmap/`; copia local idéntica byte a byte [ESP3D API Key Authentication — Design Spec.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/roadmap/ESP3D%20API%20Key%20Authentication%20%E2%80%94%20Design%20Spec.md). Requiere `HTTPS_SERVICE` — consulte [release_plan.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/release_plan.md) |
| **Actualización del bootloader SD / partición completa** | Previsto | Política + herramientas; hoy solo OTA/SD de la aplicación |
| **Captura de cámara** + HTTP/WebUI | Previsto | **Requiere** S3 + PSRAM + BSP (§1) |
| **Flujo de G-code del host** (GRBL puro sin SD — siguiente SKU) | En curso | Fase 1 del planificador del host completada; controlador + interfaz por definir — [grbl_no_sd_preparation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/grbl_no_sd_preparation.md) |
| **Script automático al inicio** | Previsto | Hook del host de G-code; interruptor de la interfaz opcional |
| **Ethernet** (compatibilidad con el núcleo, paridad con ESP3D 3.x) | Previsto (añadido el 2026-10-30) | ESP3D 3.x tiene modos de radio Ethernet (`[ESP110]` `ETH-STA` / `ETH-AP`), una alternativa STA Ethernet y ajustes de IP estática Ethernet. ESP3D-X **aún no tiene código Ethernet**: sin valor `ESP3DRadioMode`, sin opción de CMake / regla `sanity_check.cmake`, sin ajustes, sin uso de `esp_eth` en `main/`. Controladores Ethernet PHY / SPI: `esp_eth` de ESP-IDF (hoy no hay controlador Ethernet en `hardware/`). **Ninguna placa en `boards/` para validarlo**, y hoy no existe ninguna placa Ethernet con pantalla, por lo que la primera placa sería sin pantalla. Nomenclatura: al añadirla, alinear `[ESP110]` con ESP3D 3.x (`ETH-STA` / `ETH-AP`) |
| **Nomenclatura de los modos de radio** (aclara los modos en comandos / INI / WebUI) | Previsto (añadido el 2026-10-30) | Los mismos modos tienen nombres distintos según dónde aparezcan. AP de configuración (`wifi_ap_config`): `WIFI-SETUP` en `[ESP104]` / `[ESP110]` / INI `sta_fallback` (desde el 2026-10-30), `SETUP` en INI `radio_mode`, `CONFIG` en `[ESP800]` `RadioMode` (leído por la WebUI). Otros tokens de `[ESP110]` (`STA`, `AP`, `BTSERIAL`, `BTBLE`, `OFF`) difieren de ESP3D 3.x (`WIFI-STA`, `WIFI-AP`, `BT`, `ETH-STA`, `ETH-AP`, `OFF`), y ESP3D tiene un único `BT` donde ESP3D-X tiene serie BT y BLE. `[ESP104]` informa de `wifi_ap_limited` (`LIMITED`) pero no se puede establecer. Pendiente: una única tabla de nomenclatura para todos los puntos de entrada, revisar cada consumidor (WebUI, pantallas TFT, scripts, archivos INI en campo) antes de renombrar y mantener los nombres antiguos de INI como alias si es necesario. Relacionado con la fila de Ethernet (modos `ETH-*`) |
| **Nomenclatura del cliente de salida** (`[ESP950]` USB: OTG frente a CDC) | Parcialmente hecho (2026-10-30) | Nombres decididos: `USB-OTG` (cliente host USB, `usb_serial`: el mando CNC se comunica con el puerto USB del controlador) y `USB-CDC` (cliente de dispositivo USB nativo). **Hecho:** `[ESP950]` informa de `USB-OTG` y lo acepta (antes era `USB`, que ya no acepta); INI `system/output` acepta `USB-OTG` y mantiene `USB` como alias para los archivos INI en campo. ESP3D 3.x sigue usando `USB`. `USB-CDC` (rol de salida CNC, fase 6 de [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)) en `[ESP950]` e INI `system/output` desde el 2026-10-31. **Pendiente (a15):** documentación de usuario y páginas de esp3d.io para `USB-CDC`; etiqueta del cliente de salida `[ESP400]` `usb port`; entrada del selector de salida TFT cuando una placa con pantalla tenga USB CDC |

Añada aquí filas para nuevas épicas (p. ej., Matter, PHY Ethernet) antes de que existan en el código.

---

### 9.1 HTTPS + Brotli — análisis de memoria y requisitos previos

**Por qué se requiere PSRAM (no es opcional):**

El coste del protocolo TLS (mbedTLS, `esp_https_server`) es independiente del tipo de certificado.
Un certificado autofirmado consume casi tanta RAM como uno firmado por una CA — el ahorro es mínimo (~2 KB para la cadena). El coste es el propio protocolo TLS:

| Componente | Tamaño típico |
|---|---|
| Contexto SSL (`mbedtls_ssl_context`) | ~20–30 KB |
| Búfer de registro TLS IN | 16 KB (predeterminado) |
| Búfer de registro TLS OUT | 16 KB (predeterminado) |
| Análisis del certificado + clave privada | ~4–6 KB |
| Área de trabajo criptográfica (operaciones RSA/ECDSA) | ~4–8 KB |
| **Total mínimo por conexión** | **~50 KB** |

DRAM disponible en modo WiFi STA: **~75 KB libres**, pero el bloque contiguo más grande baja a
**~928 B** durante la inicialización del CNC (medido). Una asignación de 50 KB fallará con carga
real — el heap está demasiado fragmentado aunque el total libre parezca suficiente.

**Ajuste de mbedTLS (posible, pero no suficiente sin PSRAM):**

Las siguientes opciones de `sdkconfig` reducen el coste de TLS. Ayudan, pero no eliminan
la necesidad de PSRAM:

| Opción | Predeterminado | Reducido | Riesgo |
|---|---|---|---|
| `MBEDTLS_SSL_IN_CONTENT_LEN` | 16 384 B | 4 096 B | Rechaza registros TLS grandes de algunos clientes |
| `MBEDTLS_SSL_OUT_CONTENT_LEN` | 16 384 B | 4 096 B | Puede romper subidas fragmentadas (chunked) |
| Usar ECDSA P-256 en lugar de RSA 2048 | — | ahorra ~4 KB de área de trabajo criptográfica | Certificado más pequeño, handshake más rápido |
| Desactivar suites de cifrado sin uso | — | ahorra ~2–4 KB de código+datos | Debe mantener AES-GCM para la compatibilidad con los navegadores |

Con todos los ajustes aplicados: **~25–30 KB mínimos por conexión**. Sigue siendo una asignación
única grande sobre un heap fragmentado. Con carga concurrente de HTTP + CNC + LVGL, un fallo por
falta de memoria (OOM) es realista.

**Compresión Brotli:**

Los navegadores solo sirven `Accept-Encoding: br` sobre HTTPS (Chrome, Firefox y Edge lo exigen).
La codificación Brotli en el servidor requiere ~8–16 KB de memoria de trabajo adicional por respuesta.
Esto aumenta aún más la presión más allá de la base del TLS.

**Ruta de implementación recomendada:**

1. **Requisito previo de hardware:** SKU con PSRAM (ESP32-S3 o ESP32 con 4 MB de PSRAM).
   mbedTLS se puede configurar para asignar sus búferes desde la PSRAM (`CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC`),
   liberando DRAM para LVGL y para las tareas de CNC.
2. **Sustituir HTTP por HTTPS** — no ejecutar ambos en paralelo (duplica el coste de memoria).
3. **Certificado autofirmado** almacenado en NVS o en una partición flash — aceptable para uso en LAN;
   evita la infraestructura de renovación de certificados.
4. **Aplicar el ajuste de mbedTLS** de la tabla anterior como optimización secundaria, una vez confirmado
   que la PSRAM funciona.
5. **Brotli** se puede añadir como opción de compilación cuando HTTPS sea estable —
   precomprimir los recursos estáticos (WebUI) en tiempo de compilación en lugar de comprimirlos al vuelo.

**No lo intente en hardware sin PSRAM.** El riesgo de OOM con carga real es demasiado alto
para un mando CNC de producción, donde un fallo durante el mecanizado es inaceptable.

---

## 10. Mantenimiento del documento

- [ ] Revisar la fila de la matriz de **serie USB** cuando exista un PCB de mando **dispositivo USB**.  
- [ ] Añadir una **cuarta columna de SKU** si otra placa enviada se aparta del marcador de posición PiBot / S3.  
- [ ] En la especificación de **autenticación WebSocket**: añadir filas de la matriz en §3 + recortar la fila de §9.  
- [ ] Mantener alineado [features_ui.md](ui-features-matrix.md) cuando los elementos del backlog necesiten **pantallas** o **ajustes**.  
- [ ] Tras lanzar un elemento de §9, **actualice las matrices** y **elimine o reduzca** su línea del backlog.
