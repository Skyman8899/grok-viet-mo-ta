/* Grok Việt Mô Tả
   Trang tĩnh: thu thập thông tin sản phẩm, gọi chat completions của xAI,
   rồi tách 3 phần (mô tả, bài đăng, tiêu đề) để sao chép.

   Key API chỉ nằm trong localStorage và chỉ rời máy khi trình duyệt
   gửi request tới https://api.x.ai. Không có backend.

   CORS (kiểm tra 6/12/2026, Chrome): api.x.ai trả
   access-control-allow-origin/methods/headers: * kể cả khi request
   có Authorization. Vì vậy trang gọi thẳng, không qua proxy.
*/

"use strict";

/** Model chữ hiện tại trên docs.x.ai (kiểm tra 6/12/2026). */
const DEFAULT_MODEL = "grok-4.7";

/** Endpoint OpenAI-compatible mà công cụ này dùng. */
const API_URL = "https://api.x.ai/v1/chat/completions";

/** grok-4.7 mặc định suy luận ở mức high. low đủ cho bài bán hàng và trả lời nhanh hơn. */
const REASONING_EFFORT = "low";

const REQUEST_TIMEOUT_MS = 120000;
const HISTORY_LIMIT = 10;

const STORAGE = {
  apiKey: "grok-viet-mo-ta:api-key",
  model: "grok-viet-mo-ta:model",
  draft: "grok-viet-mo-ta:draft",
  history: "grok-viet-mo-ta:history",
};

const PLACEHOLDER = {
  description: "Mô tả gạch đầu dòng kiểu Shopee sẽ hiện ở đây.",
  post: "Bài đăng ngắn, emoji và hashtag sẽ hiện ở đây.",
  titles: "Năm tiêu đề sẽ hiện ở đây. Mỗi dòng có nút chép riêng.",
};

const POST_NOTE = {
  Shopee: "Caption ngắn để chia sẻ, kèm hashtag",
  "TikTok Shop": "Hook ngắn kiểu TikTok, kèm hashtag",
  Facebook: "Status Facebook, emoji và hashtag vừa phải",
};

const SAMPLE = {
  name: "Túi tote canvas thêu hoa sen",
  category: "Thời trang và phụ kiện",
  features: [
    "Canvas dày 12oz, đứng form, khó xệ",
    "Hoa sen thêu tay, mỗi túi hơi khác nhau",
    "Quai vai bản rộng 4 cm, đeo êm",
    "Lót trong có túi khóa kéo nhỏ",
    "Kích thước 38 × 42 × 12 cm, đựng vừa laptop 14 inch",
  ].join("\n"),
  price: "189.000đ",
  audience: "Nữ 20–35 tuổi, thích đồ thủ công, đi học hoặc đi làm",
  tone: "thân thiện",
  platform: "Shopee",
};

const TONE_HINT = {
  "thân thiện": 'Xưng "mình", gọi khách là "bạn". Ấm, gần, không sáo.',
  "chuyên nghiệp": "Lịch sự, rõ. Tối đa 2 emoji trong bài đăng, không emoji trong mô tả.",
  "hài hước": "Dí dỏm nhẹ. Không mỉa mai khách, không tục, không đùa về việc hàng rẻ.",
};

const PLATFORM_HINT = {
  Shopee: "Bài đăng là caption ngắn để kèm link Shopee. Mỗi tiêu đề tối đa khoảng 120 ký tự, có từ khóa người mua hay tìm.",
  "TikTok Shop": "Bài đăng là caption TikTok: câu đầu là hook, câu ngắn. Tiêu đề ngắn, gây tò mò, đọc được trên video.",
  Facebook: "Bài đăng là status Facebook, giọng kể, có một câu hỏi nhẹ. Tiêu đề như dòng mở đầu, không nhồi từ khóa.",
};

const $ = (id) => document.getElementById(id);

const els = {
  form: $("composer"),
  settings: $("settings"),
  apiKey: $("api-key"),
  model: $("model"),
  keyState: $("key-state"),
  toggleKey: $("toggle-key"),
  clearKey: $("clear-key"),
  name: $("name"),
  category: $("category"),
  features: $("features"),
  price: $("price"),
  audience: $("audience"),
  generate: $("generate"),
  sample: $("sample"),
  status: $("status"),
  error: $("error"),
  results: $("results"),
  postNote: $("post-note"),
  description: $("out-description"),
  post: $("out-post"),
  titles: $("out-titles"),
  historyList: $("history-list"),
  historyEmpty: $("history-empty"),
  clearHistory: $("clear-history"),
  toast: $("toast"),
};

/** Bản kết quả đang hiển thị. Nút sao chép đọc từ đây, không đọc innerHTML. */
let latest = emptyOutput();
let history = [];
let inflight = null;
let busyLock = false;
let toastTimer = 0;

function emptyOutput() {
  return { description: "", post: "", titles: "" };
}

/* ---------- Tách bài viết theo mốc ---------- */

function stripFences(text) {
  let value = String(text || "").replace(/\r\n/g, "\n").trim();
  const wrapped = value.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (wrapped) value = wrapped[1].trim();
  return value.replace(/```/g, "");
}

/** Bỏ mốc còn dang dở ở cuối stream, để người dùng không thấy "<<<MO_T". */
function stripPartialMarker(text) {
  return String(text || "").replace(/<<<[^>\n]*$/g, "").trim();
}

/**
 * Tách nội dung model thành 3 phần.
 * Mốc bắt buộc: <<<MO_TA>>>  <<<BAI_DANG>>>  <<<TIEU_DE>>>
 * Nếu model không theo mốc, cả bài nằm ở description và unstructured = true.
 */
function parseSections(raw) {
  const text = stripFences(raw);
  const markers = [
    { id: "description", re: /<<<\s*MO_TA\s*>>>/gi },
    { id: "post", re: /<<<\s*BAI_DANG\s*>>>/gi },
    { id: "titles", re: /<<<\s*TIEU_DE\s*>>>/gi },
  ];
  const found = [];
  markers.forEach((marker) => {
    marker.re.lastIndex = 0;
    let match = marker.re.exec(text);
    while (match) {
      found.push({ id: marker.id, index: match.index, end: match.index + match[0].length });
      match = marker.re.exec(text);
    }
  });
  found.sort((a, b) => a.index - b.index);

  const sections = { description: "", post: "", titles: "", unstructured: false };
  if (!found.length) {
    sections.description = stripPartialMarker(text);
    sections.unstructured = true;
    return sections;
  }

  found.forEach((marker, index) => {
    const next = found[index + 1];
    const chunk = text.slice(marker.end, next ? next.index : text.length);
    sections[marker.id] = stripPartialMarker(chunk);
  });
  return sections;
}

function titleLines(block) {
  return String(block || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^\d+\s*[\.\)\-:]\s*/, "").replace(/^[-•–]\s*/, "").trim())
    .filter(Boolean);
}

function titlesAsText(block) {
  return titleLines(block).map((line, index) => `${index + 1}. ${line}`).join("\n");
}

/* ---------- localStorage ---------- */

function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function storageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* Trình duyệt chặn storage: bỏ qua, ô nhập vẫn xóa được. */
  }
}

function loadJSON(key, fallback) {
  const raw = storageGet(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function readInput() {
  const tone = document.querySelector('input[name="tone"]:checked');
  const platform = document.querySelector('input[name="platform"]:checked');
  return {
    name: els.name.value.trim(),
    category: els.category.value.trim(),
    features: els.features.value.trim(),
    price: els.price.value.trim(),
    audience: els.audience.value.trim(),
    tone: tone ? tone.value : "thân thiện",
    platform: platform ? platform.value : "Shopee",
  };
}

function writeInput(input) {
  els.name.value = input.name || "";
  els.category.value = input.category || "";
  els.features.value = input.features || "";
  els.price.value = input.price || "";
  els.audience.value = input.audience || "";
  setRadio("tone", input.tone || "thân thiện");
  setRadio("platform", input.platform || "Shopee");
  updatePlatformNote();
}

function setRadio(name, value) {
  const match = document.querySelector(`input[name="${name}"][value="${CSS.escape(value)}"]`);
  if (match) match.checked = true;
}

function saveDraft() {
  storageSet(STORAGE.draft, JSON.stringify(readInput()));
}

function saveSettings() {
  storageSet(STORAGE.apiKey, els.apiKey.value.trim());
  const model = els.model.value.trim() || DEFAULT_MODEL;
  storageSet(STORAGE.model, model);
  updateKeyState();
}

function updateKeyState() {
  const hasKey = els.apiKey.value.trim().length > 0;
  els.keyState.textContent = hasKey ? "Đã lưu trên máy này" : "Chưa có key";
  els.keyState.classList.toggle("is-on", hasKey);
}

function loadHistory() {
  const data = loadJSON(STORAGE.history, []);
  if (!Array.isArray(data)) return [];
  return data.filter((item) => item && item.input && item.output).slice(0, HISTORY_LIMIT);
}

function persistHistory() {
  storageSet(STORAGE.history, JSON.stringify(history));
}

/* ---------- Hiển thị ---------- */

function setStatus(text) {
  els.status.hidden = !text;
  els.status.textContent = text || "";
}

function showError(text) {
  els.error.hidden = !text;
  els.error.textContent = text || "";
}

function clearError() {
  showError("");
}

function setBusy(busy) {
  document.body.classList.toggle("is-busy", busy);
  els.results.setAttribute("aria-busy", busy ? "true" : "false");
  els.form.querySelectorAll("input, textarea, button").forEach((node) => {
    if (node === els.generate) return;
    node.disabled = busy;
  });
  els.generate.classList.toggle("is-stop", busy);
  els.generate.textContent = busy ? "Dừng" : "Tạo nội dung";
  renderHistory();
}

function updatePlatformNote() {
  const platform = document.querySelector('input[name="platform"]:checked');
  const value = platform ? platform.value : "Shopee";
  els.postNote.textContent = POST_NOTE[value] || POST_NOTE.Shopee;
}

function markStreaming(sectionId) {
  document.querySelectorAll(".output-card").forEach((card) => {
    card.classList.toggle("is-streaming", card.dataset.section === sectionId);
  });
}

function clearStreaming() {
  document.querySelectorAll(".output-card").forEach((card) => card.classList.remove("is-streaming"));
}

function setPre(container, text, placeholder) {
  container.replaceChildren();
  if (!text) {
    container.classList.add("is-empty");
    const note = document.createElement("p");
    note.className = "placeholder";
    note.textContent = placeholder;
    container.appendChild(note);
    return;
  }
  container.classList.remove("is-empty");
  const pre = document.createElement("pre");
  pre.className = "copy-text";
  pre.textContent = text;
  container.appendChild(pre);
}

function renderTitles(text) {
  const container = els.titles;
  container.replaceChildren();
  const lines = titleLines(text);
  if (!lines.length) {
    container.classList.add("is-empty");
    const note = document.createElement("p");
    note.className = "placeholder";
    note.textContent = PLACEHOLDER.titles;
    container.appendChild(note);
    return;
  }
  container.classList.remove("is-empty");
  const list = document.createElement("ol");
  list.className = "title-list";
  lines.forEach((line) => {
    const item = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = line;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-mini";
    button.textContent = "Chép";
    button.addEventListener("click", () => copyText(line, button, "Chép", "Đã chép tiêu đề"));
    item.append(span, button);
    list.appendChild(item);
  });
  container.appendChild(list);
}

function renderOutputs() {
  setPre(els.description, latest.description, PLACEHOLDER.description);
  setPre(els.post, latest.post, PLACEHOLDER.post);
  renderTitles(latest.titles);
  document.querySelectorAll(".copy-btn").forEach((button) => {
    const key = button.dataset.copy;
    const value = key === "titles" ? titlesAsText(latest.titles) : latest[key];
    button.disabled = !value;
  });
}

function applyRaw(raw, streaming) {
  const sections = parseSections(raw);
  latest = {
    description: sections.description,
    post: sections.post,
    titles: sections.titles,
  };
  renderOutputs();
  if (streaming) {
    const active = sections.titles ? "titles" : sections.post ? "post" : "description";
    markStreaming(active);
  }
  return sections;
}

function scrollResultsIfNeeded() {
  if (window.matchMedia("(max-width: 979px)").matches) {
    els.results.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

/* ---------- Lịch sử ---------- */

function renderHistory() {
  els.historyList.replaceChildren();
  els.historyEmpty.hidden = history.length > 0;
  els.clearHistory.disabled = history.length === 0 || document.body.classList.contains("is-busy");
  history.forEach((item, index) => {
    const row = document.createElement("li");
    row.className = "history-row";

    const open = document.createElement("button");
    open.type = "button";
    open.className = "history-item";
    const title = document.createElement("strong");
    title.textContent = item.input.name || "Sản phẩm";
    const meta = document.createElement("small");
    const when = formatWhen(item.at);
    meta.textContent = [item.input.platform, item.input.tone, when].filter(Boolean).join(" · ");
    open.append(title, meta);
    open.disabled = document.body.classList.contains("is-busy");
    open.addEventListener("click", () => restoreHistory(index));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "history-delete";
    remove.textContent = "Xóa";
    remove.setAttribute("aria-label", `Xóa lịch sử ${item.input.name || ""}`.trim());
    remove.disabled = document.body.classList.contains("is-busy");
    remove.addEventListener("click", () => {
      history.splice(index, 1);
      persistHistory();
      renderHistory();
    });

    row.append(open, remove);
    els.historyList.appendChild(row);
  });
}

function formatWhen(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function pushHistory(input, output) {
  history.unshift({
    id: (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random()}`,
    at: Date.now(),
    input: { ...input },
    output: { ...output },
  });
  history = history.slice(0, HISTORY_LIMIT);
  persistHistory();
  renderHistory();
}

function restoreHistory(index) {
  const item = history[index];
  if (!item) return;
  writeInput(item.input);
  saveDraft();
  latest = {
    description: item.output.description || "",
    post: item.output.post || "",
    titles: item.output.titles || "",
  };
  clearStreaming();
  renderOutputs();
  clearError();
  setStatus("Đã mở lại từ lịch sử trên máy bạn.");
  scrollResultsIfNeeded();
}

function sameInput(a, b) {
  const keys = ["name", "category", "features", "price", "audience", "tone", "platform"];
  return keys.every((key) => (a[key] || "") === (b[key] || ""));
}

/* ---------- Sao chép ---------- */

async function copyText(text, button, restingLabel, toastLabel) {
  const value = String(text || "").trim();
  if (!value) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(value);
    ok = true;
  } catch {
    ok = copyWithTextarea(value);
  }
  if (!ok) {
    showToast("Không sao chép được. Hãy chọn văn bản rồi chép tay.");
    return;
  }
  if (button) {
    const previous = restingLabel || button.textContent;
    button.textContent = "Đã chép";
    window.setTimeout(() => {
      button.textContent = previous;
    }, 1400);
  }
  showToast(toastLabel || "Đã sao chép");
}

function copyWithTextarea(value) {
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.add("is-on");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => els.toast.classList.remove("is-on"), 1800);
}

function copySection(key, button) {
  if (key === "titles") {
    copyText(titlesAsText(latest.titles), button, "Sao chép", "Đã sao chép các tiêu đề");
    return;
  }
  const labels = {
    description: "Đã sao chép mô tả",
    post: "Đã sao chép bài đăng",
  };
  copyText(latest[key], button, "Sao chép", labels[key]);
}

/* ---------- Gọi Grok ---------- */

function buildMessages(input) {
  const system = [
    "Bạn là copywriter bán hàng tiếng Việt cho chủ shop online.",
    "Viết như người làm nội dung shop thật: rõ, cụ thể, đúng chính tả, đọc tốt trên điện thoại.",
    "Chỉ dùng thông tin được đưa. Không bịa thông số, chứng nhận, số lượt bán, đánh giá, quà tặng, nguồn gốc, hay cụm \"số 1\", \"tốt nhất\", \"chính hãng\" nếu người dùng không nêu.",
    "Không bịa giá. Nếu không có giá, đừng viết số tiền.",
    "Tiếng Việt tự nhiên. Hashtag viết liền, không khoảng trắng, không dấu # dính vào câu phía trước.",
    `Giọng văn: ${input.tone}. ${TONE_HINT[input.tone] || ""}`,
    `Nền tảng ưu tiên cho bài đăng và tiêu đề: ${input.platform}. ${PLATFORM_HINT[input.platform] || ""}`,
    "Mô tả sản phẩm luôn theo kiểu trang Shopee, kể cả khi nền tảng ưu tiên là Facebook hoặc TikTok Shop.",
    "Không mở đầu bằng lời dẫn. Không giải thích cách viết. Chỉ trả đúng 3 phần, mỗi mốc nằm một dòng riêng, đúng chính tả:",
    "<<<MO_TA>>>",
    "Một đoạn mở 1–2 câu, rồi các dòng bắt đầu bằng \"• \". Có thông tin sản phẩm và gợi ý dùng hoặc bảo quản nếu hợp với ngành hàng. Khoảng 120–220 từ. Không hashtag ở phần này.",
    "<<<BAI_DANG>>>",
    "Một bài đăng ngắn đúng nền tảng đã chọn, khoảng 40–90 từ, emoji vừa phải, kết bằng 5–8 hashtag.",
    "<<<TIEU_DE>>>",
    "Đúng 5 dòng, đánh số từ \"1. \" đến \"5. \". Mỗi tiêu đề một dòng, không giải thích.",
  ].join("\n");

  const user = [
    `Tên sản phẩm: ${input.name || "Không nêu"}`,
    `Ngành hàng: ${input.category || "Không nêu"}`,
    "Đặc điểm nổi bật:",
    input.features || "Không nêu",
    `Giá: ${input.price || "Không nêu"}`,
    `Đối tượng khách hàng: ${input.audience || "Không nêu"}`,
    `Giọng văn: ${input.tone}`,
    `Nền tảng ưu tiên: ${input.platform}`,
  ].join("\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => {
    if (typeof part === "string") return part;
    if (part && typeof part.text === "string") return part.text;
    return "";
  }).join("");
}

function deltaFromLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return "";
  const data = trimmed.slice(5).trim();
  if (!data || data === "[DONE]") return "";
  let json;
  try {
    json = JSON.parse(data);
  } catch {
    return "";
  }
  if (json.error) {
    const message = typeof json.error === "string"
      ? json.error
      : (json.error.message || JSON.stringify(json.error));
    throw new Error(message);
  }
  const choice = json.choices && json.choices[0];
  // reasoning_content là phần suy luận, không đưa ra giao diện.
  const content = choice && choice.delta && choice.delta.content;
  return typeof content === "string" ? content : "";
}

async function readSSE(response, onPartial) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let rawBody = "";
  let full = "";

  const consume = (line) => {
    const delta = deltaFromLine(line);
    if (!delta) return;
    full += delta;
    onPartial(full);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    rawBody += chunk;
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    lines.forEach(consume);
  }
  const tail = decoder.decode();
  rawBody += tail;
  buffer += tail;
  if (buffer.trim()) consume(buffer);

  // Một số phản hồi trả JSON thường (không phải SSE) dù đã xin stream.
  if (!full && rawBody.trim().startsWith("{")) {
    const data = JSON.parse(rawBody);
    if (data.error) {
      const message = typeof data.error === "string"
        ? data.error
        : (data.error.message || JSON.stringify(data.error));
      throw new Error(message);
    }
    const content = data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : "";
    full = messageText(content);
    if (full) onPartial(full);
  }
  return full;
}

async function readError(response) {
  const text = await response.text();
  let message = text.trim();
  try {
    const data = JSON.parse(text);
    if (typeof data.error === "string") message = data.error;
    else if (data.error && data.error.message) message = data.error.message;
    else if (data.message) message = data.message;
  } catch {
    /* Giữ nguyên chuỗi nếu không phải JSON. */
  }
  if (/reasoning_effort/i.test(message)) {
    message += " Hãy thử lại với model grok-4.7.";
  }
  if (response.status === 401 || /api key/i.test(message)) {
    return `API key không đúng hoặc hết hạn. Lấy key mới tại console.x.ai. ${message}`;
  }
  return `api.x.ai trả về lỗi ${response.status}. ${message}`;
}

function validate(input) {
  if (!els.apiKey.value.trim()) {
    els.settings.open = true;
    els.apiKey.focus();
    return "Hãy dán API key xAI của bạn. Key chỉ lưu trên trình duyệt này.";
  }
  if (!input.name) {
    els.name.focus();
    return "Hãy nhập tên sản phẩm.";
  }
  if (!input.features) {
    els.features.focus();
    return "Hãy nhập đặc điểm nổi bật để bài viết không bị chung chung.";
  }
  return "";
}

async function generate() {
  if (inflight) {
    inflight.abort();
    return;
  }
  if (busyLock) return;
  busyLock = true;

  const input = readInput();
  const problem = validate(input);
  if (problem) {
    busyLock = false;
    showError(problem);
    setStatus("");
    return;
  }

  saveSettings();
  saveDraft();
  clearError();
  latest = emptyOutput();
  renderOutputs();
  setStatus("Đang soạn… grok thường suy nghĩ một chút trước khi viết.");
  setBusy(true);
  scrollResultsIfNeeded();

  const controller = new AbortController();
  inflight = controller;
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  const model = els.model.value.trim() || DEFAULT_MODEL;
  if (!els.model.value.trim()) els.model.value = model;

  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${els.apiKey.value.trim()}`,
      },
      body: JSON.stringify({
        model,
        stream: true,
        // Không gửi stop / presence_penalty / frequency_penalty:
        // model suy luận hiện tại trả 400 nếu có các tham số đó.
        reasoning_effort: REASONING_EFFORT,
        messages: buildMessages(input),
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!response.ok) throw new Error(await readError(response));

    const type = (response.headers.get("content-type") || "").toLowerCase();
    let raw = "";
    if (type.includes("application/json") || !response.body) {
      const data = await response.json();
      raw = messageText(data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
      applyRaw(raw, false);
    } else {
      raw = await readSSE(response, (partial) => {
        setStatus("Đang viết…");
        applyRaw(partial, true);
      });
    }

    clearStreaming();
    const sections = applyRaw(raw, false);
    const hasText = latest.description || latest.post || latest.titles;
    if (!hasText) throw new Error("Grok không trả về nội dung. Thử lại, hoặc kiểm tra tên model.");

    pushHistory(input, latest);
    if (sections.unstructured) {
      setStatus("Đã có bài, nhưng chưa tách được 3 phần. Nội dung nằm ở khung mô tả, bạn vẫn sao chép được.");
    } else {
      setStatus("Đã xong. Bấm Sao chép để dán lên shop.");
    }
  } catch (error) {
    clearStreaming();
    if (error.name === "AbortError") {
      setStatus(timedOut
        ? "Hết thời gian chờ (120 giây). Phần đã nhận vẫn ở trên, chưa lưu lịch sử."
        : "Đã dừng. Phần đã nhận vẫn ở trên, chưa lưu lịch sử.");
      return;
    }
    const offline = error instanceof TypeError;
    showError(offline
      ? "Trình duyệt không nhận được phản hồi từ api.x.ai. Kiểm tra mạng. Nếu đây là lỗi CORS, api.x.ai có thể đã đổi chính sách — xem phần CORS trong README."
      : (error.message || "Không gọi được api.x.ai."));
    const partial = latest.description || latest.post || latest.titles;
    setStatus(partial ? "Có lỗi. Phần đã nhận vẫn ở bên dưới và chưa lưu vào lịch sử." : "");
  } finally {
    window.clearTimeout(timer);
    inflight = null;
    busyLock = false;
    setBusy(false);
  }
}

/* ---------- Khởi tạo ---------- */

function fillSample() {
  writeInput(SAMPLE);
  saveDraft();
  latest = emptyOutput();
  clearStreaming();
  renderOutputs();
  clearError();
  setStatus("Đã điền dữ liệu mẫu. Bấm Tạo nội dung khi đã có API key.");
  els.name.focus();
}

function bind() {
  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    generate();
  });

  els.sample.addEventListener("click", fillSample);

  els.features.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      els.form.requestSubmit();
    }
  });

  ["input", "change"].forEach((type) => {
    els.form.addEventListener(type, (event) => {
      if (event.target === els.apiKey || event.target === els.model) {
        saveSettings();
        return;
      }
      if (event.target && event.target.name === "platform") updatePlatformNote();
      saveDraft();
    });
  });

  els.toggleKey.addEventListener("click", () => {
    const show = els.apiKey.type === "password";
    els.apiKey.type = show ? "text" : "password";
    els.toggleKey.textContent = show ? "Ẩn key" : "Hiện key";
    els.toggleKey.setAttribute("aria-pressed", show ? "true" : "false");
  });

  els.clearKey.addEventListener("click", () => {
    els.apiKey.value = "";
    storageRemove(STORAGE.apiKey);
    updateKeyState();
    els.apiKey.focus();
  });

  document.querySelectorAll(".copy-btn").forEach((button) => {
    button.addEventListener("click", () => copySection(button.dataset.copy, button));
  });

  els.clearHistory.addEventListener("click", () => {
    if (!history.length) return;
    const ok = window.confirm("Xóa toàn bộ lịch sử trên máy này?");
    if (!ok) return;
    history = [];
    persistHistory();
    renderHistory();
  });
}

function init() {
  els.apiKey.value = storageGet(STORAGE.apiKey) || "";
  els.model.value = storageGet(STORAGE.model) || DEFAULT_MODEL;
  updateKeyState();
  els.settings.open = !els.apiKey.value.trim();

  const draft = loadJSON(STORAGE.draft, null);
  if (draft && typeof draft === "object") writeInput(draft);
  updatePlatformNote();

  history = loadHistory();
  renderHistory();
  renderOutputs();

  if (history[0] && draft && sameInput(history[0].input, readInput())) {
    latest = {
      description: history[0].output.description || "",
      post: history[0].output.post || "",
      titles: history[0].output.titles || "",
    };
    renderOutputs();
  }

  bind();
}

init();
