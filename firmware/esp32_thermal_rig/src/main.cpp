// ============================================================================
// SerialGuard MCP — Physical ESP32 / ESP32-S3 Companion Firmware
// Synchronizes 1:1 with the SerialGuard Wokwi Digital Twin, uPlot Oscilloscope,
// xterm.js Terminal, and YAML Hardware Semantic Firewall over USB-UART (115200 8N1)
//
// Pinout:
//   GPIO 21 (SDA), GPIO 22 (SCL) -> SSD1306 128x64 I2C OLED (0x3C)
//   GPIO 18                      -> 4-Wire Cooling Fan PWM (25 kHz, 8-bit 0..255)
//   GPIO 19                      -> SG90 / MG996R Cooling/Relief Valve Servo (0..180 deg)
//   GPIO 23                      -> Main Power Relay Module (HIGH = ON, LOW = CUT)
//   GPIO 4  (INPUT_PULLUP)       -> Physical Hardware Write-Protect Slide Switch (LOW = LOCKED)
//   GPIO 5  (INPUT_PULLUP, ISR)  -> Physical Red Emergency-Stop Button (FALLING = LATCH ESTOP)
//   GPIO 34 (ADC1)               -> NTC 10K Thermistor Divider (auto-simulates if floating)
// ============================================================================

#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <ESP32Servo.h>

#define PIN_I2C_SDA       21
#define PIN_I2C_SCL       22
#define PIN_FAN_PWM       18
#define PIN_SERVO         19
#define PIN_RELAY         23
#define PIN_WP_SWITCH     4
#define PIN_ESTOP_BTN     5
#define PIN_NTC_ADC       34

#define PWM_CHANNEL       2
#define PWM_FREQ_HZ       25000
#define PWM_RES_BITS      8

Adafruit_SSD1306 oled(128, 64, &Wire, -1);
Servo valveServo;

static bool oledReady = false;
static volatile bool estopTriggeredISR = false;

static float temperatureC = 37.5f;
static float busVoltageV  = 12.02f;
static float busCurrentA  = 1.28f;
static float pressurePsi  = 42.0f;
static int   fanPwm       = 110;
static int   servoAngle   = 55;
static bool  relayOn      = true;
static bool  heaterOn     = true;
static bool  estopLatched = false;
static String customOledLine = "GUARD: ARMED";
static String rxLineBuffer = "";
static unsigned long lastTelemetryMs = 0;

void IRAM_ATTR onEstopInterrupt() {
  estopTriggeredISR = true;
}

uint8_t computeNmeaXor(const String &body) {
  uint8_t cs = 0;
  for (size_t i = 0; i < body.length(); i++) {
    cs ^= static_cast<uint8_t>(body[i]);
  }
  return cs;
}

bool isHardwareWriteProtected() {
  return digitalRead(PIN_WP_SWITCH) == LOW;
}

void refreshOledDisplay() {
  if (!oledReady) return;
  oled.clearDisplay();
  oled.setTextSize(1);
  oled.setTextColor(SSD1306_WHITE);

  oled.setCursor(0, 0);
  if (estopLatched) {
    oled.print("ESP32 !!ESTOP!!");
  } else {
    oled.printf("ESP32-S3 PWR:%s", relayOn ? "ON" : "OFF");
  }
  oled.drawFastHLine(0, 12, 128, SSD1306_WHITE);

  oled.setCursor(0, 16);
  oled.printf("T:%.2fC  V:%.2fV", temperatureC, busVoltageV);

  oled.setCursor(0, 28);
  oled.printf("PWM:%3d  SRV:%3dd", fanPwm, servoAngle);

  oled.setCursor(0, 40);
  oled.printf("WP:%s %s", isHardwareWriteProtected() ? "LOCK" : "OPEN", customOledLine.c_str());

  oled.drawRect(0, 55, 128, 7, SSD1306_WHITE);
  int barW = map(fanPwm, 0, 255, 0, 124);
  oled.fillRect(2, 57, barW, 3, SSD1306_WHITE);
  oled.display();
}

void applyActuators() {
  digitalWrite(PIN_RELAY, (relayOn && !estopLatched) ? HIGH : LOW);
  ledcWrite(PWM_CHANNEL, fanPwm);
  valveServo.write(constrain(servoAngle, 0, 180));
}

void emitNmeaTelemetry() {
  char body[196];
  snprintf(
    body,
    sizeof(body),
    "SGTLM,BOARD=ESP32-HW,T=%.2f,V=%.2f,I=%.2f,PWM=%d,SERVO=%d,PSI=%.1f,RELAY=%d,LOCK=%d,ESTOP=%d",
    temperatureC,
    busVoltageV,
    busCurrentA,
    fanPwm,
    servoAngle,
    pressurePsi,
    relayOn ? 1 : 0,
    isHardwareWriteProtected() ? 1 : 0,
    estopLatched ? 1 : 0
  );
  uint8_t cs = computeNmeaXor(String(body));
  Serial.printf("$%s*%02X\r\n", body, cs);
}

void handleCommand(String line) {
  line.trim();
  if (line.length() == 0) return;

  String upper = line;
  upper.toUpperCase();

  if (upper == "AT") {
    Serial.println("OK");
    return;
  }

  if (upper == "HELP" || upper == "?") {
    Serial.println("[OK] Commands: STATUS | SET PWM <0..255> | SET SERVO <0..180> | SET RELAY <0|1> | OLED <msg> | ESTOP | REBOOT");
    return;
  }

  if (upper == "STATUS") {
    Serial.printf(
      "[STATUS] {\"port\":\"ESP32-HW\",\"temperatureC\":%.2f,\"voltageV\":%.2f,\"fanPwm\":%d,\"servoAngle\":%d,\"relayOn\":%s,\"gpioWriteProtect\":%s,\"estopLatched\":%s}\r\n",
      temperatureC,
      busVoltageV,
      fanPwm,
      servoAngle,
      relayOn ? "true" : "false",
      isHardwareWriteProtected() ? "true" : "false",
      estopLatched ? "true" : "false"
    );
    return;
  }

  if (isHardwareWriteProtected() && (upper.startsWith("SET ") || upper == "ESTOP" || upper == "REBOOT")) {
    Serial.printf("[ERR:HW_WRITE_PROTECT] Physical GPIO4 Write-Protect switch is LOCKED! Rejected '%s'\r\n", line.c_str());
    return;
  }

  if (upper.startsWith("SET PWM ")) {
    fanPwm = constrain(upper.substring(8).toInt(), 0, 255);
    applyActuators();
    refreshOledDisplay();
    Serial.printf("[OK] PWM=%d/255 (Temp=%.2fC)\r\n", fanPwm, temperatureC);
    return;
  }

  if (upper.startsWith("SET SERVO ")) {
    servoAngle = constrain(upper.substring(10).toInt(), 0, 180);
    applyActuators();
    refreshOledDisplay();
    Serial.printf("[OK] SERVO=%d deg\r\n", servoAngle);
    return;
  }

  if (upper.startsWith("SET RELAY ")) {
    String arg = upper.substring(10);
    arg.trim();
    relayOn = (arg == "1" || arg == "ON");
    if (relayOn) estopLatched = false;
    applyActuators();
    refreshOledDisplay();
    Serial.printf("[OK] RELAY=%s\r\n", relayOn ? "ON" : "OFF");
    return;
  }

  if (upper.startsWith("OLED ")) {
    customOledLine = line.substring(5).substring(0, 12);
    refreshOledDisplay();
    Serial.printf("[OK] OLED updated: \"%s\"\r\n", customOledLine.c_str());
    return;
  }

  if (upper == "ESTOP" || upper == "M112") {
    estopLatched = true;
    relayOn = false;
    fanPwm = 255;
    servoAngle = 0;
    applyActuators();
    refreshOledDisplay();
    Serial.println("[OK] ESTOP LATCHED");
    return;
  }

  if (upper == "REBOOT") {
    Serial.println("[OK] Rebooting ESP32...");
    delay(100);
    ESP.restart();
    return;
  }

  Serial.printf("[ECHO] Unknown command '%s'\r\n", line.c_str());
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_RELAY, OUTPUT);
  pinMode(PIN_WP_SWITCH, INPUT_PULLUP);
  pinMode(PIN_ESTOP_BTN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_ESTOP_BTN), onEstopInterrupt, FALLING);

  ledcSetup(PWM_CHANNEL, PWM_FREQ_HZ, PWM_RES_BITS);
  ledcAttachPin(PIN_FAN_PWM, PWM_CHANNEL);

  valveServo.setPeriodHertz(50);
  valveServo.attach(PIN_SERVO, 500, 2400);

  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  if (oled.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    oledReady = true;
  }

  applyActuators();
  refreshOledDisplay();
  Serial.println("\r\n=== SerialGuard ESP32 Physical Node Ready (115200 8N1) ===");
}

void loop() {
  if (estopTriggeredISR) {
    estopTriggeredISR = false;
    estopLatched = true;
    relayOn = false;
    fanPwm = 255;
    servoAngle = 0;
    applyActuators();
    refreshOledDisplay();
    Serial.println("\r\n[GPIO_IRQ] *** PHYSICAL E-STOP BUTTON PRESSED (GPIO5)! ***");
  }

  while (Serial.available() > 0) {
    char c = static_cast<char>(Serial.read());
    if (c == '\n' || c == '\r') {
      if (rxLineBuffer.length() > 0) {
        handleCommand(rxLineBuffer);
        rxLineBuffer = "";
      }
    } else if (rxLineBuffer.length() < 240) {
      rxLineBuffer += c;
    }
  }

  unsigned long now = millis();
  if (now - lastTelemetryMs >= 500) {
    lastTelemetryMs = now;
    // Hybrid sensor + thermal model fallback so a bare ESP32 devkit works without external NTC wired
    float cooling = (fanPwm / 255.0f) * 0.32f + (servoAngle / 180.0f) * 0.10f;
    float heating = (relayOn && heaterOn) ? 0.36f : 0.02f;
    temperatureC = constrain(temperatureC + heating - cooling, 23.0f, 92.0f);
    busVoltageV  = relayOn ? 12.02f : 0.05f;
    busCurrentA  = relayOn ? (0.45f + (fanPwm / 255.0f) * 1.40f) : 0.0f;
    pressurePsi  = relayOn ? (28.0f + (temperatureC - 24.0f) * 1.1f) : 14.7f;

    refreshOledDisplay();
    emitNmeaTelemetry();
  }
}
