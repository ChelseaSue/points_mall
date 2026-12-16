"use strict";

const app = document.querySelector("#app");
const dialog = document.querySelector("#dialog");
const notice = document.querySelector("#notice");
const samples = ["森林故事书", "游戏手柄", "彩虹木拼图", "彩色铅笔套装", "迷你相机", "木质积木"];
const frequencies = { once: "一次性", daily: "每天一次", weekly: "每周一次", limited: "限时" };
const taskFilters = [["daily", "每日任务"], ["weekly", "每周任务"], ["once", "单次任务"], ["limited", "限时任务"]];
const avatarColors = { leaf: "叶绿色", sun: "暖黄色", lavender: "淡紫色" };
const avatarPreviews = new WeakMap();
const productPreviews = new WeakMap();
const emptyState = { viewer: null, children: [], products: [], tasks: [], requests: [], orders: [], coupons: [], ledger: [] };
let state = emptyState;
const loginChoices = {
  parent: { resource: "parents", accounts: null, error: "" },
  child: { resource: "children", accounts: null, error: "" },
};
const ui = {
  role: "child", childPage: "shop", parentPage: "inbox",
  category: "all", query: "", records: "requests", inbox: "applications", taskFrequency: "", productStatus: "active",
};
let noticeTimer;
let refreshSequence = 0;
let busy = false;
let needsRender = false;

async function api(path, method = "GET", data) {
  const headers = {};
  if (data !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && state.viewer) headers["X-Points-Account"] = state.viewer.id;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), method === "GET" ? 12000 : 30000);
  let response;
  try {
    response = await fetch("/api" + path, {
      method, headers, signal: controller.signal, body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error ?? "操作失败，请稍后重试。"), { status: response.status });
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("商城响应超时，请稍后重试。");
    if (!response) throw new Error("连接不到商城，请检查网络后重试。");
    if (error instanceof SyntaxError) throw new Error("商城返回了异常响应，请稍后重试。");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function accountChanged(viewer) {
  if (dialog.open) dialog.close();
  if (viewer) ui.role = viewer.role;
  Object.assign(ui, {
    childPage: "shop", parentPage: "inbox", category: "all", query: "",
    records: "requests", inbox: "applications", taskFrequency: "", productStatus: "active",
  });
}

async function refresh({ draw = true } = {}) {
  const sequence = ++refreshSequence;
  let next;
  try {
    next = await api("/state");
  } catch (error) {
    if (error.status !== 401) throw error;
    next = emptyState;
  }
  if (sequence !== refreshSequence) return;
  const changedAccount = next.viewer?.id !== state.viewer?.id;
  if (changedAccount) accountChanged(next.viewer);
  needsRender ||= JSON.stringify(next) !== JSON.stringify(state);
  state = { coupons: [], ...next };
  if (draw && !state.viewer) {
    await loadLoginChoices(ui.role);
    if (sequence === refreshSequence) render();
    return;
  }
  if (draw && (changedAccount || (needsRender && !isEditing()))) render();
}

async function loadLoginChoices(role) {
  const choices = loginChoices[role];
  try {
    choices.accounts = await fetchAccountChoices(role);
    choices.error = "";
  } catch (error) {
    choices.accounts = [];
    choices.error = error.message;
  }
}

async function fetchAccountChoices(role) {
  const { resource } = loginChoices[role];
  return (await api("/" + resource + "/options"))[resource];
}

async function showLoginChoices() {
  const role = ui.role;
  await loadLoginChoices(role);
  if (!state.viewer && ui.role === role) render();
}

function isEditing() {
  const form = document.querySelector('form[data-form="application"]');
  return busy || dialog.open || document.activeElement?.matches("input, textarea, select")
    || Boolean(form && (form.elements.reason.value || form.elements.points.value));
}

function clientKey(element) {
  if (!element.dataset.clientKey) {
    element.dataset.clientKey = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      value => value.toString(16).padStart(2, "0")).join("");
  }
  return element.dataset.clientKey;
}

async function afterChange(message, navigate = false, preparePage) {
  try {
    await refresh({ draw: false });
  } catch {
    message += "，列表稍后会同步";
  }
  if (dialog.open) dialog.close();
  if (state.viewer) preparePage?.();
  render({ navigate });
  notify(message);
}

function notify(message) {
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 3200);
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

const pointText = value => value.toLocaleString("zh-CN");
const person = id => state.children.find(child => child.id === id);
const currentChild = () => state.viewer?.role === "child" ? person(state.viewer.id) : null;
const titleOf = product => product.type === "time" ? `${product.name} ${product.minutes} 分钟` : product.name;
const typeOf = product => product.type === "time" ? "游戏时长" : "实物";
const fmtTime = time => new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
}).format(new Date(time));

function wholeNumber(data, field) {
  const raw = String(data.get(field) ?? "").trim();
  const value = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(value) ? value : null;
}

function avatar(child) {
  const tone = ["leaf", "lavender"].includes(child.tone) ? child.tone : "";
  const contents = child.avatar
    ? `<img src="${esc(child.avatar)}" alt="">`
    : esc(Array.from(child.name).at(-1));
  return `<span class="avatar ${tone}" aria-hidden="true">${contents}</span>`;
}

function photo(product, showTag = false) {
  const label = esc(titleOf(product));
  const tag = showTag ? `<span class="type-tag">${typeOf(product)}</span>` : "";
  if (product.image) {
    return `<div class="photo"><img src="${esc(product.image)}" alt="${label}">${tag}</div>`;
  }
  if (Number.isInteger(product.photo) && product.photo >= 0 && product.photo < samples.length) {
    const x = (product.photo % 3) * 50;
    const y = product.photo < 3 ? 14 : 86;
    return `<div class="photo sprite" role="img" aria-label="${label}" style="--photo-x:${x}%;--photo-y:${y}%">${tag}</div>`;
  }
  return `<div class="photo empty-photo" aria-hidden="true">▧</div>`;
}

function points(value) {
  return `<span class="points"><span class="coin" aria-hidden="true">✦</span><strong>${pointText(value)}</strong><span class="unit">积分</span></span>`;
}

function badge(text, tone = "") {
  return `<span class="status ${tone}">${esc(text)}</span>`;
}

function tabs(items, active, action, label) {
  return `<div class="chips" role="group" aria-label="${label}">${items.map(([key, text, count]) => `
    <button type="button" class="pill ${active === key ? "active" : ""}" aria-pressed="${active === key}"
      data-action="${action}" data-key="${key}">${text}${count ? `<span class="count">${count}</span>` : ""}</button>`).join("")}</div>`;
}

function header(isParent) {
  const viewer = state.viewer;
  return `<header class="topbar"><div class="topbar-inner">
    <div class="brand"><span class="mark" aria-hidden="true">✦</span>${isParent ? "家长管理" : "积分商城"}</div>
    <div class="top-actions">
      ${viewer ? `<button type="button" class="profile" data-action="account" aria-label="用户信息，当前为${esc(viewer.name)}">${avatar(viewer)}<span class="profile-name">${esc(viewer.name)}</span><span class="down" aria-hidden="true">⌄</span></button>` : ""}
      <button type="button" class="btn secondary small" data-action="switch-role">${isParent ? "孩子端" : "家长端"} <span aria-hidden="true">↗</span></button>
    </div>
  </div></header>`;
}

function dock(isParent) {
  const active = isParent ? ui.parentPage : ui.childPage;
  const options = isParent
    ? [["inbox", "待办", "◷"], ["tasks", "积分任务", "☑"], ["products", "商品", "▧"], ["children", "用户", "◎"]]
    : [["shop", "商城", "▤"], ["tasks", "积分任务", "☑"], ["apply", "申请积分", "⊕"], ["records", "我的记录", "≡"]];
  const waiting = pendingRequests().length + pendingOrders().length;
  return `<nav class="dock" aria-label="${isParent ? "家长" : "孩子"}功能">
    <div class="dock-inner">${options.map(([key, label, symbol]) => `
      <button type="button" data-action="${isParent ? "parent-page" : "child-page"}" data-key="${key}"
        class="${active === key ? "active" : ""}" ${active === key ? 'aria-current="page"' : ""}>
        <span class="dock-icon" aria-hidden="true">${symbol}</span><span>${label}${isParent && key === "inbox" && waiting ? '<span class="dock-dot" aria-label="有待办"></span>' : ""}</span>
      </button>`).join("")}</div>
  </nav>`;
}

function empty(title, detail) {
  return `<div class="empty-state"><strong>${esc(title)}</strong>${esc(detail)}</div>`;
}

function matchedProducts() {
  const query = ui.query.trim().toLocaleLowerCase("zh-CN");
  return state.products.filter(product => product.active
    && (ui.category === "all" || product.type === ui.category)
    && titleOf(product).toLocaleLowerCase("zh-CN").includes(query));
}

const availableCoupons = childId => state.coupons.filter(c => c.childId === childId && c.status === "available");
const couponTime = time => new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(time));

function couponOptions(product, child) {
  return availableCoupons(child.id).map(c => ({ ...c, cost: Math.max(1, Math.min(product.cost - 1, Math.ceil(product.cost * c.discount / 10))) }))
    .filter(c => c.cost < product.cost)
    .sort((a, b) => a.cost - b.cost || a.expiresAt.localeCompare(b.expiresAt));
}

function orderPrice(entry) {
  return (entry.discount ? `原价 ${pointText(entry.product.cost)} · ${entry.discount} 折 · ` : "")
    + pointText(entry.cost) + " 积分";
}

function productCard(product, child) {
  const best = couponOptions(product, child)[0];
  const short = (best?.cost ?? product.cost) - child.balance;
  const soldOut = product.stock === 0;
  return `<article class="product">
    ${photo(product, true)}
    <div class="product-info">
      <h3>${esc(titleOf(product))}</h3>
      ${product.stock !== null ? `<p class="help">${soldOut ? "已兑完" : "剩余 " + pointText(product.stock) + " 件"}</p>` : ""}
      ${best && !soldOut ? `<p class="coupon-price">用券低至 ${pointText(best.cost)} 积分</p>` : ""}
      <div class="row split">${points(product.cost)}
        <button type="button" class="btn small" data-action="redeem" data-key="${esc(product.id)}"
          ${soldOut || short > 0 ? "disabled" : `aria-label="兑换 ${esc(titleOf(product))}"`}>${soldOut ? "已兑完" : short > 0 ? `还差 ${pointText(short)} 积分` : "兑换"}</button>
      </div>
    </div>
  </article>`;
}

function shopResults() {
  const products = matchedProducts();
  const child = currentChild();
  const count = document.querySelector("#product-count");
  const results = document.querySelector("#shop-results");
  if (!results || !count || !child) return;
  count.textContent = `${products.length} 件奖励`;
  results.innerHTML = products.length
    ? products.map(product => productCard(product, child)).join("")
    : empty("没有找到奖励", "可以换个关键词或切回全部分类。");
}

function shop(child) {
  return `<section class="hero" aria-label="积分余额">
    <div><h1>${esc(child.name)}，今天想换什么？</h1>
      <button type="button" class="btn lime small" data-action="child-page" data-key="apply"><span aria-hidden="true">＋</span> 申请积分</button>
    </div>
    <div class="wallet"><span class="wallet-label"><span class="coin" aria-hidden="true">✦</span>可用积分</span>
      <div class="wallet-number"><strong data-balance>${pointText(child.balance)}</strong><span>积分</span></div>
    </div>
  </section>
  ${state.coupons.length ? `<button type="button" class="coupon-strip row split" data-action="coupons" data-key="${esc(child.id)}">
    <strong>我的优惠券</strong><span>${availableCoupons(child.id).length} 张可用 ›</span></button>` : ""}
  <section class="shelf" aria-labelledby="shelf-title">
    <div class="shelf-head"><h2 id="shelf-title">奖励列表</h2>
      <label class="search-field"><span class="search-icon" aria-hidden="true"></span>
        <input id="shop-search" type="search" aria-label="搜索商品名称" placeholder="搜索商品名称" value="${esc(ui.query)}">
      </label>
    </div>
    <div class="row split"><div>${tabs([["all", "全部"], ["item", "实物"], ["time", "游戏时长"]], ui.category, "category", "商品分类")}</div>
      <span class="count-label" id="product-count" aria-live="polite"></span>
    </div>
    <div class="grid" id="shop-results"></div>
  </section>`;
}

function application(child) {
  return `<div class="page-heading"><h1>申请积分</h1><p>告诉家长你做了什么，审核通过后积分会到账。</p></div>
  <form class="panel application" data-form="application" data-child="${esc(child.id)}" novalidate>
    <div class="summary"><div class="row">${avatar(child)}<div><div class="muted">申请用户</div><strong>${esc(child.name)}</strong></div></div>
      <button type="button" class="btn secondary small" data-action="switch-account">切换用户</button>
    </div>
    <label class="field"><span>完成事项</span><textarea name="reason" maxlength="180" placeholder="例如：读完一本故事书" required></textarea></label>
    <label class="field"><span>申请积分</span><input name="points" type="text" inputmode="numeric" placeholder="例如 20" required></label>
    <p class="error" role="alert"></p>
    <button type="submit" class="btn full">提交给家长</button>
  </form>`;
}

const requestLabels = { pending: ["待审核", "amber"], approved: ["已通过", ""], rejected: ["已驳回", "red"] };
const orderLabels = { pending: ["待交付", "amber"], delivered: ["已交付", ""], refunded: ["已退分", ""] };

function isAssigned(task, childId) {
  return !task.assigneeId || task.assigneeId === childId;
}

function latestSubmission(task, childId) {
  return state.requests.find(entry => entry.taskId === task.id && entry.childId === childId && entry.periodKey === task.periodKey);
}

const taskLabels = {
  pending: ["待审核", "amber"],
  approved: ["已通过", ""],
  rejected: ["已驳回", "red"],
};

function taskReward(entry) {
  return entry.discount ? badge(entry.discount + " 折券 · " + entry.validDays + " 天", "amber") : points(entry.points);
}

function taskSchedule(task) {
  if (!task.deadline) return frequencies[task.frequency];
  return `限时 · ${esc(task.deadline)} 当天结束${task.expired ? "（已过期，已下架）" : ""}`;
}

function taskProgress(entry, task) {
  if (task.expired && (!entry || entry.status === "rejected")) return badge("已过期", "neutral");
  const [label, tone] = entry ? taskLabels[entry.status] : ["待完成", "neutral"];
  return badge(label, tone);
}

function taskHeading(control, description = "") {
  return `<div class="page-heading task-page-heading">
    <div class="task-page-title"><h1>积分任务</h1>
      ${tabs(taskFilters, ui.taskFrequency, "task-frequency", "任务周期")}
    </div>
    ${control}
    ${description ? `<p>${description}</p>` : ""}
  </div>`;
}

function matchingTasks(tasks) {
  return ui.taskFrequency ? tasks.filter(task => task.frequency === ui.taskFrequency) : tasks;
}

function emptyTasks(title, detail) {
  const filter = taskFilters.find(([frequency]) => frequency === ui.taskFrequency);
  return filter ? empty("暂无" + filter[1], "再次点击当前筛选可查看全部任务。") : empty(title, detail);
}

function childTasks(child) {
  const assigned = matchingTasks(state.tasks.filter(task => !task.expired && isAssigned(task, child.id)));
  return taskHeading(`<div class="task-balance">可用 ${points(child.balance)}</div>`,
    "完成家长发布的任务，提交后等待审核。") +
    `<div class="task-stack">${assigned.length ? assigned.map(task => {
      const entry = latestSubmission(task, child.id);
      const canSubmit = !entry || entry.status === "rejected";
      return `<article class="task-card">
        <div class="row split task-head"><div>
          <h2>${esc(task.title)}</h2>
          ${task.description ? `<p class="task-description">${esc(task.description)}</p>` : ""}
          <p class="help">${taskSchedule(task)}</p>
        </div>${taskProgress(entry, task)}</div>
        ${entry?.status === "rejected" && entry.note ? `<p class="task-message">家长留言 · ${esc(entry.note)}</p>` : ""}
        <div class="task-bottom row split"><span class="task-reward">任务奖励 ${taskReward(task)}</span>
          ${canSubmit ? `<button type="button" class="btn" data-action="complete-task" data-key="${esc(task.id)}" data-period="${esc(task.periodKey)}">
            ${entry ? "重新提交" : "完成并提交"}</button>`
            : `<span class="help">${entry?.status === "approved" ? (task.discount ? "优惠券已到账" : "积分已到账")
              : "等待家长审核"}</span>`}
        </div></article>`;
    }).join("") : emptyTasks("还没有积分任务", "家长发布后，分配给你的任务会出现在这里。")}</div>`;
}

function parentTasks() {
  const tasks = matchingTasks(state.tasks);
  return taskHeading('<button class="btn" type="button" data-action="publish-task-dialog">＋ 发布任务</button>') +
  `<div class="task-stack">${tasks.length ? tasks.map(task => {
    const children = state.children.filter(child => isAssigned(task, child.id));
    const assignee = task.assigneeId ? person(task.assigneeId)?.name : "所有孩子";
    return `<article class="task-card"><div class="row split task-head"><div>
      <h2>${esc(task.title)}</h2>
      ${task.description ? `<p class="task-description">${esc(task.description)}</p>` : ""}
    </div>${taskReward(task)}</div>
    <div class="task-bottom"><p class="help">${taskSchedule(task)} · 发布给 ${esc(assignee)}</p>
      <div class="task-progress">${children.map(child => {
        const entry = latestSubmission(task, child.id);
        return `<span class="task-child">${esc(child.name)} ${taskProgress(entry, task)}</span>`;
      }).join("")}</div>
    </div></article>`;
  }).join("") : emptyTasks("还没发布积分任务", "发布课业或活动任务，再设定完成后的积分或优惠券奖励。")}</div>`;
}

function publishTaskDialog() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  modal("发布积分任务", modalForm("publish-task", `
    <label class="field"><span>任务名称</span><input name="title" maxlength="42" placeholder="例如 阅读 20 分钟" required></label>
    <label class="field"><span>完成说明（可选）</span><textarea name="description" maxlength="180" placeholder="写下孩子怎么做算完成"></textarea></label>
    <label class="field"><span>任务奖励</span><select name="rewardType">
      <option value="points">积分奖励</option><option value="coupon">优惠券奖励</option>
    </select></label>
    <label class="field" data-points><span>奖励积分</span><input name="points" inputmode="numeric" placeholder="例如 20" required></label>
    <div data-coupon hidden>
      <div class="form-grid">
        <label class="field"><span>优惠折扣</span><select name="discount">
          <option value="">请选择折扣</option>
          ${Array.from({length: 9}, (_, i) => `<option value="${i+1}">${i+1} 折</option>`).join("")}
        </select></label>
        <label class="field"><span>有效天数</span><input name="validDays" inputmode="numeric" value="7"></label>
      </div>
      <p class="help">审核通过后发放 1 张券，有效期从发放时起算。</p>
    </div>
    <label class="field"><span>重复周期</span><select name="frequency">
      ${Object.entries(frequencies).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}
    </select></label>
    <label class="field" data-deadline hidden><span>截止日期（北京时间）</span>
      <input type="date" name="deadline" min="${today}">
      <span class="help">每个孩子可完成一次，截止日当天仍可提交。</span>
    </label>
    <label class="field"><span>发布给</span><select name="assignee">
      <option value="">所有孩子</option>
      ${state.children.map(child => `<option value="${esc(child.id)}">${esc(child.name)}</option>`).join("")}
    </select></label>
    <p class="help" data-period-help>每个孩子在每个周期内可领取一次。每周一按北京时间重新开始。</p>`, "确认发布"));
  const form = dialog.querySelector("form");
  function updateFields() {
    const coupon = form.elements.rewardType.value === "coupon";
    const limited = form.elements.frequency.value === "limited";
    form.querySelector("[data-points]").hidden = coupon;
    form.querySelector("[data-coupon]").hidden = !coupon;
    form.querySelector("[data-deadline]").hidden = !limited;
    form.querySelector("[data-period-help]").hidden = limited;
    form.elements.points.disabled = coupon;
    form.elements.discount.disabled = form.elements.validDays.disabled = !coupon;
    form.elements.deadline.disabled = !limited;
  }
  form.addEventListener("change", updateFields);
  updateFields();
}

function records(child) {
  const isRequests = ui.records === "requests";
  const isLedger = ui.records === "ledger";
  const entries = (isRequests ? state.requests : state.orders).filter(entry => entry.childId === child.id);
  return `<div class="page-heading"><h1>我的记录</h1><p>${esc(child.name)} · 可用 ${pointText(child.balance)} 积分</p></div>
    ${tabs([["requests", "奖励申请"], ["orders", "兑换记录"], ["ledger", "积分流水"]], ui.records, "record-tab", "记录类型")}
    <div class="record-list">${isLedger ? ledgerRecords() : entries.length ? entries.map(entry => {
      const [label, tone] = (isRequests ? requestLabels : orderLabels)[entry.status];
      const quantity = isRequests
        ? entry.discount ? `任务奖励 ${entry.discount} 折券 · 有效期 ${entry.validDays} 天${entry.status === "approved" ? " · 已发放" : ""}`
          : `${entry.taskId ? "任务奖励" : "申请"} ${pointText(entry.points)} 积分${entry.status === "approved" ? " · 到账 " + pointText(entry.awardedPoints) + " 积分" : ""}`
        : orderPrice(entry);
      const detail = isRequests && entry.status === "rejected" && entry.note ? `<p class="background-note">家长留言 · ${esc(entry.note)}</p>` : "";
      return `<article class="record">
        <div class="row split"><div class="item-text"><h3>${esc(isRequests ? entry.reason : entry.title)}</h3>
          <p class="muted">${quantity} · ${fmtTime(entry.createdAt)}</p></div>${badge(label, tone)}</div>
        ${detail}</article>`;
    }).join("") : empty(isRequests ? "还没有奖励申请" : "还没有兑换记录",
      isRequests ? "完成课业或活动后，就可以申请积分。" : "在商城换到的奖励会出现在这里。")}</div>`;
}

function ledgerRecords() {
  const kinds = { award: "审批到账", redeem: "兑换扣分", refund: "取消退分" };
  return state.ledger.length ? state.ledger.map(entry => `<article class="record row split">
    <div class="item-text"><h3>${esc(entry.description)}</h3>
      <p class="muted">${kinds[entry.kind]} · ${fmtTime(entry.createdAt)}</p></div>
    <strong>${entry.amount > 0 ? "+" : ""}${pointText(entry.amount)} 积分</strong></article>`).join("")
    : empty("还没有积分流水", "积分到账、兑换和退分后会出现在这里。");
}

function pendingRequests() {
  return state.requests.filter(entry => entry.status === "pending");
}

function pendingOrders() {
  return state.orders.filter(entry => entry.status === "pending");
}

function accountSelect(accounts, isParent) {
  const field = isParent ? "username" : "childId";
  const label = isParent ? "用户名" : "选择孩子";
  return `<label class="field"><span>${label}</span><select name="${field}" required ${accounts.length ? "" : "disabled"}>
    <option value="">请选择</option>
    ${accounts.map(account => `<option value="${esc(isParent ? account.username : account.id)}">${esc(account.name)}（${esc(account.username)}）</option>`).join("")}
  </select></label>`;
}

function passwordField(available = true) {
  return `<label class="field"><span>密码</span><input type="password" name="password" maxlength="128"
    autocomplete="current-password" required ${available ? "" : "disabled"}></label>`;
}

function loginPage(isParent) {
  const { accounts, error } = loginChoices[ui.role];
  const available = accounts?.length > 0;
  const roleLabel = isParent ? "家长" : "孩子";
  const status = accounts === null ? `正在加载${roleLabel}账号…`
    : error || (isParent ? "目前没有家长账号。" : "还没有孩子账号，请家长先添加。");
  return `<section class="auth panel"><h1>${roleLabel}登录</h1>
    <form data-form="${isParent ? "login" : "child-login"}">
      ${accountSelect(accounts ?? [], isParent)}
      ${isParent ? passwordField(available) : ""}
      <p class="error" role="alert"></p>
      ${available ? "" : `<p class="help">${esc(status)}</p>`}
      <button type="submit" class="btn full" ${available ? "" : "disabled"}>${isParent ? "登录" : "确定"}</button>
    </form>
    ${error ? '<button type="button" class="text-button" data-action="reload-accounts">重新加载</button>' : ""}
  </section>`;
}

function parentRequest(entry) {
  const child = person(entry.childId);
  const [label, tone] = requestLabels[entry.status];
  return `<article class="parent-card">
    <div class="row"><span>${avatar(child)}</span><div class="item-text" style="flex:1">
      <h3>${esc(child.name)}</h3><p class="muted">${fmtTime(entry.createdAt)} 提交</p></div>
      <span class="quantity">${entry.discount ? `${entry.discount} 折券 · ${entry.validDays} 天` : `+${pointText(entry.points)} 积分`}</span>
    </div>
    <p class="background-note" style="color:var(--ink)">${entry.taskId ? "任务完成 · " : ""}${esc(entry.reason)}</p>
    ${entry.taskDescription ? `<p class="help">${esc(entry.taskDescription)}</p>` : ""}
    ${entry.status === "pending"
      ? `<div class="card-actions"><button type="button" class="btn secondary" data-action="reject" data-key="${esc(entry.id)}">驳回</button>
      <button type="button" class="btn" data-action="approve" data-key="${esc(entry.id)}">批准申请</button></div>`
      : `<div class="row split" style="margin-top:10px">${badge(label, tone)}${entry.note ? `<span class="help">${esc(entry.note)}</span>` : ""}</div>`}
  </article>`;
}

function parentOrder(entry) {
  const child = person(entry.childId);
  const [label, tone] = orderLabels[entry.status];
  return `<article class="parent-card">
    <div class="row">${photo(entry.product)}
      <div class="item-text" style="flex:1"><h3>${esc(entry.title)}</h3>
        <p class="muted">${esc(child.name)} · ${orderPrice(entry)}</p></div>${badge(label, tone)}</div>
    ${entry.status === "pending" ? `<div class="card-actions">
      <button type="button" class="btn secondary" data-action="refund" data-key="${esc(entry.id)}">取消并退分</button>
      <button type="button" class="btn" data-action="deliver" data-key="${esc(entry.id)}">标记已交付</button>
    </div>` : ""}
  </article>`;
}

function inbox() {
  const isOrders = ui.inbox === "delivery";
  const pending = isOrders ? pendingOrders() : pendingRequests();
  const all = isOrders ? state.orders : state.requests;
  const recent = all.filter(entry => entry.status !== "pending");
  const draw = isOrders ? parentOrder : parentRequest;
  return `<div class="page-heading"><h1>家长待办</h1></div>
    ${tabs([["applications","奖励申请",pendingRequests().length],["delivery","兑换交付",pendingOrders().length]],
      ui.inbox,"inbox-tab","待办类型")}
    <div class="parent-list">${pending.length ? pending.map(draw).join("") : empty("当前没有待办", isOrders ? "孩子兑换后，可在这里处理交付。" : "孩子提交的奖励申请会出现在这里。")}</div>
    ${recent.length ? `<h2 class="page-heading" style="font-size:20px">已处理</h2><div class="parent-list">${recent.map(draw).join("")}</div>` : ""}
  `;
}

function parentProducts() {
  const filters = [["inactive", "已下架"], ["removed", "已移除"]];
  const products = state.products.filter(product => {
    if (product.removedAt) return ui.productStatus === "removed";
    return ui.productStatus === (product.active ? "active" : "inactive");
  });
  const noProducts = ui.productStatus === "active"
    ? empty("暂无上架中的商品", "新增商品或从「已下架」中重新上架。")
    : empty(ui.productStatus === "removed" ? "暂无已移除的商品" : "暂无已下架的商品",
      "再次点击当前筛选可查看上架中的商品。");
  return `<div class="page-heading task-page-heading">
      <div class="task-page-title"><h1>商品管理</h1>
        ${tabs(filters, ui.productStatus, "product-status", "商品状态")}
      </div>
      <button class="btn" type="button" data-action="edit-product">＋ 新增商品</button>
    </div>
    <div class="parent-list">${products.length ? products.map(product => `<article class="parent-card">
    <div class="row">${photo(product)}<div class="item-text" style="flex:1"><h3>${esc(titleOf(product))}</h3>
      <p class="muted">${typeOf(product)} · ${pointText(product.cost)} 积分 · ${product.stock === null ? "不限量" : "库存 " + pointText(product.stock)}</p></div>
      ${product.removedAt ? badge("已移除", "red") : badge(product.active ? "上架中" : "已下架", product.active ? "" : "amber")}</div>
    ${product.removedAt ? `<p class="help">${fmtTime(product.removedAt)} 移除 · 不可重新上架</p>`
      : `<div class="card-actions${product.active ? "" : " offline-actions"}">
        <button class="btn secondary" type="button" data-action="availability" data-key="${esc(product.id)}">${product.active ? "下架" : "上架"}</button>
        <button class="btn soft" type="button" data-action="edit-product" data-key="${esc(product.id)}">编辑商品</button>
        ${product.active ? "" : `<button class="btn danger" type="button" data-action="remove-product" data-key="${esc(product.id)}">移除</button>`}
      </div>`}
    </article>`).join("") : noProducts}</div>`;
}

function confirmRemoval(id) {
  const product = state.products.find(item => item.id === id);
  if (!product || product.active || product.removedAt) return;
  modal("移除商品", modalForm("remove-product", `
    <div class="modal-product">${photo(product)}<h3>${esc(titleOf(product))}</h3></div>
    <p class="modal-copy">移除后将无法编辑或重新上架。历史兑换记录会保留，已有订单仍可处理。</p>
    <input type="hidden" name="revision" value="${product.revision}">`, "确认移除", id));
  dialog.querySelector('[type="submit"]').classList.add("danger");
}

function couponList(id) {
  const child = person(id);
  const labels = { available: "可使用", expired: "已过期", used: "已使用" };
  const list = state.coupons.filter(c => c.childId === id)
    .sort((a, b) => Number(b.status === "available") - Number(a.status === "available"));
  modal(currentChild() ? "我的优惠券" : child.name + "的优惠券", `
    <p class="help">每次兑换可用一张，折后积分向上取整，原价超过 1 分时至少省 1 分。到期时间按北京时间计算。</p>
    <div class="record-list">${list.map(c => `<article class="record row split">
      <div><h3>${c.discount} 折券</h3><p class="help">${couponTime(c.expiresAt)} 到期</p></div>
      ${badge(labels[c.status], c.status === "available" ? "amber" : "")}</article>`).join("")
      || empty("还没有优惠券", "发放后会显示在这里。")}</div>`);
}

function issueCouponDialog(id) {
  const child = person(id);
  modal("发放优惠券", modalForm("issue-coupon", `
    <div class="modal-product">${avatar(child)}<div><h3>${esc(child.name)}</h3><p class="help">${esc(child.username)}</p></div></div>
    <label class="field"><span>优惠折扣</span><select name="discount" required>
      <option value="">请选择折扣</option>
      ${Array.from({ length: 9 }, (_, i) => `<option value="${i+1}">${i+1} 折（原价 100 积分，实付 ${(i+1)*10} 积分）</option>`).join("")}
    </select></label>
    <label class="field"><span>到期时间（北京时间）</span><input type="datetime-local" name="expires" required></label>
    <p class="help">发放后立即生效，原价 1 分的商品不可用券。每张券限用一次，折后积分向上取整，原价超过 1 分时至少省 1 分。</p>`, "确认发放", id));
}

function parentChildren() {
  return `<div class="page-heading row split"><h1>用户管理</h1><button class="btn" type="button" data-action="add-child">＋ 新增用户</button></div>
  <div class="parent-list">${state.children.map(child => `<article class="parent-card">
    <div class="row">${avatar(child)}<div class="item-text"><h3>${esc(child.name)}</h3>
      <p class="muted">${esc(child.username)} · 可用 ${pointText(child.balance)} 积分</p></div>
    </div><div class="card-actions">
      <button type="button" class="btn secondary" data-action="coupons" data-key="${esc(child.id)}">优惠券 · ${availableCoupons(child.id).length} 张可用</button>
      <button type="button" class="btn" data-action="issue-coupon" data-key="${esc(child.id)}">发优惠券</button>
    </div></article>`).join("")}</div>`;
}

function render({ navigate = false } = {}) {
  needsRender = false;
  const isParent = ui.role === "parent";
  const child = currentChild();
  const parentPages = { inbox, tasks: parentTasks, products: parentProducts, children: parentChildren };
  const childPages = { shop, tasks: childTasks, apply: application, records };
  const page = !state.viewer ? loginPage(isParent)
    : isParent ? parentPages[ui.parentPage]() : childPages[ui.childPage](child);
  app.innerHTML = `<div class="${isParent ? "parent" : "child"}">${header(isParent)}
    <div class="shell"><main class="content${!isParent && ui.childPage !== "shop" ? " focused" : ""}" id="main" tabindex="-1">${page}</main></div>
    ${state.viewer ? dock(isParent) : ""}
  </div>`;
  if (!isParent && ui.childPage === "shop" && child) shopResults();
  if (navigate) {
    window.scrollTo(0, 0);
    document.querySelector("#main").focus({ preventScroll: true });
  }
}

function modal(title, body) {
  const wasOpen = dialog.open;
  dialog.innerHTML = `<div class="modal-body"><div class="modal-head"><h2 id="dialog-title">${esc(title)}</h2>
    <button class="close" type="button" aria-label="关闭" data-action="close">×</button></div>${body}</div>`;
  if (!wasOpen) dialog.showModal();
  const focus = dialog.querySelector("input:not([type=file]), textarea, select");
  if (focus) focus.focus();
}

function modalForm(type, fields, primary, key = "", backAction = "close") {
  return `<form data-form="${type}" data-key="${esc(key)}" novalidate>${fields}
    <p class="error" role="alert"></p>
    <div class="form-actions"><button type="button" class="btn secondary" data-action="${backAction}">返回</button>
      <button type="submit" class="btn">${primary}</button></div>
  </form>`;
}

function profileFields(viewer, nameLabel) {
  return `<label class="field"><span>${nameLabel}</span><input name="name" value="${esc(viewer.name)}" maxlength="18" autocomplete="nickname" required></label>
    <label class="field"><span>用户名</span><input name="username" value="${esc(viewer.username)}" maxlength="32" autocomplete="username" autocapitalize="none" required></label>`;
}

function avatarToneSelect(selected) {
  return `<label class="field"><span>头像颜色</span><select name="tone">
    ${Object.entries(avatarColors).map(([tone, label]) =>
      `<option value="${tone}" ${tone === selected ? "selected" : ""}>${label}</option>`).join("")}
  </select></label>`;
}

function accountProfile() {
  const viewer = state.viewer;
  if (!viewer) return;
  const child = currentChild();
  modal("用户信息", `
    <div class="summary">
      <div class="row">${avatar(viewer)}<div class="item-text"><div class="muted">昵称</div><strong>${esc(viewer.name)}</strong></div></div>
    </div>
    <div class="amount-table">
      <div><span>用户名</span><strong>${esc(viewer.username)}</strong></div>
      ${child ? `<div><span>可用积分</span><strong>${pointText(child.balance)} 积分</strong></div>` : ""}
    </div>
    <div class="form-actions">
      <button type="button" class="btn secondary" data-action="switch-account">切换</button>
      <button type="button" class="btn" data-action="edit-profile">编辑</button>
    </div>
    ${viewer.role === "parent" ? '<button type="button" class="text-button" data-action="logout">退出登录</button>' : ""}`);
}

function editProfile() {
  const viewer = state.viewer;
  if (!viewer) return;
  modal("编辑用户信息", modalForm("profile", `
    ${profileFields(viewer, "昵称")}
    <div class="field">
      <label for="avatar-file">头像图片</label>
      <div class="upload-row">
        <span id="avatar-preview">${avatar(viewer)}</span>
        <input type="file" name="avatarFile" id="avatar-file" accept="image/jpeg,image/png,image/webp">
      </div>
      <p class="help">支持 JPEG、PNG 和 WebP，选图后会自动裁成正方形并缩小。</p>
      <input type="hidden" name="removeAvatar">
      <button type="button" class="text-button" data-action="reset-avatar" ${viewer.avatar ? "" : "hidden"}>恢复文字头像</button>
    </div>
    ${avatarToneSelect(viewer.tone)}
    ${viewer.role === "parent" ? `
      <label class="field"><span>当前密码</span><input type="password" name="currentPassword" maxlength="128" autocomplete="current-password" required></label>
      <label class="field"><span>新密码（选填）</span><input type="password" name="password" minlength="8" maxlength="128" autocomplete="new-password"></label>` : ""}
  `, "保存", "", "account"));
}

function updateAvatarPreview(form, image) {
  if (!state.viewer) return;
  form.querySelector("#avatar-preview").innerHTML = avatar({
    name: form.elements.name.value.trim() || state.viewer.name,
    tone: form.elements.tone.value,
    avatar: image,
  });
}

function resetAvatar(form) {
  form.elements.avatarFile.value = "";
  form.elements.removeAvatar.value = "yes";
  form.querySelector('[data-action="reset-avatar"]').hidden = true;
  form.querySelector(".error").textContent = "";
  updateAvatarPreview(form, null);
}

async function switchAccount(trigger) {
  const viewer = state.viewer;
  if (!viewer) return;
  const fromProfile = Boolean(trigger.closest("dialog"));
  const isParent = viewer.role === "parent";
  const roleLabel = isParent ? "家长" : "孩子";
  const choices = (await fetchAccountChoices(viewer.role))
    .filter(account => isParent ? account.username !== viewer.username : account.id !== viewer.id);
  const backAction = fromProfile ? "account" : "close";
  const contents = choices.length
    ? modalForm(isParent ? "parent-switch" : "child-switch",
      accountSelect(choices, isParent) + (isParent ? passwordField() : ""), "确定", "", backAction)
    : `<p class="help">目前没有其他${roleLabel}账号。</p>
      <div class="form-actions"><button type="button" class="btn secondary" data-action="${backAction}">返回</button></div>`;
  modal(`切换${roleLabel}账号`, contents);
}

function redeem(id) {
  const child = currentChild();
  const product = state.products.find(entry => entry.id === id);
  if (!product?.active || product.stock === 0) return;
  const options = couponOptions(product, child);
  modal("确认兑换", modalForm("redeem", `<div class="modal-product">${photo(product)}
    <div><h3>${esc(titleOf(product))}</h3><p class="help">${product.type === "time" ? "兑换成功后由家长安排游戏时间。" : "兑换成功后由家长交付物品。"}</p></div></div>
    <label class="field"><span>优惠券</span>
      <select name="couponId" autocomplete="off">
        <option value="" data-cost="${product.cost}" selected>不使用优惠券</option>
        ${options.map(c => `<option value="${esc(c.id)}" data-cost="${c.cost}">${c.discount} 折 · ${pointText(c.cost)} 积分 · ${couponTime(c.expiresAt)} 到期</option>`).join("")}
      </select>
      ${options.length ? "" : `<span class="help">${product.cost === 1 ? "商品已是最低价 1 积分，优惠券留到下次用。" : "暂无可用优惠券"}</span>`}
    </label>
    <div class="amount-table" aria-live="polite"><div><span>兑换用户</span><strong>${esc(child.name)}</strong></div>
      <div><span>原价</span><strong>${pointText(product.cost)} 积分</strong></div>
      <div><span>实际扣分</span><strong data-payment></strong></div>
      <div><span>兑换后余额</span><strong data-remaining></strong></div></div>
    <input type="hidden" name="revision" value="${product.revision}">
  `, "确认扣分并兑换", id));
  const form = dialog.querySelector("form");
  function updatePrice() {
    const cost = Number(form.elements.couponId?.selectedOptions[0].dataset.cost ?? product.cost);
    const remaining = child.balance - cost;
    form.querySelector("[data-payment]").textContent = pointText(cost) + " 积分";
    form.querySelector("[data-remaining]").textContent = remaining < 0
      ? "还差 " + pointText(-remaining) + " 积分" : pointText(remaining) + " 积分";
    form.querySelector('[type="submit"]').disabled = remaining < 0 || busy;
  }
  form.addEventListener("change", updatePrice);
  updatePrice();
}

function requestDecision(action, id) {
  const entry = state.requests.find(request => request.id === id && request.status === "pending");
  if (!entry) return;
  const child = person(entry.childId);
  const isApprove = action === "approve";
  const subject = entry.taskId ? "任务完成" : "积分申请";
  modal(`${isApprove ? "批准" : "驳回"}${subject}`, modalForm(action, `
    <div class="summary"><div class="row">${avatar(child)}<strong>${esc(child.name)}</strong></div>${taskReward(entry)}</div>
    <p class="modal-copy">${esc(entry.reason)}</p>
    ${entry.taskDescription ? `<p class="modal-copy">${esc(entry.taskDescription)}</p>` : ""}
    ${entry.taskId && entry.periodKey !== "once" ? `<p class="help">任务周期 · ${esc(entry.periodKey)}</p>` : ""}
    ${isApprove && !entry.taskId ? `<label class="field"><span>实际批准积分</span><input name="points" inputmode="numeric" value="${entry.points}"></label>` : ""}
    ${isApprove ? "" : '<label class="field"><span>给孩子的留言（可选）</span><textarea name="note" maxlength="180" placeholder="说明原因，方便孩子下次申请"></textarea></label>'}`,
    isApprove ? (entry.discount ? "确认批准并发券" : "确认批准并加分") : "确认驳回", id));
}

function orderDecision(action, id) {
  const entry = state.orders.find(order => order.id === id && order.status === "pending");
  if (!entry) return;
  const child = person(entry.childId);
  const isRefund = action === "refund";
  modal(isRefund ? "取消兑换并退分" : "确认已交付", modalForm(action, `
    <div class="modal-product">${photo(entry.product)}<div><h3>${esc(entry.title)}</h3><p class="help">${esc(child.name)} · ${orderPrice(entry)}</p></div></div>
    <p class="modal-copy">${isRefund ? `确认后将 ${pointText(entry.cost)} 积分退回给${esc(child.name)}。${entry.discount ? "未过期的优惠券将恢复可用。" : ""}` : "请在发放物品或安排好游戏时长后确认。"}</p>`,
    isRefund ? "确认取消并退分" : "确认已交付", id));
}

function editProduct(id) {
  const product = state.products.find(item => item.id === id);
  const selectedTime = product?.type === "time";
  modal(product ? "编辑商品" : "新增商品", modalForm("product", `
    <label class="field"><span>商品名</span><input name="name" maxlength="42" value="${esc(product?.name)}" placeholder="例如 彩虹木拼图"></label>
    <div class="form-grid"><label class="field"><span>类型</span><select name="type" id="product-type">
      <option value="item">实物</option><option value="time" ${selectedTime ? "selected" : ""}>游戏时长</option></select></label>
      <label class="field"><span>积分价格</span><input name="cost" type="text" inputmode="numeric" value="${product?.cost ?? ""}" placeholder="例如 80"></label>
    </div>
    <label class="field" id="minutes-field" ${selectedTime ? "" : "hidden"}><span>游戏时长（分钟）</span>
      <input name="minutes" type="text" inputmode="numeric" value="${product?.minutes ?? ""}" placeholder="例如 30"></label>
    <label class="field"><span>库存</span><input name="stock" inputmode="numeric" value="${product?.stock ?? ""}" placeholder="留空为不限量"></label>
    <input type="hidden" name="revision" value="${product?.revision ?? ""}">
    <input type="hidden" name="expectedStock" value="${product?.stock ?? ""}">
    <label class="field"><span>商品图片</span><span class="upload-row">
      <span id="upload-preview">${photo(product ?? { name: "", type: "item" })}</span>
      <input type="file" name="image" id="product-file" accept="image/jpeg,image/png,image/webp" aria-label="商品图片"></span>
    </label>
    <p class="help">支持 JPEG、PNG 和 WebP，选图后会按原比例缩小并压缩。</p>
    <label class="field"><span>内置商品配图</span><select name="template" id="product-template">
      <option value="">请选择</option>${samples.map((name, index) => `<option value="${index}">${esc(name)}</option>`).join("")}
    </select></label>`, "保存商品", id ?? ""));
}

function addChild() {
  modal("新增用户", modalForm("add-child", `
    ${profileFields({ name: "", username: "" }, "孩子昵称")}
    ${avatarToneSelect("sun")}`, "添加用户"));
}


async function signOut(role = ui.role) {
  if (state.viewer) await api("/session", "DELETE");
  refreshSequence++;
  state = emptyState;
  accountChanged(null);
  ui.role = role;
  loginChoices[role].accounts = null;
  loginChoices[role].error = "";
  render({ navigate: true });
  await showLoginChoices();
}

async function completeTask(trigger) {
  await api("/tasks/" + trigger.dataset.key + "/submissions", "POST", {
    periodKey: trigger.dataset.period, clientKey: clientKey(trigger),
  });
  await afterChange("已提交任务，等待家长审核");
}

async function toggleProduct(id) {
  const product = state.products.find(entry => entry.id === id);
  if (!product) return;
  await api("/products/" + id + "/availability", "PATCH", { active: !product.active, revision: product.revision });
  await afterChange(product.active ? "商品已下架" : "商品已上架");
}

async function processPhoto(file, forAvatar) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("请选择 JPEG、PNG 或 WebP 图片。");
  }
  const source = URL.createObjectURL(file);
  try {
    const photo = new Image();
    photo.src = source;
    await photo.decode();
    const width = photo.naturalWidth;
    const height = photo.naturalHeight;
    const crop = Math.min(width, height);
    const sourceWidth = forAvatar ? crop : width;
    const sourceHeight = forAvatar ? crop : height;
    const maxEdge = forAvatar ? 320 : 1024;
    const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sourceWidth * scale));
    canvas.height = Math.max(1, Math.round(sourceHeight * scale));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(photo, (width - sourceWidth) / 2, (height - sourceHeight) / 2, sourceWidth, sourceHeight,
      0, 0, canvas.width, canvas.height);
    const result = forAvatar ? canvas.toDataURL("image/png") : canvas.toDataURL("image/webp", 0.85);
    if (!result.startsWith("data:image/")) throw new Error("Image encoding failed");
    return result;
  } catch {
    throw new Error("无法处理这张图片，请重新选择。");
  } finally {
    URL.revokeObjectURL(source);
  }
}

function preparedPhoto(file, forAvatar = false) {
  const previews = forAvatar ? avatarPreviews : productPreviews;
  if (!previews.has(file)) previews.set(file, processPhoto(file, forAvatar));
  return previews.get(file);
}

function imagePayload(dataUrl) {
  return { type: dataUrl.slice(5, dataUrl.indexOf(";")), base64: dataUrl.split(",")[1] };
}

async function saveProduct(form, id, data) {
  const file = form.elements.image.files[0];
  const image = file ? imagePayload(await preparedPhoto(file)) : null;
  const template = image ? null : wholeNumber(data, "template");
  if (!form.isConnected) return;
  const stock = wholeNumber(data, "stock");
  if (stock === null && String(data.get("stock")).trim()) throw new Error("库存须为 0 或正整数。");
  await api("/products" + (id ? "/" + id : ""), id ? "PATCH" : "POST", {
    name: data.get("name"), type: data.get("type"), cost: wholeNumber(data, "cost"),
    minutes: wholeNumber(data, "minutes"), stock, image, template,
    clientKey: id ? undefined : clientKey(form),
    revision: wholeNumber(data, "revision"), expectedStock: wholeNumber(data, "expectedStock"),
  });
  await afterChange("已保存商品", false, () => {
    if (!id) ui.productStatus = "active";
  });
}

const clickRequests = {
  "switch-role": () => signOut(ui.role === "parent" ? "child" : "parent"),
  logout: () => signOut(),
  "reload-accounts": () => showLoginChoices(),
  "switch-account": switchAccount,
  "complete-task": trigger => completeTask(trigger),
  availability: trigger => toggleProduct(trigger.dataset.key),
};

document.addEventListener("click", async event => {
  const trigger = event.target.closest("button[data-action]");
  if (!trigger || trigger.disabled || busy) return;
  const { action, key } = trigger.dataset;
  if (clickRequests[action]) {
    busy = true;
    trigger.disabled = true;
    try {
      await clickRequests[action](trigger);
    } catch (error) {
      notify(error.message);
      if (error.status === 401 || error.status === 409) await refresh().catch(() => {});
    } finally {
      trigger.disabled = false;
      busy = false;
      if (needsRender && !isEditing()) render();
    }
    return;
  }
  switch (action) {
    case "child-page": ui.childPage = key; render({ navigate: true }); break;
    case "parent-page":
      if (key === "products") ui.productStatus = "active";
      ui.parentPage = key;
      render({ navigate: true });
      break;
    case "category": ui.category = key; render(); break;
    case "product-status": ui.productStatus = ui.productStatus === key ? "active" : key; render(); break;
    case "task-frequency": ui.taskFrequency = ui.taskFrequency === key ? "" : key; render(); break;
    case "record-tab": ui.records = key; render(); break;
    case "inbox-tab": ui.inbox = key; render(); break;
    case "account": accountProfile(); break;
    case "edit-profile": editProfile(); break;
    case "reset-avatar": resetAvatar(trigger.form); break;
    case "coupons": couponList(key); break;
    case "issue-coupon": issueCouponDialog(key); break;
    case "redeem": redeem(key); break;
    case "publish-task-dialog": publishTaskDialog(); break;
    case "approve": case "reject": requestDecision(action, key); break;
    case "deliver": case "refund": orderDecision(action, key); break;
    case "remove-product": confirmRemoval(key); break;
    case "edit-product": editProduct(key); break;
    case "add-child": addChild(); break;
    case "close": dialog.close(); break;
  }
});

async function submitForm(form, data) {
  const { form: type, key } = form.dataset;
  switch (type) {
    case "login": case "parent-switch":
      if (!data.get("username")) throw new Error("请先选择家长账号。");
      if (!data.get("password")) throw new Error("请输入该账号的密码。");
      await api("/session", "POST", {
        username: data.get("username"), password: data.get("password"), role: "parent",
      });
      await afterChange(type === "parent-switch" ? "已切换家长账号" : "已登录", true);
      break;
    case "child-login": case "child-switch":
      if (!data.get("childId")) throw new Error("请先选择孩子。");
      await api("/session", "POST", { childId: data.get("childId"), role: "child" });
      await afterChange(type === "child-switch" ? "已切换孩子账号" : "已登录", true);
      break;
    case "profile": {
      const file = form.elements.avatarFile.files[0];
      const avatar = file ? imagePayload(await preparedPhoto(file, true))
        : data.get("removeAvatar") === "yes" ? null : undefined;
      if (!form.isConnected) return;
      await api("/account", "PATCH", {
        name: data.get("name"), username: data.get("username"), tone: data.get("tone"), avatar,
        currentPassword: data.get("currentPassword"), password: data.get("password"),
      });
      await afterChange("用户信息已更新");
      accountProfile();
      break;
    }
    case "application":
      await api("/requests", "POST", {
        reason: data.get("reason"), points: wholeNumber(data, "points"), clientKey: clientKey(form),
      });
      await afterChange("已提交，等待家长审核", true, () => {
        ui.childPage = "records";
        ui.records = "requests";
      });
      break;
    case "publish-task":
      await api("/tasks", "POST", {
        title: data.get("title"), description: data.get("description"), points: wholeNumber(data, "points"),
        rewardType: data.get("rewardType"), discount: wholeNumber(data, "discount"), validDays: wholeNumber(data, "validDays"),
        deadline: data.get("deadline"), frequency: data.get("frequency"), assigneeId: data.get("assignee") || null,
      });
      await afterChange("积分任务已发布", false, () => { ui.taskFrequency = ""; });
      break;
    case "issue-coupon": {
      const discount = wholeNumber(data, "discount");
      if (!discount) throw new Error("请选择折扣。");
      const expiry = new Date(data.get("expires") + "+08:00");
      if (!Number.isFinite(expiry.getTime())) throw new Error("请选择到期时间。");
      await api("/coupons", "POST", {
        childId: key, discount, expiresAt: expiry.toISOString(), clientKey: clientKey(form),
      });
      await afterChange(`已给${person(key).name}发放 ${discount} 折券`);
      break;
    }
    case "redeem":
      await api("/orders", "POST", {
        productId: key, couponId: data.get("couponId") || null, revision: wholeNumber(data, "revision"), clientKey: clientKey(form),
      });
      await afterChange("兑换成功，等待家长交付");
      break;
    case "approve": case "reject":
      await api("/requests/" + key, "PATCH", {
        decision: type, points: wholeNumber(data, "points"), note: data.get("note"),
      });
      await afterChange(type === "approve"
        ? (state.requests.find(entry => entry.id === key)?.discount ? "已批准，优惠券已发放" : "已批准，积分已到账")
        : "已驳回申请");
      break;
    case "deliver": case "refund":
      await api("/orders/" + key, "PATCH", { decision: type });
      await afterChange(type === "deliver" ? "已标记交付" : "已取消兑换，积分已退回");
      break;
    case "remove-product":
      await api("/products/" + key + "/remove", "POST", { revision: wholeNumber(data, "revision") });
      await afterChange("商品已移除");
      break;
    case "product":
      await saveProduct(form, key, data);
      break;
    case "add-child":
      await api("/children", "POST", {
        name: data.get("name"), username: data.get("username"), tone: data.get("tone"),
      });
      await afterChange("已添加用户");
      break;
  }
}

document.addEventListener("submit", async event => {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  if (busy) return;
  const action = form.querySelector('button[type="submit"]') ?? form.querySelector(".btn.full");
  const errorText = form.querySelector(".error");
  const label = action.textContent;
  errorText.textContent = "";
  busy = true;
  action.disabled = true;
  const couponSelect = form.elements.couponId;
  if (form.dataset.form === "product") action.textContent = "保存中…";
  try {
    const data = new FormData(form);
    if (couponSelect) couponSelect.disabled = true;
    await submitForm(form, data);
  } catch (error) {
    errorText.textContent = error.message;
    if (error.status === 401 && !["login", "parent-switch"].includes(form.dataset.form)) {
      await refresh().catch(() => {});
      if (!form.isConnected) notify("会话已过期，请重新登录。");
    }
    if (error.status === 409) await refresh().catch(() => {});
  } finally {
    if (couponSelect) couponSelect.disabled = false;
    action.disabled = false;
    action.textContent = label;
    busy = false;
    if (needsRender && !isEditing()) render();
  }
});

document.addEventListener("input", event => {
  if (event.target.id === "shop-search") {
    ui.query = event.target.value;
    shopResults();
  }
  const message = event.target.closest("form[data-form]")?.querySelector(".error");
  if (message?.textContent) message.textContent = "";
});

document.addEventListener("change", async event => {
  const input = event.target;
  if (input.form?.dataset.form === "profile") {
    const form = input.form;
    if (input.name === "tone" && !form.elements.avatarFile.files[0]) {
      updateAvatarPreview(form, form.elements.removeAvatar.value ? null : state.viewer?.avatar);
    }
    if (input.id === "avatar-file" && input.files[0]) {
      const file = input.files[0];
      try {
        const image = await preparedPhoto(file, true);
        if (input.isConnected && input.files[0] === file) {
          form.elements.removeAvatar.value = "";
          form.querySelector('[data-action="reset-avatar"]').hidden = false;
          updateAvatarPreview(form, image);
        }
      } catch (error) {
        if (input.isConnected && input.files[0] === file) form.querySelector(".error").textContent = error.message;
      }
    }
  }
  if (input.id === "product-type") {
    document.querySelector("#minutes-field").hidden = input.value !== "time";
  }
  if (input.id === "product-file" && input.files[0]) {
    document.querySelector("#product-template").value = "";
    const file = input.files[0];
    try {
      const image = await preparedPhoto(file);
      if (input.isConnected && input.files[0] === file) {
        document.querySelector("#upload-preview").innerHTML = photo({ name: "商品图片预览", image });
      }
    } catch (error) {
      if (input.isConnected && input.files[0] === file) input.closest("form").querySelector(".error").textContent = error.message;
    }
  }
  if (input.id === "product-template" && input.value) {
    document.querySelector("#product-file").value = "";
    const index = Number(input.value);
    document.querySelector("#upload-preview").innerHTML = photo({ name: samples[index], photo: index });
  }
});

dialog.addEventListener("close", () => {
  if (dialog.open) return;
  dialog.replaceChildren();
  if (needsRender && !busy) render();
});

function backgroundRefresh() {
  if (!busy && state.viewer && document.visibilityState === "visible") refresh().catch(() => {});
}

render();
refresh().catch(error => notify(error.message));
document.addEventListener("visibilitychange", backgroundRefresh);
window.addEventListener("focus", backgroundRefresh);
setInterval(backgroundRefresh, 12000);
