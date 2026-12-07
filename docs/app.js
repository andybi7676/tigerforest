import { config } from "./config.js";
import { AppError, duties, startingRounds } from "./rotation.js?v=3";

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
let swapDraft, dragging, dragFrame = 0, ignoreDragClickUntil = 0;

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
  swapDraft = undefined;
  stopDrag();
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

function renderTurn(turn, index, draft, tones) {
  const current = index === 0;
  const selected = draft && [draft.first, draft.second].includes(turn.position);
  return `<li ${current ? 'data-current="true"' : ""} ${draft ? `data-turn-id="${turn.position}" data-turn-round="${turn.round}"` : ""}>
    ${draft
      ? `<button class="handle" type="button" data-action="choose-slot" data-slot="${turn.position}"
          aria-label="拖曳或選擇 ${resident(turn.id)}" aria-pressed="${selected}"><span aria-hidden="true">⠿</span></button>`
      : `<span class="position">${index + 1}</span>`}
    <div class="queue-name">${resident(turn.id)}
      ${current ? `<small>${turn.id === dashboard.person.id && !draft ? "輪到你" : "目前值日"}</small>` : ""}
    </div>
    <span class="round-tag" data-tone="${tones.get(turn.round)}">第 ${turn.round} 輪</span>
  </li>`;
}

function roundsTone(turns) {
  return new Map([...new Set(turns.map(turn => turn.round))]
    .sort((a, b) => a - b).map((round, index) => [round, index % 7]));
}

function listTurns(rotation, draft) {
  const slots = [...rotation.turns, ...rotation.later].map((turn, position) => ({ ...turn, position }));
  if (draft?.kind === "edit") {
    const next = startingRounds(slots);
    for (const [id, value] of Object.entries(draft.rounds)) {
      if (validRound(value)) next[id] = Number(value);
    }
    return draft.positions.map(position => {
      const slot = slots[position];
      return { ...slot, round: next[slot.id]++ };
    });
  }
  if (draft?.second !== undefined) [slots[draft.first], slots[draft.second]] = [slots[draft.second], slots[draft.first]];
  return slots;
}

const validRound = value => Number.isSafeInteger(Number(value))
  && Number(value) >= 1 && Number(value) <= Number.MAX_SAFE_INTEGER - 3;

function renderCard(key, duty) {
  const rotation = dashboard.rotations[key];
  const current = rotation.turns[0].id;
  const mine = current === dashboard.person.id;
  const draft = swapDraft?.duty === key ? swapDraft : undefined;
  const all = listTurns(rotation, draft);
  const visible = rotation.turns.length;
  const turns = draft ? all : all.slice(0, visible);
  const later = draft ? [] : all.slice(visible);
  const tones = roundsTone(all);
  const editing = draft?.kind === "edit";
  const hasPair = draft?.second !== undefined;
  const editableSwap = all.some((turn, index) => all.slice(index + 1).some(next => next.round === turn.round));
  return `<article class="card" data-duty="${key}" aria-labelledby="${key}-title">
    <div class="card-head">
      <h2 id="${key}-title"><span class="duty-icon" aria-hidden="true">${duty.icon}</span>${duty.name}</h2>
    </div>
    ${draft ? `<p class="swap-help subtle">${editing
      ? "拖曳左側把手調整 12 個班次，或依序點選起點和目的地。"
      : "拖曳左側把手，或依序點選同一輪的兩個班次。"}</p>` : ""}
    ${draft ? '<p class="draft-message" role="status"></p>' : ""}
    ${rotation.needsRepair ? '<p class="draft-message">班表需要重新排序。以下是建議班表，請由管理員儲存。</p>' : ""}
    ${editing ? `<fieldset class="round-inputs"><legend>每位室友的下一班輪次</legend>
      ${Object.entries(draft.rounds).map(([id, round]) => `<label>${resident(id)}
        <input type="number" min="1" max="${Number.MAX_SAFE_INTEGER - 3}" step="1" required
          value="${text(round)}" data-round-for="${text(id)}"></label>`).join("")}
    </fieldset>` : ""}
    <ol class="queue ${draft ? "queue-edit" : ""}" aria-label="${duty.name}目前順序">
      ${turns.map((turn, index) => renderTurn(turn, index, draft, tones)).join("")}
    </ol>
    ${later.length ? `<details class="queue-details">
      <summary>展開後面 ${later.length} 個班次</summary>
      <ol class="queue" start="${visible + 1}">${later.map((turn, index) => renderTurn(turn, visible + index, null, tones)).join("")}</ol>
    </details>` : ""}
    ${draft ? `<div class="swap-controls">
      ${hasPair ? '<label class="swap-consent"><input type="checkbox" name="agreed">已取得雙方同意</label>' : ""}
      <div class="card-actions">
        <button class="button secondary" type="button" data-action="cancel-swap">取消</button>
        <button class="button primary" type="button" data-action="save-swap" ${editing || hasPair ? "" : "disabled"}>
          ${editing ? "儲存班表" : "確認交換"}
        </button>
      </div>
    </div>` : `${rotation.needsRepair ? "" : `<button class="button primary complete" type="button" data-action="complete"
      aria-label="${duty.name}，${mine ? duty.complete : duty.early}">
      ${mine ? duty.complete : duty.early}
    </button>`}
    ${(editableSwap && !rotation.needsRepair) || dashboard.person.admin ? `<div class="card-actions">
      ${editableSwap && !rotation.needsRepair ? '<button class="button secondary" type="button" data-action="swap">交換順序</button>' : ""}
      ${dashboard.person.admin && !rotation.needsRepair ? `<button class="button ghost" type="button" data-action="order">預設順序</button>
        <button class="button ghost" type="button" data-action="edit" aria-label="編輯${duty.name}班表">編輯班表</button>` : ""}
      ${dashboard.person.admin ? '<button class="button ghost" type="button" data-action="reorder">重新排序</button>' : ""}
    </div>` : ""}`}
  </article>`;
}

function describe(event) {
  const name = duties[event.duty].name;
  if (event.type === "email") {
    return `已寄出 Email 給 ${resident(event.to)}。<small>${name}第 ${event.round} 輪接班通知</small>`;
  }
  const who = resident(event.actor);
  if (event.type === "swap") {
    const skipped = event.replaySkipped ? "<small>這筆換班已無法套回原輪次，目前未套用。</small>" : "";
    return `${who}交換了${name}第 ${event.round} 輪的 ${resident(event.first)} 和 ${resident(event.second)}。${skipped}`;
  }
  if (event.type === "order") {
    const order = ids => ids.map(resident).join("、");
    return `${who}調整了${name}的預設順序。<small>原順序 ${order(event.before)}<br>新順序 ${order(event.after)}</small>`;
  }
  if (event.type === "edit" && event.reordered) {
    return `${who}依輪次和預設順序重新排列了${name}的班表。`;
  }
  if (event.type === "reset" || event.type === "edit") {
    return `${who}調整了${name}班表。`;
  }
  const completed = event.substituted
    ? `${who}代 ${resident(event.assigned)} 完成${name}第 ${event.round} 輪的班次，新增 1 次抵扣。`
    : `${who}${event.early ? "提早" : ""}完成了${name}第 ${event.round} 輪的班次。`;
  const skips = event.skipped.map(skip =>
    `<small>${resident(skip.resident)}在第 ${skip.round} 輪抵扣 1 次，剩餘 ${skip.remaining} 次。</small>`
  ).join("");
  const statuses = {
    sent: "接班通知已寄出", pending: "接班通知待寄",
    sending: "接班通知寄送中", retry: "接班通知待重試", expired: "接班通知已逾期",
    superseded: "排班已更新，取消原通知", no_address: "接班人尚未設定信箱"
  };
  const mail = event.notification;
  return `${completed}${skips}<small>${statuses[mail.status]} · ${resident(mail.to)}</small>`;
}

function renderEvent(event) {
  const deleted = event.voided;
  const description = describe(event);
  return `<li data-event="${text(event._id)}"${deleted ? ' class="voided"' : ""}>
    <time datetime="${text(event.at)}">${stamp.format(new Date(event.at))}</time>
    <div class="history-text">${deleted ? `<del>${description}</del>` : description}
      ${deleted ? `<small>由 ${resident(deleted.by)} 於 ${stamp.format(new Date(deleted.at))} 刪除並還原排班</small>` : ""}
    </div>
  </li>`;
}

function render() {
  stopDrag();
  panel.setAttribute("aria-busy", String(busy));
  account.innerHTML = `<span class="account-name">${resident(dashboard.person.id)}${dashboard.person.admin ? " · 管理員" : ""}</span>
    <button class="button ghost" type="button" data-action="sign-out">登出</button>`;
  panel.innerHTML = `
    ${hero("本週輪值", thisWeek())}
    <div class="board">${Object.entries(duties).map(([key, duty]) => renderCard(key, duty)).join("")}</div>
    <section class="history" aria-labelledby="history-title">
      <div class="history-head">
        <h2 id="history-title">操作紀錄</h2>
        <div class="history-actions">
          <button class="button ghost" type="button" data-action="refresh">更新資料</button>
          ${dashboard.person.admin && dashboard.events.length
            ? '<button class="button ghost danger-text" type="button" data-action="clear">清空紀錄</button>' : ""}
        </div>
      </div>
      ${dashboard.events.length ? `<ul class="history-list">${dashboard.events.map(renderEvent).join("")}</ul>`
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
    swapDraft = undefined;
    render();

    if (command) {
      const target = panel.querySelector(`[data-duty="${command.duty}"] [data-action="${command.type}"]`);
      const event = dashboard.events.find(item => item._id.endsWith(command.id));
      const notifications = {
        sent: "已登記完成，接班通知已寄出。", retry: "已登記完成，接班通知會重試。",
        superseded: "已登記完成。值日生已更新。", no_address: "已登記完成。接班人尚未設定信箱。"
      };
      const messages = {
        complete: notifications[event?.notification?.status] ?? "已登記完成，接班通知待寄。",
        swap: "已交換本輪順序。",
        order: "已儲存，從下一輪生效。",
        edit: "已更新班表。",
        reorder: "已重新排序並儲存全部 12 個班次。",
        clear: "已清空操作與寄信紀錄，班表已保留。"
      };
      updateMessage(messages[command.type]);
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
        swapDraft = undefined;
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
  const clear = type === "clear";
  const reorder = type === "reorder";
  const rotation = dashboard.rotations[duty];
  editorContext = clear
    ? { type, revisions: Object.fromEntries(Object.entries(dashboard.rotations).map(([key, row]) => [key, row.revision])) }
    : { type, duty, revision: rotation.revision };
  const title = clear ? "清空所有紀錄" : `${reorder ? "重新排序" : "預設順序"} · ${duties[duty].name}`;
  const controls = clear
    ? '<p>永久清空垃圾、清潔的操作紀錄和寄信紀錄。目前的輪次及 12 個班次的順序會保留。</p>'
    : reorder
    ? '<p>依輪次和預設順序整理這張班表，補齊缺少的班次，移除重複及多餘的班次。會更新全部 12 個班次。</p>'
    : `<p class="subtle">將後面班次依預設順序排列。</p>${rotation.order.map((id, index) => `
      <label>第 ${index + 1} 位<select name="order">${options(rotation.order, id)}</select></label>`).join("")}`;
  const confirm = clear ? "永久清空紀錄" : reorder ? "確認重新排序" : "確認";
  form.innerHTML = `<h2 id="editor-title">${title}</h2>${controls}
    <p class="subtle" role="alert" hidden></p><div class="form-actions">
      <button class="button secondary" type="button" data-action="close-editor">取消</button>
      <button class="button ${clear ? "danger" : "primary"}" type="submit">${confirm}</button>
    </div>`;
  editor.showModal();
}

form.addEventListener("submit", event => {
  event.preventDefault();
  if (!editorContext) return;
  const data = new FormData(form);
  const order = data.getAll("order");
  if (new Set(order).size !== order.length) {
    const warning = form.querySelector("[role=alert]");
    warning.textContent = "每位室友只能在順序中出現一次。";
    warning.hidden = false;
    return;
  }
  editor.close();
  load({ command: {
    ...editorContext, ...(editorContext.type === "order" && { order }), id: crypto.randomUUID()
  } });
});

function redrawDraft(focusPosition) {
  updateMessage();
  render();
  const card = panel.querySelector(`[data-duty="${swapDraft.duty}"]`);
  (card.querySelector(swapDraft.second !== undefined ? ".swap-consent input" : `[data-slot="${focusPosition ?? ""}"]`)
    ?? card.querySelector(".handle"))?.focus({ preventScroll: true });
}

function beginDraft(duty, kind) {
  const rotation = dashboard.rotations[duty];
  const slots = [...rotation.turns, ...rotation.later];
  swapDraft = { kind, duty, revision: rotation.revision };
  if (kind === "edit") {
    swapDraft.positions = slots.map((_, index) => index);
    swapDraft.rounds = startingRounds(slots);
  }
  redrawDraft(0);
}

function changePosition(first, second) {
  if (first === second) return;
  const { kind, duty, positions } = swapDraft;
  if (kind === "edit") {
    const target = positions.indexOf(second);
    positions.splice(positions.indexOf(first), 1);
    positions.splice(target, 0, first);
    swapDraft.first = undefined;
    redrawDraft(first);
    return;
  }
  const rotation = dashboard.rotations[duty];
  const slots = [...rotation.turns, ...rotation.later];
  if (slots[first].round !== slots[second].round) {
    panel.querySelector(".draft-message[role=status]").textContent = "交換順序限同一輪的班次。";
    return;
  }
  Object.assign(swapDraft, { first, second });
  redrawDraft(first);
}

panel.addEventListener("input", event => {
  const { target } = event;
  const id = target.dataset.roundFor;
  if (swapDraft?.kind !== "edit" || !id) return;
  swapDraft.rounds[id] = target.value;
  const turns = listTurns(dashboard.rotations[swapDraft.duty], swapDraft);
  const tones = roundsTone(turns);
  for (const row of target.closest(".card").querySelectorAll("[data-turn-id]")) {
    const turn = turns.find(item => item.position === Number(row.dataset.turnId));
    const label = row.querySelector(".round-tag");
    row.dataset.turnRound = turn.round;
    label.textContent = `第 ${turn.round} 輪`;
    label.dataset.tone = tones.get(turn.round);
  }
});

panel.addEventListener("pointerdown", event => {
  const handle = event.target.closest(".handle")
    ?? (event.pointerType === "mouse" && event.target.closest("[data-turn-id]")?.querySelector(".handle"));
  if (!handle || !swapDraft || busy || !event.isPrimary || event.button !== 0 || dragging) return;
  dragging = {
    pointer: event.pointerId, id: Number(handle.dataset.slot), x: event.clientX, y: event.clientY,
    row: handle.closest("[data-turn-id]"), list: handle.closest(".queue")
  };
});

panel.addEventListener("dragstart", event => {
  if (event.target.closest(".queue-edit")) event.preventDefault();
});

function dragTarget(x, y) {
  const row = document.elementFromPoint(x, y)?.closest("[data-turn-id]");
  return dragging.list.contains(row) ? row : null;
}

function markDropTarget() {
  const row = dragTarget(dragging.x, dragging.y);
  const target = row === dragging.row ? null : row;
  if (target === dragging.target) return;
  dragging.target?.classList.remove("drop-target", "drop-invalid");
  if (target) {
    const valid = swapDraft.kind === "edit" || target.dataset.turnRound === dragging.row.dataset.turnRound;
    target.classList.add(valid ? "drop-target" : "drop-invalid");
  }
  dragging.target = target;
}

function scrollWhileDragging() {
  const { list, x, y } = dragging;
  const bounds = list.getBoundingClientRect();
  const edge = Math.min(72, window.innerHeight / 4);
  if (x >= bounds.left && x <= bounds.right) {
    if (y < edge && bounds.top < 0) window.scrollBy(0, -Math.min(18, (edge - y) / 3));
    if (y > window.innerHeight - edge && bounds.bottom > window.innerHeight) {
      window.scrollBy(0, Math.min(18, (y - window.innerHeight + edge) / 3));
    }
  }
  markDropTarget();
  dragFrame = requestAnimationFrame(scrollWhileDragging);
}

window.addEventListener("pointermove", event => {
  if (event.pointerId !== dragging?.pointer) return;
  if (!dragFrame) {
    if (Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) < 5) return;
    panel.setPointerCapture(event.pointerId);
    dragging.row.classList.add("drag-source");
    dragging.list.classList.add("is-dragging");
    dragFrame = requestAnimationFrame(scrollWhileDragging);
  }
  dragging.x = event.clientX;
  dragging.y = event.clientY;
  markDropTarget();
});

function stopDrag() {
  if (!dragging) return;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  dragging.row.classList.remove("drag-source");
  dragging.list.classList.remove("is-dragging");
  dragging.target?.classList.remove("drop-target", "drop-invalid");
  if (panel.hasPointerCapture(dragging.pointer)) panel.releasePointerCapture(dragging.pointer);
  dragging = undefined;
}

function finishDrag(event) {
  if (event.pointerId !== dragging?.pointer) return;
  if (event.type === "lostpointercapture" && event.target !== panel) return;
  const target = event.type === "pointerup" ? dragTarget(event.clientX, event.clientY) : null;
  const { id } = dragging;
  const moved = Boolean(dragFrame);
  stopDrag();
  if (!moved) return;
  ignoreDragClickUntil = performance.now() + 300;
  if (target && swapDraft && !busy) {
    changePosition(id, Number(target.dataset.turnId));
  }
}

window.addEventListener("pointerup", finishDrag);
window.addEventListener("pointercancel", finishDrag);
panel.addEventListener("lostpointercapture", finishDrag);
window.addEventListener("blur", stopDrag);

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
    case "edit":
      if (!busy) beginDraft(duty, action);
      break;
    case "choose-slot": {
      if (busy || !swapDraft || (event.detail > 0 && performance.now() < ignoreDragClickUntil)) break;
      const position = Number(button.dataset.slot);
      if (swapDraft.first !== undefined && swapDraft.second === undefined && swapDraft.first !== position) {
        changePosition(swapDraft.first, position);
      } else {
        swapDraft.first = swapDraft.first === position ? undefined : position;
        swapDraft.second = undefined;
        redrawDraft(position);
      }
      break;
    }
    case "cancel-swap": {
      if (busy) break;
      const kind = swapDraft.kind;
      swapDraft = undefined;
      render();
      panel.querySelector(`[data-duty="${duty}"] [data-action="${kind}"]`)?.focus();
      break;
    }
    case "save-swap": {
      if (busy || !swapDraft) break;
      const { kind, duty, revision } = swapDraft;
      const command = { type: kind, duty, revision, id: crypto.randomUUID() };
      if (kind === "edit") {
        const invalid = [...button.closest(".card").querySelectorAll("[data-round-for]")]
          .find(input => !validRound(input.value));
        if (invalid) {
          updateMessage("請為每位室友填入有效的輪次。", undefined, true);
          invalid.focus();
          break;
        }
        command.positions = swapDraft.positions;
        command.rounds = Object.fromEntries(Object.entries(swapDraft.rounds).map(([id, value]) => [id, Number(value)]));
        load({ command }, button);
        break;
      }
      if (swapDraft.second === undefined) break;
      const checkbox = button.closest(".card").querySelector("[name=agreed]");
      if (!checkbox?.checked) {
        updateMessage("請先確認雙方已同意交換。", undefined, true);
        checkbox?.focus();
        break;
      }
      load({ command: { ...command, first: swapDraft.first, second: swapDraft.second, agreed: true } }, button);
      break;
    }
    case "order":
    case "reorder":
    case "clear":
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
