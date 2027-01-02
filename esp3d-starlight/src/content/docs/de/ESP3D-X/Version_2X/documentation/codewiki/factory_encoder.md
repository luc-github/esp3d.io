---
title: "factory_encoder"
---

# factory_encoder

## Übersicht

`factory_encoder` ist der Drehgebertreiber, der ausschließlich innerhalb der Factory-Anwendung verwendet wird. Er stellt eine minimale, interruptfreie Implementierung der Quadraturdekodierung über die ESP-IDF-Peripherie **PCNT** (Pulse Counter) bereit.

Der Treiber stellt genau zwei Funktionen bereit — `encoder_init()` und `encoder_read()` — und wird direkt aus der Hauptschleife der Factory-App abgefragt. Es gibt keine ISRs, keine FreeRTOS-Warteschlangen und keine Callbacks; das Design wird für den Factory-Kontext bewusst so einfach wie möglich gehalten, wo ein Abfrageintervall von ~100 ms völlig ausreicht.

Dieselbe Implementierung wird wörtlich für jedes unterstützte Board verwendet. Eine Compile-Time-Prüfung (`GPIO_IS_VALID_GPIO`) erlaubt es, dieselbe Binärdatei auf Boards laufen zu lassen, die keinen physischen Encoder haben: `encoder_init()` gibt sofort `ESP_OK` zurück und `encoder_read()` gibt immer 0 zurück.

---

## Position im System

`factory_encoder` befindet sich in der Schicht [Factory-Anwendung & Bootloader](factory_app.md). Es ist ein Hardware-Eingabetreiber auf gleicher Ebene wie [factory_buttons](factory_buttons.md) und [factory_touch](factory_touch.md). Alle drei werden von `factory_input_dispatch` in `main.c` verwendet, um einheitliche Navigationsereignisse für das Menüsystem zu erzeugen.

```mermaid
graph TD
    FA["factory_app<br/>(main.c)"]
    FID["factory_input_dispatch<br/>(dispatch_button / touch_hint_hit_test)"]
    FMS["factory_menu_system<br/>(menu_move / menu_select)"]
    FE["factory_encoder<br/>encoder_init / encoder_read"]
    FB["factory_buttons<br/>button_is_pressed / button_wait_press"]
    FT["factory_touch<br/>touch_init / touch_read"]

    FA --> FID
    FID --> FMS
    FE -->|Klicks| FID
    FB -->|gedrückt| FID
    FT -->|x,y| FID
```

Auf der Hardware-Ebene ist der Encoder-Treiber der Factory-Version eine vereinfachte Entsprechung des produktiven [bsp_physical_inputs](bsp_physical_inputs.md)-Treibers `phy_encoder`. Der produktive Treiber ergänzt Callback-Unterstützung (`encoder_pcnt_on_reach`) und die Verfolgung der kumulativen Schritte (`phy_encoder_get_total_steps`); der Factory-Treiber verzichtet auf diese Funktionen, um das Factory-Binary klein und übersichtlich zu halten.

---

## Unterstützte Boards

Das Modul `factory_encoder` wird für die folgenden Boards instanziiert (eine `encoder.c` pro Board-Verzeichnis). Alle Dateien enthalten eine identische Implementierung; nur die Pin-Konstanten in `hw_config.h` unterscheiden sich.

| Board | Quelldatei |
|---|---|
| esp32_3248s035c | `boards/esp32_3248s035c/Factory/main/encoder.c` |
| esp32_3248s035r | `boards/esp32_3248s035r/Factory/main/encoder.c` |
| esp32s3_4827s043c | `boards/esp32s3_4827s043c/Factory/main/encoder.c` |
| esp32s3_8048_touch_lcd_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/encoder.c` |
| esp32s3_8048s043c | `boards/esp32s3_8048s043c/Factory/main/encoder.c` |
| esp32s3_8048s050c | `boards/esp32s3_8048s050c/Factory/main/encoder.c` |

Board-spezifische Pin-Zuweisungen werden über `hw_config.h` eingebunden (`ENCODER_A_PIN`, `ENCODER_B_PIN`). Boards ohne physischen Encoder definieren diese Konstanten als `GPIO_NUM_NC`.

---

## Architektur

### Statischer Zustand

```c
static pcnt_unit_handle_t s_pcnt_unit = NULL;  // PCNT unit handle
static bool s_initialized = false;              // guard for encoder_read()
```

Der gesamte Zustand ist file-statisch und modul-lokal. Es gibt keine gemeinsame Datenstruktur und keinen Synchronisationsaufwand — angemessen für eine Factory-Anwendung mit nur einem Thread.

### PCNT-Konfiguration

Der Treiber konfiguriert eine PCNT-Einheit mit zwei Kanälen, um eine Standard-Quadraturdekodierung durchzuführen:

```mermaid
flowchart LR
    subgraph Encoder_Hardware["Encoder-Hardware"]
        A["Signal A<br/>(ENCODER_A_PIN)"]
        B["Signal B<br/>(ENCODER_B_PIN)"]
    end

    subgraph PCNT_Unit["PCNT-Einheit  (Grenzen ±1000)"]
        CHA["Kanal A<br/>Flanke=A_PIN, Pegel=B_PIN"]
        CHB["Kanal B<br/>Flanke=B_PIN, Pegel=A_PIN"]
        CTR["Zählregister"]
    end

    A -->|Flankensignal| CHA
    B -->|Pegelsignal| CHA
    B -->|Flankensignal| CHB
    A -->|Pegelsignal| CHB
    CHA -->|±1| CTR
    CHB -->|±1| CTR
```

**Flankenaktionen von Kanal A:**
- Positive Flanke an A → DECREASE (CW-Bewegung)
- Negative Flanke an A → INCREASE

**Pegelaktionen von Kanal A:**
- B high → KEEP (aktuelle Aktion beibehalten)
- B low  → INVERSE (aktuelle Aktion umkehren)

**Flankenaktionen von Kanal B:**
- Positive Flanke an B → INCREASE
- Negative Flanke an B → DECREASE

**Pegelaktionen von Kanal B:**
- A high → KEEP (aktuelle Aktion beibehalten)
- A low  → INVERSE (aktuelle Aktion umkehren)

Dadurch entsteht die Standard-Tabelle der Quadraturdekodierung: vier Zählerübergänge pro vollständigem mechanischem Zyklus, einer pro Flanke an einem der beiden Signale. In Kombination mit `PULSES_PER_DETENT = 4` liefert die resultierende ganzzahlige Division bei einem Standard-Encoder mit 4 Impulsen pro Zyklus genau einen Klick pro mechanische Rastung.

### Glitch-Filter

An der PCNT-Einheit wird ein Hardware-Glitch-Filter von 1000 ns angewendet:

```c
pcnt_glitch_filter_config_t filt = { .max_glitch_ns = 1000 };
pcnt_unit_set_glitch_filter(s_pcnt_unit, &filt);
```

Dieser Wert ist absichtlich identisch mit der Einstellung, die der produktive `phy_encoder`-Treiber verwendet, um über den gesamten Firmware-Lebenszyklus hinweg ein konsistentes Debounce-Verhalten sicherzustellen.

---

## API

### `encoder_init()`

```c
esp_err_t encoder_init(void);
```

**Verantwortung**: Konfiguriert die PCNT-Einheit, wendet den Glitch-Filter an, konfiguriert die Quadratur-Decod-Aktionen auf beiden Kanälen, aktiviert die internen Pull-ups und startet den Zähler.

**Ablauf**:

```mermaid
flowchart TD
    START([encoder_init aufgerufen]) --> CHK{"GPIO_IS_VALID_GPIO\nA_PIN und B_PIN?"}
    CHK -- Nein --> SKIP["Log: kein Encoder an diesem Board\nreturn ESP_OK\ns_initialized bleibt false"]
    CHK -- Ja --> UNIT["pcnt_new_unit\n(Grenzen ±1000)"]
    UNIT --> FILT["pcnt_unit_set_glitch_filter\n(1000 ns)"]
    FILT --> CHA["pcnt_new_channel A\nedge=A_PIN, level=B_PIN"]
    CHA --> CHB["pcnt_new_channel B\nedge=B_PIN, level=A_PIN"]
    CHB --> EDGE["Flanken- und Pegelaktionen setzen\n(Tabelle zur Quadratur-Dekodierung)"]
    EDGE --> PULL["gpio_set_pull_mode\nPULLUP_ONLY für A und B"]
    PULL --> EN["pcnt_unit_enable\npcnt_unit_clear_count\npcnt_unit_start"]
    EN --> DONE["s_initialized = true\nreturn ESP_OK"]
```

**Hinweise**:
- Alle ESP-IDF-Aufrufe verwenden `ESP_ERROR_CHECK` — jeder Hardware-Fehler bricht mit einem Panic ab. Das ist angemessen für eine Factory-Testumgebung, in der ein falsch konfiguriertes Board sofort sichtbar sein muss.
- Die internen Pull-ups sind aktiviert, weil keines der unterstützten Boards externe Pull-up-Widerstände an den Encoder-Signalleitungen vorsieht.
- Das Flag `s_initialized` verhindert, dass `encoder_read()` `pcnt_unit_get_count()` mit einem NULL-Handle auf Boards ohne Encoder aufruft.

**Rückgabewert**: `esp_err_t` — im Normalbetrieb immer `ESP_OK` (Hardware-Fehler führen über `ESP_ERROR_CHECK` zu einem Panic).

---

### `encoder_read()`

```c
int encoder_read(void);
```

**Verantwortung**: Gibt die Anzahl der seit dem letzten Aufruf angefallenen Rastklicks zurück und setzt den Zähler anschließend zurück.

**Ablauf**:

```mermaid
flowchart TD
    START([encoder_read aufgerufen]) --> CHK{s_initialized?}
    CHK -- Nein --> RET0[return 0]
    CHK -- Ja --> GET["pcnt_unit_get_count → count"]
    GET --> DIV["clicks = count / PULSES_PER_DETENT"]
    DIV --> NZ{clicks != 0?}
    NZ -- Nein --> RETC[return 0]
    NZ -- Ja --> CLR["pcnt_unit_clear_count\n(Restpulse werden verworfen)"]
    CLR --> LOG["ESP_LOGV: pulses=X clicks=Y"]
    LOG --> RETV[return clicks]
```

**Rückgabewert**: Ganzzahlige Anzahl der Rastklicks seit dem letzten Lesevorgang mit einem Wert ungleich null.
- Positiv → Drehung im Uhrzeigersinn
- Negativ → Drehung gegen den Uhrzeigersinn
- 0 → keine Bewegung erkannt oder auf diesem Board ist kein Encoder vorhanden

**Umgang mit dem Rest**: Nach dem Dividieren der rohen Pulszahl durch `PULSES_PER_DETENT` werden etwaige Restpulse verworfen, wenn der Zähler gelöscht wird. Auf diese Weise wird eine Drift bei der Akkumulation im Laufe der Zeit verhindert. Bei einer Abfrage alle 100 ms ist die Wahrscheinlichkeit, dass ein übersehener Rest einen sichtbaren Navigationsfehler verursacht, vernachlässigbar — eine teilweise mechanische Rastung schließt sich bei normaler Handdrehgeschwindigkeit zwischen zwei Abfragen nie ab.

---

## Datenfluss

```mermaid
sequenceDiagram
    participant HW as Encoder-Hardware
    participant PCNT as ESP-IDF-PCNT-Treiber
    participant ENC as factory_encoder
    participant ML as Factory-Hauptschleife

    HW->>PCNT: A/B-Signalkanten (Hardware, kontinuierlich)
    PCNT->>PCNT: Inkrementieren/Dekrementieren des Zählregisters

    ML->>ENC: encoder_read()
    ENC->>PCNT: pcnt_unit_get_count()
    PCNT-->>ENC: Rohzählerstand (z. B. 8)
    ENC->>ENC: Klicks = 8 / 4 = 2
    ENC->>PCNT: pcnt_unit_clear_count()
    ENC-->>ML: 2 (zwei Rastungen im Uhrzeigersinn)

    ML->>ML: dispatch_button / menu_move(+2)
```

---

## Integration in die Factory-Anwendung

`encoder_init()` wird einmalig beim Start von `app_main()` aufgerufen, zusammen mit `buttons_init()`, `buzzer_init()` und `touch_init()`. Ab diesem Zeitpunkt fragt die Hauptschleife der Factory-Anwendung `encoder_read()` in jeder Iteration (~100 ms) ab und gibt das Ergebnis an `dispatch_button()` in `factory_input_dispatch` weiter.

```mermaid
sequenceDiagram
    participant AM as app_main
    participant ENC as encoder_init
    participant BT as buttons_init
    participant ML as Hauptschleife
    participant ER as encoder_read
    participant DB as dispatch_button
    participant MM as menu_move

    AM->>ENC: encoder_init()
    AM->>BT: buttons_init()
    AM->>ML: Abfrageschleife betreten

    loop Alle 100ms
        ML->>ER: encoder_read()
        ER-->>ML: Klicks
        ML->>DB: dispatch_button(clicks, ...)
        DB->>MM: menu_move(clicks)
    end
```

Der Encoder liefert die primäre Navigationseingabe auf Boards, die einen physischen Drehgeber enthalten. Auf Boards ohne einen solchen (z. B. Panels mit reiner Touch-Bedienung) gibt `encoder_read()` stillschweigend 0 zurück und die gesamte Navigation erfolgt ausschließlich über Touch und Tasten.

---

## Wichtige Konstanten und Abstimmwerte

| Konstante | Wert | Definiert in | Zweck |
|---|---|---|---|
| `PULSES_PER_DETENT` | `4` | `encoder.c` | Rohe PCNT-Impulse pro mechanischer Rastung. Erhöhen, wenn sich die Drehung zu empfindlich anfühlt; verringern, wenn sie zu träge ist. |
| `high_limit` | `1000` | `encoder_init()` | Obere Grenze des PCNT-Zählers — verhindert einen Hardware-Überlauf zwischen den Abfragen. |
| `low_limit` | `-1000` | `encoder_init()` | Untere Grenze des PCNT-Zählers. |
| `max_glitch_ns` | `1000` | `encoder_init()` | Hardware-Entprellfenster in Nanosekunden. Entspricht der Einstellung der Produktions-Firmware. |
| `ENCODER_A_PIN` | boardspezifisch | `hw_config.h` | GPIO-Nummer für das Encoder-Signal A. Auf `GPIO_NUM_NC` setzen, wenn sich kein Encoder auf dem Board befindet. |
| `ENCODER_B_PIN` | boardspezifisch | `hw_config.h` | GPIO-Nummer für das Encoder-Signal B. Auf `GPIO_NUM_NC` setzen, wenn sich kein Encoder auf dem Board befindet. |

---

## Beziehung zum Produktions-Encoder-Treiber

Der Factory-Encoder-Treiber und der Produktions-BSP-Encoder-Treiber (`phy_encoder`) sind parallele, aber unabhängige Implementierungen, die auf dieselbe ESP-IDF-PCNT-Peripherie zurückgreifen:

| Funktion | `factory_encoder` | `bsp_physical_inputs` / `phy_encoder` |
|---|---|---|
| Peripherie | PCNT | PCNT |
| Quadraturdekodierung (2 Kanäle) | ✅ | ✅ |
| Glitchfilter (1000 ns) | ✅ | ✅ |
| Absicherung bei fehlendem Board (`GPIO_NUM_NC`) | ✅ | ✅ |
| ISR-/Reach-Callback | ❌ | ✅ `encoder_pcnt_on_reach` |
| Kumulative Schritterfassung | ❌ | ✅ `phy_encoder_get_total_steps` |
| Konfigurationsstruktur (`phy_encoder_config_t`) | ❌ (nur Pin-Konstanten) | ✅ |
| Deinitialisierung | ❌ | ✅ `phy_encoder_deinit` |

Der Factory-Treiber verzichtet bewusst auf Funktionen, die er nicht benötigt. Die Factory-Anwendung ist nur kurzlebig (wird einmalig für die Hardware-Validierung und das Flashen ausgeführt), daher würden Deinitialisierung und interruptgesteuerte Akkumulation nur Komplexität ohne Nutzen hinzufügen.

---

## Protokollierung

Dieses Modul folgt der Factory-Protokollierungs-Konvention, die von [factory_logging](factory_logging.md) (`factory_log.h`) bereitgestellt wird:

| Makro | Ebene | Auslöser |
|---|---|---|
| `FACTORY_LOGD` | Debug | `encoder_init()`: Meldung zum Überspringen bei fehlendem Board und Zusammenfassung der erfolgreichen Initialisierung mit Pin-Nummern und Impulsrate. |
| `ESP_LOGV` | Verbose | `encoder_read()`: Trace pro Lesevorgang mit roher Impulszahl und berechnetem Click-Wert. |

Die Verbose-Ausgabe (`ESP_LOGV`) ist in normalen Builds unterdrückt. Um rohe Impulsdaten beim Debuggen der Encoder-Empfindlichkeit auf einem neuen Board zu beobachten, mit `CONFIG_LOG_DEFAULT_LEVEL_VERBOSE` bauen oder den Log-Aufruf vorübergehend auf `ESP_LOGD` anheben.

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [factory_app](factory_app.md) | Übergeordnete Anwendung; besitzt `app_main()` und die Polling-Hauptschleife, die beide API-Funktionen aufruft. |
| [factory_buttons](factory_buttons.md) | Schwester-Eingabetreiber; physische Taster, die in denselben `dispatch_button()`-Pfad eingespeist werden. |
| [factory_touch](factory_touch.md) | Schwester-Eingabetreiber; kapazitives/widerstandsfähiges Touchpanel, das ebenfalls in `dispatch_button()` zusammengeführt wird. |
| [factory_logging](factory_logging.md) | Stellt das Makro `FACTORY_LOGD` und den Helfer zur Unterdrückung von Ausgaben im SD-Stack bereit, der in allen Factory-Treibern verwendet wird. |
| [bsp_physical_inputs](bsp_physical_inputs.md) | Gegenstück in der Produktions-Firmware (`phy_encoder`); vollwertiger Encoder-Treiber mit Callbacks und Deinitialisierung. |
