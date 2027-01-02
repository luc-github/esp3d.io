---
title: "sensor_analog — Treiber für analogen Sensor (ADC Oneshot)"
---

# sensor_analog — Treiber für analogen Sensor (ADC Oneshot)

Hardwaretreiber auf niedriger Ebene, der die ESP-IDF-API **ADC oneshot** für generische Eingaben an analogen Sensoren kapselt.  
Zu finden unter: `hardware/common/drivers/sensor_analog/`

> **Build-Status:** Das Flag `SENSOR_ANALOG` wird kompiliert und im Linktest geprüft, ist aber **in keiner aktuellen Board-`CMakeLists.txt` aktiviert**. Es ist vorbereitete Grundlage für künftige Sensor-Hardware von ESP3D-X.  
> Für die höherliegende Fassade, die zur Compile-Zeit zwischen `sensor_analog`, `sensor_dht` und `sensor_bmp280` auswählt, siehe [sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md).

---

## Inhaltsverzeichnis

1. [Zweck und Umfang](#1-zweck-und-umfang)
2. [Modularchitektur](#2-modularchitektur)
3. [Dateistruktur](#3-dateistruktur)
4. [Datenstrukturen](#4-datenstrukturen)
5. [Öffentliche API](#5-öffentliche-api)
6. [Datenfluss](#6-datenfluss)
7. [Zusammenwirken der Komponenten](#7-zusammenspiel-der-komponenten)
8. [Integration: ESP3DSensor-Fassade](#8-integration-esp3dsensor-fassade)
9. [sensor_analog vs phy_potentiometer](#9-sensor_analog-vs-phy_potentiometer)
10. [Einbindung in den Build und Feature-Flags](#10-einbindung-in-den-build-und-feature-flags)
11. [ESP32-Einschränkungen](#11-einschränkungen-des-esp32)
12. [Verwendungsbeispiel](#12-verwendungsbeispiel)
13. [Wichtige Dateien](#13-wichtige-dateien)
14. [Verwandte Dokumentation](#14-verwandte-dokumentation)

---

## 1. Zweck und Umfang

`sensor_analog` ist ein **minimaler, generischer ADC-Oneshot-Treiber** zum Auslesen eines einzelnen analogen Kanals und zum Umwandeln des rohen ADC-Wertes (Integer) in einen physikalisch bedeutsamen Float-Wert.

Designziele:
- **Dünner Wrapper** um `esp_adc/adc_oneshot.h` — kein Filtern, keine Kalibrierung, kein interner Task.
- **Boardunabhängig** — ADC-Einheit, Kanal, Dämpfung und Bitbreite sind allesamt Parameter zur Laufzeit.
- **Converter-Injektion** — Ein vom Benutzer bereitgestelltes `sensor_analog_converter_fn_t` wandelt den rohen ADC-Code in die Einheit des Sensors um (°C, V, % usw.), ohne den Treiber an eine bestimmte Sensor-Hardware zu binden.
- **Speichersicher** — verwendet nur eine einzelne statische Instanz; keine Heap-Allokierung.

Es ist einer von drei Sensortreibern, die in einen ESP3D-X-Build kompiliert werden können; die beiden anderen sind `sensor_dht` (One-Wire, DHT11/DHT22) und `sensor_bmp280` (I2C, BMP280/BME280). Pro Build wird genau einer davon über CMake ausgewählt.

---

## 2. Modularchitektur

```mermaid
graph TD
    subgraph "Anwendungsschicht"
        A[ESP3DSensor-Fassade<br/>main/modules/sensors/]
    end

    subgraph "sensor_analog-Treiber"
        B["sensor_analog_configure()"]
        C["sensor_analog_read()"]
        D["sensor_analog_deinit()"]
        E["sensor_analog_get_unit()"]
        F[Statischer Zustand<br/>_config · _adc_handle · _is_initialized]
    end

    subgraph "ESP-IDF-ADC-Treiber"
        G[adc_oneshot_new_unit]
        H[adc_oneshot_config_channel]
        I[adc_oneshot_read]
        J[adc_oneshot_del_unit]
    end

    subgraph "Board-Init / BSP"
        K[Board-spezifische Konfiguration<br/>sensor_analog_config_t]
        L["Konverter-Funktion<br/>(vom Benutzer bereitgestellte float(*)(int))"]
    end

    K -->|"sensor_analog_configure(config)"| B
    B --> G
    B --> H
    B --> F
    A -->|"sensor_analog_read(&data)"| C
    C --> I
    C --> L
    D --> J
    D --> F
    A -->|"sensor_analog_get_unit()"| E
    E --> F
```

---

## 3. Dateistruktur

```
hardware/common/drivers/sensor_analog/
├── CMakeLists.txt           # IDF component: requires esp3d_log, esp_adc
├── sensor_analog_config.h   # sensor_analog_config_t, sensor_analog_data_t, converter fn type
├── sensor_analog.h          # Public API declarations
└── sensor_analog.c          # Implementation (static single-instance)
```

### CMakeLists.txt

```cmake
idf_component_register(
    SRCS "sensor_analog.c"
    INCLUDE_DIRS .
    REQUIRES esp3d_log esp_adc
)
```

Die Komponente ist **vom Build ausgeschlossen**, außer `SENSOR_ANALOG` ist `ON` (`cmake/features.cmake`, Zeilen 242–256).

---

## 4. Datenstrukturen

### `sensor_analog_converter_fn_t`

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

Vom Benutzer bereitgestellter Callback, der den rohen ADC-Wert (0–4095 bei 12 Bit) in einen physikalischen Wert in der natürlichen Einheit des Sensors umwandelt. Übergeben Sie `NULL`, um den rohen ADC-Code unverändert nach `float` zu casten.

**Beispiele:**

```c
// 12-bit ADC → voltage (0–3.3 V with ADC_ATTEN_DB_12)
float adc_to_volts(int raw) {
    return raw * (3.3f / 4095.0f);
}

// NTC thermistor: simplified linear approximation
float adc_to_celsius(int raw) {
    return raw * 0.0806f - 10.0f;
}

// 0–100 % scale (e.g. light level)
float adc_to_percent(int raw) {
    return (raw / 4095.0f) * 100.0f;
}
```

---

### `sensor_analog_config_t`

Konfiguration, die einmalig an `sensor_analog_configure()` übergeben wird. Sie wird in statischen Speicher kopiert — der Aufrufer muss die Struktur nach Rückkehr des Aufrufs nicht behalten.

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| `adc_unit` | `adc_unit_t` | ADC-Hardwareeinheit (`ADC_UNIT_1` oder `ADC_UNIT_2`) |
| `adc_channel` | `adc_channel_t` | ADC-Kanal, der auf den GPIO-Pin des Sensors gemappt ist |
| `adc_atten` | `adc_atten_t` | Eingangs-Dämpfung (`ADC_ATTEN_DB_0` … `ADC_ATTEN_DB_12`) |
| `adc_bitwidth` | `adc_bitwidth_t` | ADC-Auflösung (`ADC_BITWIDTH_12` → Bereich 0–4095) |
| `converter` | `sensor_analog_converter_fn_t` | Umwandlungs-Callback oder `NULL` für rohe Float-Ausgabe |
| `unit` | `const char *` | Anzeigeeinheit als Zeichenkette (z. B. `"C"`, `"V"`, `"%"`) |

**Dämpfung im Verhältnis zum nutzbaren Eingangsspannungsbereich (ESP32, ADC1):**

| `adc_atten` | Nutzbarer Eingangsbereich |
|---|---|
| `ADC_ATTEN_DB_0` | 0 – ~950 mV |
| `ADC_ATTEN_DB_2_5` | 0 – ~1250 mV |
| `ADC_ATTEN_DB_6` | 0 – ~1750 mV |
| `ADC_ATTEN_DB_12` | 0 – ~3100 mV *(am häufigsten; deckt Sensoren mit 0–3,3 V ab)* |

---

### `sensor_analog_data_t`

Ausgabestruktur, die von `sensor_analog_read()` befüllt wird.

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| `valid` | `bool` | `true` erst nach einem erfolgreichen ADC-Lesen und einer erfolgreichen Umwandlung |
| `raw` | `int` | Roher ADC-Wert (0–4095 bei 12 Bit) |
| `value` | `float` | `converter(raw)`, wenn ein Converter gesetzt ist; sonst `(float)raw` |

---

## 5. Öffentliche API

Alle Symbole sind in `sensor_analog.h` mit `extern "C"`-Guards deklariert, wodurch der Treiber sowohl aus C als auch aus C++ aufrufbar ist.

---

### `sensor_analog_configure`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Initialisiert die ESP-IDF-ADC-Oneshot-Einheit und konfiguriert den ausgewählten Kanal.

**Verhalten:**
- **Idempotent.** Wenn die Einheit bereits initialisiert ist, wird eine Meldung protokolliert und `ESP_OK` zurückgegeben — keine erneute Initialisierung.
- Kopiert `*config` in statischen Speicher (`_config`).
- Erstellt einen `adc_oneshot_unit_handle_t` über `adc_oneshot_new_unit()`.
- Konfiguriert den Kanal über `adc_oneshot_config_channel()`. Bei einem Fehler wird der Einheiten-Handle freigegeben und der Fehler zurückgegeben.

| Parameter | Richtung | Hinweise |
|-----------|----------|----------|
| `config` | in | Zeiger auf ein gefülltes `sensor_analog_config_t`. Darf nicht `NULL` sein. |

**Rückgabe:** `ESP_OK`, `ESP_ERR_INVALID_ARG` (null-Konfiguration) oder ein ESP-IDF-ADC-Fehlercode.

---

### `sensor_analog_read`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Führt einen einzelnen ADC-Oneshot-Lesen durch und füllt `*data`.

**Verhalten:**
- Setzt beim Aufruf `data->valid = false`, `data->raw = 0` und `data->value = 0.0f` zurück.
- Gibt `ESP_ERR_INVALID_STATE` zurück, wenn die Funktion vor `sensor_analog_configure()` aufgerufen wird.
- Ruft `adc_oneshot_read()` mit dem gespeicherten Kanal-Handle auf.
- Wenn ein `converter` übergeben wurde, wird `converter(raw)` in `data->value` gespeichert, sonst wird `(float)raw` gespeichert.
- Setzt `data->valid = true` nur bei vollständigem Erfolg.

| Parameter | Richtung | Hinweise |
|-----------|----------|----------|
| `data` | out | Zeiger auf `sensor_analog_data_t`, der gefüllt werden soll. Darf nicht `NULL` sein. |

**Rückgabe:** `ESP_OK`, `ESP_ERR_INVALID_ARG` (null data), `ESP_ERR_INVALID_STATE` (nicht initialisiert) oder ein ADC-Lesefehlercode.

---

### `sensor_analog_get_unit`

```c
const char *sensor_analog_get_unit(void);
```

Gibt den in der Konfiguration gespeicherten String `unit` zurück oder `""`, wenn der Treiber nicht initialisiert ist oder `config.unit` `NULL` war.

---

### `sensor_analog_deinit`

```c
void sensor_analog_deinit(void);
```

Gibt den Handle der ADC-Oneshot-Einheit frei und löscht den gesamten statischen Zustand. Ein Aufruf ist auch dann unkritisch, wenn das Modul nicht initialisiert wurde (no-op).

---

## 6. Datenfluss

```mermaid
sequenceDiagram
    participant BSP as Board BSP / Init
    participant SA as sensor_analog
    participant ADC as ESP-IDF ADC oneshot
    participant SVC as ESP3DSensor-Fassade

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit(unit_id)
    ADC-->>SA: adc_handle
    SA->>ADC: adc_oneshot_config_channel(channel, atten, bitwidth)
    ADC-->>SA: ESP_OK
    SA-->>BSP: ESP_OK (_is_initialized = true)

    loop Alle N ms abfragen (aus NVS esp3d_sensor_interval, Standard 30 000 ms)
        SVC->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(adc_handle, channel)
        ADC-->>SA: raw_value (int, 0-4095)
        SA->>SA: data.value = converter(raw) ODER (float)raw
        SA-->>SVC: ESP_OK · data.valid=true · data.raw · data.value
        SVC->>SVC: Normalisieren in ESP3DSensorData
        SVC->>SVC: Registrierten Callback aufrufen (esp3d_sensor_cb_t)
    end

    BSP->>SA: sensor_analog_deinit()
    SA->>ADC: adc_oneshot_del_unit(adc_handle)
    SA->>SA: _is_initialized = false · _adc_handle = NULL
```

---

## 7. Zusammenspiel der Komponenten

```mermaid
graph LR
    subgraph "Bausystem"
        CM["cmake/features.cmake<br/>SENSOR_ANALOG ON<br/>→ ESP3D_SENSOR_ANALOG_FEATURE"]
        SC["cmake/sanity_check.cmake<br/>Genau ein Sensortyp"]
    end

    subgraph "Driver Layer (C)"
        SA["sensor_analog<br/>hardware/common/drivers/sensor_analog/"]
        LOG["esp3d_log<br/>components/esp3d_log/"]
        ADCIDF["esp_adc<br/>(in ESP-IDF integriert)"]
    end

    subgraph "Application Layer (C++)"
        ESP3DS["ESP3DSensor<br/>main/modules/sensors/esp3d_sensor.cpp"]
        CMD210["[ESP210]-Befehl<br/>main/core/commands/esp210.cpp"]
        NVS["NVS: esp3d_sensor_interval<br/>über ESP3DSettings"]
    end

    CM --> SA
    SC --> CM
    SA --> LOG
    SA --> ADCIDF
    ESP3DS -->|"#if ESP3D_SENSOR_ANALOG_FEATURE"| SA
    CMD210 --> ESP3DS
    NVS --> ESP3DS
```

`sensor_analog` hat **keine Abhängigkeit** von LVGL, FreeRTOS-Tasks, Netzwerkdiensten oder dem ESP3DValues-Observable-System. Es ist ein reiner C-Treiber mit statischem Speicher, der aus jedem Kontext aufgerufen werden kann, ohne die Nebenläufigkeitsbeschränkungen von LVGL zu gefährden.

---

## 8. Integration: ESP3DSensor-Fassade

`sensor_analog` wird ausschließlich über die C++-Fassade `ESP3DSensor` in `main/modules/sensors/` verwendet. Die vollständige Architektur der Fassade — Polling-Modell, Integrationsstatus von `ESP3DValues`, Befehle `[ESP210]`/`[ESP420]` und der mDNS-TXT-Datensatz `sensor` — finden Sie in **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)**.

Der relevante Compile-time-Zweig in `esp3d_sensor.cpp`:

```cpp
// Simplified from esp3d_sensor.cpp — doRead()
#if defined(ESP3D_SENSOR_ANALOG_FEATURE)
    sensor_analog_data_t d;
    esp_err_t ret = sensor_analog_read(&d);
    if (ret == ESP_OK && d.valid) {
        _data.analog       = d.value;
        _data.analog_valid = true;
    }
    return ret;
```

Die Fassade normalisiert das Ergebnis in eine einheitliche `ESP3DSensorData`-Struktur. `getDataString()` formatiert es anschließend in Zeichenketten wie `"12.3[V]"` für `[ESP210]`- und `[ESP420]`-Antworten.

> **Keine `ESP3DValues`-Integration.** Anders als bei WiFi-Status oder Positionsdaten werden Sensorwerte nicht in das beobachtbare Wertesystem gepusht. Derzeit registriert keine LVGL-Ansicht Sensordaten. Eine Kachel in der UI hinzuzufügen würde einen neuen `ESP3DValuesIndex`-Eintrag erfordern — diese Verdrahtung existiert heute nicht.

---

## 9. `sensor_analog` vs `phy_potentiometer`

Beide Treiber verwenden `esp_adc/adc_oneshot.h`, um einen analogen GPIO-Pin auszulesen. Es handelt sich um **unabhängige Treiber**, die unterschiedlichen Zwecken dienen und unterschiedliche Verwender haben.

```mermaid
graph LR
    subgraph "sensor_analog - Umweltsensor"
        SA1[Einzelne Einmalmessung]
        SA2[Optionale Konvertierungsfunktion]
        SA3[Keine Filterung]
        SA4[Keine ADC-Kalibrierung]
        SA5[Einheitenzeichen für die Anzeige]
        SA6[Konsument: ESP3DSensor / ESP210]
    end

    subgraph "phy_potentiometer - UI-Eingabegerät"
        PP1[1-3 Messwerte pro Abfrage]
        PP2[Gleitender Mittelwertfilter über 5 Messwerte]
        PP3["ADC-Kalibrierung (Geradenanpassung / Kurvenanpassung pro Chip)"]
        PP4[Adaptiver Änderungsschwellwert: 8-15 ADC-Einheiten]
        PP5[Inaktivitätserkennung: 2-s-Fenster]
        PP6[Verbraucher: LVGL potentiometer_read_cb]
        PP7[Sendet LV_EVENT_POTENTIOMETER_CHANGED]
    end
```

| Kriterium | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Primäre Verwendung** | Allgemeine Sensoren: Temperatur, Spannung, Licht | Physischer Drehregler für Vorschub-/Geschwindigkeits-Override |
| **Filterung** | Keine | Gleitender Mittelwert (5 Messwerte) + adaptiver Schwellwert |
| **ADC-Kalibrierung** | Keine | `adc_cali_scheme` — lineare Anpassung (ESP32) oder Kurvenanpassung (ESP32-S3) |
| **Ausgabetyp** | `float` physikalischer Wert + roher int-Wert | Gefilterter roher ADC-Ganzzahlwert (0–4095) |
| **Verwender** | `ESP3DSensor`-Fassade | LVGL `lv_indev_t` (potentiometer_read_cb) |
| **Board** | Beliebig (wenn `SENSOR_ANALOG` ON) | `pibot_pendant_v1_0` |
| **Aktivierungsbedingung** | `SENSOR_ANALOG` (derzeit überall OFF) | Immer ON für das pibot_pendant_v1_0 BSP |
| **Speicherort** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |

> **Wichtig:** `potentiometer_read_cb` in `boards/pibot_pendant_v1_0/components/bsp/board_init.c` ruft `phy_potentiometer_read()` auf, **nicht** `sensor_analog_read()`. Die beiden Treiber teilen sich keinen Zustand.

---

## 10. Einbindung in den Build und Feature-Flags

```mermaid
flowchart TD
    A["Board-CMakeLists.txt<br/>OPTION(SENSOR_SERVICE OFF)<br/>OPTION(SENSOR_ANALOG OFF)"]
    B["cmake/features.cmake"]
    C["#define ESP3D_SENSOR_FEATURE<br/>#define ESP3D_SENSOR_ANALOG_FEATURE"]
    D["Komponente vom Build ausgeschlossen<br/>(features.cmake Zeilen 242-256)"]
    E["cmake/sanity_check.cmake<br/>Genau EINE von SENSOR_DHT /<br/>SENSOR_BMP280 / SENSOR_ANALOG muss ON sein"]
    F["main/CMakeLists.txt<br/>modules/sensors/ eingebunden"]
    G["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE"]
    H["sensor_analog.c"]

    A -->|cmake konfigurieren| B
    B -->|"SENSOR_SERVICE ON + SENSOR_ANALOG ON"| C
    B -->|"SENSOR_ANALOG OFF"| D
    C --> E
    C --> F
    F --> G
    G --> H
```

| CMake-Flag | Wirkung |
|---|---|
| `SENSOR_SERVICE OFF` *(Standard für alle Boards)* | Gesamtes Sensorsubsystem ausgeschlossen; `sensor_analog` wird nicht kompiliert |
| `SENSOR_SERVICE ON` + `SENSOR_ANALOG ON` | Komponente `sensor_analog` eingebunden; `ESP3D_SENSOR_ANALOG_FEATURE` definiert |
| Mehrere Sensor-Typ-Flags gleichzeitig `ON` | Build-Fehler, ausgelöst durch `cmake/sanity_check.cmake` in den Zeilen 186–201 |

**Abfrageintervall von NVS:** `esp3d_sensor_interval` (Standard 30 000 ms, definiert in `main/core/includes/esp3d_settings_defs.inc` in den Zeilen 717–722). Live über `[ESP401]` einstellbar, ohne erneutes Flashen.

---

## 11. Einschränkungen des ESP32

### Einzelne statische Instanz

`sensor_analog.c` verwendet drei statische Variablen auf Modulebene:

```c
static sensor_analog_config_t _config;
static bool _is_initialized = false;
static adc_oneshot_unit_handle_t _adc_handle = NULL;
```

**Pro Binärdatei kann nur ein analoger Sensorkanal aktiv sein.** Dies wird durch das Buildsystem (genau ein Sensortyp pro Build) und durch die idempotente Initialisierungssicherung zusätzlich sichergestellt.

### ADC2-/WiFi-Konflikt

Der ADC2 des ESP32 wird mit dem HF-Hardwarepfad des WiFi geteilt und **kann nicht zuverlässig verwendet werden, solange WiFi aktiv ist**. Wählen Sie bei aktiviertem WiFi immer `ADC_UNIT_1` in `sensor_analog_config_t`.

### Keine Heap-Allokierung

`sensor_analog_configure()` verwendet nur lokal auf dem Stack liegende ESP-IDF-Konfigurationsstrukturen. Die einzige persistente Ressource (`_adc_handle`) ist ein undurchsichtiger Pointer in den internen ADC-Treiberpool von ESP-IDF — im Treiber selbst wird kein `malloc()` aufgerufen. Damit wird die Vorgabe des Projekts erfüllt, in Hardware-Treibern keine dynamische Speicherallokierung zu verwenden.

### Threadsicherheit

Es **gibt keinen Mutex**, der `_is_initialized`, `_adc_handle` oder `_config` schützt. Der Treiber geht davon aus:

1. `sensor_analog_configure()` wird einmalig bei der Board-Initialisierung aufgerufen, bevor die FreeRTOS-Tasks starten, die `sensor_analog_read()` aufrufen.
2. `sensor_analog_read()` wird nur aus einem einzigen Kontext aufgerufen (aus der Netzwerk-Tick-Schleife, die `ESP3DSensor::handle()` antreibt).
3. `sensor_analog_deinit()` wird nur während einer kontrollierten Shutdown-Sequenz aufgerufen, niemals gleichzeitig mit `sensor_analog_read()`.

Sollte gleichzeitiger Zugriff erforderlich werden, fügen Sie an den Aufrufstellen einen Spinlock `portMUX_TYPE` hinzu — ändern Sie nicht den Treiber selbst.

---

## 12. Verwendungsbeispiel

```c
#include "sensor_analog.h"

// ── Converter function ────────────────────────────────────────────────────────
// 12-bit ADC (0–4095), ADC_ATTEN_DB_12 (0–3.1 V), 3.3 V supply
// NTC voltage divider, simplified linear fit:
static float ntc_to_celsius(int raw) {
    float voltage = raw * (3.3f / 4095.0f);
    return (voltage - 0.5f) * 100.0f;  // Example only — replace with real curve
}

// ── Board init (called once, before tasks start) ──────────────────────────────
void board_init_temperature_sensor(void) {
    sensor_analog_config_t cfg = {
        .adc_unit     = ADC_UNIT_1,
        .adc_channel  = ADC_CHANNEL_6,    // GPIO34 on ESP32
        .adc_atten    = ADC_ATTEN_DB_12,  // Covers 0–3.1 V
        .adc_bitwidth = ADC_BITWIDTH_12,  // 0–4095 range
        .converter    = ntc_to_celsius,
        .unit         = "C",
    };

    esp_err_t ret = sensor_analog_configure(&cfg);
    if (ret != ESP_OK) {
        esp3d_log_e("Temperature sensor init failed: %d", ret);
    }
}

// ── Polling read (called from ESP3DSensor::doRead() on the polling interval) ──
void read_temperature_sensor(void) {
    sensor_analog_data_t data;
    esp_err_t ret = sensor_analog_read(&data);
    if (ret == ESP_OK && data.valid) {
        esp3d_log("Temperature: %.1f [%s]  raw=%d",
                  data.value,
                  sensor_analog_get_unit(),
                  data.raw);
    } else {
        esp3d_log_e("Temperature read error: %d", ret);
    }
}
```

---

## 13. Wichtige Dateien

| Datei | Rolle |
|---|---|
| `hardware/common/drivers/sensor_analog/sensor_analog_config.h` | `sensor_analog_config_t`, `sensor_analog_data_t`, `sensor_analog_converter_fn_t` |
| `hardware/common/drivers/sensor_analog/sensor_analog.h` | Öffentliche API (`configure`, `read`, `get_unit`, `deinit`) |
| `hardware/common/drivers/sensor_analog/sensor_analog.c` | Implementierung — statische Einzelinstanz, ADC-Oneshot |
| `hardware/common/drivers/sensor_analog/CMakeLists.txt` | IDF-Komponente; erfordert `esp3d_log`, `esp_adc` |
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor`-Fassade; ruft `sensor_analog_configure()` und `sensor_analog_read()` auf |
| `cmake/features.cmake` | Ordnet das Flag `SENSOR_ANALOG` → `ESP3D_SENSOR_ANALOG_FEATURE` zu; schließt die Komponente aus, wenn OFF |
| `cmake/sanity_check.cmake` | Erzwingt genau einen Sensortreiber pro Build (Zeilen 186–201) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — Abfrageintervall des Sensors lesen/setzen, aktuellen Messwert abrufen |
| `main/core/includes/esp3d_settings_defs.inc` | NVS-Definition von `esp3d_sensor_interval` (Zeilen 717–722, Standard 30 000 ms) |
| `hardware/common/drivers/phy_potentiometer/phy_potentiometer.c` | Separater Drehgeber-Treiber — **nicht verwandt** mit `sensor_analog` |

---

## 14. Verwandte Dokumentation

- **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)** — `ESP3DSensor`-Fassade, alle drei Sensortreibertypen, Abfragemodell, `[ESP210]`/`[ESP420]`-Befehle, mDNS-`sensor`-TXT-Datensatz und Integrationsstatus von `ESP3DValues`.
- **[esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)** — Makro-Ebenen von `esp3d_log` / `esp3d_log_e` und Backend-Konfiguration, die in diesem Treiber durchgängig verwendet werden.
- **[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)** — Einschränkungen durch Heap-Fragmentierung, die für alle ESP32-Hardwaretreiber relevant sind.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — Virtuelle LVGL-Tastatur und Eingabeverarbeitung (Konsument von `phy_potentiometer`, nicht von `sensor_analog`).
- **[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)** — Architektur der SPI-/I80-/RGB-Panel-Treiber zur Einordnung der breiteren BSP-Treiberebene.
