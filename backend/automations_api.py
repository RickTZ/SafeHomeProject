# automations_api.py
import sqlite3
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

DB_PATH = "zigbee_sensores.db"

router = APIRouter(prefix="/api", tags=["automations"])


# --------- MODELOS Pydantic (payload que manda tu app.js) ----------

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


class ConditionNode(BaseModel):
    # Nodo tipo grupo o tipo condición
    type: str               # "group" o "condition"
    # Grupo
    operator: Optional[str] = None
    children: Optional[List["ConditionNode"]] = None
    # Condición
    left_source: Optional[str] = None
    left_alias: Optional[str] = None
    left_field: Optional[str] = None
    right_source: Optional[str] = "CONSTANT"
    right_alias: Optional[str] = None
    right_field: Optional[str] = None
    operator_cond: Optional[str] = None   # para no chocar con operator del grupo
    right_value: Optional[Any] = None
    right_type: Optional[str] = "string"


ConditionNode.update_forward_refs()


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


class LegacyModel(BaseModel):
    trigger: Optional[Dict[str, Any]] = None
    action: Optional[Dict[str, Any]] = None


class AutomationCreate(BaseModel):
    name: str
    description: Optional[str] = ""
    enabled: bool = True
    priority: int = 0
    trigger_mode: str = "ANY"
    cooldown_seconds: int = 0

    triggers: List[TriggerModel]
    conditions: ConditionNode
    actions: List[ActionModel]

    legacy: Optional[LegacyModel] = None


# --------- Helpers DB ----------

def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


# --------- Inserciones ----------

def insert_rule(conn, payload: AutomationCreate) -> int:
    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO automation_rules
            (name, description, enabled, priority, trigger_mode, cooldown_seconds)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            payload.name,
            payload.description or "",
            1 if payload.enabled else 0,
            payload.priority,
            payload.trigger_mode,
            payload.cooldown_seconds,
        ),
    )
    return cur.lastrowid


def insert_triggers(conn, rule_id: int, triggers: List[TriggerModel]):
    cur = conn.cursor()
    for t in triggers:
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


def insert_condition_tree(
    conn,
    rule_id: int,
    node: ConditionNode,
    parent_group_id: Optional[int],
    group_order: int,
):
    """
    Inserta un grupo y sus hijos de manera recursiva.
    Devuelve el id del grupo creado.
    """
    if node.type != "group":
        raise ValueError("El nodo raíz de conditions debe ser type='group'")

    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO automation_rule_condition_groups
            (rule_id, parent_group_id, operator, group_order)
        VALUES (?, ?, ?, ?)
        """,
        (rule_id, parent_group_id, node.operator or "AND", group_order),
    )
    group_id = cur.lastrowid

    # hijos (condiciones o subgrupos)
    if node.children:
        cond_order = 0
        sub_group_order = 0
        for child in node.children:
            if child.type == "group":
                insert_condition_tree(
                    conn,
                    rule_id,
                    child,
                    parent_group_id=group_id,
                    group_order=sub_group_order,
                )
                sub_group_order += 1
            elif child.type == "condition":
                insert_condition(conn, group_id, cond_order, child)
                cond_order += 1

    return group_id


def insert_condition(conn, group_id: int, cond_order: int, cond: ConditionNode):
    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO automation_rule_conditions
            (group_id, condition_order,
             left_source, left_alias, left_field,
             operator, right_source, right_alias, right_field,
             right_value, right_value_type, extra_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            group_id,
            cond_order,
            cond.left_source,
            cond.left_alias,
            cond.left_field,
            cond.operator_cond or cond.operator,  # por si vino como operator
            cond.right_source or "CONSTANT",
            cond.right_alias,
            cond.right_field,
            str(cond.right_value)
            if cond.right_value is not None
            else None,
            cond.right_type or "string",
            None,
        ),
    )


def insert_actions(conn, rule_id: int, actions: List[ActionModel]):
    cur = conn.cursor()
    order = 0
    for a in actions:
        cur.execute(
            """
            INSERT INTO automation_rule_actions
                (rule_id, action_order, type,
                 mqtt_topic, mqtt_payload_template,
                 delay_ms,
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


# --------- Reconstrucción para GET /api/automations ----------

def fetch_rule(conn, row: sqlite3.Row) -> Dict[str, Any]:
    rule_id = row["id"]
    cur = conn.cursor()

    # triggers
    cur.execute(
        "SELECT * FROM automation_rule_triggers WHERE rule_id=? ORDER BY id", (rule_id,)
    )
    triggers_db = cur.fetchall()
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

    # actions
    cur.execute(
        "SELECT * FROM automation_rule_actions WHERE rule_id=? ORDER BY action_order",
        (rule_id,),
    )
    actions_db = cur.fetchall()
    actions = []
    for a in actions_db:
        actions.append(
            {
                "id": a["id"],
                "type": a["type"],
                "mqtt_topic": a["mqtt_topic"],
                "mqtt_payload_template": a["mqtt_payload_template"],
                "delay_ms": a["delay_ms"],
            }
        )

    # resumen tipo legacy para que tu app.js lo pinte bonito
    legacy_trigger = None
    if triggers:
        t0 = triggers[0]
        legacy_trigger = {
            "type": "sensor_event",
            "device_id": t0.get("device_id"),
            "field": t0.get("field"),
            "value": t0.get("value"),
        }

    legacy_action = None
    if actions:
        a0 = actions[0]
        if a0["type"] == "MQTT_PUBLISH":
            legacy_action = {
                "type": "switch_on" if '"ON"' in (a0["mqtt_payload_template"] or "") else "switch_off",
                "target": extract_device_id_from_topic(a0["mqtt_topic"]),
            }

    return {
        "id": rule_id,
        "name": row["name"],
        "description": row["description"],
        "enabled": bool(row["enabled"]),
        "priority": row["priority"],
        "trigger_mode": row["trigger_mode"],
        "cooldown_seconds": row["cooldown_seconds"],
        "triggers": triggers,
        "actions": actions,
        "legacy": {
            "trigger": legacy_trigger,
            "action": legacy_action,
        },
    }


def extract_device_id_from_topic(topic: Optional[str]) -> Optional[str]:
    if not topic:
        return None
    # ej: "zigbee2mqtt/switch_1/set" -> "switch_1"
    parts = topic.split("/")
    if len(parts) >= 2:
        return parts[1]
    return None


# --------- ENDPOINTS ----------

@router.get("/automations")
def list_automations():
    conn = get_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT id, name, description, enabled, priority, trigger_mode,
                   cooldown_seconds
            FROM automation_rules
            WHERE deleted = 0
            ORDER BY id DESC
            """
        )
        rows = cur.fetchall()
        return [fetch_rule(conn, r) for r in rows]
    finally:
        conn.close()


@router.post("/automations")
def create_automation(payload: AutomationCreate):
    conn = get_conn()
    try:
        conn.execute("BEGIN")
        rule_id = insert_rule(conn, payload)
        insert_triggers(conn, rule_id, payload.triggers)

        # conditions: pueden venir vacías (grupo AND sin hijos)
        if payload.conditions:
            insert_condition_tree(conn, rule_id, payload.conditions, None, 0)

        insert_actions(conn, rule_id, payload.actions)
        conn.commit()
        return {"id": rule_id, "status": "ok"}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        conn.close()


@router.delete("/automations/{rule_id}")
def delete_automation(rule_id: int):
    conn = get_conn()
    try:
        cur = conn.cursor()
        # borrado lógico
        cur.execute(
            "UPDATE automation_rules SET deleted = 1 WHERE id = ?", (rule_id,)
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Regla no encontrada")
        conn.commit()
        return {"status": "deleted"}
    finally:
        conn.close()
