import json
import sqlite3
import threading
import time
import urllib.parse
from datetime import datetime
from typing import Dict, Any, List, Optional

import cv2
import paho.mqtt.client as mqtt
import requests
import smtplib
from email.message import EmailMessage

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, Response
from pydantic import BaseModel

# --- CONFIGURACIÓN MQTT / Zigbee2MQTT ---

MQTT_BROKER = "localhost"
MQTT_PORT = 1883
Z2M_PREFIX = "zigbee2mqtt"

# --- CONFIGURACIÓN DB AUTOMATIZACIONES ---

DB_PATH = "zigbee_sensores.db"

# --- CONFIG SMTP PARA EMAIL_NOTIFY (AJUSTA ESTO A TU CUENTA REAL) ---

SMTP_HOST = "smtp.gmail.com"
SMTP_PORT_TLS = 587
SMTP_USER = "ericktapiazuares@gmail.com"        # TODO: cambia esto
SMTP_PASS = "febm jbgz wpat vvgz" # TODO: cambia esto
SMTP_FROM = "SafeHome <tu_correo@gmail.com>"


def get_db_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db_conn()
    cur = conn.cursor()

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS automation_rules (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          name              TEXT    NOT NULL,
          description       TEXT,
          enabled           INTEGER NOT NULL DEFAULT 1,
          priority          INTEGER NOT NULL DEFAULT 0,
          trigger_mode      TEXT    NOT NULL DEFAULT 'ANY',
          cooldown_seconds  INTEGER NOT NULL DEFAULT 0,
          created_at        TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
          last_trigger_at   TEXT,
          deleted           INTEGER NOT NULL DEFAULT 0,
          condition_flags_json TEXT
        )
        """
    )

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS automation_rule_triggers (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          rule_id        INTEGER NOT NULL,
          alias          TEXT,
          source_type    TEXT NOT NULL,
          mqtt_topic     TEXT,
          device_id      TEXT,
          event_type     TEXT,
          field          TEXT,
          operator       TEXT,
          value          TEXT,
          value_type     TEXT,
          window_seconds INTEGER,
          FOREIGN KEY (rule_id) REFERENCES automation_rules(id) ON DELETE CASCADE
        )
        """
    )

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS automation_rule_actions (
          id                    INTEGER PRIMARY KEY AUTOINCREMENT,
          rule_id               INTEGER NOT NULL,
          action_order          INTEGER NOT NULL DEFAULT 0,
          type                  TEXT NOT NULL,
          mqtt_topic            TEXT,
          mqtt_payload_template TEXT,
          delay_ms              INTEGER,
          http_url              TEXT,
          http_method           TEXT,
          http_body_template    TEXT,
          http_headers_json     TEXT,
          db_table              TEXT,
          db_values_json        TEXT,
          stop_on_failure       INTEGER NOT NULL DEFAULT 1,
          enabled               INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY (rule_id) REFERENCES automation_rules(id) ON DELETE CASCADE
        )
        """
    )

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS automation_rule_execution_log (
          id                      INTEGER PRIMARY KEY AUTOINCREMENT,
          rule_id                 INTEGER NOT NULL,
          executed_at             TEXT NOT NULL DEFAULT (datetime('now')),
          result                  TEXT NOT NULL,
          message                 TEXT,
          event_snapshot_json     TEXT,
          actions_executed_json   TEXT,
          FOREIGN KEY (rule_id) REFERENCES automation_rules(id) ON DELETE CASCADE
        )
        """
    )

    conn.commit()
    conn.close()


init_db()

# --- ESTADO EN MEMORIA DE DISPOSITIVOS Y ESTADOS ---

devices: Dict[str, Dict[str, Any]] = {}
states: Dict[str, Dict[str, Any]] = {}

# --- FASTAPI ---

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --- MODELOS Pydantic ---

class Device(BaseModel):
    device_id: str
    description: Optional[str] = None
    model: Optional[str] = None
    ieee_address: Optional[str] = None


class SwitchPayload(BaseModel):
    state: str


class TriggerModel(BaseModel):
    alias: Optional[str] = None
    source_type: str
    mqtt_topic: Optional[str] = None
    device_id: Optional[str] = None
    event_type: Optional[str] = None
    field: Optional[str] = None
    operator: Optional[str] = None
    value: Optional[Any] = None
    value_type: Optional[str] = None
    window_seconds: Optional[int] = None


class ActionModel(BaseModel):
    type: str
    mqtt_topic: Optional[str] = None
    mqtt_payload_template: Optional[str] = None
    delay_ms: Optional[int] = None
    http_url: Optional[str] = None
    http_method: Optional[str] = None
    http_body_template: Optional[str] = None
    http_headers_json: Optional[str] = None
    db_table: Optional[str] = None
    db_values_json: Optional[str] = None
    stop_on_failure: Optional[bool] = True
    enabled: Optional[bool] = True


class AutomationCreate(BaseModel):
    name: str
    description: Optional[str] = ""
    enabled: bool = True
    priority: int = 0
    trigger_mode: str = "ANY"
    cooldown_seconds: int = 0

    triggers: List[TriggerModel]
    conditions: Optional[Dict[str, Any]] = None
    actions: List[ActionModel]
    legacy: Optional[Dict[str, Any]] = None


# --- HELPERS LÓGICOS ---

def _parse_value(value_str: Optional[str], value_type: Optional[str]) -> Any:
    if value_str is None:
        return None
    if not value_type:
        return value_str
    vt = value_type.lower()
    if vt == "boolean":
        return value_str.lower() in ("true", "1", "yes", "on")
    if vt == "number":
        try:
            return float(value_str)
        except ValueError:
            return value_str
    return value_str


def _compare(op: Optional[str], left: Any, right: Any) -> bool:
    if op is None:
        op = "=="
    try:
        if op == "==":
            return left == right
        if op == "!=":
            return left != right
        if op == ">":
            return left > right
        if op == "<":
            return left < right
        if op == ">=":
            return left >= right
        if op == "<=":
            return left <= right
    except Exception:
        return False
    return False


def extract_device_id_from_topic(topic: Optional[str]) -> Optional[str]:
    if not topic:
        return None
    parts = topic.split("/")
    if len(parts) >= 2:
        return parts[1]
    return None


def is_now_in_time_range(time_from: str, time_to: str) -> bool:
    try:
        h_from, m_from = map(int, time_from.split(":"))
        h_to, m_to = map(int, time_to.split(":"))
    except Exception:
        return True

    now = datetime.now()
    now_minutes = now.hour * 60 + now.minute
    from_minutes = h_from * 60 + m_from
    to_minutes = h_to * 60 + m_to

    if from_minutes == to_minutes:
        return True

    if from_minutes < to_minutes:
        return from_minutes <= now_minutes < to_minutes
    else:
        return now_minutes >= from_minutes or now_minutes < to_minutes


def log_rule_execution(rule_id: int, result: str, message: str,
                       event: Dict[str, Any], actions: List[Dict[str, Any]]):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO automation_rule_execution_log
              (rule_id, result, message, event_snapshot_json, actions_executed_json)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                rule_id,
                result,
                message,
                json.dumps(event, ensure_ascii=False),
                json.dumps(actions, ensure_ascii=False),
            ),
        )
        conn.commit()
    finally:
        conn.close()


def send_email_notification(to_email: str, subject: str, body: str):
    if not to_email:
        raise ValueError("Destinatario vacío")

    msg = EmailMessage()
    msg["From"] = SMTP_FROM
    msg["To"] = to_email
    msg["Subject"] = subject or "Notificación SafeHome"
    msg.set_content(body or "Tienes una nueva notificación de SafeHome.")

    with smtplib.SMTP(SMTP_HOST, SMTP_PORT_TLS, timeout=10) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.send_message(msg)


def run_actions_async(rule_id: int, actions: List[sqlite3.Row], start_index: int = 0):
    for i in range(start_index, len(actions)):
        a = actions[i]
        a_type = a["type"]

        if a_type == "DELAY":
            delay_ms = a["delay_ms"] or 0
            delay_s = delay_ms / 1000.0
            timer = threading.Timer(
                delay_s,
                run_actions_async,
                args=(rule_id, actions, i + 1),
            )
            timer.daemon = True
            timer.start()
            log_rule_execution(
                rule_id,
                "SUCCESS",
                f"Delay programado {delay_ms} ms",
                event={"type": "internal-delay"},
                actions=[{"id": a["id"], "type": "DELAY", "delay_ms": delay_ms}],
            )
            break

        elif a_type == "MQTT_PUBLISH":
            topic = a["mqtt_topic"]
            payload = a["mqtt_payload_template"] or ""
            if topic:
                mqtt_client.publish(topic, payload)
                log_rule_execution(
                    rule_id,
                    "SUCCESS",
                    "MQTT_PUBLISH ejecutado",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "MQTT_PUBLISH", "topic": topic, "payload": payload}],
                )

        elif a_type == "HTTP_REQUEST":
            url = a["http_url"]
            method = (a["http_method"] or "GET").upper() if a["http_method"] else "GET"
            body_template = a["http_body_template"] or a["mqtt_payload_template"] or ""
            headers_json = a["http_headers_json"]

            headers = {}
            if headers_json:
                try:
                    headers = json.loads(headers_json)
                except Exception:
                    headers = {}
        elif a_type == "TELEGRAM_NOTIFY":
            vals = {}
            if a["db_values_json"]:
                try:
                    vals = json.loads(a["db_values_json"])
                except Exception:
                    vals = {}

            base_url = vals.get("url") or ""
            text     = vals.get("text") or ""

            if not base_url:
                log_rule_execution(
                    rule_id,
                    "ERROR",
                    "TELEGRAM_NOTIFY sin URL configurada",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "TELEGRAM_NOTIFY"}],
                )
                continue

            if not text:
                log_rule_execution(
                    rule_id,
                    "ERROR",
                    "TELEGRAM_NOTIFY sin texto de mensaje",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "TELEGRAM_NOTIFY"}],
                )
                continue

            # Construimos la URL final con el texto URL-encoded
            encoded_text = urllib.parse.quote_plus(text)

            if "?" in base_url:
                final_url = f"{base_url}&text={encoded_text}"
            else:
                final_url = f"{base_url}?text={encoded_text}"

            try:
                resp = requests.get(final_url, timeout=5)
                if 200 <= resp.status_code < 300:
                    log_rule_execution(
                        rule_id,
                        "SUCCESS",
                        f"TELEGRAM_NOTIFY → {resp.status_code}",
                        event={"type": "internal-action"},
                        actions=[{"id": a["id"], "type": "TELEGRAM_NOTIFY", "url": final_url}],
                    )
                else:
                    log_rule_execution(
                        rule_id,
                        "ERROR",
                        f"TELEGRAM_NOTIFY fallo HTTP {resp.status_code}",
                        event={"type": "internal-action"},
                        actions=[{"id": a["id"], "type": "TELEGRAM_NOTIFY", "url": final_url}],
                    )
            except Exception as e:
                log_rule_execution(
                    rule_id,
                    "ERROR",
                    f"TELEGRAM_NOTIFY excepción: {e}",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "TELEGRAM_NOTIFY", "url": final_url}],
                )

            if not url:
                log_rule_execution(
                    rule_id,
                    "ERROR",
                    "HTTP_REQUEST sin URL configurada",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "HTTP_REQUEST"}],
                )
                continue

            try:
                # 👇 NUEVO: si el body parece JSON, lo enviamos como JSON real
                if body_template and body_template.strip().startswith("{"):
                    json_payload = json.loads(body_template)
                    resp = requests.request(
                        method,
                        url,
                        headers=headers,
                        json=json_payload,
                        timeout=5,
                    )
                else:
                    resp = requests.request(
                        method,
                        url,
                        headers=headers,
                        data=body_template,
                        timeout=5,
                    )

                if 200 <= resp.status_code < 300:
                    log_rule_execution(
                        rule_id,
                        "SUCCESS",
                        f"HTTP_REQUEST {method} {url} → {resp.status_code}",
                        event={"type": "internal-action"},
                        actions=[{"id": a["id"], "type": "HTTP_REQUEST", "url": url}],
                    )
                else:
                    log_rule_execution(
                        rule_id,
                        "ERROR",
                        f"HTTP_REQUEST {method} {url} → {resp.status_code}",
                        event={"type": "internal-action"},
                        actions=[{"id": a["id"], "type": "HTTP_REQUEST", "url": url}],
                    )
            except Exception as e:
                log_rule_execution(
                    rule_id,
                    "ERROR",
                    f"HTTP_REQUEST fallo: {e}",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "HTTP_REQUEST", "url": url}],
                )


            try:
                if method == "GET":
                    resp = requests.get(url, headers=headers, timeout=5)
                else:
                    resp = requests.request(method, url, headers=headers, data=body_template, timeout=5)

                if 200 <= resp.status_code < 300:
                    log_rule_execution(
                        rule_id,
                        "SUCCESS",
                        f"HTTP_REQUEST {method} {url} → {resp.status_code}",
                        event={"type": "internal-action"},
                        actions=[{"id": a["id"], "type": "HTTP_REQUEST", "url": url}],
                    )
                else:
                    log_rule_execution(
                        rule_id,
                        "ERROR",
                        f"HTTP_REQUEST {method} {url} → {resp.status_code}",
                        event={"type": "internal-action"},
                        actions=[{"id": a["id"], "type": "HTTP_REQUEST", "url": url}],
                    )
            except Exception as e:
                log_rule_execution(
                    rule_id,
                    "ERROR",
                    f"HTTP_REQUEST fallo: {e}",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "HTTP_REQUEST", "url": url}],
                )

        elif a_type == "EMAIL_NOTIFY":
            vals = {}
            if a["db_values_json"]:
                try:
                    vals = json.loads(a["db_values_json"])
                except Exception:
                    vals = {}

            to = vals.get("to") or ""
            subject = vals.get("subject") or "Notificación SafeHome"
            body = vals.get("body") or "Tienes una nueva notificación de SafeHome."

            try:
                send_email_notification(to, subject, body)
                log_rule_execution(
                    rule_id,
                    "SUCCESS",
                    f"EMAIL_NOTIFY enviado a {to}",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "EMAIL_NOTIFY", "to": to}],
                )
            except Exception as e:
                log_rule_execution(
                    rule_id,
                    "ERROR",
                    f"EMAIL_NOTIFY fallo: {e}",
                    event={"type": "internal-action"},
                    actions=[{"id": a["id"], "type": "EMAIL_NOTIFY", "to": to}],
                )

        else:
            log_rule_execution(
                rule_id,
                "SKIPPED",
                f"Tipo de acción no soportado todavía: {a_type}",
                event={"type": "internal-action"},
                actions=[{"id": a["id"], "type": a_type}],
            )


def process_automation_event(device_id: str, payload: Dict[str, Any]):
    event = {
        "device_id": device_id,
        "payload": payload,
        "timestamp": datetime.utcnow().isoformat(),
    }

    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT DISTINCT r.id, r.name, r.cooldown_seconds, r.last_trigger_at,
                            r.trigger_mode, r.condition_flags_json
            FROM automation_rules r
            JOIN automation_rule_triggers t ON r.id = t.rule_id
            WHERE r.enabled = 1
              AND r.deleted = 0
              AND t.source_type = 'MQTT'
              AND (t.device_id = ? OR t.mqtt_topic = ?)
            """,
            (device_id, f"{Z2M_PREFIX}/{device_id}"),
        )
        rules_rows = cur.fetchall()

        for r in rules_rows:
            rule_id = r["id"]
            cooldown = r["cooldown_seconds"] or 0
            last_trig = r["last_trigger_at"]

            flags: Dict[str, Any] = {}
            if r["condition_flags_json"]:
                try:
                    flags = json.loads(r["condition_flags_json"])
                except Exception:
                    flags = {}

            if last_trig:
                try:
                    last_dt = datetime.fromisoformat(last_trig)
                    diff = (datetime.utcnow() - last_dt).total_seconds()
                    if diff < cooldown:
                        continue
                except Exception:
                    pass

            tcur = conn.cursor()
            tcur.execute(
                "SELECT * FROM automation_rule_triggers WHERE rule_id = ? ORDER BY id",
                (rule_id,),
            )
            triggers_db = tcur.fetchall()
            if len(triggers_db) == 0:
                continue
            if len(triggers_db) > 1:
                print(f"[AUTOMATION] Regla {rule_id} tiene {len(triggers_db)} triggers; por ahora se ignora en el motor.")
                continue

            trig = triggers_db[0]
            field = trig["field"]
            op = trig["operator"] or "=="
            trig_val = _parse_value(trig["value"], trig["value_type"])

            if not field:
                continue
            if field not in payload:
                continue

            current_val = payload[field]
            if not _compare(op, current_val, trig_val):
                continue

            time_from = flags.get("time_from")
            time_to = flags.get("time_to")

            if time_from and time_to:
                if not is_now_in_time_range(time_from, time_to):
                    continue

            acur = conn.cursor()
            acur.execute(
                "SELECT * FROM automation_rule_actions WHERE rule_id = ? AND enabled = 1 ORDER BY action_order",
                (rule_id,),
            )
            actions_db = acur.fetchall()
            if not actions_db:
                continue

            cur2 = conn.cursor()
            cur2.execute(
                "UPDATE automation_rules SET last_trigger_at = datetime('now') WHERE id = ?",
                (rule_id,),
            )
            conn.commit()

            run_actions_async(rule_id, actions_db, start_index=0)

            log_rule_execution(
                rule_id,
                "TRIGGERED",
                f"Regla disparada por {device_id} campo {field} {op} {trig_val}",
                event=event,
                actions=[{"id": a["id"], "type": a["type"]} for a in actions_db],
            )
    finally:
        conn.close()


def process_time_based_rules_tick():
    now = datetime.now()
    now_str_hm = now.strftime("%H:%M")

    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT DISTINCT r.id, r.name, r.cooldown_seconds, r.last_trigger_at,
                            r.trigger_mode, r.condition_flags_json
            FROM automation_rules r
            JOIN automation_rule_triggers t ON r.id = t.rule_id
            WHERE r.enabled = 1
              AND r.deleted = 0
              AND t.source_type = 'SCHEDULE'
            """
        )
        rules_rows = cur.fetchall()

        for r in rules_rows:
            rule_id = r["id"]
            cooldown = r["cooldown_seconds"] or 0
            last_trig = r["last_trigger_at"]

            flags: Dict[str, Any] = {}
            if r["condition_flags_json"]:
                try:
                    flags = json.loads(r["condition_flags_json"])
                except Exception:
                    flags = {}

            time_from = flags.get("time_from")
            if not time_from:
                continue

            if last_trig:
                try:
                    last_dt = datetime.fromisoformat(last_trig)
                    diff = (datetime.utcnow() - last_dt).total_seconds()
                    if diff < cooldown:
                        continue
                except Exception:
                    pass

            if now_str_hm != time_from:
                continue

            acur = conn.cursor()
            acur.execute(
                "SELECT * FROM automation_rule_actions WHERE rule_id = ? AND enabled = 1 ORDER BY action_order",
                (rule_id,),
            )
            actions_db = acur.fetchall()
            if not actions_db:
                continue

            cur2 = conn.cursor()
            cur2.execute(
                "UPDATE automation_rules SET last_trigger_at = datetime('now') WHERE id = ?",
                (rule_id,),
            )
            conn.commit()

            run_actions_async(rule_id, actions_db, start_index=0)

            log_rule_execution(
                rule_id,
                "TRIGGERED",
                f"Regla horaria disparada a las {now_str_hm}",
                event={"type": "time_schedule", "time": now_str_hm},
                actions=[{"id": a["id"], "type": a["type"]} for a in actions_db],
            )
    finally:
        conn.close()


def schedule_loop():
    while True:
        try:
            process_time_based_rules_tick()
        except Exception as e:
            print("[AUTOMATION] Error en schedule_loop:", e)
        time.sleep(30)


# --- MQTT CALLBACKS ---

def on_connect(client, userdata, flags, rc):
    print("Conectado a MQTT con código:", rc)
    client.subscribe(f"{Z2M_PREFIX}/bridge/devices")
    client.subscribe(f"{Z2M_PREFIX}/#")


def on_message(client, userdata, msg):
    global devices, states

    topic = msg.topic
    payload_raw = msg.payload.decode("utf-8", errors="ignore")

    if topic == f"{Z2M_PREFIX}/bridge/devices":
        try:
            devs = json.loads(payload_raw)
        except json.JSONDecodeError:
            print("Error parseando bridge/devices")
            return

        for d in devs:
            friendly = d.get("friendly_name")
            if not friendly:
                continue

            devices[friendly] = {
                "device_id": friendly,
                "description": (
                    d.get("definition", {}).get("description")
                    if isinstance(d.get("definition"), dict)
                    else None
                ),
                "model": d.get("model"),
                "ieee_address": d.get("ieee_address"),
            }
        print(f"Actualizados {len(devices)} dispositivos")
    else:
        parts = topic.split("/")
        if len(parts) == 2 and parts[0] == Z2M_PREFIX:
            friendly = parts[1]
            try:
                data = json.loads(payload_raw)
            except json.JSONDecodeError:
                return

            states[friendly] = {"state": data}

            if friendly not in devices:
                devices[friendly] = {
                    "device_id": friendly,
                    "description": None,
                    "model": None,
                    "ieee_address": None,
                }

            try:
                process_automation_event(friendly, data)
            except Exception as e:
                print("[AUTOMATION] Error procesando evento:", e)


mqtt_client = mqtt.Client()
mqtt_client.on_connect = on_connect
mqtt_client.on_message = on_message
mqtt_client.connect(MQTT_BROKER, MQTT_PORT, 60)

mqtt_thread = threading.Thread(target=mqtt_client.loop_forever, daemon=True)
mqtt_thread.start()

schedule_thread = threading.Thread(target=schedule_loop, daemon=True)
schedule_thread.start()


# --- ENDPOINTS API REST ---

@app.get("/api/devices", response_model=List[Device])
def get_devices():
    return list(devices.values())


@app.get("/api/state/{device_id}")
def get_state(device_id: str):
    raw = states.get(device_id)
    if raw is None:
        return {"state": {}}
    if isinstance(raw, dict) and "state" in raw:
        return raw
    wrapped = {"state": raw}
    states[device_id] = wrapped
    return wrapped


@app.post("/api/device/{device_id}/set")
def set_device(device_id: str, payload: SwitchPayload):
    topic = f"{Z2M_PREFIX}/{device_id}/set"
    mqtt_payload = json.dumps(payload.dict())
    mqtt_client.publish(topic, mqtt_payload)
    return {"ok": True, "topic": topic, "payload": payload.dict()}


CAMERA_RTSP = "rtsp://admin:ricktz2025@192.168.1.128:554/h264Preview_01_sub"


@app.get("/api/camera/snapshot")
def camera_snapshot():
    cap = cv2.VideoCapture(CAMERA_RTSP)
    if not cap.isOpened():
        raise HTTPException(status_code=500, detail="No se pudo abrir la cámara RTSP")

    ret, frame = cap.read()
    cap.release()

    if not ret or frame is None:
        raise HTTPException(status_code=500, detail="No se pudo leer frame de la cámara")

    ret, buffer = cv2.imencode(".jpg", frame)
    if not ret:
        raise HTTPException(status_code=500, detail="No se pudo codificar el frame como JPEG")

    return Response(content=buffer.tobytes(), media_type="image/jpeg")


def mjpeg_generator():
    cap = cv2.VideoCapture(CAMERA_RTSP)
    if not cap.isOpened():
        raise HTTPException(status_code=500, detail="No se pudo abrir la cámara RTSP")

    while True:
        ret, frame = cap.read()
        if not ret or frame is None:
            break
        ret, buffer = cv2.imencode(".jpg", frame)
        if not ret:
            continue
        frame_bytes = buffer.tobytes()
        yield (
            b"--frame\r\n"
            b"Content-Type: image/jpeg\r\n\r\n" +
            frame_bytes +
            b"\r\n"
        )

    cap.release()


@app.get("/api/camera/stream")
def camera_stream():
    return StreamingResponse(
        mjpeg_generator(),
        media_type="multipart/x-mixed-replace; boundary=frame"
    )


# --- ENDPOINTS AUTOMATIZACIONES ---

@app.get("/api/automations")
def list_automations():
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT id, name, description, enabled, priority, trigger_mode,
                   cooldown_seconds, condition_flags_json
            FROM automation_rules
            WHERE deleted = 0
            ORDER BY id DESC
            """
        )
        rows = cur.fetchall()

        result: List[Dict[str, Any]] = []
        for r in rows:
            rule_id = r["id"]

            tcur = conn.cursor()
            tcur.execute(
                "SELECT * FROM automation_rule_triggers WHERE rule_id = ? ORDER BY id",
                (rule_id,),
            )
            triggers_db = tcur.fetchall()
            triggers = []
            for t in triggers_db:
                triggers.append(
                    {
                        "id": t["id"],
                        "alias": t["alias"],
                        "source_type": t["source_type"],
                        "mqtt_topic": t["mqtt_topic"],
                        "device_id": t["device_id"],
                        "event_type": t["event_type"],
                        "field": t["field"],
                        "operator": t["operator"],
                        "value": t["value"],
                        "value_type": t["value_type"],
                        "window_seconds": t["window_seconds"],
                    }
                )

            acur = conn.cursor()
            acur.execute(
                "SELECT * FROM automation_rule_actions WHERE rule_id = ? ORDER BY action_order",
                (rule_id,),
            )
            actions_db = acur.fetchall()
            actions = []
            for a in actions_db:
                actions.append(
                    {
                        "id": a["id"],
                        "type": a["type"],
                        "mqtt_topic": a["mqtt_topic"],
                        "mqtt_payload_template": a["mqtt_payload_template"],
                        "delay_ms": a["delay_ms"],
                        "http_url": a["http_url"],
                        "http_method": a["http_method"],
                        "http_body_template": a["http_body_template"],
                        "http_headers_json": a["http_headers_json"],
                        "db_values_json": a["db_values_json"],
                    }
                )

            flags = json.loads(r["condition_flags_json"]) if r["condition_flags_json"] else {}

            result.append(
                {
                    "id": rule_id,
                    "name": r["name"],
                    "description": r["description"],
                    "enabled": bool(r["enabled"]),
                    "priority": r["priority"],
                    "trigger_mode": r["trigger_mode"],
                    "cooldown_seconds": r["cooldown_seconds"],
                    "triggers": triggers,
                    "actions": actions,
                    "conditions": flags,
                }
            )

        return result
    finally:
        conn.close()


@app.get("/api/automations/{rule_id}")
def get_automation(rule_id: int):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT id, name, description, enabled, priority, trigger_mode,
                   cooldown_seconds, condition_flags_json
            FROM automation_rules
            WHERE deleted = 0 AND id = ?
            """,
            (rule_id,),
        )
        r = cur.fetchone()
        if not r:
            raise HTTPException(status_code=404, detail="Regla no encontrada")

        rule_id = r["id"]

        tcur = conn.cursor()
        tcur.execute(
            "SELECT * FROM automation_rule_triggers WHERE rule_id = ? ORDER BY id",
            (rule_id,),
        )
        triggers_db = tcur.fetchall()
        triggers = []
        for t in triggers_db:
            triggers.append(
                {
                    "id": t["id"],
                    "alias": t["alias"],
                    "source_type": t["source_type"],
                    "mqtt_topic": t["mqtt_topic"],
                    "device_id": t["device_id"],
                    "event_type": t["event_type"],
                    "field": t["field"],
                    "operator": t["operator"],
                    "value": t["value"],
                    "value_type": t["value_type"],
                    "window_seconds": t["window_seconds"],
                }
            )

        acur = conn.cursor()
        acur.execute(
            "SELECT * FROM automation_rule_actions WHERE rule_id = ? ORDER BY action_order",
            (rule_id,),
        )
        actions_db = acur.fetchall()
        actions = []
        for a in actions_db:
            actions.append(
                {
                    "id": a["id"],
                    "type": a["type"],
                    "mqtt_topic": a["mqtt_topic"],
                    "mqtt_payload_template": a["mqtt_payload_template"],
                    "delay_ms": a["delay_ms"],
                    "http_url": a["http_url"],
                    "http_method": a["http_method"],
                    "http_body_template": a["http_body_template"],
                    "http_headers_json": a["http_headers_json"],
                    "db_values_json": a["db_values_json"],
                }
            )

        flags = json.loads(r["condition_flags_json"]) if r["condition_flags_json"] else {}

        return {
            "id": rule_id,
            "name": r["name"],
            "description": r["description"],
            "enabled": bool(r["enabled"]),
            "priority": r["priority"],
            "trigger_mode": r["trigger_mode"],
            "cooldown_seconds": r["cooldown_seconds"],
            "triggers": triggers,
            "actions": actions,
            "conditions": flags,
        }
    finally:
        conn.close()


@app.post("/api/automations")
def create_automation(payload: AutomationCreate):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        conn.execute("BEGIN")

        flags_json = json.dumps(payload.conditions or {}, ensure_ascii=False)

        cur.execute(
            """
            INSERT INTO automation_rules
              (name, description, enabled, priority, trigger_mode,
               cooldown_seconds, condition_flags_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.name,
                payload.description or "",
                1 if payload.enabled else 0,
                payload.priority,
                payload.trigger_mode,
                payload.cooldown_seconds,
                flags_json,
            ),
        )
        rule_id = cur.lastrowid

        for t in payload.triggers:
            cur.execute(
                """
                INSERT INTO automation_rule_triggers
                  (rule_id, alias, source_type, mqtt_topic, device_id, event_type,
                   field, operator, value, value_type, window_seconds)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    rule_id,
                    t.alias,
                    t.source_type,
                    t.mqtt_topic,
                    t.device_id,
                    t.event_type,
                    t.field,
                    t.operator,
                    str(t.value) if t.value is not None else None,
                    t.value_type,
                    t.window_seconds,
                ),
            )

        order = 0
        for a in payload.actions:
            cur.execute(
                """
                INSERT INTO automation_rule_actions
                  (rule_id, action_order, type,
                   mqtt_topic, mqtt_payload_template, delay_ms,
                   http_url, http_method, http_body_template, http_headers_json,
                   db_table, db_values_json,
                   stop_on_failure, enabled)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    rule_id,
                    order,
                    a.type,
                    a.mqtt_topic,
                    a.mqtt_payload_template,
                    a.delay_ms,
                    a.http_url,
                    a.http_method,
                    a.http_body_template,
                    a.http_headers_json,
                    a.db_table,
                    a.db_values_json,
                    1 if (a.stop_on_failure is not False) else 0,
                    1 if (a.enabled is not False) else 0,
                ),
            )
            order += 1

        conn.commit()
        return {"id": rule_id, "status": "ok"}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        conn.close()


@app.put("/api/automations/{rule_id}")
def update_automation(rule_id: int, payload: AutomationCreate):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        conn.execute("BEGIN")

        cur.execute(
            "SELECT id FROM automation_rules WHERE id = ? AND deleted = 0",
            (rule_id,),
        )
        exists = cur.fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Regla no encontrada")

        flags_json = json.dumps(payload.conditions or {}, ensure_ascii=False)

        cur.execute(
            """
            UPDATE automation_rules
            SET name = ?, description = ?, enabled = ?, priority = ?,
                trigger_mode = ?, cooldown_seconds = ?, condition_flags_json = ?,
                updated_at = datetime('now')
            WHERE id = ?
            """,
            (
                payload.name,
                payload.description or "",
                1 if payload.enabled else 0,
                payload.priority,
                payload.trigger_mode,
                payload.cooldown_seconds,
                flags_json,
                rule_id,
            ),
        )

        cur.execute("DELETE FROM automation_rule_triggers WHERE rule_id = ?", (rule_id,))
        cur.execute("DELETE FROM automation_rule_actions WHERE rule_id = ?", (rule_id,))

        for t in payload.triggers:
            cur.execute(
                """
                INSERT INTO automation_rule_triggers
                  (rule_id, alias, source_type, mqtt_topic, device_id, event_type,
                   field, operator, value, value_type, window_seconds)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    rule_id,
                    t.alias,
                    t.source_type,
                    t.mqtt_topic,
                    t.device_id,
                    t.event_type,
                    t.field,
                    t.operator,
                    str(t.value) if t.value is not None else None,
                    t.value_type,
                    t.window_seconds,
                ),
            )

        order = 0
        for a in payload.actions:
            cur.execute(
                """
                INSERT INTO automation_rule_actions
                  (rule_id, action_order, type,
                   mqtt_topic, mqtt_payload_template, delay_ms,
                   http_url, http_method, http_body_template, http_headers_json,
                   db_table, db_values_json,
                   stop_on_failure, enabled)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    rule_id,
                    order,
                    a.type,
                    a.mqtt_topic,
                    a.mqtt_payload_template,
                    a.delay_ms,
                    a.http_url,
                    a.http_method,
                    a.http_body_template,
                    a.http_headers_json,
                    a.db_table,
                    a.db_values_json,
                    1 if (a.stop_on_failure is not False) else 0,
                    1 if (a.enabled is not False) else 0,
                ),
            )
            order += 1

        conn.commit()
        return {"id": rule_id, "status": "updated"}
    except HTTPException:
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        conn.close()


@app.post("/api/automations/{rule_id}/enable")
def enable_automation(rule_id: int):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            "UPDATE automation_rules SET enabled = 1 WHERE id = ? AND deleted = 0",
            (rule_id,),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Regla no encontrada")
        conn.commit()
        return {"status": "enabled"}
    finally:
        conn.close()


@app.post("/api/automations/{rule_id}/disable")
def disable_automation(rule_id: int):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            "UPDATE automation_rules SET enabled = 0 WHERE id = ? AND deleted = 0",
            (rule_id,),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Regla no encontrada")
        conn.commit()
        return {"status": "disabled"}
    finally:
        conn.close()


@app.delete("/api/automations/{rule_id}")
def delete_automation(rule_id: int):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute("UPDATE automation_rules SET deleted = 1 WHERE id = ?", (rule_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Regla no encontrada")
        conn.commit()
        return {"status": "deleted"}
    finally:
        conn.close()


@app.get("/api/automations/{rule_id}/log")
def get_automation_log(rule_id: int, limit: int = 20):
    conn = get_db_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT id, executed_at, result, message,
                   event_snapshot_json, actions_executed_json
            FROM automation_rule_execution_log
            WHERE rule_id = ?
            ORDER BY executed_at DESC
            LIMIT ?
            """,
            (rule_id, limit),
        )
        rows = cur.fetchall()

        logs = []
        for r in rows:
            logs.append(
                {
                    "id": r["id"],
                    "executed_at": r["executed_at"],
                    "result": r["result"],
                    "message": r["message"],
                    "event": json.loads(r["event_snapshot_json"]) if r["event_snapshot_json"] else None,
                    "actions": json.loads(r["actions_executed_json"]) if r["actions_executed_json"] else None,
                }
            )
        return logs
    finally:
        conn.close()
