---
title: "BSP Sensor Analog Modul"
---

# BSP Sensor Analog Modul

## Einführung

Das Modul `bsp_sensor_analog` ist ein leichtgewichtiger, generischer Analog-Sensor-Treiber für die Plattform ESP32/ESP32-S3. Es bietet eine saubere Abstraktion über die `adc_oneshot`-API von ESP-IDF 5.x und ist für **Telemetrie-/Überwachungsanwendungsfälle** ausgelegt — die Messung physikalischer Größen wie Spannung, Temperatur (über einen Thermistor) oder jeden anderen Parameter, der sich als analoge Spannung ausdrücken lässt.

Wichtige Designmerkmale:

| Eigenschaft | Wert |
|---|---|
| Speicherort | `hardware/common/drivers/sensor_analog/` |
| Geltungsbereich | Eine einzige gemeinsame Instanz (Singleton) |
| ADC-API | ESP-IDF `adc_oneshot` (Oneshot-Modus) |
| Build-Flag | `SENSOR_ANALOG=ON` → `ESP3D_SENSOR_ANALOG_FEATURE=1` |
| Filterung | Keine (Telemetrienutzung; die Filterung gehört in die Anwendungsschicht) |
| Threadsicherheit | Nicht reentrant — der Aufrufer muss den Zugriff serialisieren |

> **Nicht zu verwechseln mit** dem Potentiometer-Treiber [`bsp_physical_inputs`](bsp_physical_inputs.md) (`phy_potentiometer`). Beide verwenden intern `adc_oneshot`, erfüllen aber völlig unterschiedliche Rollen. Siehe [§ Beziehung zu `phy_potentiometer`](#beziehung-zu-phy_potentiometer).

---

## Architektur

### Position im geschichteten Stack

```mermaid
graph TD
    subgraph Application["Anwendungsschicht"]
        ESP3D["ESP3DSensor<br/>(main/modules/sensors/esp3d_sensor.h/.cpp)"]
    end
    subgraph HAL["Hardware-Abstraktionsschicht"]
        SA["sensor_analog<br/>(hardware/common/drivers/sensor_analog/)"]
        CUST["Anpassungs-Hook<br/>(customizations/sensor_analog/customizations.h)"]
    end
    subgraph IDF["ESP-IDF 5.x"]
        ADC["adc_oneshot API<br/>(esp_adc/adc_oneshot.h)"]
    end
    subgraph HW["Physische Hardware"]
        PIN["ADC-GPIO-Pin<br/>(Spannungsteiler, Thermistor usw.)"]
    end

    ESP3D -- "sensor_analog_read()" --> SA
    ESP3D -- "sensor_analog_get_unit()" --> SA
    CUST -- "Konverterfunktion + Einheitstext" --> SA
    SA -- "adc_oneshot_read()" --> ADC
    ADC --> PIN
```

### Komponentenübersicht

```mermaid
graph LR
    subgraph bsp_sensor_analog["bsp_sensor_analog (hardware/common/drivers/sensor_analog/)"]
        CFG["sensor_analog_config.h<br/>─────────────────<br/>sensor_analog_config_t<br/>sensor_analog_data_t<br/>sensor_analog_converter_fn_t"]
        HDR["sensor_analog.h<br/>─────────────────<br/>sensor_analog_configure()<br/>sensor_analog_read()<br/>sensor_analog_get_unit()<br/>sensor_analog_deinit()"]
        IMPL["sensor_analog.c<br/>─────────────────<br/>_config (static)<br/>_adc_handle (static)<br/>_is_initialized (static)"]
    end

    CFG --> HDR
    HDR --> IMPL
```

---

## Komponenten

### `sensor_analog_config.h` — Datentypen

#### `sensor_analog_converter_fn_t`

Ein Funktionszeiger, der einen rohen 12-Bit-ADC-Wert in einen physikalischen Wert umwandelt.

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

`raw_value` liegt bei einem 12-Bit-ADC im Bereich von 0 bis 4095. Der zurückgegebene `float`-Wert ist in der physikalischen Einheit, die der Sensor benötigt. Wird `NULL` übergeben, verwendet `sensor_analog_read()` den rohen Ganzzahlwert, der in `float` umgewandelt wird.

---

#### `sensor_analog_data_t`

Ergebnisstruktur, die von `sensor_analog_read()` befüllt wird.

```c
typedef struct {
    bool  valid;    // true if the ADC read succeeded
    int   raw;      // Raw ADC integer (0-4095 at 12-bit)
    float value;    // Physical value after conversion (e.g. 3.14 V)
} sensor_analog_data_t;
```

| Feld | Beschreibung |
|---|---|
| `valid` | Schützt vor veralteten Daten. Prüfen Sie dies immer, bevor Sie `value` verwenden. |
| `raw` | Unverarbeiteter ADC-Zählwert. Nützlich für Kalibrierung oder Fehlersuche. |
| `value` | Ausgabe des Converters (oder der rohe Wert als float, wenn kein Converter festgelegt ist). |

---

#### `sensor_analog_config_t`

Konfiguration, die beim Start einmalig an `sensor_analog_configure()` übergeben wird.

```c
typedef struct {
    adc_unit_t                   adc_unit;      // ADC_UNIT_1 or ADC_UNIT_2
    adc_channel_t                adc_channel;   // ESP-IDF channel constant
    adc_atten_t                  adc_atten;     // ADC_ATTEN_DB_0/2_5/6/12
    adc_bitwidth_t               adc_bitwidth;  // ADC_BITWIDTH_12 (typical)
    sensor_analog_converter_fn_t converter;     // NULL = identity (raw as float)
    const char                  *unit;          // e.g. "V", "C", "%", "mV"
} sensor_analog_config_t;
```

| Feld | Hinweise |
|---|---|
| `adc_unit` | `ADC_UNIT_1` empfohlen. `ADC_UNIT_2` ist bei aktivem Wi-Fi auf dem ESP32 nicht einsetzbar. |
| `adc_atten` | `ADC_ATTEN_DB_12` ergibt auf dem ESP32 einen Eingangsbereich von 0–3.9 V; an die Spannung anpassen, die der Sensor liefert. |
| `adc_bitwidth` | `ADC_BITWIDTH_12` ist die Standardauflösung von 12 Bit (0–4095). |
| `converter` | Auf `NULL` setzen, um Rohzählwerte bereitzustellen, oder auf eine boardsspezifische Funktion verweisen (siehe [§ Anpassung](#anpassung)). |
| `unit` | Zeichenkette, die über einen Zeiger gespeichert wird — sie muss über die gesamte Lebensdauer des Treibers gültig bleiben (ein String-Literal oder ein Makro in `customizations.h` verwenden). |

---

### `sensor_analog.h` — Öffentliche API

#### `sensor_analog_configure()`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Initialisiert die ADC-Oneshot-Einheit und konfiguriert den ausgewählten Kanal. Ein erneuter Aufruf ist unkritisch, wenn die Einheit bereits initialisiert wurde — sie gibt sofort `ESP_OK` zurück, ohne neu zu initialisieren.

| Rückgabe | Bedeutung |
|---|---|
| `ESP_OK` | Treiber bereit |
| `ESP_ERR_INVALID_ARG` | `config == NULL` |
| ESP-IDF ADC error | Einrichtung der Einheit oder des Kanals fehlgeschlagen; `_adc_handle` wird freigegeben und zurückgesetzt |

---

#### `sensor_analog_read()`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Führt einen einzelnen ADC-Oneshot-Lesevorgang durch und wandelt den Rohwert um, falls ein Konverter konfiguriert ist. Bei Erfolg wird `data->valid` auf `true` gesetzt.

| Rückgabe | Bedeutung |
|---|---|
| `ESP_OK` | `data` befüllt, `data->valid == true` |
| `ESP_ERR_INVALID_ARG` | `data == NULL` |
| `ESP_ERR_INVALID_STATE` | Treiber nicht initialisiert |
| ESP-IDF ADC error | Hardwarelesefehler; `data->valid` bleibt `false` |

---

#### `sensor_analog_get_unit()`

```c
const char *sensor_analog_get_unit(void);
```

Gibt die Einheitsszeichenkette aus der gespeicherten Konfiguration zurück (z. B. `"V"`, `"C"`). Gibt `""` zurück, wenn keine Initialisierung erfolgt ist oder keine Einheit festgelegt wurde.

---

#### `sensor_analog_deinit()`

```c
void sensor_analog_deinit(void);
```

Gibt den ADC-Oneshot-Unit-Handle frei und setzt den internen Zustand zurück. Kann auch bei einem bereits deinitialisierten Treiber aufgerufen werden (no-op).

---

## Datenfluss

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant SA as sensor_analog-Treiber
    participant ADC as ESP-IDF adc_oneshot
    participant SENS as ESP3DSensor
    participant CB as Benutzer-Callback

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit()
    SA->>ADC: adc_oneshot_config_channel()
    ADC-->>SA: in _adc_handle gespeicherte Handle

    loop Alle _interval ms (ESP3DSensor::handle)
        SENS->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(_adc_handle, channel, &raw)
        ADC-->>SA: Roher Ganzzahlwert
        SA->>SA: data.value = config.converter(raw)
        SA-->>SENS: ESP_OK, data.valid=true
        SENS->>CB: callback(data, user_ctx)
    end

    Note over SENS: getDataString() ruft<br/>sensor_analog_get_unit() auf
```

---

## Interne Zustandsmaschine

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : Modul geladen

    Uninitialized --> Initialized : sensor_analog_configure() gibt ESP_OK zurück

    Initialized --> Reading : sensor_analog_read() aufgerufen
    Reading --> Initialized : Lesen abgeschlossen (Erfolg oder Fehler)

    Initialized --> Uninitialized : sensor_analog_deinit()

    Uninitialized --> Uninitialized : sensor_analog_deinit() [keine Aktion]
    Initialized --> Initialized : sensor_analog_configure() [bereits initialisiert, gibt sofort ESP_OK zurück]
```

**Interne statische Variablen:**

| Variable | Typ | Beschreibung |
|---|---|---|
| `_config` | `sensor_analog_config_t` | Kopie der bei der Initialisierung übergebenen Konfiguration |
| `_is_initialized` | `bool` | Schützt vor erneuter Initialisierung und Leseaufrufen |
| `_adc_handle` | `adc_oneshot_unit_handle_t` | ESP-IDF ADC-Unit-Handle |

---

## Integration in das Build-System

```mermaid
graph TD
    A["CMakeLists.txt<br/>OPTION(SENSOR_ANALOG ON)"] --> B["cmake/features.cmake<br/>add_compile_options(-DESP3D_SENSOR_ANALOG_FEATURE=1)<br/>Komponente 'sensor_analog' im Build enthalten"]
    B --> C["cmake/sanity_check.cmake<br/>Prüft, dass genau eine der Optionen<br/>SENSOR_DHT / SENSOR_BMP280 / SENSOR_ANALOG ON ist"]
    C --> D["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE<br/>#include 'sensor_analog.h'"]
    D --> E["ESP3DSensor::doRead()<br/>ruft sensor_analog_read() auf<br/>ESP3DSensor::getDataString()<br/>ruft sensor_analog_get_unit() auf"]
```

### Gegenseitiger Ausschluss zwischen Sensortypen

`cmake/sanity_check.cmake` stellt sicher, dass **genau ein** Sensortyp pro Build aktiv ist:

| CMake-Option | Treiber | Misst |
|---|---|---|
| `SENSOR_DHT=ON` | `sensor_dht` | Temperatur + Luftfeuchtigkeit (DHT11 / DHT22, 1-wire) |
| `SENSOR_BMP280=ON` | `sensor_bmp280` | Temperatur + Druck ± Luftfeuchtigkeit (I²C) |
| `SENSOR_ANALOG=ON` | `sensor_analog` | Beliebige analoge Spannung (ADC) |

Wenn kein Sensor erforderlich ist, müssen alle drei auf `OFF` stehen und `ESP3D_SENSOR_FEATURE` muss ebenfalls auf `OFF` sein.

---

## Anpassung

Board- oder produktspezifische Konvertierungslogik befindet sich ausschließlich in:

```
customizations/sensor_analog/customizations.h
```

Diese Datei ist die **einzige Datei, die bearbeitet werden muss**, um `sensor_analog` an einen neuen Sensor anzupassen. Standardmäßig wird ein Beispiel für einen linearen Spannungsteiler mitgeliefert:

```c
// Unit label displayed after the value (e.g. in [ESP210] response)
#define SENSOR_ANALOG_UNIT_STR  "V"

// Converter: 12-bit ADC, ADC_ATTEN_DB_12 → 0–3.9 V linear range on ESP32
static inline float sensor_analog_converter(int raw_value)
{
    return (float)raw_value * 3.9f / 4095.0f;
}

#define SENSOR_ANALOG_CONVERTER_FN  sensor_analog_converter
```

### Gängige Umrechnungsformeln

| Sensortyp | Einheits-String | Formel |
|---|---|---|
| Direkte Spannung (11 dB Dämpfung, ESP32) | `"V"` | `raw * 3.9f / 4095.0f` |
| Direkte Spannung (11 dB Dämpfung, ESP32-S3) | `"V"` | `raw * 3.1f / 4095.0f` |
| NTC-Thermistor | `"C"` | Steinhart-Hart-Gleichung, angewendet auf die abgeleitete Spannung |
| Lichtsensor (Prozent) | `"%"` | `(float)raw * 100.0f / 4095.0f` |
| Rohe Weitergabe | `"raw"` | `NULL` (kein Konverter; roher int-Wert wird zu float gecastet) |

> **Hinweis zum Speicher:** `sensor_analog_converter` ist im Header `static inline`. Es verursacht keinerlei Overhead zur Laufzeit und benötigt nach der Initialisierung keinen zusätzlichen Arbeitsspeicher.

---

## Integration in die Anwendungsschicht

Die Klasse `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h`) ist der einzige Verbraucher von `sensor_analog` auf der Anwendungsschicht. Sie:

1. **Ruft nicht** `sensor_analog_configure()` auf — diese Verantwortung liegt bei `board_init()`.
2. Ruft `sensor_analog_read()` in `ESP3DSensor::doRead()` bei jedem Abfrageintervall auf.
3. Bildet die Felder von `sensor_analog_data_t` auf `ESP3DSensorData` ab (`analog_value`, `analog_raw`, `analog_valid`).
4. Ruft `sensor_analog_get_unit()` in `getDataString()` auf, um formatierte Ausgaben zu erzeugen (z. B. `"3.3[V]"`), die mit dem Befehl `[ESP210]` und der WebSocket-Verteilung kompatibel sind.

```mermaid
graph LR
    SA["sensor_analog_read()<br/>sensor_analog_get_unit()"]
    ES["ESP3DSensor::doRead()<br/>ESP3DSensor::getDataString()"]
    CB["esp3d_sensor_cb_t-Callback<br/>(UI-Aktualisierung, WebSocket-Push, ...)"]
    CMD["Antwort auf ESP210-Befehl<br/>z. B. '3.3[V]'"]

    SA --> ES
    ES --> CB
    ES --> CMD
```

Vollständige Details zu `ESP3DSensor`, seinem Abfragemechanismus und der `[ESP210]`-Integration finden Sie in der Dokumentation des Moduls **Core Platform & Application Services**.

---

## Beziehung zu `phy_potentiometer`

Beide Treiber verwenden intern `adc_oneshot`, sie dienen jedoch völlig unterschiedlichen Zwecken und dürfen nicht verwechselt werden:

| Aspekt | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Rolle** | Telemetriesensor (Überwachung, Berichterstattung) | UI-Eingabegerät (Vorschubwahl am Handbediengerät) |
| **Speicherort** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |
| **Übergeordnetes Modul** | `bsp_sensor_analog` (dieses Modul) | [`bsp_physical_inputs`](bsp_physical_inputs.md) |
| **Filterung** | Keine (einzelne Oneshot-Messung) | Gleitender Mittelwert über 5 Messwerte, adaptiver Schwellwert |
| **Kalibrierung** | Keine | ADC-Geradenanpassung oder Kurvenanpassungsschema |
| **Verwender der Ausgabe** | `ESP3DSensor` → `[ESP210]` / WebSocket | `potentiometer_read_cb` → LVGL `LV_EVENT_POTENTIOMETER_CHANGED` |
| **Build-Flag** | `SENSOR_ANALOG=ON` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE=1` |
| **Kann koexistieren** | Ja, auf separaten ADC-Kanälen | Ja, auf separaten ADC-Kanälen |

---

## Verwendungsbeispiel

Minimale Einrichtung auf Board-Ebene (in `board_init.c` verwendetes Muster):

```c
#include "sensor_analog.h"
#include "customizations/sensor_analog/customizations.h"

static const sensor_analog_config_t analog_sensor_cfg = {
    .adc_unit     = ADC_UNIT_1,
    .adc_channel  = ADC_CHANNEL_0,            // GPIO1 on ESP32-S3
    .adc_atten    = ADC_ATTEN_DB_12,           // 0–3.9 V input range (ESP32)
    .adc_bitwidth = ADC_BITWIDTH_12,           // 12-bit resolution (0–4095)
    .converter    = SENSOR_ANALOG_CONVERTER_FN,
    .unit         = SENSOR_ANALOG_UNIT_STR,
};

// Called from board_init(), guarded by #if ESP3D_SENSOR_ANALOG_FEATURE
esp_err_t ret = sensor_analog_configure(&analog_sensor_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("Analog sensor init failed: %d", ret);
    return ret;
}

// Direct read (normally done automatically by ESP3DSensor::handle()):
sensor_analog_data_t data;
ret = sensor_analog_read(&data);
if (ret == ESP_OK && data.valid) {
    esp3d_log("Sensor: raw=%d, value=%.2f %s",
              data.raw, data.value, sensor_analog_get_unit());
}
```

---

## Einschränkungen und Begrenzungen

| Einschränkung | Detail |
|---|---|
| **Singleton** | Nur ein ADC-Kanal pro Build. Ein zweiter Aufruf von `sensor_analog_configure()` wird stillschweigend akzeptiert (gibt `ESP_OK` zurück), ohne die Initialisierung zu wiederholen — die erste Konfiguration gilt. |
| **Keine Filterung** | Einzelne Oneshot-Messung pro Aufruf von `sensor_analog_read()`. Rauscharmte Signale sollten innerhalb der Konverterfunktion oder auf der Anwendungsebene gemittelt werden. |
| **ADC_UNIT_2 + Wi-Fi** | `ADC_UNIT_2` ist nicht verfügbar, solange Wi-Fi auf dem ESP32 aktiv ist (Beschränkung der Silizium-Hardware). Verwenden Sie `ADC_UNIT_1` in allen Netzwerk-Builds. |
| **Nicht ISR-sicher** | `adc_oneshot_read()` darf nicht aus einem Interrupt-Kontext aufgerufen werden. Rufen Sie `sensor_analog_read()` nur aus dem Task-Kontext auf. |
| **Speicherbedarf** | Drei statische Variablen (`_config` ≈ 28 Bytes, `_is_initialized`, `_adc_handle`); keine Heap-Allokationen nach `sensor_analog_configure()`. |
| **Exklusivität des Sensortyps** | Das Buildsystem erzwingt genau einen Sensortyp (`SENSOR_DHT`, `SENSOR_BMP280` oder `SENSOR_ANALOG`) pro Firmware-Image. |

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [`bsp_physical_inputs`](bsp_physical_inputs.md) | Geschwister-BSP-Treiber; `phy_potentiometer` verwendet dieselbe ADC-Peripherie für Eingaben der Benutzeroberfläche statt für Telemetrie. |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | `board_init()` ruft `sensor_analog_configure()` auf, wenn `ESP3D_SENSOR_ANALOG_FEATURE=1` ist. |
| [`bsp`](bsp.md) | Übergeordnetes BSP-Modul, das alle Hardware-Treibersubmodule zusammenfasst. |
