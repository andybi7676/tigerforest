import { config } from "./config.js";
import { AppError, duties } from "./rotation.js";

const panel = document.querySelector("#panel");
const account = document.querySelector("#account");
const feedback = document.querySelector("#feedback");
const message = document.querySelector("#message");
const retry = document.querySelector("#retry");
const editor = document.querySelector("#editor");
const form = document.querySelector("#editor-form");
const zone = "Asia/Taipei";
const stamp = new Intl.DateTimeFormat("zh-TW", { timeZone: zone, dateStyle: "short", timeStyle: "short" });
const dateOnly = new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" });
const monthDay = new Intl.DateTimeFormat("zh-TW", { timeZone: "UTC", month: "numeric", day: "numeric" });
const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
let session, dashboard, busy = false, sessionVersion = 0, editorContext, loginIssue = "";

function text(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => escapes[character]);
}

function resident(id) {
  return text(dashboard.residents[id] ?? "室友");
}

function thisWeek() {
  const taipeiDate = dateOnly.formatToParts(new Date());
  const part = name => Number(taipeiDate.find(item => item.type === name).value);
  const first = new Date(Date.UTC(part("year"), part("month") - 1, part("day")));
  first.setUTCDate(first.getUTCDate() - (first.getUTCDay() + 6) % 7);
  const last = new Date(first);
  last.setUTCDate(first.getUTCDate() + 6);
  return `${monthDay.format(first)}–${monthDay.format(last)}`;
}

function updateMessage(value = "", action, error = false) {
  feedback.hidden = !value;
  feedback.dataset.error = String(error);
  message.textContent = value;
  retry.hidden = !action;
  retry.onclick = action ?? null;
}

function hero(title, subtitle) {
  return `<div class="hero">
    <div><h1>${title}</h1><p>${subtitle}</p></div>
    <div class="hero-art" aria-hidden="true"><span>🐯</span></div>
  </div>`;
}

function showLogin(status = "", canSignIn = true) {
  account.replaceChildren();
  panel.setAttribute("aria-busy", "false");
  panel.innerHTML = `
    <section class="login" aria-labelledby="login-title">
      <h1 id="login-title">室友登入</h1>
      <p role="status">${text(status || "使用已登記的 Google 帳號。")}</p>
      ${canSignIn ? '<button class="button primary" type="button" data-action="sign-in">使用 Google 登入</button>'
        : ""}
    </section>`;
}

function clearDashboard() {
  dashboard = undefined;
  editorContext = undefined;
  if (editor.open) editor.close();
  form.replaceChildren();
  updateMessage();
}

async function rejectSession(status) {
  const version = sessionVersion;
  loginIssue = status;
  clearDashboard();
  showLogin(status, false);
  await session.signOut().catch(() => {});
  if (version === sessionVersion) {
    showLogin(status);
    loginIssue = "";
  }
}

function renderCard(key, duty) {
  const rotation = dashboard.rotations[key];
  const current = rotation.queue[0];
  const mine = current === dashboard.person.id;
  return `<article class="card" data-duty="${key}" aria-labelledby="${key}-title">
    <div class="card-head">
      <h2 id="${key}-title"><span class="duty-icon" aria-hidden="true">${duty.icon}</span>${duty.name}</h2>
      <p class="round">第 ${rotation.round} 輪</p>
    </div>
    <ol class="queue" aria-label="${duty.name}目前順序">
      ${rotation.queue.map((id, index) => `<li>
        <span class="position">${index + 1}</span>
        <span class="queue-name">${resident(id)}</span>
        ${index < 2 ? `<small>${index === 0 ? (mine ? "輪到你" : "目前值日") : "下一位"}</small>` : ""}
      </li>`).join("")}
      ${rotation.queue.length === 1 ? `<li class="queue-next">
        <span class="position" aria-hidden="true">↳</span><span class="queue-name">${resident(rotation.next)}</span>
        <small>下一輪首位</small>
      </li>` : ""}
    </ol>
    ${rotation.credits ? `<p class="debit">你還可抵扣 ${rotation.credits} 次</p>` : ""}
    <button class="button primary complete" type="button" data-action="complete"
      aria-label="${duty.name}，${mine ? duty.complete : duty.substitute}">
      ${mine ? duty.complete : duty.substitute}
    </button>
    ${rotation.queue.length > 1 || dashboard.person.admin ? `<div class="card-actions">
      ${rotation.queue.length > 1 ? '<button class="button secondary" type="button" data-action="swap">交換本輪順序</button>' : ""}
      ${dashboard.person.admin ? '<button class="button ghost" type="button" data-action="order">預設順序</button>' : ""}
    </div>` : ""}
  </article>`;
}

function describe(event) {
  const name = duties[event.duty].name;
  const who = resident(event.actor);
  if (event.type === "swap") {
    return `${who}交換了${name}的 ${resident(event.first)} 和 ${resident(event.second)}。`;
  }
  if (event.type === "order") {
    const order = ids => ids.map(resident).join("、");
    return `${who}調整了${name}的預設順序。<small>原順序 ${order(event.before)}<br>新順序 ${order(event.after)}</small>`;
  }
  const completed = event.substituted
    ? `${who}代 ${resident(event.assigned)} 完成${name}，新增 1 次抵扣。`
    : `${who}完成${name}。`;
  const skips = event.skipped.map(skip =>
    `<small>${resident(skip.resident)}在第 ${skip.round} 輪抵扣 1 次，剩餘 ${skip.remaining} 次。</small>`
  ).join("");
  const statuses = {
    sent: "接班通知已寄出", pending: "接班通知待寄",
    sending: "接班通知寄送中", retry: "接班通知待重試", expired: "接班通知已逾期",
    superseded: "值日生已更換，取消原通知", no_address: "接班人尚未設定信箱"
  };
  const mail = event.notification;
  return `${completed}${skips}<small>${statuses[mail.status]} · ${resident(mail.to)}</small>`;
}

function render() {
  panel.setAttribute("aria-busy", String(busy));
  account.innerHTML = `<span class="account-name">${resident(dashboard.person.id)}${dashboard.person.admin ? " · 管理員" : ""}</span>
    <button class="button ghost" type="button" data-action="sign-out">登出</button>`;
  panel.innerHTML = `
    ${hero("本週輪值", thisWeek())}
    <div class="board">${Object.entries(duties).map(([key, duty]) => renderCard(key, duty)).join("")}</div>
    <section class="history" aria-labelledby="history-title">
      <div class="history-head">
        <h2 id="history-title">操作紀錄</h2>
        <button class="button ghost" type="button" data-action="refresh">更新資料</button>
      </div>
      ${dashboard.events.length ? `<ul class="history-list">${dashboard.events.map(event => `
        <li><time datetime="${text(event.at)}">${stamp.format(new Date(event.at))}</time>
          <div>${describe(event)}</div></li>`).join("")}</ul>`
        : '<p class="empty">目前還沒有操作紀錄。</p>'}
      ${dashboard.cursor ? '<button class="button ghost" type="button" data-action="more">載入更早的紀錄</button>' : ""}
    </section>`;
}

async function apiRequest({ command, cursor } = {}) {
  const token = await session.token();
  if (!token) throw new AppError(401, "請先登入。");
  const url = new URL("api/house", config.apiBase.replace(/\/?$/, "/"));
  if (cursor) url.searchParams.set("before", cursor);
  const response = await fetch(url, {
    method: command ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(command && { "Content-Type": "application/json" })
    },
    ...(command && { body: JSON.stringify(command) }),
    signal: AbortSignal.timeout(35000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new AppError(response.status, result.error || "暫時無法連線，請稍後再試。");
  }
  return result;
}

async function load({ command, cursor } = {}, trigger) {
  if (busy) return;
  const version = sessionVersion;
  busy = true;
  panel.setAttribute("aria-busy", "true");
  if (trigger) trigger.disabled = true;
  updateMessage();

  try {
    const data = await apiRequest({ command, cursor });
    if (version !== sessionVersion) return;
    dashboard = cursor ? {
      ...dashboard, events: [...dashboard.events, ...data.events], cursor: data.cursor
    } : data;
    render();

    if (command) {
      const target = panel.querySelector(`[data-duty="${command.duty}"] [data-action="${command.type}"]`);
      const event = dashboard.events.find(item => item._id.endsWith(command.id));
      const notifications = {
        sent: "已登記完成，接班通知已寄出。", retry: "已登記完成，接班通知會重試。",
        superseded: "已登記完成。值日生已更新。", no_address: "已登記完成。接班人尚未設定信箱。"
      };
      updateMessage(command.type === "complete"
        ? notifications[event?.notification?.status] ?? "已登記完成，接班通知待寄。"
        : command.type === "swap" ? "已交換本輪順序。" : "已儲存，從下一輪生效。");
      (target ?? panel.querySelector(`[data-duty="${command.duty}"] [data-action="complete"]`))?.focus();
    }
    if (cursor) (panel.querySelector('[data-action="more"]') ?? panel.querySelector('[data-action="refresh"]'))?.focus();
  } catch (error) {
    if (version !== sessionVersion) return;
    if (error.status === 409) {
      try {
        const current = await apiRequest();
        if (version !== sessionVersion) return;
        dashboard = current;
        render();
      } catch (refreshError) {
        if (version !== sessionVersion) return;
        if (refreshError.status === 401 || refreshError.status === 403) {
          await rejectSession(refreshError.message);
        } else {
          updateMessage("排班剛更新。請重新整理後再操作。", () => load(), true);
        }
        return;
      }
      updateMessage(error.message, undefined, true);
    } else if (error.status === 403 || error.status === 401) {
      await rejectSession(error.message);
    } else {
      if (!dashboard) showLogin("暫時無法開啟輪值板。");
      const retryable = !error.status || error.status >= 500;
      updateMessage(
        error instanceof AppError ? error.message : "暫時無法連線，請稍後再試。",
        retryable ? () => load({ command, cursor }) : undefined,
        true
      );
    }
  } finally {
    if (version === sessionVersion) {
      busy = false;
      panel.setAttribute("aria-busy", "false");
      if (trigger) trigger.disabled = false;
    }
  }
}

function options(ids, selected) {
  return ids.map(id => `<option value="${text(id)}" ${id === selected ? "selected" : ""}>${resident(id)}</option>`).join("");
}

function openEditor(type, duty) {
  const rotation = dashboard.rotations[duty];
  editorContext = { type, duty, revision: rotation.revision };
  const room = duties[duty].name;
  let controls;
  let title;
  if (type === "swap") {
    title = `交換本輪順序 · ${room}`;
    controls = `<label>第一位<select name="first">${options(rotation.queue, rotation.queue[0])}</select></label>
      <label>第二位<select name="second">${options(rotation.queue, rotation.queue[1])}</select></label>
      <label class="check"><input name="agreed" type="checkbox" required>已取得雙方同意</label>`;
  } else {
    title = `預設順序 · ${room}`;
    controls = `<p class="subtle">從下一輪開始使用這個順序。</p>${rotation.order.map((id, index) => `
      <label>第 ${index + 1} 位<select name="order">${options(rotation.order, id)}</select></label>`).join("")}`;
  }
  form.innerHTML = `<h2 id="editor-title">${title}</h2>${controls}
    <p class="subtle" role="alert" hidden></p><div class="form-actions">
      <button class="button secondary" type="button" data-action="close-editor">取消</button>
      <button class="button primary" type="submit">確認</button>
    </div>`;
  editor.showModal();
}

form.addEventListener("submit", event => {
  event.preventDefault();
  if (!editorContext) return;
  const data = new FormData(form);
  const { type } = editorContext;
  const changes = type === "swap" ? {
    first: data.get("first"), second: data.get("second"), agreed: data.has("agreed")
  } : { order: data.getAll("order") };
  const collision = type === "swap" ? changes.first === changes.second
    : new Set(changes.order).size !== changes.order.length;
  if (collision) {
    const warning = form.querySelector("[role=alert]");
    warning.textContent = type === "swap" ? "請選擇兩位不同的室友。" : "每位室友只能在順序中出現一次。";
    warning.hidden = false;
    return;
  }
  editor.close();
  load({ command: { ...editorContext, ...changes, id: crypto.randomUUID() } });
});

document.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action } = button.dataset;
  const duty = button.closest("[data-duty]")?.dataset.duty;
  switch (action) {
    case "sign-in":
      button.disabled = true;
      updateMessage();
      try {
        await session.signIn();
      } catch (error) {
        updateMessage("無法完成 Google 登入。請再試一次，並確認瀏覽器允許登入視窗。", undefined, true);
      } finally {
        button.disabled = false;
      }
      break;
    case "sign-out":
      await session.signOut().catch(() => updateMessage("無法登出，請再試一次。", undefined, true));
      break;
    case "close-editor":
      editor.close();
      break;
    case "complete":
      load({ command: {
        type: action, duty, revision: dashboard.rotations[duty].revision, id: crypto.randomUUID()
      } }, button);
      break;
    case "swap":
    case "order":
      if (!busy) openEditor(action, duty);
      break;
    case "refresh":
      load({}, button);
      break;
    case "more":
      load({ cursor: dashboard.cursor }, button);
      break;
  }
});

window.addEventListener("pagehide", event => {
  if (!event.persisted) return;
  sessionVersion += 1;
  busy = false;
  clearDashboard();
  showLogin("正在驗證登入…", false);
});

window.addEventListener("pageshow", event => {
  if (event.persisted && session) load();
});

if (config.apiBase && config.firebase.apiKey) {
  try {
    const { connectAuth } = await import("./auth.js");
    session = connectAuth(config, user => {
      sessionVersion += 1;
      busy = false;
      clearDashboard();
      if (user) {
        showLogin("正在驗證登入…", false);
        load();
      } else {
        showLogin(loginIssue);
        loginIssue = "";
      }
    });
  } catch (error) {
    showLogin("登入服務暫時無法使用，請稍後再試。", false);
  }
} else {
  showLogin("正式環境尚未設定。", false);
}
