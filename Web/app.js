// Solo definimos API_BASE si no existe
if (typeof API_BASE === "undefined") {
  window.API_BASE = "http://127.0.0.1:8000/api";
}

const MAIN_SWITCH_ID = "switch_1";
const API_AUTOMATIONS = `${API_BASE}/automations`;
const baseUrl = "http://127.0.0.1:8000";

const snapshotImg = document.getElementById("camera-snapshot");
const liveImg   = document.getElementById("camera-live");
const card      = document.getElementById("camera-card");
const modal     = document.getElementById("camera-modal");
const modalClose= document.getElementById("camera-modal-close");

// Elementos UI
const mainSwitchToggle  = document.getElementById("mainSwitchToggle");
const switchStatusLabel = document.getElementById("switchStatusLabel");
const sensorsList       = document.getElementById("sensorsList");

let allDevices = [];
let sensors    = [];
const sensorStates = {}; // cache de estados por dispositivo

// estado para edición de automatizaciones
let currentAutomationId   = null;
let currentAutomationName = "";

// --- INICIALIZACIÓN ---
(async function init() {
  await loadDevices();
  await updateSwitchState();
  startSensorsPolling();
  await loadAutomations();

  // Toggle luz
  if (mainSwitchToggle) {
    mainSwitchToggle.addEventListener("change", (e) => {
      const cmd = e.target.checked ? "ON" : "OFF";
      sendSwitchCommand(cmd);
    });
  }

  // Form automatización
  const form = document.getElementById("automationForm");
  if (form) form.addEventListener("submit", createAutomationFromForm);

  // Cambios de sensor/campo en automatizaciones
  const autoSensorSelect = document.getElementById("autoSensor");
  const autoFieldSelect  = document.getElementById("autoField");
  if (autoSensorSelect) autoSensorSelect.addEventListener("change", onAutomationSensorChange);
  if (autoFieldSelect)  autoFieldSelect.addEventListener("change", onAutomationFieldChange);

  // Tipo de disparador
  const triggerTypeSelect = document.getElementById("autoTriggerType");
  if (triggerTypeSelect) {
    triggerTypeSelect.addEventListener("change", () => {
      setTriggerTypeUI(triggerTypeSelect.value);
    });
    setTriggerTypeUI(triggerTypeSelect.value);
  }

  // Tipo de acción
  const actionTypeSelect = document.getElementById("autoActionType");
  if (actionTypeSelect) {
    actionTypeSelect.addEventListener("change", () => {
      setActionTypeUI(actionTypeSelect.value);
    });
    setActionTypeUI(actionTypeSelect.value);
  }
})();

// --- CÁMARA ---
if (card && modal && modalClose) {
  card.addEventListener("click", () => {
    modal.classList.remove("hidden");
    modal.style.display = "flex";
    if (liveImg) {
      liveImg.src = `${baseUrl}/api/camera/stream`;
    }
  });

  modalClose.addEventListener("click", () => {
    modal.style.display = "none";
    modal.classList.add("hidden");
    if (liveImg) {
      liveImg.src = "";
    }
  });
}

setInterval(() => {
  if (snapshotImg) {
    snapshotImg.src = `${baseUrl}/api/camera/snapshot?ts=${Date.now()}`;
  }
}, 5000);

// --- DISPOSITIVOS ---
async function loadDevices() {
  try {
    const res = await fetch(`${API_BASE}/devices`);
    allDevices = await res.json();
    sensors = allDevices.filter(d =>
      d.device_id !== MAIN_SWITCH_ID &&
      d.device_id !== "Coordinator"
    );

    renderSensorsList();
    populateAutomationSelects();
  } catch (err) {
    console.error("Error cargando dispositivos", err);
  }
}

// --- SWITCH LOGIC ---
async function updateSwitchState() {
  try {
    const res = await fetch(`${API_BASE}/state/${MAIN_SWITCH_ID}`);
    if (res.ok) {
      const data = await res.json();
      const stateVal = data.state?.state || "OFF";
      
      if (switchStatusLabel) {
        switchStatusLabel.textContent = stateVal;
        switchStatusLabel.style.color = stateVal === "ON" ? "var(--primary-color)" : "var(--text-muted)";
      }
      
      if (mainSwitchToggle && mainSwitchToggle.checked !== (stateVal === "ON")) {
        mainSwitchToggle.checked = (stateVal === "ON");
      }
    }
  } catch (err) {
    console.error(err);
  }
}

async function sendSwitchCommand(cmdState) {
  try {
    await fetch(`${API_BASE}/device/${MAIN_SWITCH_ID}/set`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: cmdState }),
    });
    if (switchStatusLabel) {
      switchStatusLabel.textContent = cmdState;
    }
  } catch (err) {
    console.error("Error enviando comando", err);
    if (mainSwitchToggle) {
      mainSwitchToggle.checked = !mainSwitchToggle.checked;
    }
  }
}

// --- SENSORES ---
function renderSensorsList() {
  if (!sensorsList) return;
  sensorsList.innerHTML = "";
  if (sensors.length === 0) return;

  sensors.forEach(sensor => {
    let icon = "sensors";
    if (sensor.device_id.includes("presencia")) icon = "directions_walk";
    if (sensor.device_id.includes("puerta") || sensor.device_id.includes("contact")) icon = "door_front";

    const item = document.createElement("div");
    item.className = "sensor-item";
    item.dataset.deviceId = sensor.device_id;
    
    item.innerHTML = `
      <div class="sensor-info">
        <span class="material-icons" style="color:var(--text-muted)">${icon}</span>
        <div>
          <div class="sensor-name">${sensor.name || sensor.device_id}</div>
          <div class="sensor-type" style="font-size:0.75rem; color:#6b7280">${sensor.type || "sensor"}</div>
        </div>
      </div>
      <div class="sensor-state" data-role="stateText">-</div>
    `;
    sensorsList.appendChild(item);
  });
}

async function updateSensorState(sensor) {
  if (!sensorsList) return;

  const item = sensorsList.querySelector(`[data-device-id="${sensor.device_id}"]`);
  if (!item) return;
  const stateSpan = item.querySelector('[data-role="stateText"]');

  try {
    const res = await fetch(`${API_BASE}/state/${sensor.device_id}`);
    if (res.ok) {
      const data = await res.json();
      const s = data.state || {};
      sensorStates[sensor.device_id] = s;

      if (typeof s.occupancy === "boolean") {
        stateSpan.textContent = s.occupancy ? "DETECTADO" : "Despejado";
        stateSpan.className = s.occupancy ? "sensor-state state-active" : "sensor-state state-inactive";
      } else if (typeof s.contact === "boolean") {
        stateSpan.textContent = s.contact ? "Cerrado" : "ABIERTO";
        stateSpan.className = s.contact ? "sensor-state state-inactive" : "sensor-state state-active";
      } else {
        stateSpan.textContent = "OK";
        stateSpan.className = "sensor-state";
      }
    }
  } catch (e) { 
    console.error(e);
    stateSpan.textContent = "Error"; 
  }
}

function startSensorsPolling() {
  setInterval(() => {
    sensors.forEach(s => updateSensorState(s));
    updateSwitchState();
  }, 2000);
}

// --- AUTOMATIZACIONES ---

function populateAutomationSelects() {
  const sSelect = document.getElementById("autoSensor");
  const tSelect = document.getElementById("autoTarget");
  if (!sSelect || !tSelect) return;
  
  sSelect.innerHTML = "";
  tSelect.innerHTML = "";
  
  sensors.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.device_id;
    opt.textContent = s.name || s.device_id;
    sSelect.appendChild(opt);
  });
  
  const optSw = document.createElement("option");
  optSw.value = MAIN_SWITCH_ID;
  optSw.textContent = "Luz Principal";
  tSelect.appendChild(optSw);
}

async function loadAutomations() {
  try {
    const res = await fetch(API_AUTOMATIONS);
    if (!res.ok) throw new Error("Error cargando automatizaciones");
    const autos = await res.json();
    const tbody = document.getElementById("automationsTableBody");
    if (!tbody) return;

    tbody.innerHTML = "";
    
    autos.forEach(auto => {
      const tr = document.createElement("tr");

      const name = auto.name || `Regla #${auto.id || "?"}`;

      let triggerText = "-";
      if (Array.isArray(auto.triggers) && auto.triggers.length > 0) {
        const t0 = auto.triggers[0];

        if (t0.source_type === "SCHEDULE") {
          const flags = auto.conditions || {};
          const tf = flags.time_from || "-";
          triggerText = `<small>Horario</small><br><b>A las ${tf}</b>`;
        } else {
          const dev   = t0.device_id || t0.alias || "trigger";
          const val   = t0.value !== undefined ? t0.value : "";
          const field = t0.field || "";
          triggerText = `<small>${dev}</small><br><b>${field} ${t0.operator || "=="} ${String(val)}</b>`;
        }
      } else if (auto.trigger) {
        triggerText = `<small>${auto.trigger.device_id}</small><br><b>${auto.trigger.field} == ${String(auto.trigger.value)}</b>`;
      }

      let actionText = "-";
      if (Array.isArray(auto.actions) && auto.actions.length > 0) {
        const a0 = auto.actions[0];
        if (a0.type === "MQTT_PUBLISH") {
          actionText = `MQTT → ${a0.mqtt_topic || ""}`;
        } else if (a0.type === "DELAY") {
          actionText = `Delay ${a0.delay_ms} ms`;
        } else if (a0.type === "HTTP_REQUEST") {
          const method = (a0.http_method || "GET").toUpperCase();
          const url    = a0.http_url || "";
          actionText   = `HTTP ${method} → ${url}`;
        } else if (a0.type === "TELEGRAM_NOTIFY") {
          let url = "";
          let text = "";
          try {
            if (a0.db_values_json) {
              const vals = JSON.parse(a0.db_values_json);
              url  = vals.url  || "";
              text = vals.text || "";
            }
          } catch (e) {}
          actionText = `TELEGRAM → ${text || url || "mensaje"}`;

        } else if (a0.type === "EMAIL_NOTIFY") {
          let to = "";
          try {
            if (a0.db_values_json) {
              const vals = JSON.parse(a0.db_values_json);
              to = vals.to || "";
            }
          } catch(e) {}
          actionText = `EMAIL → ${to || "destinatario"}`;
        } else {
          actionText = a0.type || "Acción";
        }
      }

      const enabled = auto.enabled !== undefined ? auto.enabled : true;

      tr.innerHTML = `
      <td>${name}</td>
      <td>${triggerText}</td>
      <td>${actionText}</td>
      <td style="text-align:center;">
        <input type="checkbox"
              ${enabled ? "checked" : ""}
              onchange="toggleAutomation(${auto.id}, this.checked)">
      </td>
      <td>
        <button class="btn" style="padding:5px;" onclick="viewAutomationLog(${auto.id}, '${name.replace(/'/g, "\\'")}')">
          <span class="material-icons">history</span>
        </button>
        <button class="btn" style="padding:5px;" onclick="editAutomation(${auto.id})">
          <span class="material-icons">edit</span>
        </button>
        <button class="btn" style="padding:5px; color:red" onclick="deleteAutomation(${auto.id})">
          <span class="material-icons">delete</span>
        </button>
      </td>
    `;

      tbody.appendChild(tr);
    });
  } catch (e) { 
    console.error("Error en loadAutomations", e); 
  }
}

window.deleteAutomation = async (id) => {
  if (!confirm("¿Eliminar regla?")) return;
  try {
    await fetch(`${API_AUTOMATIONS}/${id}`, { method: "DELETE" });
    await loadAutomations();
  } catch (e) {
    console.error("Error eliminando automatización", e);
  }
};

window.toggleAutomation = async (id, enabled) => {
  try {
    const url = `${API_AUTOMATIONS}/${id}/${enabled ? "enable" : "disable"}`;
    await fetch(url, { method: "POST" });
    await loadAutomations();
  } catch (e) {
    console.error("Error toggling automatización", e);
  }
};

window.editAutomation = async (id) => {
  try {
    const res = await fetch(`${API_AUTOMATIONS}/${id}`);
    if (!res.ok) throw new Error("Error cargando regla");
    const rule = await res.json();

    currentAutomationId   = rule.id;
    currentAutomationName = rule.name || "";

    const sensorSelect = document.getElementById("autoSensor");
    const fieldInput   = document.getElementById("autoField");
    const valueInput   = document.getElementById("autoValue");
    const actionType   = document.getElementById("autoActionType");
    const targetSelect = document.getElementById("autoTarget");
    const msgEl        = document.getElementById("automationMessage");
    const form         = document.getElementById("automationForm");
    const nameInput    = document.getElementById("autoName");
    const descInput    = document.getElementById("autoDescription");
    const timeFromInput    = document.getElementById("autoTimeFrom");
    const timeToInput      = document.getElementById("autoTimeTo");
    const triggerTypeSelect = document.getElementById("autoTriggerType");

    if (msgEl) {
      msgEl.textContent = `Editando: ${currentAutomationName}`;
      msgEl.style.color = "var(--primary-color)";
    }

    if (nameInput) nameInput.value = rule.name || "";
    if (descInput) descInput.value = rule.description || "";

    const t0 = Array.isArray(rule.triggers) && rule.triggers.length > 0 ? rule.triggers[0] : null;
    const a0 = Array.isArray(rule.actions) && rule.actions.length > 0 ? rule.actions[0] : null;

    const isSchedule = t0 && t0.source_type === "SCHEDULE";

    if (triggerTypeSelect) {
      triggerTypeSelect.value = isSchedule ? "schedule" : "sensor";
      setTriggerTypeUI(triggerTypeSelect.value);
    }

    if (!isSchedule && t0) {
      if (sensorSelect) sensorSelect.value = t0.device_id || sensorSelect.value;
      if (fieldInput)   fieldInput.value   = t0.field || "";
      if (valueInput)   valueInput.value   = t0.value ?? "";
    } else {
      // regla horaria: limpiamos campos de sensor
      if (sensorSelect && sensorSelect.options.length > 0) {
        sensorSelect.value = sensorSelect.options[0].value;
      }
      if (fieldInput) fieldInput.value = "";
      if (valueInput) valueInput.value = "";
    }

    if (a0 && a0.type === "MQTT_PUBLISH") {
      const topic = a0.mqtt_topic || "";
      const targetDeviceId = extractDeviceIdFromTopic(topic) || MAIN_SWITCH_ID;
      if (targetSelect) targetSelect.value = targetDeviceId;

      const payload = a0.mqtt_payload_template || "";
      let typeVal = "switch_on";
      if (payload.includes('"OFF"') || payload.includes("OFF")) {
        typeVal = "switch_off";
      }
      if (actionType) actionType.value = typeVal;
      setActionTypeUI(typeVal);

    } else if (a0 && a0.type === "HTTP_REQUEST") {
      const httpUrlInput   = document.getElementById("autoHttpUrl");
      const httpMethodSel  = document.getElementById("autoHttpMethod");
      const httpBodyInput  = document.getElementById("autoHttpBody");

      if (actionType)     actionType.value   = "http_request";
      if (httpUrlInput)   httpUrlInput.value = a0.http_url || "";
      if (httpMethodSel)  httpMethodSel.value = (a0.http_method || "POST").toUpperCase();
      if (httpBodyInput)  httpBodyInput.value = a0.http_body_template || a0.mqtt_payload_template || "";

      setActionTypeUI("http_request");
    } else if (a0 && a0.type === "TELEGRAM_NOTIFY") {
      const telegramUrlInp = document.getElementById("autoTelegramUrl");
      const telegramTxtInp = document.getElementById("autoTelegramText");

      let vals = {};
      try {
        if (a0.db_values_json) {
          vals = JSON.parse(a0.db_values_json);
        }
      } catch (e) {
        console.error("Error parseando db_values_json de TELEGRAM_NOTIFY", e);
      }

      if (actionType)       actionType.value    = "telegram_notify";
      if (telegramUrlInp)   telegramUrlInp.value = vals.url  || "";
      if (telegramTxtInp)   telegramTxtInp.value = vals.text || "";

      setActionTypeUI("telegram_notify");
      
    } else if (a0 && a0.type === "EMAIL_NOTIFY") {
      const emailToInput    = document.getElementById("autoEmailTo");
      const emailSubjectInp = document.getElementById("autoEmailSubject");
      const emailBodyInp    = document.getElementById("autoEmailBody");

      let vals = {};
      try {
        if (a0.db_values_json) {
          vals = JSON.parse(a0.db_values_json);
        }
      } catch(e) {
        console.error("Error parseando db_values_json de EMAIL_NOTIFY", e);
      }

      if (actionType)       actionType.value    = "email_notify";
      if (emailToInput)     emailToInput.value  = vals.to || "";
      if (emailSubjectInp)  emailSubjectInp.value = vals.subject || "";
      if (emailBodyInp)     emailBodyInp.value  = vals.body || "";

      setActionTypeUI("email_notify");
    }

    const flags = rule.conditions || {};

    if (timeFromInput) timeFromInput.value = flags.time_from || "";
    if (timeToInput)   timeToInput.value   = flags.time_to   || "";

    if (!flags.time_from && !flags.time_to && flags.night_only) {
      if (timeFromInput) timeFromInput.value = "20:00";
      if (timeToInput)   timeToInput.value   = "06:00";
    }

    if (form) {
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.innerHTML = `<span class="material-icons">save</span> Actualizar`;
    }
  } catch (e) {
    console.error("Error editando automatización", e);
  }
};

window.viewAutomationLog = async (id, name) => {
  try {
    const res = await fetch(`${API_AUTOMATIONS}/${id}/log?limit=20`);
    if (!res.ok) throw new Error("Error cargando historial");
    const logs = await res.json();
    showLogModal(name, logs);
  } catch (e) {
    console.error("Error viendo historial", e);
    alert("No se pudo cargar el historial de la regla.");
  }
};

function showLogModal(ruleName, logs) {
  const prev = document.getElementById("log-modal-overlay");
  if (prev) prev.remove();

  const overlay = document.createElement("div");
  overlay.id = "log-modal-overlay";
  overlay.style.position = "fixed";
  overlay.style.inset = "0";
  overlay.style.background = "rgba(0,0,0,0.5)";
  overlay.style.display = "flex";
  overlay.style.alignItems = "center";
  overlay.style.justifyContent = "center";
  overlay.style.zIndex = "9999";

  const card = document.createElement("div");
  card.style.background = "var(--card-bg, #fff)";
  card.style.borderRadius = "0.75rem";
  card.style.padding = "1rem";
  card.style.maxWidth = "600px";
  card.style.maxHeight = "80vh";
  card.style.overflowY = "auto";
  card.style.boxShadow = "0 10px 30px rgba(0,0,0,0.25)";
  card.style.width = "90%";

  const title = document.createElement("div");
  title.style.display = "flex";
  title.style.justifyContent = "space-between";
  title.style.alignItems = "center";
  title.style.marginBottom = "0.75rem";
  title.innerHTML = `
    <div>
      <h3 style="margin:0; font-size:1rem;">Historial — ${ruleName}</h3>
      <small style="color:#6b7280">Últimas ejecuciones</small>
    </div>
    <button id="log-modal-close" class="btn" style="padding:4px 8px;">
      <span class="material-icons">close</span>
    </button>
  `;

  const body = document.createElement("div");

  if (!logs || logs.length === 0) {
    body.innerHTML = `<p style="color:#6b7280; margin:0.5rem 0;">Sin ejecuciones registradas aún.</p>`;
  } else {
    const list = document.createElement("div");
    logs.forEach(entry => {
      const item = document.createElement("div");
      item.style.borderBottom = "1px solid #e5e7eb";
      item.style.padding = "0.5rem 0";

      const date = entry.executed_at || "";
      const result = entry.result || "";
      const message = entry.message || "";
      const eventDevice = entry.event?.device_id || "";
      const payloadPreview = entry.event?.payload
        ? JSON.stringify(entry.event.payload).slice(0, 80) + "..."
        : "";

      item.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <div style="font-size:0.85rem; color:#4b5563;">${date}</div>
            <div style="font-size:0.9rem; font-weight:500;">${result}</div>
            <div style="font-size:0.8rem; color:#6b7280;">${message}</div>
          </div>
          <div style="text-align:right; max-width:50%; font-size:0.75rem; color:#6b7280;">
            ${eventDevice ? `<div>Dispositivo: <b>${eventDevice}</b></div>` : ""}
            ${payloadPreview ? `<div>Payload: <code>${payloadPreview}</code></div>` : ""}
          </div>
        </div>
      `;
      list.appendChild(item);
    });
    body.appendChild(list);
  }

  card.appendChild(title);
  card.appendChild(body);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const closeBtn = document.getElementById("log-modal-close");
  if (closeBtn) {
    closeBtn.onclick = () => overlay.remove();
  }
  overlay.onclick = (e) => {
    if (e.target === overlay) overlay.remove();
  };
}

// --- UI helpers ---

function setTriggerTypeUI(triggerType) {
  const sensorBlock  = document.getElementById("sensorTriggerBlock");
  const sensorSelect = document.getElementById("autoSensor");
  const fieldSelect  = document.getElementById("autoField");
  const valueInput   = document.getElementById("autoValue");

  if (!sensorBlock) return;

  if (triggerType === "schedule") {
    sensorBlock.style.display = "none";
    if (sensorSelect) sensorSelect.removeAttribute("required");
    if (fieldSelect)  fieldSelect.removeAttribute("required");
    if (valueInput)   valueInput.removeAttribute("required");
  } else {
    sensorBlock.style.display = "";
    if (sensorSelect) sensorSelect.setAttribute("required", "required");
    if (fieldSelect)  fieldSelect.setAttribute("required", "required");
    if (valueInput)   valueInput.setAttribute("required", "required");
  }
}

function setActionTypeUI(actionType) {
  const mqttBlock      = document.getElementById("mqttActionBlock");
  const httpBlock      = document.getElementById("httpActionBlock");
  const emailBlock     = document.getElementById("emailActionBlock");
  const telegramBlock  = document.getElementById("telegramActionBlock");

  const targetSelect   = document.getElementById("autoTarget");
  const httpUrlInput   = document.getElementById("autoHttpUrl");
  const emailToInput   = document.getElementById("autoEmailTo");
  const telegramUrlInp = document.getElementById("autoTelegramUrl");
  const telegramTxtInp = document.getElementById("autoTelegramText");

  if (!mqttBlock || !httpBlock || !emailBlock || !telegramBlock) return;

  if (actionType === "http_request") {
    mqttBlock.style.display      = "none";
    httpBlock.style.display      = "";
    emailBlock.style.display     = "none";
    telegramBlock.style.display  = "none";

    if (targetSelect)   targetSelect.removeAttribute("required");
    if (httpUrlInput)   httpUrlInput.setAttribute("required", "required");
    if (emailToInput)   emailToInput.removeAttribute("required");
    if (telegramUrlInp) telegramUrlInp.removeAttribute("required");
    if (telegramTxtInp) telegramTxtInp.removeAttribute("required");

  } else if (actionType === "email_notify") {
    mqttBlock.style.display      = "none";
    httpBlock.style.display      = "none";
    emailBlock.style.display     = "";
    telegramBlock.style.display  = "none";

    if (targetSelect)   targetSelect.removeAttribute("required");
    if (httpUrlInput)   httpUrlInput.removeAttribute("required");
    if (emailToInput)   emailToInput.setAttribute("required", "required");
    if (telegramUrlInp) telegramUrlInp.removeAttribute("required");
    if (telegramTxtInp) telegramTxtInp.removeAttribute("required");

  } else if (actionType === "telegram_notify") {
    mqttBlock.style.display      = "none";
    httpBlock.style.display      = "none";
    emailBlock.style.display     = "none";
    telegramBlock.style.display  = "";

    if (targetSelect)   targetSelect.removeAttribute("required");
    if (httpUrlInput)   httpUrlInput.removeAttribute("required");
    if (emailToInput)   emailToInput.removeAttribute("required");
    if (telegramUrlInp) telegramUrlInp.setAttribute("required", "required");
    if (telegramTxtInp) telegramTxtInp.setAttribute("required", "required");

  } else {
    // switch_on / switch_off (MQTT)
    mqttBlock.style.display      = "";
    httpBlock.style.display      = "none";
    emailBlock.style.display     = "none";
    telegramBlock.style.display  = "none";

    if (targetSelect)   targetSelect.setAttribute("required", "required");
    if (httpUrlInput)   httpUrlInput.removeAttribute("required");
    if (emailToInput)   emailToInput.removeAttribute("required");
    if (telegramUrlInp) telegramUrlInp.removeAttribute("required");
    if (telegramTxtInp) telegramTxtInp.removeAttribute("required");
  }
}


// --- Lógica de campos dinámicos ---

async function onAutomationSensorChange() {
  const sensorSelect = document.getElementById("autoSensor");
  const fieldSelect  = document.getElementById("autoField");
  const valueInput   = document.getElementById("autoValue");
  const valueOptions = document.getElementById("autoValueOptions");
  if (!sensorSelect || !fieldSelect) return;

  const deviceId = sensorSelect.value;
  if (!deviceId) return;

  const device = Array.isArray(allDevices)
    ? allDevices.find(d => d.device_id === deviceId)
    : null;

  let state = sensorStates[deviceId];
  if (!state) {
    try {
      const res = await fetch(`${API_BASE}/state/${deviceId}`);
      if (res.ok) {
        const data = await res.json();
        state = data.state || {};
        sensorStates[deviceId] = state;
      } else {
        state = {};
      }
    } catch (e) {
      console.error("Error obteniendo estado del dispositivo para campos", e);
      state = {};
    }
  }

  const knownFields  = getKnownFieldsForDevice(device);
  const stateFields  = Object.keys(state || {});
  const allFields    = Array.from(new Set([...knownFields, ...stateFields]));

  fieldSelect.innerHTML = "";
  if (valueInput)   valueInput.value   = "";
  if (valueOptions) valueOptions.innerHTML = "";

  if (allFields.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Sin datos disponibles";
    opt.disabled = true;
    opt.selected = true;
    fieldSelect.appendChild(opt);
    return;
  }

  const placeholderOpt = document.createElement("option");
  placeholderOpt.value = "";
  placeholderOpt.textContent = "Selecciona un campo";
  placeholderOpt.disabled = true;
  placeholderOpt.selected = true;
  fieldSelect.appendChild(placeholderOpt);

  allFields.forEach(k => {
    const opt = document.createElement("option");
    opt.value = k;
    opt.textContent = k;
    fieldSelect.appendChild(opt);
  });
}

async function onAutomationFieldChange() {
  const sensorSelect = document.getElementById("autoSensor");
  const fieldSelect  = document.getElementById("autoField");
  const valueInput   = document.getElementById("autoValue");
  const valueOptions = document.getElementById("autoValueOptions");
  if (!sensorSelect || !fieldSelect || !valueInput || !valueOptions) return;

  const deviceId = sensorSelect.value;
  const field    = fieldSelect.value;
  if (!deviceId || !field) return;

  let state = sensorStates[deviceId];
  if (!state) {
    try {
      const res = await fetch(`${API_BASE}/state/${deviceId}`);
      if (res.ok) {
        const data = await res.json();
        state = data.state || {};
        sensorStates[deviceId] = state;
      } else {
        state = {};
      }
    } catch (e) {
      console.error("Error obteniendo estado para valores", e);
      state = {};
    }
  }

  const rawVal = state[field];
  valueOptions.innerHTML = "";
  valueInput.value = "";

  const booleanFieldNames = ["occupancy", "contact", "state", "presence", "open", "closed"];
  const isBooleanField =
    typeof rawVal === "boolean" || booleanFieldNames.includes(field.toLowerCase());

  if (isBooleanField) {
    ["true", "false"].forEach(v => {
      const opt = document.createElement("option");
      opt.value = v;
      valueOptions.appendChild(opt);
    });
    return;
  }

  if (typeof rawVal === "number") {
    const opt = document.createElement("option");
    opt.value = String(rawVal);
    valueOptions.appendChild(opt);
    valueInput.value = String(rawVal);
    return;
  }

  if (rawVal !== undefined && rawVal !== null) {
    const opt = document.createElement("option");
    opt.value = String(rawVal);
    valueOptions.appendChild(opt);
    valueInput.value = String(rawVal);
    return;
  }
}

// --- Crear / actualizar reglas ---

async function createAutomationFromForm(e) {
  e.preventDefault();

  const triggerTypeSelect = document.getElementById("autoTriggerType");
  const triggerType = triggerTypeSelect ? triggerTypeSelect.value : "sensor";

  const sensorSelect = document.getElementById("autoSensor");
  const fieldInput   = document.getElementById("autoField");
  const valueInput   = document.getElementById("autoValue");
  const actionType   = document.getElementById("autoActionType");
  const targetSelect = document.getElementById("autoTarget");
  const msgEl        = document.getElementById("automationMessage");
  const form         = document.getElementById("automationForm");
  const nameInput    = document.getElementById("autoName");
  const descInput    = document.getElementById("autoDescription");
  const timeFromInput    = document.getElementById("autoTimeFrom");
  const timeToInput      = document.getElementById("autoTimeTo");

  if (!actionType || !targetSelect) {
    console.error("Faltan elementos de acción en el formulario de automatización");
    return;
  }

  const customName = nameInput ? nameInput.value.trim() : "";
  const customDesc = descInput ? descInput.value.trim() : "";

  const actionTarget  = targetSelect.value;
  const actionTypeVal = actionType.value;

  const timeFrom = timeFromInput ? timeFromInput.value : "";
  const timeTo   = timeToInput   ? timeToInput.value   : "";

  let triggers = [];
  let legacyTrigger = {};
  let ruleName = customName;

  if (triggerType === "sensor") {
    if (!sensorSelect || !fieldInput || !valueInput) {
      console.error("Faltan elementos de sensor en el formulario");
      return;
    }

    const deviceId  = sensorSelect.value;
    const fieldName = fieldInput.value;
    const rawValue  = valueInput.value;
    const parsedVal = parseVal(rawValue);
    const valueType = inferType(rawValue);

    const fallbackName = `Regla ${deviceId}.${fieldName} == ${rawValue}`;
    ruleName = ruleName || fallbackName;

    triggers = [
      {
        alias: "sensor_trigger",
        source_type: "MQTT",
        mqtt_topic: "zigbee2mqtt/" + deviceId,
        device_id: deviceId,
        event_type: "state_change",
        field: fieldName,
        operator: "==",
        value: parsedVal,
        value_type: valueType,
        window_seconds: 0
      }
    ];

    legacyTrigger = {
      type: "sensor_event",
      device_id: deviceId,
      field: fieldName,
      value: parsedVal
    };
  } else {
    // REGLA HORARIA (sin sensor)
    if (!timeFrom) {
      if (msgEl) {
        msgEl.textContent = "Para reglas horarias debes indicar la hora de inicio.";
        msgEl.style.color = "red";
      }
      return;
    }

    const fallbackName = `Regla horaria ${timeFrom}${timeTo ? " – " + timeTo : ""}`;
    ruleName = ruleName || fallbackName;

    triggers = [
      {
        alias: "schedule_trigger",
        source_type: "SCHEDULE",
        mqtt_topic: null,
        device_id: null,
        event_type: "time_tick",
        field: null,
        operator: null,
        value: null,
        value_type: null,
        window_seconds: null
      }
    ];

    legacyTrigger = {
      type: "schedule",
      time_from: timeFrom,
      time_to: timeTo || null
    };
  }

  // Condiciones de tiempo
  const conditions = {};
  if (triggerType === "sensor") {
    if (timeFrom && timeTo) {
      conditions.time_from = timeFrom;
      conditions.time_to   = timeTo;
    }
  } else {
    if (timeFrom) conditions.time_from = timeFrom;
    if (timeTo)   conditions.time_to   = timeTo;
  }

  const payload = {
    name: ruleName,
    description: customDesc,
    enabled: true,
    priority: 10,
    trigger_mode: "ANY",
    cooldown_seconds: triggerType === "schedule" ? 60 : 5,

    triggers: triggers,
    conditions: conditions,

    actions: buildActionsFromForm(actionTypeVal, actionTarget),

    legacy: {
      trigger: legacyTrigger,
      action: {
        type: actionTypeVal,
        target: actionTarget
      }
    }
  };

  try {
    let res;
    if (currentAutomationId) {
      res = await fetch(`${API_AUTOMATIONS}/${currentAutomationId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } else {
      res = await fetch(API_AUTOMATIONS, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    }

    if (!res.ok) throw new Error("Error al guardar la automatización");

    if (msgEl) {
      msgEl.textContent = currentAutomationId
        ? "Automatización actualizada correctamente"
        : "Automatización guardada correctamente";
      msgEl.style.color = "green";
    }

    currentAutomationId   = null;
    currentAutomationName = "";

    if (form) {
      form.reset();
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.innerHTML = `<span class="material-icons">save</span> Guardar`;
    }

    const triggerTypeSelect2 = document.getElementById("autoTriggerType");
    if (triggerTypeSelect2) {
      triggerTypeSelect2.value = "sensor";
      setTriggerTypeUI("sensor");
    }

    const actionTypeSelect2 = document.getElementById("autoActionType");
    if (actionTypeSelect2) {
      actionTypeSelect2.value = "switch_on";
      setActionTypeUI("switch_on");
    }

    await loadAutomations();
  } catch (err) {
    console.error("Error guardando automatización", err);
    if (msgEl) {
      msgEl.textContent = "Error al guardar la automatización";
      msgEl.style.color = "red";
    }
  }
}

// --- Helpers ---

function parseVal(v) {
  if (typeof v !== "string") return v;
  const lower = v.toLowerCase();
  if (lower === "true")  return true;
  if (lower === "false") return false;
  const num = Number(v);
  if (!isNaN(num)) return num;
  return v;
}

function getKnownFieldsForDevice(device) {
  const fields = new Set();
  if (!device) return [];

  const id    = (device.device_id || "").toLowerCase();
  const model = (device.model      || "").toLowerCase();
  const tag   = id + " " + model;

  if (tag.includes("presen") || tag.includes("motion") || tag.includes("occupancy")) {
    ["occupancy", "battery", "linkquality", "illuminance", "illuminance_lux"].forEach(f => fields.add(f));
  }

  if (tag.includes("door") || tag.includes("puerta") || tag.includes("contact")) {
    ["contact", "battery", "linkquality"].forEach(f => fields.add(f));
  }

  if (tag.includes("prox") || tag.includes("distance") || tag.includes("range")) {
    ["distance", "presence", "battery", "linkquality"].forEach(f => fields.add(f));
  }

  if (tag.includes("switch") || tag.includes("relay") || tag.includes("luz")) {
    ["state", "power", "linkquality"].forEach(f => fields.add(f));
  }

  return Array.from(fields);
}

function inferType(raw) {
  if (typeof raw !== "string") return "string";
  const lower = raw.toLowerCase();
  if (lower === "true" || lower === "false") return "boolean";
  const num = Number(raw);
  if (!isNaN(num)) return "number";
  return "string";
}

function buildActionsFromForm(actionType, targetDeviceId) {
  const actions = [];

  if (actionType === "switch_on" || actionType === "switch_off") {
    const topic = "zigbee2mqtt/" + targetDeviceId + "/set";
    const stateValue = actionType === "switch_on" ? "ON" : "OFF";

    actions.push({
      type: "MQTT_PUBLISH",
      mqtt_topic: topic,
      mqtt_payload_template: JSON.stringify({ state: stateValue })
    });

  } else if (actionType === "http_request") {
    const httpUrlInput   = document.getElementById("autoHttpUrl");
    const httpMethodSel  = document.getElementById("autoHttpMethod");
    const httpBodyInput  = document.getElementById("autoHttpBody");

    const url    = httpUrlInput  ? httpUrlInput.value.trim()  : "";
    const method = httpMethodSel ? httpMethodSel.value.trim() : "POST";
    const body   = httpBodyInput ? httpBodyInput.value        : "";

    actions.push({
      type: "HTTP_REQUEST",
      http_url: url || null,
      http_method: method || "POST",
      http_body_template: body || null,
      http_headers_json: null
    });

  } else if (actionType === "email_notify") {
    const emailToInput    = document.getElementById("autoEmailTo");
    const emailSubjectInp = document.getElementById("autoEmailSubject");
    const emailBodyInp    = document.getElementById("autoEmailBody");

    const to      = emailToInput    ? emailToInput.value.trim()    : "";
    const subject = emailSubjectInp ? emailSubjectInp.value.trim() : "";
    const body    = emailBodyInp    ? emailBodyInp.value           : "";

    actions.push({
      type: "EMAIL_NOTIFY",
      db_values_json: JSON.stringify({ to, subject, body })
    });

  } else if (actionType === "telegram_notify") {
    const telegramUrlInp = document.getElementById("autoTelegramUrl");
    const telegramTxtInp = document.getElementById("autoTelegramText");

    const url  = telegramUrlInp ? telegramUrlInp.value.trim() : "";
    const text = telegramTxtInp ? telegramTxtInp.value        : "";

    actions.push({
      type: "TELEGRAM_NOTIFY",
      db_values_json: JSON.stringify({ url, text })
    });
  }

  return actions;
}


function extractDeviceIdFromTopic(topic) {
  if (!topic) return null;
  const parts = topic.split("/");
  if (parts.length >= 2) return parts[1];
  return null;
}
