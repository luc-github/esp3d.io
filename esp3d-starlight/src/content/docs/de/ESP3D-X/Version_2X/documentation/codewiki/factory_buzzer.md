---
title: "factory_buzzer"
---

# factory_buzzer

Das Modul `factory_buzzer` ist ein minimaler, synchroner Buzzer-Treiber, der ausschließlich innerhalb der **Factory Application** verwendet wird. Es liefert eine einfache Audio-Rückmeldung — einen einzelnen kurzen Piepton — während des Factory-Tests, beim Flashen der Firmware und bei OTA-Vorgängen, und zwar mit einer per Bit-Banging erzeugten Rechteckwellen-Technik, die weder eine LEDC/PWM-Peripherie noch eine FreeRTOS-Infrastruktur benötigt.

> **Geltungsbereich:** Dieses Modul behandelt nur den Buzzer auf Factory-App-Ebene. Die vollwertige Buzzer-Firmware des Handbediengeräts (LEDC-PWM + FreeRTOS-Task + Tonsequenzen) finden Sie unter [bsp_buzzer](bsp_buzzer.md).

---

## Architekturübersicht

`factory_buzzer` ist einer von mehreren Board-spezifischen Hardware-Treibern, die die dünne Hardware-Abstraktionsschicht der Factory Application bilden. Es steht neben `factory_buttons`, `factory_encoder`, `factory_touch` und `factory_lcd_drivers` als direktes untergeordnetes Element von `factory_app`.

```mermaid
graph TD
    FA[Factory-Anwendung]
    FA --> FC[factory_core<br/><i>app_main · Menüs · Update-Aktionen</i>]
    FA --> FG[factory_graphics<br/><i>gfx_* · snap_*</i>]
    FA --> FB[factory_buttons<br/><i>buttons_init · button_is_pressed</i>]
    FA --> FBZ[factory_buzzer<br/><i>buzzer_init · buzzer_beep_short</i>]
    FA --> FE[factory_encoder<br/><i>encoder_init · encoder_read</i>]
    FA --> FT[factory_touch<br/><i>touch_init · touch_read</i>]
    FA --> FL[factory_lcd_drivers<br/><i>st7796_* · st7262_* · ili9341_*</i>]
    FA --> FS[factory_sdcard<br/><i>sdcard_mount · sdcard_unmount</i>]
    FA --> FBT[custom_bootloader<br/><i>nur für PiBot · Pieptöne vor der App</i>]

    style FBZ fill:#f0a040,stroke:#c07010,color:#000
```

---

## Designphilosophie

Der Factory-Buzzer ist bewusst minimal gehalten. Die Factory-Anwendung läuft, bevor die Haupt-Firmware aktiv ist, und muss in einer abgespeckten Umgebung arbeiten — ohne Abhängigkeit vom RTOS-Scheduler, ohne Heap-Druck, ohne LEDC-Timer-Setup. Der Bit-Bang-Ansatz erfüllt all diese Einschränkungen ohne Konfigurationsaufwand für Peripherie.

Die folgende Tabelle stellt ihn dem vollständigen `bsp_buzzer` gegenüber, den die Haupt-Firmware des Handbediengeräts verwendet:

| Aspekt | `factory_buzzer` | [`bsp_buzzer`](bsp_buzzer.md) (Hauptanwendung) |
|---|---|---|
| Signalerzeugung | Bit-Bang GPIO-Umschaltung | Hardware-PWM mit LEDC |
| Ausführungsmodell | Synchron / blockierend | FreeRTOS-Task + Warteschlange |
| Schnittstelle | Einfache C-Funktionen | C++-Klasse `Buzzer` |
| Tonsteuerung | Fest — 2700 Hz / 40 ms | Sequenzen `buzzer_tone_t[]` |
| Frequenzbereich | Ein einzelner fester Wert | Beliebiger `freq_hz` pro Ton |
| ESP-IDF-Abhängigkeiten | `driver/gpio.h`, `esp_rom_sys.h` | LEDC, FreeRTOS, Semaphore |
| Dynamische Speicherallokierung | Keine | `malloc` für den Ton-Array |
| Kontext | Factory-`app_main`-Task | Beliebiger FreeRTOS-Task |

---

## Board-Unterstützung

Das Modul wird einmal pro unterstütztem Board instanziiert. Die `hw_config.h` jedes Boards definiert `BUZZER_PIN` als die GPIO-Nummer, die dem Buzzer-Transducer zugewiesen ist.

Boards ohne physischen Buzzer setzen `BUZZER_PIN = GPIO_NUM_NC`. Alle Boards der ESP32-S3-Serie und die neueren ESP32-Varianten enthalten eine `GPIO_IS_VALID_GPIO()`-Absicherung, die auf solchen Boards stillschweigend nichts tut. `pibot_pendant_v1_0` ist eine ältere Variante, die vor dem Absicherungsmuster entstanden ist — ihr `BUZZER_PIN` ist immer ein echter GPIO, daher ist keine Absicherung nötig.

| Board | Physischer Buzzer | Absicherung `GPIO_IS_VALID_GPIO` |
|---|:---:|:---:|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✗ (Pin immer gültig) |

---

## Dateistruktur

Jedes Board liefert seine eigene Kopie von `buzzer.c` unter `boards/<board>/Factory/main/`. Die Implementierungen sind über alle abgesicherten Boards hinweg funktional identisch; die Pibot-Variante lässt lediglich die Absicherungen weg.

```
boards/
├── esp32_3248s035c/Factory/main/buzzer.c
├── esp32_3248s035r/Factory/main/buzzer.c
├── esp32s3_4827s043c/Factory/main/buzzer.c
├── esp32s3_8048_touch_lcd_7/Factory/main/buzzer.c
├── esp32s3_8048s043c/Factory/main/buzzer.c
├── esp32s3_8048s050c/Factory/main/buzzer.c
├── esp32s3_8048s070c/Factory/main/buzzer.c
├── esp32s3_bzm_tft35_gt911/Factory/main/buzzer.c
├── esp32s3_hmi43v3/Factory/main/buzzer.c
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/buzzer.c
└── pibot_pendant_v1_0/
    ├── Factory/main/buzzer.c                       ← factory app (no guard)
    └── Factory/custom_bootloader/hooks.c           ← bootloader-stage beeps
```

## API-Referenz

### `void buzzer_init(void)`

Konfiguriert `BUZZER_PIN` als Push-Pull-Ausgang und setzt diesen auf Low (tonlos).

- Wenn `BUZZER_PIN == GPIO_NUM_NC`, wird sofort zurückgegeben, ohne ein Register zu verändern.
- Einmal aus `app_main` aufzurufen, bevor ein Aufruf von `buzzer_beep_short` erfolgt.
- Verwendet `gpio_config()` über eine `gpio_config_t`-Struktur; der interne Helfer `pin_bit()` erstellt die Bitmaske auf sichere Weise.

### `void buzzer_beep_short(void)`

Gibt einen einzelnen kurzen Piepton über eine bit-manipulierte Rechteckwelle aus.

| Parameter | Wert | Ableitung |
|---|---|---|
| Frequenz | 2700 Hz | `BEEP_FREQ_HZ` |
| Dauer | 40 ms | `BEEP_DURATION_MS` |
| Halbperiode | ≈ 185 µs | `1 000 000 / (2 × 2700)` |
| Zyklenzahl | 108 | `(2700 × 40) / 1000` |

- Wenn `BUZZER_PIN == GPIO_NUM_NC`, wird sofort zurückgegeben.
- **Blockierend**: bindet den aufrufenden Task für ≈ 40 ms. In der Factory-Anwendung ist das akzeptabel — der Aufruf erfolgt aus `app_main`, bevor ein LVGL-Scheduler startet, und zu diesem Zeitpunkt gilt keine Echtzeitbedingung.

### `static uint64_t pin_bit(gpio_num_t pin)` *(intern)*

Gibt die 64-Bit-GPIO-Bitmaske zurück, die `gpio_config_t.pin_bit_mask` benötigt. Gibt `0` für ungültige (negative) Pins zurück und verhindert so ein undefiniertes Verhalten durch eine negative Shift-Anzahl innerhalb von `gpio_config()`.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

> Diese Hilfsfunktion taucht in der Variante `pibot_pendant_v1_0` nicht auf, weil dieses Board bedingungslos eine bekannte gültige GPIO-Nummer verschiebt.

---

## Signalzeiten

### Rechtecksignal (eine Periode)

```
          ← 185 µs →← 185 µs →
GPIO  ____|  HIGH   |   LOW   | HIGH ...
                                        × 108 cycles ≈ 40 ms total
```

### Aufrufsequenz

```mermaid
sequenceDiagram
    participant App  as Factory app_main
    participant BZ   as buzzer_beep_short()
    participant GPIO as ESP32-GPIO-Treiber

    App->>BZ: buzzer_beep_short()
    activate BZ
    loop 108 Zyklen (~40 ms insgesamt)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 1)
        Note over BZ: esp_rom_delay_us(185 µs)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
        Note over BZ: esp_rom_delay_us(185 µs)
    end
    BZ-->>App: return
    deactivate BZ
```

---

## Initialisierung und Verwendungsablauf

```mermaid
flowchart TD
    AM[app_main] --> BI[buzzer_init]
    AM --> OI[other hardware init\nbuttons · touch · display · encoder]

    BI --> GC{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC -- Nein  --> NOP1[return - keine Aktion]
    GC -- Ja --> GP[gpio_config push-pull output\nset level LOW]
    GP --> RDY[Buzzer bereit]

    RDY --> EV[Benutzeraktion / Aktualisierungsereignis]
    EV --> BS[buzzer_beep_short]
    BS --> GC2{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC2 -- Nein  --> NOP2[return - keine Aktion]
    GC2 -- Ja --> WV[108 Rechteckzyklen erzeugen\n≈ 40 ms bei 2700 Hz]
    WV --> DONE[return an Aufrufer]
```

---

## Benutzerdefinierte Bootloader-Variante (nur `pibot_pendant_v1_0`)

Das Board `pibot_pendant_v1_0` wird mit einer benutzerdefinierten ESP-IDF-Bootloader-Komponente (`Factory/custom_bootloader/hooks.c`) ausgeliefert, die eigene, unabhängige Buzzer-Primitiven enthält. Diese werden in der Bootloader-Phase ausgeführt — bevor das IDF-Anwendungsframework initialisiert wird — und können daher weder Code noch Peripherie mit der Factory-App-Schicht teilen.

Die Implementierung verwendet `gpio_ll_set_level()` (direkter Registerzugriff) anstelle von `gpio_set_level()`, um jede Abhängigkeit vom Treiberframework zu vermeiden.

### Buzzer-Funktionen in der Bootloader-Phase

| Funktion | Frequenz | Dauer | Zweck |
|---|---|---|---|
| `buzzer_tone(freq_hz, duration_ms)` | Konfigurierbar | Konfigurierbar | Allgemeine Bit-Bang-Primitive |
| `beep_short()` | 2700 Hz | 100 ms | Bestätigt das Drücken von BTN3 im Recovery-Modus |
| `beep_confirm()` | 2700 Hz + 3200 Hz | 150 ms + 150 ms | Bestätigt den erfolgreichen OTA-Reset |

### Boot-Ablauf im Recovery-Modus mit Buzzer-Feedback

```mermaid
flowchart TD
    BAI[bootloader_after_init] --> GI[GPIO-Initialisierung:\nBuzzer → Ausgang\nBTN3 → Eingang + Pull-up]
    GI --> W[100 ms warten - Pull-up stabilisiert sich]
    W --> BP{BTN3 gedrückt?}
    BP -- Nein  --> NB[Normaler Boot - kein Piepton]
    BP -- Ja --> BS[beep_short\n2700 Hz / 100 ms\nBestätigung]
    BS --> WR{Auf Loslassen von BTN3 warten\nmax. 5 s}
    WR -- Timeout --> NB
    WR -- Losgelassen --> BOE[backup_and_erase_otadata]
    BOE --> BC[beep_confirm\n2700 Hz + 3200 Hz\nErfolg]
    BC --> RST[Software-Reset\nWerkpartition startet]
```

> Die Bootloader-Variante ist bewusst in sich geschlossen. Sie nutzt dieselbe Definition von `BUZZER_PIN` über `hw_config.h`, wird jedoch als separate ESP-IDF-Bootloader-Komponente kompiliert und in das Bootloader-Image eingebunden, nicht in die Binärdatei der Factory-Anwendung.

---

## Komponentenabhängigkeiten

```mermaid
graph LR
    FBZ[factory_buzzer]
    HW[hw_config.h<br/><i>BUZZER_PIN</i>]
    GPIO[driver/gpio.h<br/><i>gpio_config · gpio_set_level</i>]
    ROM[esp_rom_sys.h<br/><i>esp_rom_delay_us</i>]

    FBZ --> HW
    FBZ --> GPIO
    FBZ --> ROM

    BSP[bsp_buzzer<br/><i>Hauptanwendung - von der Factory nicht verwendet</i>]
    style BSP fill:#cccccc,stroke:#999,color:#333,stroke-dasharray: 5 5
```

`factory_buzzer` ist ein Blatt-Treiber ohne Laufzeitabhängigkeiten zwischen den Modulen. Die einzige Laufzeitbeziehung besteht darin, dass `factory_core` in `app_main` an den Stellen zur Bestätigung von Aktionen `buzzer_beep_short()` aufruft.

---

## Beziehung zu anderen Modulen

| Modul | Beziehung |
|---|---|
| [bsp_buzzer](bsp_buzzer.md) | Buzzer der Hauptanwendung — LEDC + FreeRTOS; vollständig separates Teilsystem, im Factory-Kontext nicht verwendet |
| [factory_app](factory_app.md) | Elternmodul; `app_main` ruft beim Start `buzzer_init()` auf und `buzzer_beep_short()`, um Aktionen zu bestätigen |
| [factory_buttons](factory_buttons.md) | Geschwister-Treiber für die Eingabe; beide werden in `app_main` gemeinsam initialisiert |
| [factory_hardware_drivers](factory_app.md) | Geschwistergruppe mit dem entsprechenden Buzzer, den Buttons, dem Encoder und dem Touch für die Boardfamilie ESP32-S3 |
| [custom_bootloader](factory_app.md) | Nur `pibot_pendant_v1_0` — stellt einen unabhängigen Buzzer auf Registerebene für Wiederherstellungssignale vor dem Start der Anwendung bereit |
