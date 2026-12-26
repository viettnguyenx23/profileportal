const CFG = window.PORTAL_APP_CONFIG || {};
const CHUNK_SIZE = 8 * 1024 * 1024; // 8MB (multiple of 256KB)
const SMALL_FALLBACK_MAX = 15 * 1024 * 1024; // 15MB
const SKIP_NAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const BOOT_CACHE_KEY = "locker_boot_v2";

const ALL_KHAY = [
  { code: "01", name: "Khay 01 - VinFast Hà Tĩnh" },
  { code: "02", name: "Khay 02 - VinFast Kỳ Anh" },
  { code: "03", name: "Khay 03 - VinFast Hồng Lĩnh" },
  { code: "05", name: "Khay 05 - VinFast Thạch Long" },
  { code: "06", name: "Khay 06 - VinFast Củ Chi" },
  { code: "08", name: "Khay 08 - VinFast Bình Dương" },
  { code: "09", name: "Khay 09 - VinFast Nghi Xuân" },
  { code: "10", name: "Khay 10 - VinFast Trần Phú" },
];
const KHAY_MAP = Object.fromEntries(ALL_KHAY.map((k) => [k.code, k.name]));

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(String(str || ""));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function parseCustomerMeta(doc) {
  const note = String(doc?.note || "");
  const parts = note.split("|").map((p) => p.trim()).filter(Boolean);
  let cccd = "";
  let address = "";
  let purchaseCode = "";
  const extra = [];
  for (const part of parts) {
    const mCccd = part.match(/^CCCD:\s*(.+)$/i);
    if (mCccd) { cccd = mCccd[1].trim(); continue; }
    const mAddr = part.match(/^Địa chỉ:\s*(.+)$/i);
    if (mAddr) { address = mAddr[1].trim(); continue; }
    const mBuy = part.match(/^Mua xe ở:\s*(\d{2})/i);
    if (mBuy) { purchaseCode = mBuy[1].trim(); continue; }
    extra.push(part);
  }
  const effectiveCode = purchaseCode || String(doc?.branch_code || "");
  const isCustomerProfile =
    /^HSKH\s*-/i.test(String(doc?.original_filename || "")) ||
    Boolean(cccd || address) ||
    (Array.isArray(doc?.files) && doc.files.some((f) => /Thong_Tin_Khach_Hang\.txt/i.test(f.name || "")));
  return {
    cccd,
    address,
    purchaseCode: effectiveCode,
    purchaseName: KHAY_MAP[effectiveCode] || (effectiveCode ? `Khay ${effectiveCode}` : ""),
    cleanNote: extra.join(" | "),
    isCustomerProfile,
  };
}

function buildPurchaseNote(baseNote, { cccd = "", address = "", purchaseCode = "" } = {}) {
  const segs = [];
  if (cccd.trim()) segs.push(`CCCD: ${cccd.trim()}`);
  if (address.trim()) segs.push(`Địa chỉ: ${address.trim()}`);
  if (purchaseCode && KHAY_MAP[purchaseCode]) segs.push(`Mua xe ở: ${purchaseCode} - ${KHAY_MAP[purchaseCode]}`);
  if (baseNote && baseNote.trim()) segs.push(baseNote.trim());
  return segs.join(" | ");
}

const state = {
  token: sessionStorage.getItem("locker_token") || "",
  user: null,
  branches: [],
  branchStats: [],
  tvbhByBranch: {},
  allDocs: [],
  docTypes: [],
  statuses: [],
  selectedBranch: null,
  tvbhList: [],
  selectedTvbh: null,
  lockerDocType: "",
  globalMode: false,
  currentDocs: [],
  drawerDoc: null,
  uploadQueue: [], // [{ file, subfolderPath }]
  activeRequests: 0,
  previewCache: new Map(),
};

const $ = (id) => document.getElementById(id);

const ICONS = {
  grid: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>`,
  search: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  folder: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  upload: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  arrowRight: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>`,
  chevronRight: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>`,
  clock: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  alert: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  check: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
  files: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
};

function showFileLoading(text = "Đang tải dữ liệu...") {
  $("file-loading-text").textContent = text;
  $("file-loading-bar").classList.remove("hidden");
}

function hideFileLoading() {
  $("file-loading-bar").classList.add("hidden");
}

function showToast(msg, type = "info") {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast" + (type === "success" ? " toast-success" : type === "error" ? " toast-error" : "");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add("hidden"), 3200);
}

async function gasCall(action, payload = {}) {
  const apiUrl = (CFG.GAS_API_URL || "").trim();
  if (!apiUrl) {
    throw new Error("Chưa cấu hình GAS_API_URL trong file config.js");
  }
  const body = Object.assign({ action }, payload);
  if (state.token && !body.token) body.token = state.token;

  state.activeRequests++;
  $("top-loader")?.classList.remove("hidden");
  try {
    const res = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({ ok: false, error: "Phản hồi không hợp lệ từ server" }));
    if (!data.ok) {
      if (data.status === 401 && action !== "login") {
        sessionStorage.removeItem("locker_token");
        sessionStorage.removeItem(BOOT_CACHE_KEY);
        state.token = "";
        showLogin();
      }
      const err = new Error(data.error || "Có lỗi xảy ra");
      err.data = data;
      throw err;
    }
    return data;
  } finally {
    state.activeRequests = Math.max(0, state.activeRequests - 1);
    if (state.activeRequests === 0) {
      $("top-loader")?.classList.add("hidden");
    }
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let val = bytes;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function normalizeVn(text) {
  if (!text) return "";
  return String(text)
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function saveBootCache(data) {
  try {
    sessionStorage.setItem(BOOT_CACHE_KEY, JSON.stringify({
      user: data.user,
      branches: data.branches,
      tvbh_by_branch: data.tvbh_by_branch,
      documents: data.documents,
      doc_types: data.doc_types,
      statuses: data.statuses,
    }));
  } catch {}
}

function recomputeStatsFromDocs() {
  const bMap = {};
  for (const b of state.branches) {
    bMap[b.code] = Object.assign({}, b, { total_files: 0, pending_count: 0, missing_count: 0, approved_count: 0 });
  }
  const tMap = {};
  for (const d of state.allDocs) {
    if (bMap[d.branch_code]) {
      bMap[d.branch_code].total_files++;
      if (d.status === "MOI_NOP") bMap[d.branch_code].pending_count++;
      if (d.status === "THIEU_HO_SO") bMap[d.branch_code].missing_count++;
      if (d.status === "DU_HO_SO") bMap[d.branch_code].approved_count++;
    }
    const key = `${d.branch_code}:${d.tvbh_username.toLowerCase()}`;
    if (!tMap[key]) tMap[key] = { total_files: 0, pending_count: 0, missing_count: 0, approved_count: 0 };
    tMap[key].total_files++;
    if (d.status === "MOI_NOP") tMap[key].pending_count++;
    if (d.status === "THIEU_HO_SO") tMap[key].missing_count++;
    if (d.status === "DU_HO_SO") tMap[key].approved_count++;
  }
  state.branchStats = Object.values(bMap);
  for (const bCode of Object.keys(state.tvbhByBranch)) {
    state.tvbhByBranch[bCode] = (state.tvbhByBranch[bCode] || []).map((t) => {
      const st = tMap[`${bCode}:${t.user_name.toLowerCase()}`] || { total_files: 0, pending_count: 0, missing_count: 0, approved_count: 0 };
      return Object.assign({}, t, st);
    });
  }
}

function initials(name) {
  const parts = String(name || "U").trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function avatarColorClass(name) {
  let hash = 0;
  const s = String(name || "");
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0;
  return "av-" + (Math.abs(hash) % 6);
}

function fileExtBadge(filename) {
  const ext = (String(filename || "").split(".").pop() || "").toLowerCase();
  if (ext === "pdf") return `<span class="ext-badge ext-pdf">PDF</span>`;
  if (["jpg", "jpeg", "png", "webp", "heic"].includes(ext)) return `<span class="ext-badge ext-img">IMG</span>`;
  if (["xls", "xlsx", "csv"].includes(ext)) return `<span class="ext-badge ext-xls">XLS</span>`;
  if (["doc", "docx"].includes(ext)) return `<span class="ext-badge ext-doc">DOC</span>`;
  if (["zip", "rar", "7z"].includes(ext)) return `<span class="ext-badge ext-zip">ZIP</span>`;
  return `<span class="ext-badge ext-other">FILE</span>`;
}

function statusInfo(code) {
  return state.statuses.find((s) => s.code === code) || { code, label: code, color: "muted" };
}

function docTypeLabel(code) {
  const f = state.docTypes.find((d) => d.code === code);
  return f ? f.label : code;
}

function todayYmd() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDateVi(ymd) {
  if (!ymd) return "—";
  const p = String(ymd).slice(0, 10).split("-");
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : ymd;
}

function getDateFilterValue(prefix) {
  const mode = $(`${prefix}-date-mode`)?.value || "";
  if (mode === "day") return $(`${prefix}-date-day`)?.value || "";
  if (mode === "month") return $(`${prefix}-date-month`)?.value || "";
  if (mode === "year") return $(`${prefix}-date-year`)?.value || "";
  return "";
}

function syncDateInputs(prefix) {
  const mode = $(`${prefix}-date-mode`).value;
  $(`${prefix}-date-day`).classList.toggle("hidden", mode !== "day");
  $(`${prefix}-date-month`).classList.toggle("hidden", mode !== "month");
  $(`${prefix}-date-year`).classList.toggle("hidden", mode !== "year");
}

function roleLabel(role) {
  return { admin: "Admin", accountant: "Kế toán", manager: "Quản lý", tvbh: "TVBH" }[role] || role;
}

function closeSidebarMobile() {
  $("sidebar").classList.remove("open");
  $("sidebar-backdrop").classList.add("hidden");
}

function showLogin() {
  $("login-view").classList.remove("hidden");
  $("app-view").classList.add("hidden");
}

function showApp(bootData, isInitial = true) {
  state.user = bootData.user;
  state.branches = bootData.branches || [];
  state.branchStats = bootData.branches || [];
  state.tvbhByBranch = bootData.tvbh_by_branch || {};
  state.allDocs = bootData.documents || [];
  state.docTypes = bootData.doc_types || [];
  state.statuses = bootData.statuses || [];
  saveBootCache(bootData);

  $("login-view").classList.add("hidden");
  $("app-view").classList.remove("hidden");

  $("user-avatar").textContent = initials(state.user.full_name);
  $("user-name-label").textContent = state.user.full_name;
  $("user-role-label").textContent = `${state.user.user_name} · ${roleLabel(state.user.role)}`;

  const badge = $("drive-badge");
  if (state.user.role === "admin") {
    badge.innerHTML = `<span class="live-dot"></span>Google Drive · Tạo thư mục`;
    badge.classList.add("clickable");
    badge.onclick = () => openModal("sync-modal");
  } else {
    badge.innerHTML = `<span class="live-dot"></span>Google Drive 24/7`;
    badge.classList.remove("clickable");
    badge.onclick = null;
  }

  renderWelcomeBanner();
  populateSelects();
  $("chat-fab")?.classList.remove("hidden");
  initChatbotUi();
  initNotificationsUi();

  if (state.user.role === "tvbh") {
    $("global-search-panel").classList.add("hidden");
    $("btn-quick-search").classList.add("hidden");
    const b = state.branches[0] || { code: state.user.primary_branch, name: state.user.primary_branch };
    renderSidebar();
    if (isInitial || !state.selectedTvbh) {
      openTvbhLocker(b, { user_name: state.user.user_name, full_name: state.user.full_name });
    } else {
      loadDocuments();
    }
  } else {
    $("global-search-panel").classList.remove("hidden");
    $("btn-quick-search").classList.remove("hidden");
    if (isInitial) {
      loadBranchesView();
    } else if (state.globalMode || state.selectedTvbh) {
      loadDocuments();
    } else if (state.selectedBranch) {
      selectBranch(state.selectedBranch.code);
    } else {
      loadBranchesView();
    }
  }
}

async function refreshData(showFeedback = true) {
  try {
    const data = await gasCall("bootstrap");
    showApp(data, false);
    if (showFeedback) showToast("Đã làm mới dữ liệu mới nhất", "success");
  } catch (err) {
    if (showFeedback) showToast(err.message, "error");
  }
}

function renderWelcomeBanner() {
  const el = $("welcome-banner");
  if (!el || !state.user) return;
  const h = new Date().getHours();
  const greet = h < 11 ? "Chào buổi sáng" : h < 14 ? "Chào buổi trưa" : h < 18 ? "Chào buổi chiều" : "Chào buổi tối";
  const sub = state.user.role === "tvbh"
    ? "Tải lên và theo dõi tình trạng kiểm duyệt hồ sơ của bạn."
    : "Chọn chi nhánh bên dưới hoặc tìm nhanh theo số khung VIN, tên khách hàng, ngày chứng từ.";
  const todayStr = new Date().toLocaleDateString("vi-VN", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
  el.innerHTML = `
    <div>
      <h1>${greet}, ${escapeHtml(state.user.full_name)}</h1>
      <p>${sub}</p>
    </div>
    <div class="welcome-date">${escapeHtml(todayStr)}</div>`;
  el.classList.remove("hidden");
}

function renderSidebar() {
  const nav = $("sidebar-nav");
  if (state.user.role === "tvbh") {
    nav.innerHTML = `
      <div class="nav-section-label">Không gian làm việc</div>
      <button class="nav-item active" onclick="openMyLocker()">
        <span class="nav-item-left">${ICONS.folder}<span>Tủ đồ của tôi</span></span>
      </button>
      <button class="nav-item" onclick="openUploadModal()">
        <span class="nav-item-left">${ICONS.upload}<span>Tải hồ sơ / thư mục</span></span>
      </button>
      <div class="nav-lock-card">
        <strong>Thư mục riêng tư</strong>
        Bạn chỉ có quyền xem, tải lên và quản lý hồ sơ trong đúng thư mục của mình.
      </div>`;
    return;
  }

  const branchItems = (state.branchStats.length ? state.branchStats : state.branches)
    .map((b) => {
      const active = state.selectedBranch && state.selectedBranch.code === b.code && !state.globalMode;
      const pending = b.pending_count || 0;
      return `
        <button class="nav-item ${active ? "active" : ""}" onclick="selectBranch('${b.code}');closeSidebarMobile()">
          <span class="nav-item-left">${ICONS.folder}<span>${escapeHtml(b.short_name || b.name)}</span></span>
          ${pending ? `<span class="nav-badge">${pending}</span>` : ""}
        </button>`;
    })
    .join("");

  nav.innerHTML = `
    <div class="nav-section-label">Điều hướng</div>
    <button class="nav-item ${!state.selectedBranch && !state.globalMode ? "active" : ""}" onclick="loadBranchesView();closeSidebarMobile()">
      <span class="nav-item-left">${ICONS.grid}<span>8 Chi nhánh</span></span>
    </button>
    <button class="nav-item ${state.globalMode ? "active" : ""}" onclick="triggerGlobalSearch();closeSidebarMobile()">
      <span class="nav-item-left">${ICONS.search}<span>Tìm kiếm toàn hệ thống</span></span>
    </button>
    <div class="nav-section-label">Chi nhánh được cấp</div>
    ${branchItems}`;
}

function populateSelects() {
  $("global-branch").innerHTML =
    `<option value="">Tất cả chi nhánh</option>` +
    state.branches.map((b) => `<option value="${b.code}">${escapeHtml(b.name)}</option>`).join("");

  $("global-doctype").innerHTML =
    `<option value="">Tất cả loại</option>` +
    state.docTypes.map((d) => `<option value="${d.code}">${escapeHtml(d.label)}</option>`).join("");

  const stOpts =
    `<option value="">Tất cả trạng thái</option>` +
    state.statuses.map((s) => `<option value="${s.code}">${escapeHtml(s.label)}</option>`).join("");
  $("global-status").innerHTML = stOpts;
  $("locker-status").innerHTML = stOpts;

  $("drawer-status").innerHTML = state.statuses
    .map((s) => `<option value="${s.code}">${escapeHtml(s.label)}</option>`)
    .join("");

  const curYear = new Date().getFullYear();
  const yearOpts = Array.from({ length: 5 }, (_, i) => curYear - 2 + i)
    .map((y) => `<option value="${y}" ${y === curYear ? "selected" : ""}>Năm ${y}</option>`)
    .join("");
  $("global-date-year").innerHTML = yearOpts;
  $("locker-date-year").innerHTML = yearOpts;
  $("global-date-day").value = todayYmd();
  $("locker-date-day").value = todayYmd();
  $("global-date-month").value = todayYmd().slice(0, 7);
  $("locker-date-month").value = todayYmd().slice(0, 7);

  const khayOpts = ALL_KHAY.map((k) => `<option value="${k.code}">${escapeHtml(k.name)}</option>`).join("");
  if ($("cust-purchase-branch")) $("cust-purchase-branch").innerHTML = khayOpts;
  if ($("up-purchase-branch")) $("up-purchase-branch").innerHTML = khayOpts;
  const filterKhayOpts = `<option value="">Mua xe ở: Tất cả</option>` + khayOpts;
  if ($("locker-purchase-branch")) $("locker-purchase-branch").innerHTML = filterKhayOpts;
  if ($("global-purchase-branch")) $("global-purchase-branch").innerHTML = filterKhayOpts;

  renderUploadDocTypePills();
}

function renderUploadDocTypePills() {
  const current = $("up-doctype").value || "CLAIM";
  $("up-doctype-pills").innerHTML = state.docTypes
    .map(
      (d) =>
        `<button type="button" class="pill ${current === d.code ? "active" : ""}" onclick="selectUploadDocType('${d.code}')">${escapeHtml(d.label)}</button>`
    )
    .join("");
}

function selectUploadDocType(code) {
  $("up-doctype").value = code;
  renderUploadDocTypePills();
}

function renderBreadcrumb() {
  const bc = $("breadcrumb");
  if (state.user.role === "tvbh") {
    const bName = state.selectedBranch ? state.selectedBranch.name : "";
    bc.innerHTML = `<span>Tủ đồ cá nhân</span>${bName ? `<span>/</span><strong>${escapeHtml(bName)}</strong>` : ""}`;
    return;
  }
  const parts = [`<a onclick="loadBranchesView()">8 Chi nhánh</a>`];
  if (state.globalMode) {
    parts.push(`<span>/</span><strong>Tìm kiếm toàn hệ thống</strong>`);
  } else if (state.selectedBranch) {
    parts.push(`<span>/</span><a onclick="selectBranch('${state.selectedBranch.code}')">${escapeHtml(state.selectedBranch.name)}</a>`);
    if (state.selectedTvbh) {
      parts.push(`<span>/</span><strong>${escapeHtml(state.selectedTvbh.full_name)}</strong>`);
    }
  }
  bc.innerHTML = parts.join(" ");
}

function renderKpiStrip(items) {
  const strip = $("kpi-strip");
  if (!items || !items.length) {
    strip.classList.add("hidden");
    return;
  }
  const total = items.length;
  const pending = items.filter((d) => d.status === "MOI_NOP").length;
  const missing = items.filter((d) => d.status === "THIEU_HO_SO").length;
  const approved = items.filter((d) => d.status === "DU_HO_SO").length;

  strip.innerHTML = `
    <div class="kpi-card" onclick="filterByKpi('')">
      <div><div class="kpi-label">Tổng bộ hồ sơ</div><div class="kpi-value">${total}</div></div>
      <div class="kpi-icon cobalt">${ICONS.files}</div>
    </div>
    <div class="kpi-card" onclick="filterByKpi('MOI_NOP')">
      <div><div class="kpi-label">Mới nộp</div><div class="kpi-value" style="color:var(--blue)">${pending}</div></div>
      <div class="kpi-icon sky">${ICONS.clock}</div>
    </div>
    <div class="kpi-card" onclick="filterByKpi('THIEU_HO_SO')">
      <div><div class="kpi-label">Thiếu hồ sơ</div><div class="kpi-value" style="color:var(--amber)">${missing}</div></div>
      <div class="kpi-icon amber">${ICONS.alert}</div>
    </div>
    <div class="kpi-card" onclick="filterByKpi('DU_HO_SO')">
      <div><div class="kpi-label">Đủ hồ sơ</div><div class="kpi-value" style="color:var(--green)">${approved}</div></div>
      <div class="kpi-icon emerald">${ICONS.check}</div>
    </div>`;
  strip.classList.remove("hidden");
}

function filterByKpi(statusCode) {
  if (state.globalMode) {
    $("global-status").value = statusCode;
    loadDocuments();
  } else if (state.selectedTvbh) {
    $("locker-status").value = statusCode;
    loadDocuments();
  }
}

async function loadBranchesView() {
  if (state.user.role === "tvbh") return openMyLocker();
  state.globalMode = false;
  state.selectedBranch = null;
  state.selectedTvbh = null;
  $("branches-section").classList.remove("hidden");
  $("tvbh-section").classList.add("hidden");
  $("locker-section").classList.add("hidden");
  $("kpi-strip").classList.add("hidden");
  $("btn-global-clear").classList.add("hidden");

  renderSidebar();
  renderBreadcrumb();
  $("branches-grid").innerHTML = state.branchStats
    .map((b) => {
      const pct = b.total_files ? Math.round(((b.approved_count || 0) / b.total_files) * 100) : 0;
      const tvbhCnt = (state.tvbhByBranch[b.code] || []).length;
      return `
      <div class="branch-card fade-in" onclick="selectBranch('${b.code}')">
        <div class="branch-top">
          <div class="branch-code">CHI NHÁNH ${b.code}</div>
          <span class="branch-arrow">${ICONS.arrowRight}</span>
        </div>
        <div class="branch-name">${escapeHtml(b.name)}</div>
        <div class="branch-stats">
          <span class="badge badge-muted">${tvbhCnt} TVBH · ${b.total_files} bộ HS</span>
          ${b.pending_count ? `<span class="badge badge-blue">${b.pending_count} mới nộp</span>` : ""}
          ${b.missing_count ? `<span class="badge badge-amber">${b.missing_count} thiếu HS</span>` : ""}
        </div>
        <div class="branch-meta-row"><span>Tỉ lệ đủ hồ sơ</span><span>${pct}%</span></div>
        <div class="mini-progress" title="${pct}% đã duyệt đủ hồ sơ"><div class="mini-progress-fill" style="width:${pct}%"></div></div>
      </div>`;
    })
    .join("");
}

async function selectBranch(branchCode) {
  if (state.user.role === "tvbh") return openMyLocker();
  state.globalMode = false;
  state.selectedTvbh = null;
  $("branches-section").classList.add("hidden");
  $("tvbh-section").classList.remove("hidden");
  $("locker-section").classList.add("hidden");
  $("kpi-strip").classList.add("hidden");
  $("tvbh-filter-input").value = "";
  $("tvbh-only-pending").checked = false;

  const branchObj = state.branches.find((b) => b.code === branchCode) || { code: branchCode, name: branchCode };
  state.selectedBranch = branchObj;
  state.tvbhList = state.tvbhByBranch[branchCode] || [];

  $("tvbh-section-title").textContent = `${branchObj.name} — Tủ đồ TVBH (${state.tvbhList.length})`;
  renderSidebar();
  renderBreadcrumb();
  renderTvbhGrid(state.tvbhList);
}

function renderTvbhGrid(list) {
  const grid = $("tvbh-grid");
  if (!list.length) {
    grid.innerHTML = `<div class="empty-state"><p>Không tìm thấy TVBH nào phù hợp.</p></div>`;
    return;
  }
  grid.innerHTML = list
    .map(
      (t) => `
      <button class="tvbh-btn fade-in" onclick="openTvbhLockerByCode('${escapeHtml(t.user_name)}')">
        <div class="avatar-circle ${avatarColorClass(t.full_name)}">${initials(t.full_name)}</div>
        <div class="tvbh-info">
          <div class="tvbh-name">${escapeHtml(t.full_name)}</div>
          <div class="tvbh-code">Mã Cyber: ${escapeHtml(t.user_name)}</div>
          <div class="tvbh-counts">
            <span class="badge badge-muted">${t.total_files} bộ HS</span>
            ${t.pending_count ? `<span class="badge badge-blue">${t.pending_count} mới</span>` : ""}
            ${t.missing_count ? `<span class="badge badge-amber">${t.missing_count} thiếu</span>` : ""}
          </div>
        </div>
        <span class="tvbh-chevron">${ICONS.chevronRight}</span>
      </button>`
    )
    .join("");
}

function applyTvbhFilters() {
  const q = $("tvbh-filter-input").value.trim().toLowerCase();
  const onlyPending = $("tvbh-only-pending").checked;
  const filtered = state.tvbhList.filter((t) => {
    if (onlyPending && !t.pending_count) return false;
    if (q && !t.full_name.toLowerCase().includes(q) && !t.user_name.toLowerCase().includes(q)) return false;
    return true;
  });
  renderTvbhGrid(filtered);
}

function openTvbhLockerByCode(username) {
  const person = state.tvbhList.find((t) => t.user_name === username) || { user_name: username, full_name: username };
  openTvbhLocker(state.selectedBranch, person);
}

function openMyLocker() {
  const b = state.branches[0] || { code: state.user.primary_branch, name: state.user.primary_branch };
  openTvbhLocker(b, { user_name: state.user.user_name, full_name: state.user.full_name });
}

async function openTvbhLocker(branch, tvbh) {
  state.globalMode = false;
  state.selectedBranch = branch;
  state.selectedTvbh = tvbh;
  state.lockerDocType = "";

  $("branches-section").classList.add("hidden");
  $("tvbh-section").classList.add("hidden");
  $("locker-section").classList.remove("hidden");
  $("locker-avatar").textContent = initials(tvbh.full_name);
  $("locker-title").textContent = `Tủ đồ: ${tvbh.full_name} (${tvbh.user_name})`;
  $("locker-subtitle").textContent = branch ? branch.name : "";
  $("locker-q").value = "";
  $("locker-status").value = "";
  if ($("locker-purchase-branch")) $("locker-purchase-branch").value = "";

  const canUpload =
    state.user.role === "admin" ||
    state.user.role === "manager" ||
    state.user.user_name.toLowerCase() === tvbh.user_name.toLowerCase();
  $("btn-open-upload").classList.toggle("hidden", !canUpload);
  $("btn-open-customer")?.classList.toggle("hidden", !canUpload);

  const driveBtn = $("btn-open-drive");
  if (state.user.role !== "tvbh" && tvbh.drive_folder_link) {
    driveBtn.href = tvbh.drive_folder_link;
    driveBtn.classList.remove("hidden");
  } else {
    driveBtn.classList.add("hidden");
  }

  renderSidebar();
  renderBreadcrumb();
  renderDocTypePills();
  await loadDocuments();
}

function renderDocTypePills() {
  const all = [{ code: "", label: "Tất cả" }, ...state.docTypes];
  $("doctype-pills").innerHTML = all
    .map(
      (d) =>
        `<button class="pill ${state.lockerDocType === d.code ? "active" : ""}" onclick="setLockerDocType('${d.code}')">${escapeHtml(d.label)}</button>`
    )
    .join("");
}

function setLockerDocType(code) {
  state.lockerDocType = code;
  renderDocTypePills();
  loadDocuments();
}

async function triggerGlobalSearch() {
  if (state.user.role === "tvbh") return;
  state.globalMode = true;
  state.selectedBranch = null;
  state.selectedTvbh = null;
  $("branches-section").classList.add("hidden");
  $("tvbh-section").classList.add("hidden");
  $("locker-section").classList.remove("hidden");
  $("locker-avatar").textContent = "TK";
  $("btn-open-upload").classList.add("hidden");
  $("btn-open-customer")?.classList.add("hidden");
  $("btn-open-drive").classList.add("hidden");
  $("btn-global-clear").classList.remove("hidden");
  $("locker-title").textContent = "Kết quả tìm kiếm hồ sơ";
  $("locker-subtitle").textContent = "Tìm trên các chi nhánh bạn được phân quyền";
  renderSidebar();
  renderBreadcrumb();
  await loadDocuments();
}

async function loadDocuments() {
  let branchCode = "";
  let tvbhUsername = "";
  let docType = "";
  let status = "";
  let dateFilter = "";
  let purchaseBranch = "";
  let q = "";

  if (state.globalMode) {
    q = $("global-q").value.trim();
    branchCode = $("global-branch").value;
    docType = $("global-doctype").value;
    status = $("global-status").value;
    dateFilter = getDateFilterValue("global");
    purchaseBranch = $("global-purchase-branch")?.value || "";
  } else {
    if (state.selectedBranch) branchCode = state.selectedBranch.code;
    if (state.selectedTvbh) tvbhUsername = state.selectedTvbh.user_name;
    if (state.lockerDocType) docType = state.lockerDocType;
    q = $("locker-q").value.trim();
    status = $("locker-status").value;
    dateFilter = getDateFilterValue("locker");
    purchaseBranch = $("locker-purchase-branch")?.value || "";
  }

  const rawQ = q.toLowerCase();
  const normQ = normalizeVn(q);
  const filtered = state.allDocs.filter((d) => {
    if (branchCode && d.branch_code !== branchCode) return false;
    if (tvbhUsername && d.tvbh_username.toLowerCase() !== tvbhUsername.toLowerCase()) return false;
    if (docType && d.doc_type !== docType) return false;
    if (status && d.status !== status) return false;
    if (dateFilter && String(d.doc_date || "").indexOf(dateFilter) !== 0) return false;
    if (purchaseBranch && parseCustomerMeta(d).purchaseCode !== purchaseBranch) return false;
    if (q) {
      const hit =
        String(d.vin || "").toLowerCase().includes(rawQ) ||
        normalizeVn(d.customer_name || "").includes(normQ) ||
        normalizeVn(d.note || "").includes(normQ) ||
        normalizeVn(d.tvbh_fullname || "").includes(normQ) ||
        String(d.tvbh_username || "").toLowerCase().includes(rawQ) ||
        String(d.original_filename || "").toLowerCase().includes(rawQ);
      if (!hit) return false;
    }
    return true;
  });

  state.currentDocs = filtered;
  renderKpiStrip(filtered);
  renderDocTable(filtered);
}

function copyVin(vin) {
  if (!vin) return;
  navigator.clipboard?.writeText(vin);
  showToast(`Đã copy VIN: ${vin}`);
}

function renderDocTable(items) {
  const tbody = $("doc-tbody");
  const empty = $("doc-empty");
  if (!items.length) {
    tbody.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  const isAccountant = state.user.role === "accountant" || state.user.role === "admin";
  const isTvbh = state.user.role === "tvbh";

  tbody.innerHTML = items
    .map((doc) => {
      const st = statusInfo(doc.status);
      const canDelete =
        state.user.role === "admin" ||
        (doc.tvbh_username.toLowerCase() === state.user.user_name.toLowerCase() && doc.status !== "DU_HO_SO");
      const created = (doc.created_at || "").slice(0, 16).replace("T", " ");

      const statusCell = isAccountant
        ? `<div class="status-editor">
             <select id="st-${doc.id}" onchange="saveDocStatus(${doc.id})">
               ${state.statuses
                 .map((s) => `<option value="${s.code}" ${s.code === doc.status ? "selected" : ""}>${escapeHtml(s.label)}</option>`)
                 .join("")}
             </select>
             <input id="note-${doc.id}" type="text" value="${escapeHtml(doc.accountant_note)}" placeholder="Ghi chú kế toán..." onkeydown="if(event.key==='Enter')saveDocStatus(${doc.id})" onblur="saveDocStatus(${doc.id})" />
           </div>`
        : `<span class="badge badge-${st.color}">${escapeHtml(st.label)}</span>
           ${doc.accountant_note ? `<div class="muted" style="margin-top:4px">${escapeHtml(doc.accountant_note)}</div>` : ""}`;

      const fileCount = doc.file_count || (Array.isArray(doc.files) ? doc.files.length : 1);
      const docDateStr = formatDateVi(doc.doc_date || (doc.created_at || "").slice(0, 10));
      const cMeta = parseCustomerMeta(doc);

      return `
        <tr>
          <td><span class="badge ${cMeta.isCustomerProfile ? "badge-blue" : "badge-indigo"}">${cMeta.isCustomerProfile ? "Hồ sơ KH" : escapeHtml(docTypeLabel(doc.doc_type))}</span></td>
          <td>
            <button type="button" class="file-link-btn" onclick="openDrawer(${doc.id})" title="Bấm để mở bộ hồ sơ">
              ${doc.content_type === "application/vnd.google-apps.folder" ? `<span class="ext-badge ext-img">${fileCount > 1 ? `${fileCount} FILE` : "THƯ MỤC"}</span>` : fileExtBadge(doc.original_filename)}
              <span>${escapeHtml(doc.original_filename)}</span>
            </button>
            <div class="muted">${formatBytes(doc.file_size)}${cMeta.cleanNote ? " · " + escapeHtml(cMeta.cleanNote) : ""}</div>
          </td>
          <td class="mono">${escapeHtml(docDateStr)}</td>
          <td>${doc.vin ? `<span class="vin-chip" onclick="copyVin('${escapeHtml(doc.vin)}')" title="Bấm để copy VIN">${escapeHtml(doc.vin)}</span>` : "—"}</td>
          <td>
            <div>${escapeHtml(doc.customer_name || "—")}</div>
            ${cMeta.cccd ? `<div class="cust-meta-line">CCCD: ${escapeHtml(cMeta.cccd)}</div>` : ""}
            ${cMeta.address ? `<div class="cust-meta-line">ĐC: ${escapeHtml(cMeta.address)}</div>` : ""}
            ${cMeta.purchaseName ? `<span class="purchase-tag">Mua ở: ${escapeHtml(cMeta.purchaseName)}</span>` : ""}
          </td>
          <td>
            <div>${escapeHtml(doc.tvbh_fullname)}</div>
            <div class="muted">${escapeHtml(doc.tvbh_username)}</div>
          </td>
          <td>${statusCell}</td>
          <td>
            <div class="actions-cell">
              <button class="btn btn-outline btn-sm" onclick="openDrawer(${doc.id})">Mở bộ HS</button>
              ${!isTvbh && doc.drive_web_link ? `<a class="btn btn-outline btn-sm" href="${escapeHtml(doc.drive_web_link)}" target="_blank" rel="noopener">Drive</a>` : ""}
              ${canDelete ? `<button class="btn btn-ghost btn-sm" onclick="deleteDoc(${doc.id})">Xóa</button>` : ""}
            </div>
          </td>
        </tr>`;
    })
    .join("");
}

function base64ToBlobUrl(b64, contentType) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: contentType || "application/octet-stream" }));
}

async function downloadDoc(docId, driveFileId = "", filename = "") {
  showFileLoading(`Đang tải dữ liệu${filename ? ": " + filename : ""}...`);
  try {
    const data = await gasCall("download_file", { doc_id: docId, drive_file_id: driveFileId });
    const url = base64ToBlobUrl(data.data_base64, data.content_type);
    const a = document.createElement("a");
    a.href = url;
    a.download = data.filename || filename || "document";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast("Đã tải file về máy", "success");
  } catch (err) {
    if (err.data && err.data.too_large && err.data.drive_web_link) {
      window.open(err.data.drive_web_link, "_blank", "noopener");
    } else {
      showToast(err.message, "error");
    }
  } finally {
    hideFileLoading();
  }
}

async function previewBundleFile(docId, fileObj, idx) {
  document.querySelectorAll(".drawer-file-item").forEach((el, i) => {
    el.classList.toggle("active", i === idx);
  });
  const box = $("drawer-preview-box");
  if (!/\.(pdf|png|jpg|jpeg|webp)$/i.test(fileObj.name)) {
    box.innerHTML = `<div class="empty-state"><p>Định dạng <strong>${escapeHtml(fileObj.name)}</strong> không hỗ trợ xem trực tiếp. Bấm <strong>Tải về</strong> bên cạnh.</p></div>`;
    return;
  }
  const cacheKey = `${docId}:${fileObj.id}`;
  if (state.previewCache.has(cacheKey)) {
    const cachedUrl = state.previewCache.get(cacheKey);
    box.innerHTML = /\.pdf$/i.test(fileObj.name)
      ? `<iframe src="${cachedUrl}"></iframe>`
      : `<img src="${cachedUrl}" alt="${escapeHtml(fileObj.name)}" />`;
    return;
  }

  box.innerHTML = `
    <div class="drawer-loading-box">
      <span class="spinner dark"></span>
      <strong>Đang tải dữ liệu...</strong>
      <div class="flb-track"><div class="flb-bar"></div></div>
    </div>`;
  showFileLoading(`Đang tải dữ liệu: ${fileObj.name}...`);
  try {
    const data = await gasCall("download_file", { doc_id: docId, drive_file_id: fileObj.id });
    const url = base64ToBlobUrl(data.data_base64, data.content_type);
    if (state.previewCache.size >= 20) {
      const oldestKey = state.previewCache.keys().next().value;
      URL.revokeObjectURL(state.previewCache.get(oldestKey));
      state.previewCache.delete(oldestKey);
    }
    state.previewCache.set(cacheKey, url);
    if (/\.pdf$/i.test(fileObj.name)) {
      box.innerHTML = `<iframe src="${url}"></iframe>`;
    } else {
      box.innerHTML = `<img src="${url}" alt="${escapeHtml(fileObj.name)}" />`;
    }
  } catch (err) {
    box.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
  } finally {
    hideFileLoading();
  }
}

async function openDrawer(docId) {
  const doc = state.currentDocs.find((d) => d.id === docId);
  if (!doc) return;
  state.drawerDoc = doc;

  const files = Array.isArray(doc.files) && doc.files.length ? doc.files : [{
    id: doc.drive_file_id,
    name: doc.original_filename,
    path: doc.original_filename,
    size: doc.file_size,
    content_type: doc.content_type,
    web_link: doc.drive_web_link,
  }];

  const cMeta = parseCustomerMeta(doc);
  $("drawer-title").textContent = doc.original_filename;
  $("drawer-subtitle").textContent = `${cMeta.isCustomerProfile ? "Hồ sơ khách hàng" : docTypeLabel(doc.doc_type)} · ${files.length} file · ${formatBytes(doc.file_size)}`;
  $("drawer-meta").innerHTML = `
    <div class="meta-item"><span>Ngày chứng từ</span><strong>${escapeHtml(formatDateVi(doc.doc_date))}</strong></div>
    <div class="meta-item"><span>Số khung (VIN)</span><strong>${escapeHtml(doc.vin || "—")}</strong></div>
    <div class="meta-item"><span>Khách hàng</span><strong>${escapeHtml(doc.customer_name || "—")}</strong></div>
    <div class="meta-item"><span>TVBH</span><strong>${escapeHtml(doc.tvbh_fullname)} (${escapeHtml(doc.tvbh_username)})</strong></div>
    ${cMeta.cccd ? `<div class="meta-item"><span>CCCD</span><strong>${escapeHtml(cMeta.cccd)}</strong></div>` : ""}
    ${cMeta.address ? `<div class="meta-item"><span>Địa chỉ</span><strong>${escapeHtml(cMeta.address)}</strong></div>` : ""}
    ${cMeta.purchaseName ? `<div class="meta-item"><span>Mua xe ở</span><strong>${escapeHtml(cMeta.purchaseName)}</strong></div>` : ""}`;

  const isAccountant = state.user.role === "accountant" || state.user.role === "admin";
  $("drawer-accountant-box").classList.toggle("hidden", !isAccountant);
  if (isAccountant) {
    $("drawer-status").value = doc.status;
    $("drawer-note").value = doc.accountant_note || "";
  }

  $("drawer-files-wrap").classList.remove("hidden");
  $("drawer-file-list").innerHTML = files
    .map(
      (f, idx) => `
      <div class="drawer-file-item">
        <button type="button" class="drawer-file-name" onclick='previewBundleFile(${doc.id}, ${JSON.stringify(f).replace(/'/g, "&#39;")}, ${idx})'>
          ${fileExtBadge(f.name)}
          <span>${escapeHtml(f.path || f.name)}</span>
        </button>
        <span class="muted">${formatBytes(f.size)}</span>
        <button type="button" class="btn btn-primary btn-sm" onclick='downloadDoc(${doc.id}, "${escapeHtml(f.id)}", "${escapeHtml(f.name)}")'>Tải</button>
      </div>`
    )
    .join("");

  $("drawer-download").onclick = () => downloadDoc(doc.id, files[0].id, files[0].name);
  const driveEl = $("drawer-drive");
  if (state.user.role !== "tvbh" && doc.drive_web_link) {
    driveEl.href = doc.drive_web_link;
    driveEl.textContent = files.length > 1 ? "Mở thư mục Drive" : "Mở trên Drive";
    driveEl.classList.remove("hidden");
  } else {
    driveEl.classList.add("hidden");
  }

  $("preview-drawer").classList.remove("hidden");
  if (cMeta.isCustomerProfile && files.length === 1 && /\.txt$/i.test(files[0].name || "")) {
    $("drawer-preview-box").innerHTML = `
      <div class="customer-profile-card">
        <h4>Thông tin hồ sơ khách hàng</h4>
        <div class="customer-profile-row"><span>Tên Khách Hàng</span><strong>${escapeHtml(doc.customer_name || "—")}</strong></div>
        <div class="customer-profile-row"><span>Số khung (VIN)</span><strong>${escapeHtml(doc.vin || "—")}</strong></div>
        <div class="customer-profile-row"><span>CCCD</span><strong>${escapeHtml(cMeta.cccd || "—")}</strong></div>
        <div class="customer-profile-row"><span>Địa chỉ</span><strong>${escapeHtml(cMeta.address || "—")}</strong></div>
        <div class="customer-profile-row"><span>Mua xe ở</span><strong>${escapeHtml(cMeta.purchaseName || "—")}</strong></div>
      </div>`;
    return;
  }
  const firstPreviewableIdx = files.findIndex((f) => /\.(pdf|png|jpg|jpeg|webp)$/i.test(f.name));
  const targetIdx = firstPreviewableIdx !== -1 ? firstPreviewableIdx : 0;
  await previewBundleFile(doc.id, files[targetIdx], targetIdx);
}

function closeDrawer() {
  $("preview-drawer").classList.add("hidden");
  $("drawer-preview-box").innerHTML = "";
  state.drawerDoc = null;
}

async function saveDocStatus(docId, fromDrawer = false) {
  const status = fromDrawer ? $("drawer-status").value : $(`st-${docId}`).value;
  const accountant_note = fromDrawer ? $("drawer-note").value : $(`note-${docId}`).value;
  const target = state.allDocs.find((d) => d.id === docId);
  const prevStatus = target ? target.status : "";
  const prevNote = target ? target.accountant_note : "";

  if (target) {
    target.status = status;
    target.accountant_note = accountant_note;
    recomputeStatsFromDocs();
    loadDocuments();
  }
  try {
    await gasCall("update_status", { doc_id: docId, status, accountant_note });
    showToast("Đã cập nhật trạng thái hồ sơ", "success");
  } catch (err) {
    if (target) {
      target.status = prevStatus;
      target.accountant_note = prevNote;
      recomputeStatsFromDocs();
      loadDocuments();
    }
    showToast(err.message, "error");
  }
}

async function deleteDoc(docId) {
  if (!confirm("Bạn chắc chắn muốn xóa hồ sơ này?")) return;
  try {
    await gasCall("delete_document", { doc_id: docId });
    state.allDocs = state.allDocs.filter((d) => d.id !== docId);
    recomputeStatsFromDocs();
    showToast("Đã xóa hồ sơ", "success");
    await loadDocuments();
  } catch (err) {
    showToast(err.message, "error");
  }
}

function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }

function openCustomerModal() {
  $("customer-error").classList.add("hidden");
  $("customer-form").reset();
  if ($("cust-purchase-branch")) {
    $("cust-purchase-branch").value = state.selectedBranch?.code || state.user?.primary_branch || "01";
  }
  openModal("customer-modal");
  $("cust-name")?.focus();
}

function openUploadModal() {
  $("upload-error").classList.add("hidden");
  $("upload-progress-wrap").classList.add("hidden");
  $("up-bundle-summary").classList.add("hidden");
  $("upload-form").reset();
  $("up-doctype").value = "CLAIM";
  $("up-doc-date").value = todayYmd();
  if ($("up-purchase-branch")) {
    $("up-purchase-branch").value = state.selectedBranch?.code || state.user?.primary_branch || "01";
  }
  state.uploadQueue = [];
  renderUploadDocTypePills();
  renderUploadQueue();
  openModal("upload-modal");
}

function addFilesToQueue(fileList, isFolderInput = false) {
  for (const f of fileList) {
    if (SKIP_NAMES.has(f.name.toLowerCase())) continue;
    let subfolderPath = "";
    if (isFolderInput && f.webkitRelativePath) {
      const parts = f.webkitRelativePath.split("/");
      parts.pop();
      subfolderPath = parts.join("/");
    }
    state.uploadQueue.push({ file: f, subfolderPath });
  }
  renderUploadQueue();
}

async function traverseDropEntries(items) {
  async function readEntry(entry, prefix) {
    if (entry.isFile) {
      await new Promise((resolve) => {
        entry.file((f) => {
          if (!SKIP_NAMES.has(f.name.toLowerCase())) {
            state.uploadQueue.push({ file: f, subfolderPath: prefix });
          }
          resolve();
        });
      });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      await new Promise((resolve) => {
        const readBatch = () => {
          reader.readEntries(async (entries) => {
            if (!entries.length) return resolve();
            for (const ent of entries) await readEntry(ent, nextPrefix);
            readBatch();
          });
        };
        readBatch();
      });
    }
  }
  for (const item of items) {
    const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
    if (entry) await readEntry(entry, "");
  }
  renderUploadQueue();
}

function removeFromQueue(idx) {
  state.uploadQueue.splice(idx, 1);
  renderUploadQueue();
}

function renderUploadQueue() {
  const sumEl = $("up-bundle-summary");
  if (state.uploadQueue.length) {
    const totalBytes = state.uploadQueue.reduce((s, x) => s + x.file.size, 0);
    const firstSub = state.uploadQueue[0].subfolderPath;
    const topFolder = firstSub ? firstSub.split("/")[0] : "";
    if (topFolder && !$("up-bundle-name").value.trim()) {
      $("up-bundle-name").value = topFolder;
    }
    sumEl.textContent = `📁 ${$("up-bundle-name").value.trim() || "Bộ hồ sơ"} · ${state.uploadQueue.length} file · Tổng ${formatBytes(totalBytes)}`;
    sumEl.classList.remove("hidden");
  } else {
    sumEl.classList.add("hidden");
  }

  $("up-file-list").innerHTML = state.uploadQueue
    .map(
      (item, idx) => `
      <div class="file-queue-item">
        <span>${item.subfolderPath ? `📁 ${escapeHtml(item.subfolderPath)}/` : ""}${escapeHtml(item.file.name)} (${formatBytes(item.file.size)})</span>
        <button type="button" class="btn-close" onclick="removeFromQueue(${idx})">✕</button>
      </div>`
    )
    .join("");
}

function putChunk(uploadUrl, chunk, start, end, total, contentType) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl, true);
    xhr.setRequestHeader("Content-Type", contentType || "application/octet-stream");
    xhr.setRequestHeader("Content-Range", `bytes ${start}-${end - 1}/${total}`);
    xhr.onload = () => {
      if (xhr.status === 308) return resolve({ done: false });
      if (xhr.status === 200 || xhr.status === 201) {
        try {
          return resolve({ done: true, data: JSON.parse(xhr.responseText) });
        } catch (e) {
          return reject(e);
        }
      }
      reject(new Error(`Google Drive PUT lỗi ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Lỗi kết nối khi upload lên Google Drive"));
    xhr.send(chunk);
  });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || "");
      resolve(s.slice(s.indexOf(",") + 1));
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function uploadBundleFile(item, bundleInfo, onProgress) {
  const { file, subfolderPath } = item;
  const topName = $("up-bundle-name").value.trim();
  let relSub = subfolderPath || "";
  if (topName && relSub.startsWith(topName + "/")) {
    relSub = relSub.slice(topName.length + 1);
  } else if (topName && relSub === topName) {
    relSub = "";
  }

  const init = await gasCall("init_bundle_file", {
    bundle_folder_id: bundleInfo.bundle_folder_id,
    filename: file.name,
    file_size: file.size,
    content_type: file.type || "application/octet-stream",
    relative_subpath: relSub,
    origin: window.location.origin,
  });

  try {
    let start = 0;
    let uploadedData = null;
    while (start < file.size) {
      const end = Math.min(start + CHUNK_SIZE, file.size);
      const chunk = file.slice(start, end);
      const res = await putChunk(init.upload_url, chunk, start, end, file.size, file.type);
      start = end;
      onProgress(start / file.size);
      if (res.done && res.data) uploadedData = res.data;
    }
    return {
      id: uploadedData.id,
      name: file.name,
      path: relSub ? `${relSub}/${file.name}` : file.name,
      size: file.size,
      content_type: file.type || "application/octet-stream",
      web_link: uploadedData.webViewLink || `https://drive.google.com/file/d/${uploadedData.id}/view`,
    };
  } catch (err) {
    if (file.size <= SMALL_FALLBACK_MAX) {
      const b64 = await fileToBase64(file);
      const res = await gasCall("upload_bundle_small", {
        bundle_folder_id: bundleInfo.bundle_folder_id,
        filename: file.name,
        content_type: file.type || "application/octet-stream",
        relative_subpath: relSub,
        data_base64: b64,
      });
      onProgress(1);
      return res.file;
    }
    throw err;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => closeModal(el.getAttribute("data-close")));
  });

  $("btn-toggle-pw").addEventListener("click", () => {
    const inp = $("login-password");
    inp.type = inp.type === "password" ? "text" : "password";
  });

  $("btn-menu-toggle").addEventListener("click", () => {
    $("sidebar").classList.toggle("open");
    $("sidebar-backdrop").classList.toggle("hidden");
  });
  $("sidebar-backdrop").addEventListener("click", closeSidebarMobile);

  $("btn-close-drawer").addEventListener("click", closeDrawer);
  $("drawer-backdrop").addEventListener("click", closeDrawer);
  $("btn-drawer-save").addEventListener("click", () => {
    if (state.drawerDoc) saveDocStatus(state.drawerDoc.id, true);
  });

  $("btn-quick-search").addEventListener("click", () => $("global-q").focus());
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && state.user?.role !== "tvbh") {
      e.preventDefault();
      $("global-q").focus();
    }
  });

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("login-error").classList.add("hidden");
    const btn = $("login-btn");
    btn.disabled = true;
    btn.textContent = "Đang xác thực...";
    try {
      const data = await gasCall("login", {
        username: $("login-username").value.trim(),
        password: $("login-password").value,
      });
      state.token = data.token;
      sessionStorage.setItem("locker_token", data.token);
      showApp(data);
    } catch (err) {
      $("login-error").textContent = err.message;
      $("login-error").classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Đăng nhập vào tủ đồ";
    }
  });

  $("btn-logout").addEventListener("click", () => {
    sessionStorage.removeItem("locker_token");
    sessionStorage.removeItem(BOOT_CACHE_KEY);
    state.token = "";
    $("chat-fab")?.classList.add("hidden");
    $("chat-panel")?.classList.add("hidden");
    if ($("chat-messages")) $("chat-messages").innerHTML = "";
    showLogin();
  });

  $("btn-refresh-data")?.addEventListener("click", () => refreshData(true));

  $("btn-home").addEventListener("click", () => {
    if (state.user?.role === "tvbh") openMyLocker();
    else loadBranchesView();
  });

  $("tvbh-filter-input").addEventListener("input", applyTvbhFilters);
  $("tvbh-only-pending").addEventListener("change", applyTvbhFilters);

  $("btn-global-search").addEventListener("click", triggerGlobalSearch);
  $("global-q").addEventListener("keydown", (e) => { if (e.key === "Enter") triggerGlobalSearch(); });
  $("btn-global-clear").addEventListener("click", () => {
    $("global-q").value = "";
    $("global-branch").value = "";
    $("global-doctype").value = "";
    $("global-status").value = "";
    $("global-date-mode").value = "";
    if ($("global-purchase-branch")) $("global-purchase-branch").value = "";
    syncDateInputs("global");
    loadBranchesView();
  });

  $("global-date-mode").addEventListener("change", () => syncDateInputs("global"));
  $("global-purchase-branch")?.addEventListener("change", triggerGlobalSearch);
  ["locker-date-mode", "locker-date-day", "locker-date-month", "locker-date-year", "locker-purchase-branch"].forEach((id) => {
    $(id)?.addEventListener("change", () => {
      if (id === "locker-date-mode") syncDateInputs("locker");
      loadDocuments();
    });
  });

  let lockerTimer;
  $("locker-q").addEventListener("input", () => {
    clearTimeout(lockerTimer);
    lockerTimer = setTimeout(loadDocuments, 250);
  });
  $("locker-status").addEventListener("change", loadDocuments);

  $("btn-open-upload").addEventListener("click", openUploadModal);
  $("btn-open-customer")?.addEventListener("click", openCustomerModal);
  $("btn-pick-files").addEventListener("click", () => $("up-files").click());
  $("btn-pick-folder").addEventListener("click", () => $("up-folder").click());

  $("up-files").addEventListener("change", (e) => {
    if (e.target.files.length) addFilesToQueue(e.target.files, false);
    e.target.value = "";
  });
  $("up-folder").addEventListener("change", (e) => {
    if (e.target.files.length) addFilesToQueue(e.target.files, true);
    e.target.value = "";
  });

  const dz = $("dropzone");
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", async (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    if (e.dataTransfer.items && e.dataTransfer.items.length) {
      await traverseDropEntries(e.dataTransfer.items);
    } else if (e.dataTransfer.files.length) {
      addFilesToQueue(e.dataTransfer.files, false);
    }
  });

  $("upload-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("upload-error").classList.add("hidden");
    if (!state.uploadQueue.length) {
      $("upload-error").textContent = "Vui lòng chọn hoặc kéo thả ít nhất 1 file/thư mục.";
      $("upload-error").classList.remove("hidden");
      return;
    }

    const docDate = $("up-doc-date").value || todayYmd();
    const bundleName =
      $("up-bundle-name").value.trim() ||
      $("up-customer").value.trim() ||
      $("up-vin").value.trim().toUpperCase() ||
      `${docTypeLabel($("up-doctype").value)}_${docDate}`;

    const meta = {
      branch_code: state.selectedBranch.code,
      doc_type: $("up-doctype").value,
      doc_date: docDate,
      bundle_name: bundleName,
      vin: $("up-vin").value.trim().toUpperCase(),
      customer_name: $("up-customer").value.trim(),
      note: buildPurchaseNote($("up-note").value.trim(), {
        purchaseCode: $("up-purchase-branch")?.value || "",
      }),
      tvbh_username: state.selectedTvbh ? state.selectedTvbh.user_name : "",
    };

    const btn = $("btn-submit-upload");
    btn.disabled = true;
    btn.textContent = "Đang tải lên...";
    $("upload-progress-wrap").classList.remove("hidden");

    try {
      $("upload-progress-text").textContent = "Đang tạo thư mục bộ hồ sơ trên Google Drive...";
      const bundleInfo = await gasCall("init_bundle_upload", meta);
      const total = state.uploadQueue.length;
      const uploadedFiles = new Array(total);
      const filePct = new Array(total).fill(0);
      let completed = 0;
      let nextIdx = 0;
      const CONCURRENCY = Math.min(3, total);

      const updateOverall = (lastName) => {
        const sumPct = filePct.reduce((a, b) => a + b, 0);
        const overall = Math.round((sumPct / total) * 100);
        $("upload-progress-bar").style.width = `${overall}%`;
        $("upload-progress-text").textContent = `Đang tải ${completed}/${total}: ${lastName} (${overall}%)`;
      };

      async function worker() {
        while (true) {
          const idx = nextIdx++;
          if (idx >= total) break;
          const item = state.uploadQueue[idx];
          const res = await uploadBundleFile(item, bundleInfo, (pct) => {
            filePct[idx] = pct;
            updateOverall(item.file.name);
          });
          uploadedFiles[idx] = res;
          filePct[idx] = 1;
          completed++;
          updateOverall(item.file.name);
        }
      }

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      $("upload-progress-text").textContent = "Đang hoàn tất lưu bộ hồ sơ...";
      const fin = await gasCall("finalize_bundle", {
        bundle_folder_id: bundleInfo.bundle_folder_id,
        tvbh_folder_link: bundleInfo.tvbh_folder_link,
        target_username: bundleInfo.target_username,
        target_fullname: bundleInfo.target_fullname,
        branch_code: meta.branch_code,
        doc_type: meta.doc_type,
        doc_date: docDate,
        bundle_name: bundleName,
        vin: meta.vin,
        customer_name: meta.customer_name,
        note: meta.note,
        files: uploadedFiles,
      });
      if (fin.document) {
        state.allDocs.unshift(fin.document);
        recomputeStatsFromDocs();
      }
      closeModal("upload-modal");
      showToast(`Đã tải lên bộ hồ sơ (${total} file)!`, "success");
      await loadDocuments();
    } catch (err) {
      $("upload-error").textContent = err.message;
      $("upload-error").classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Tải lên ngay";
    }
  });

  $("customer-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    $("customer-error").classList.add("hidden");
    const customerName = $("cust-name").value.trim();
    const vin = $("cust-vin").value.trim().toUpperCase();
    const cccd = $("cust-cccd").value.trim();
    const address = $("cust-address").value.trim();
    const purchaseCode = $("cust-purchase-branch").value;
    if (!customerName || !purchaseCode) {
      $("customer-error").textContent = "Vui lòng nhập Tên Khách Hàng và chọn nơi mua xe.";
      $("customer-error").classList.remove("hidden");
      return;
    }

    const branchCode = state.selectedBranch ? state.selectedBranch.code : state.user.primary_branch;
    const tvbhUsername = state.selectedTvbh ? state.selectedTvbh.user_name : state.user.user_name;
    const purchaseName = KHAY_MAP[purchaseCode] || `Khay ${purchaseCode}`;
    const docDate = todayYmd();
    const dateLabel = formatDateVi(docDate).replace(/\//g, "-");
    const folderName = `${customerName} - ${dateLabel}`;
    const note = buildPurchaseNote("", { cccd, address, purchaseCode });
    const content = [
      "HỒ SƠ KHÁCH HÀNG",
      `Tên Khách Hàng: ${customerName}`,
      `Số khung (VIN): ${vin || "—"}`,
      `CCCD: ${cccd || "—"}`,
      `Địa chỉ: ${address || "—"}`,
      `Mua xe ở: ${purchaseName}`,
      `Ngày tạo: ${dateLabel}`,
    ].join("\n");
    const infoB64 = utf8ToBase64(content);

    const btn = $("btn-submit-customer");
    btn.disabled = true;
    btn.textContent = "Đang tạo...";
    try {
      let createdDoc = null;
      try {
        const res = await gasCall("create_customer_folder", {
          branch_code: branchCode,
          tvbh_username: tvbhUsername,
          customer_name: customerName,
          vin,
          doc_date: docDate,
          date_label: dateLabel,
          folder_name: folderName,
          note,
          info_base64: infoB64,
        });
        createdDoc = res.document;
      } catch (err) {
        if (!/Action không hợp lệ/i.test(String(err.message || ""))) throw err;
        const bundleInfo = await gasCall("init_bundle_upload", {
          branch_code: branchCode,
          tvbh_username: tvbhUsername,
          doc_type: "KHAC",
          doc_date: docDate,
          bundle_name: customerName,
        });
        const upRes = await gasCall("upload_bundle_small", {
          bundle_folder_id: bundleInfo.bundle_folder_id,
          filename: "Thong_Tin_Khach_Hang.txt",
          content_type: "text/plain;charset=utf-8",
          data_base64: infoB64,
        });
        const fin = await gasCall("finalize_bundle", {
          bundle_folder_id: bundleInfo.bundle_folder_id,
          tvbh_folder_link: bundleInfo.tvbh_folder_link,
          target_username: bundleInfo.target_username,
          target_fullname: bundleInfo.target_fullname,
          branch_code: branchCode,
          doc_type: "KHAC",
          doc_date: docDate,
          bundle_name: folderName,
          vin,
          customer_name: customerName,
          note,
          files: [upRes.file],
        });
        createdDoc = fin.document;
      }
      if (createdDoc) {
        state.allDocs.unshift(createdDoc);
        recomputeStatsFromDocs();
      }
      closeModal("customer-modal");
      showToast("Đã tạo thư mục hồ sơ khách hàng!", "success");
      await loadDocuments();
    } catch (err) {
      $("customer-error").textContent = err.message;
      $("customer-error").classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Tạo hồ sơ khách hàng";
    }
  });

  $("btn-start-sync").addEventListener("click", async () => {
    const btn = $("btn-start-sync");
    btn.disabled = true;
    btn.textContent = "Đang tạo thư mục...";
    $("sync-progress-wrap").classList.remove("hidden");
    $("sync-progress-bar").style.width = "3%";
    $("sync-progress-text").textContent = "Đang kết nối Google Drive và tạo đợt đầu tiên...";
    const includeDocTypes = $("chk-sync-doctypes").checked;
    let offset = 0;
    try {
      while (true) {
        const res = await gasCall("sync_folders", { include_doc_types: includeDocTypes, offset, batch_size: 5 });
        const pct = res.total ? Math.round((res.done / res.total) * 100) : 100;
        $("sync-progress-bar").style.width = `${Math.max(pct, 5)}%`;
        $("sync-progress-text").textContent = `Đã tạo ${res.done}/${res.total} TVBH (${pct}%)`;
        if (res.finished) {
          $("sync-progress-bar").style.width = "100%";
          $("sync-progress-text").innerHTML = `✅ Đã tạo xong toàn bộ <strong>${res.total}</strong> TVBH! ${res.root_folder_link ? `<a href="${escapeHtml(res.root_folder_link)}" target="_blank" rel="noopener">Mở thư mục gốc trên Google Drive</a>` : ""}`;
          showToast("Đã tạo xong toàn bộ thư mục TVBH trên Drive!");
          break;
        }
        offset = res.done;
      }
    } catch (err) {
      $("sync-progress-text").textContent = "Lỗi: " + err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "Bắt đầu tạo thư mục";
    }
  });

  initNotificationsUi();

  if (state.token) {
    let hydrated = false;
    try {
      const cached = JSON.parse(sessionStorage.getItem(BOOT_CACHE_KEY) || "null");
      if (cached && cached.user) {
        showApp(cached, true);
        hydrated = true;
      }
    } catch {}
    gasCall("bootstrap")
      .then((meData) => showApp(meData, !hydrated))
      .catch(() => {
        if (!hydrated) showLogin();
      });
  } else {
    showLogin();
  }
});

// =====================================================================
// DUAL-MODE CHATBOT (Trợ lý Hồ sơ 24/7 + Bot Cyber ERP)
// =====================================================================

let chatMode = "locker";
let chatInitialized = false;
let chatPendingFiles = [];
let chatUploadAuth = null;

function initChatbotUi() {
  if (chatInitialized) return;
  chatInitialized = true;

  const fab = $("chat-fab");
  const panel = $("chat-panel");
  if (!fab || !panel) return;

  fab.onclick = () => {
    panel.classList.toggle("hidden");
    if (!panel.classList.contains("hidden")) $("chat-input")?.focus();
  };
  $("btn-chat-close").onclick = () => panel.classList.add("hidden");

  const btnExpand = $("btn-chat-expand");
  const iconExpand = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>`;
  const iconCollapse = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"></polyline><polyline points="20 10 14 10 14 4"></polyline><line x1="14" y1="10" x2="21" y2="3"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>`;

  const applySavedSize = () => {
    try {
      const saved = JSON.parse(localStorage.getItem("chat_panel_size") || "null");
      if (saved && typeof saved.w === "number" && typeof saved.h === "number") {
        panel.style.width = `${Math.min(Math.max(saved.w, 340), window.innerWidth - 36)}px`;
        panel.style.height = `${Math.min(Math.max(saved.h, 380), window.innerHeight - 104)}px`;
      }
    } catch {}
  };
  applySavedSize();

  if (btnExpand) {
    btnExpand.onclick = () => {
      const expanded = panel.classList.toggle("expanded");
      btnExpand.innerHTML = expanded ? iconCollapse : iconExpand;
      btnExpand.setAttribute("aria-label", expanded ? "Thu gọn ô chat" : "Phóng to ô chat");
      if (!expanded) applySavedSize();
    };
  }

  panel.querySelectorAll(".chat-resize-handle").forEach((handle) => {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      if (panel.classList.contains("expanded")) {
        panel.classList.remove("expanded");
        if (btnExpand) {
          btnExpand.innerHTML = iconExpand;
          btnExpand.setAttribute("aria-label", "Phóng to ô chat");
        }
      }
      const dir = handle.dataset.resize;
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      const startW = rect.width;
      const startH = rect.height;
      panel.classList.add("resizing");
      handle.setPointerCapture(e.pointerId);

      const onMove = (ev) => {
        const maxW = window.innerWidth - 36;
        const maxH = window.innerHeight - 104;
        if (dir === "left" || dir === "corner") {
          const w = Math.min(Math.max(startW + (startX - ev.clientX), 340), maxW);
          panel.style.width = `${Math.round(w)}px`;
        }
        if (dir === "top" || dir === "corner") {
          const h = Math.min(Math.max(startH + (startY - ev.clientY), 380), maxH);
          panel.style.height = `${Math.round(h)}px`;
        }
      };

      const onUp = () => {
        panel.classList.remove("resizing");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        const finalRect = panel.getBoundingClientRect();
        try {
          localStorage.setItem("chat_panel_size", JSON.stringify({ w: Math.round(finalRect.width), h: Math.round(finalRect.height) }));
        } catch {}
      };

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
  });
  $("tab-chat-locker").onclick = () => setChatMode("locker");
  $("tab-chat-cyber").onclick = () => setChatMode("cyber");

  $("btn-chat-img")?.addEventListener("click", () => $("chat-file-img")?.click());
  $("btn-chat-folder")?.addEventListener("click", () => $("chat-file-folder")?.click());
  $("btn-chat-file")?.addEventListener("click", () => $("chat-file-any")?.click());

  $("chat-file-img")?.addEventListener("change", (e) => {
    if (e.target.files?.length) addChatFiles(e.target.files, false);
    e.target.value = "";
  });
  $("chat-file-folder")?.addEventListener("change", (e) => {
    if (e.target.files?.length) addChatFiles(e.target.files, true);
    e.target.value = "";
  });
  $("chat-file-any")?.addEventListener("change", (e) => {
    if (e.target.files?.length) addChatFiles(e.target.files, false);
    e.target.value = "";
  });

  $("chat-input")?.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imgs = [];
    for (const it of items) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        const f = it.getAsFile();
        if (f) imgs.push(new File([f], `anh-dan-${Date.now()}.png`, { type: f.type || "image/png" }));
      }
    }
    if (imgs.length) {
      e.preventDefault();
      addChatFiles(imgs, false);
    }
  });

  panel.addEventListener("dragover", (e) => {
    e.preventDefault();
    panel.classList.add("drag-over");
  });
  panel.addEventListener("dragleave", (e) => {
    if (!panel.contains(e.relatedTarget)) panel.classList.remove("drag-over");
  });
  panel.addEventListener("drop", async (e) => {
    e.preventDefault();
    panel.classList.remove("drag-over");
    const items = e.dataTransfer?.items;
    if (items && items.length && items[0].webkitGetAsEntry) {
      const collected = [];
      const walk = async (entry, prefix) => {
        if (entry.isFile) {
          await new Promise((r) => entry.file((f) => { collected.push({ file: f, rel: prefix ? `${prefix}/${f.name}` : f.name }); r(); }));
        } else if (entry.isDirectory) {
          const reader = entry.createReader();
          const next = prefix ? `${prefix}/${entry.name}` : entry.name;
          await new Promise((r) => {
            const batch = () => reader.readEntries(async (ents) => {
              if (!ents.length) return r();
              for (const ent of ents) await walk(ent, next);
              batch();
            });
            batch();
          });
        }
      };
      for (const it of items) {
        const ent = it.webkitGetAsEntry();
        if (ent) await walk(ent, "");
      }
      if (collected.length) addChatFiles(collected.map((x) => x.file), false, collected.map((x) => x.rel));
      return;
    }
    if (e.dataTransfer?.files?.length) addChatFiles(e.dataTransfer.files, false);
  });

  $("chat-form").onsubmit = async (e) => {
    e.preventDefault();
    const inp = $("chat-input");
    const text = inp.value.trim();
    if (!text && !chatPendingFiles.length) return;
    inp.value = "";
    if (chatPendingFiles.length) {
      const items = chatPendingFiles.slice();
      clearChatAttachments();
      await handleChatFilesSubmit(text, items);
    } else {
      await handleChatSubmit(text);
    }
  };

  setChatMode("locker");
}

function setChatMode(mode) {
  chatMode = mode;
  $("tab-chat-locker").classList.toggle("active", mode === "locker");
  $("tab-chat-cyber").classList.toggle("active", mode === "cyber");

  const isAcc = state.user && (state.user.role === "accountant" || state.user.role === "admin");
  const chips = mode === "locker"
    ? (isAcc
        ? ["Hồ sơ mới nộp", "Hồ sơ thiếu", "Hồ sơ hôm nay", "Thống kê hồ sơ"]
        : ["Thống kê hồ sơ", "Hồ sơ thiếu", "Hồ sơ hôm nay", "CLAIM tháng này"])
    : (isAcc
        ? ["Chi phí 641/642/811 tháng này", "Quét 3357 tháng này", "Sổ chi tiết 341 tháng này", "Tra phiếu ra cổng", "help"]
        : ["Ký mới tháng này", "Thưởng phạt phụ kiện", "Tài khoản của tôi", "help"]);

  $("chat-chips").innerHTML = chips
    .map((c) => `<button type="button" class="chat-chip" onclick="sendChatChip('${escapeHtml(c)}')">${escapeHtml(c)}</button>`)
    .join("");

  const msgs = $("chat-messages");
  if (!msgs.children.length) {
    appendChatMsg("bot", "Xin chào! Bạn có thể hỏi nhanh về Tủ đồ Hồ sơ (24/7) hoặc chuyển sang tab Chatbot Kế toán để tra cứu số liệu Cyber.");
  }
}

function sendChatChip(text) {
  $("chat-input").value = "";
  handleChatSubmit(text);
}

function appendChatMsg(sender, text, docs = []) {
  const msgs = $("chat-messages");
  const div = document.createElement("div");
  div.className = `chat-msg ${sender}`;

  if (sender === "bot") {
    const escaped = escapeHtml(text).replace(
      /(https?:\/\/[^\s<]+)/g,
      '<a href="$1" target="_blank" rel="noopener">$1</a>'
    );
    div.innerHTML = escaped;
    if (docs && docs.length) {
      const list = document.createElement("div");
      list.className = "chat-doc-list";
      list.innerHTML = docs
        .map(
          (d) => `
          <button type="button" class="chat-doc-card" onclick="openDrawer(${d.id})">
            <strong>${escapeHtml(d.original_filename)} (${escapeHtml(docTypeLabel(d.doc_type))})</strong>
            <span>${escapeHtml(formatDateVi(d.doc_date))} · ${escapeHtml(d.customer_name || d.vin || d.tvbh_fullname)} · ${escapeHtml(statusInfo(d.status).label)}</span>
          </button>`
        )
        .join("");
      div.appendChild(list);
    }
  } else {
    div.textContent = text;
  }

  msgs.appendChild(div);
  msgs.scrollTop = msgs.scrollHeight;
  return div;
}

function answerLockerQuestion(rawText) {
  const norm = normalizeVn(rawText);
  let docs = state.allDocs.slice();

  // Status filter
  if (norm.includes("thieu")) docs = docs.filter((d) => d.status === "THIEU_HO_SO");
  else if (norm.includes("moi nop") || norm.includes("chua duyet")) docs = docs.filter((d) => d.status === "MOI_NOP");
  else if (norm.includes("du ho so") || norm.includes("da duyet")) docs = docs.filter((d) => d.status === "DU_HO_SO");
  else if (norm.includes("tra lai")) docs = docs.filter((d) => d.status === "TRA_LAI");

  // Doc type filter
  if (norm.includes("claim")) docs = docs.filter((d) => d.doc_type === "CLAIM");
  else if (norm.includes("coc")) docs = docs.filter((d) => d.doc_type === "COC");
  else if (norm.includes("hdmb") || norm.includes("hop dong")) docs = docs.filter((d) => d.doc_type === "HDMB");
  else if (norm.includes("giay to xe")) docs = docs.filter((d) => d.doc_type === "GIAY_TO_XE");
  else if (norm.includes("thanh toan")) docs = docs.filter((d) => d.doc_type === "THANH_TOAN");

  // Date filter
  const today = todayYmd();
  if (norm.includes("hom nay")) {
    docs = docs.filter((d) => String(d.doc_date || "").startsWith(today));
  } else if (norm.includes("thang nay")) {
    docs = docs.filter((d) => String(d.doc_date || "").startsWith(today.slice(0, 7)));
  } else {
    const mMonth = norm.match(/thang\s*(\d{1,2})/);
    if (mMonth) {
      const mm = String(mMonth[1]).padStart(2, "0");
      const yr = today.slice(0, 4);
      docs = docs.filter((d) => String(d.doc_date || "").startsWith(`${yr}-${mm}`));
    }
  }

  // Branch filter
  const branchHints = {
    "ha tinh": "01", "ky anh": "02", "hong linh": "03", "thach long": "05",
    "cu chi": "06", "binh duong": "08", "nghi xuan": "09", "tran phu": "10",
  };
  for (const [kw, code] of Object.entries(branchHints)) {
    if (norm.includes(kw)) {
      docs = docs.filter((d) => d.branch_code === code);
      break;
    }
  }

  // Summary intent
  if (norm.includes("thong ke") || norm.includes("tong quan") || norm.includes("bao cao") || norm.includes("bao nhieu")) {
    const tot = docs.length;
    const moi = docs.filter((d) => d.status === "MOI_NOP").length;
    const thieu = docs.filter((d) => d.status === "THIEU_HO_SO").length;
    const du = docs.filter((d) => d.status === "DU_HO_SO").length;
    return {
      text: `📊 Tổng hợp (${tot} bộ hồ sơ):\n• Mới nộp: ${moi}\n• Thiếu hồ sơ: ${thieu}\n• Đủ hồ sơ: ${du}`,
      docs: docs.slice(0, 5),
    };
  }

  // Keyword search fallback
  const stopWords = new Set(["tim", "ho", "so", "cua", "cho", "xem", "kiem", "tra", "cac", "bo", "file"]);
  const tokens = norm.split(" ").filter((t) => t.length >= 2 && !stopWords.has(t));
  if (tokens.length && docs.length === state.allDocs.length) {
    docs = docs.filter((d) => {
      const hay = normalizeVn(`${d.vin} ${d.customer_name} ${d.tvbh_fullname} ${d.tvbh_username} ${d.original_filename}`);
      return tokens.every((tk) => hay.includes(tk));
    });
  }

  if (!docs.length) {
    return { text: "Không tìm thấy bộ hồ sơ nào khớp với yêu cầu của bạn.", docs: [] };
  }
  return {
    text: `Tìm thấy ${docs.length} bộ hồ sơ phù hợp (bấm vào từng dòng bên dưới để mở xem):`,
    docs: docs.slice(0, 8),
  };
}

function addChatFiles(fileList, isFolder = false, relNames = null) {
  let totalBytes = chatPendingFiles.reduce((s, x) => s + x.file.size, 0);
  const arr = Array.from(fileList || []);
  for (let i = 0; i < arr.length; i++) {
    const f = arr[i];
    if (SKIP_NAMES.has((f.name || "").toLowerCase())) continue;
    if (chatPendingFiles.length >= 20) {
      showToast("Tối đa 20 file mỗi lần gửi.", "error");
      break;
    }
    if (totalBytes + f.size > 40 * 1024 * 1024) {
      showToast("Tổng dung lượng đính kèm tối đa 40MB.", "error");
      break;
    }
    totalBytes += f.size;
    const rel = relNames?.[i] || (isFolder && f.webkitRelativePath ? f.webkitRelativePath : f.name);
    const previewUrl = (f.type || "").startsWith("image/") ? URL.createObjectURL(f) : "";
    chatPendingFiles.push({ file: f, rel, previewUrl });
  }
  renderChatAttachments();
}

function removeChatAttachment(idx) {
  const item = chatPendingFiles[idx];
  if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
  chatPendingFiles.splice(idx, 1);
  renderChatAttachments();
}

function clearChatAttachments() {
  for (const item of chatPendingFiles) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
  chatPendingFiles = [];
  renderChatAttachments();
}

function renderChatAttachments() {
  const box = $("chat-attachments");
  if (!box) return;
  if (!chatPendingFiles.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML =
    chatPendingFiles
      .map(
        (it, idx) => `
      <div class="chat-att-chip" title="${escapeHtml(it.rel)}">
        ${it.previewUrl ? `<img class="chat-att-thumb" src="${it.previewUrl}" alt="" />` : "<span>📎</span>"}
        <span>${escapeHtml(it.file.name)}</span>
        <button type="button" class="chat-att-remove" onclick="removeChatAttachment(${idx})" aria-label="Xóa">✕</button>
      </div>`
      )
      .join("") +
    `<button type="button" class="chat-att-clear" onclick="clearChatAttachments()">Xóa hết</button>`;
}

async function getChatUploadAuth(forceRefresh = false) {
  if (!forceRefresh && chatUploadAuth && chatUploadAuth.expiresAt > Date.now() + 15000) {
    return chatUploadAuth;
  }
  const res = await gasCall("cyber_chat", { message: "__WEB_UPLOAD_TOKEN__" });
  if (res.offline) throw new Error(res.reply || "Bot Cyber ERP hiện đang ngoại tuyến.");
  let parsed = null;
  try {
    parsed = JSON.parse(res.reply || "{}");
  } catch {}
  if (!parsed || !parsed.upload_url || !parsed.token) {
    throw new Error("Không lấy được phiên upload từ Chatbot Kế toán.");
  }
  chatUploadAuth = {
    uploadUrl: parsed.upload_url,
    token: parsed.token,
    expiresAt: Date.now() + (Number(parsed.expires_in) || 600) * 1000,
  };
  return chatUploadAuth;
}

async function handleChatFilesSubmit(text, items) {
  if (chatMode !== "cyber") setChatMode("cyber");
  const fileNames = items.map((x) => x.rel || x.file.name);
  const preview = fileNames.slice(0, 4).join(", ") + (fileNames.length > 4 ? ` (+${fileNames.length - 4} file)` : "");
  appendChatMsg("user", `${text ? text + "\n" : ""}📎 Đính kèm (${items.length}): ${preview}`);

  const typing = appendChatMsg("bot", `⏳ Đang gửi ${items.length} file và đọc dữ liệu với Gemini + Cyber ERP...`);
  try {
    const sendOnce = async (forceRefresh) => {
      const auth = await getChatUploadAuth(forceRefresh);
      const fd = new FormData();
      fd.append("message", text || "");
      for (const it of items) fd.append("files", it.file, it.file.name);
      return fetch(auth.uploadUrl, {
        method: "POST",
        headers: { "X-Upload-Token": auth.token },
        body: fd,
      });
    };

    let resp = await sendOnce(false);
    if (resp.status === 401) resp = await sendOnce(true);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
    const replyText = data.reply || "Không có phản hồi.";
    typing.innerHTML = escapeHtml(replyText).replace(
      /(https?:\/\/[^\s<]+)/g,
      '<a href="$1" target="_blank" rel="noopener">$1</a>'
    );
  } catch (err) {
    typing.textContent = "Lỗi xử lý file đính kèm: " + err.message;
  }
  const msgs = $("chat-messages");
  if (msgs) msgs.scrollTop = msgs.scrollHeight;
}

async function handleChatSubmit(text) {
  appendChatMsg("user", text);
  if (chatMode === "locker") {
    const res = answerLockerQuestion(text);
    appendChatMsg("bot", res.text, res.docs);
    return;
  }

  const typing = appendChatMsg("bot", "⏳ Đang hỏi Cyber ERP...");
  try {
    const res = await gasCall("cyber_chat", { message: text });
    typing.textContent = res.reply || "Không có phản hồi.";
    if (res.reply) {
      typing.innerHTML = escapeHtml(res.reply).replace(
        /(https?:\/\/[^\s<]+)/g,
        '<a href="$1" target="_blank" rel="noopener">$1</a>'
      );
    }
  } catch (err) {
    typing.textContent = "Lỗi kết nối Bot Cyber ERP: " + err.message;
  }
  const msgs = $("chat-messages");
  if (msgs) msgs.scrollTop = msgs.scrollHeight;
}

let notifInitialized = false;
const NOTIF_SEEN_KEY = "portal_notif_seen_ids";

function getSeenNotifIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(NOTIF_SEEN_KEY) || "[]");
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveSeenNotifIds(set) {
  try {
    localStorage.setItem(NOTIF_SEEN_KEY, JSON.stringify(Array.from(set)));
  } catch {}
}

function renderNotifications() {
  const items = Array.isArray(CFG.NOTIFICATIONS) ? CFG.NOTIFICATIONS : [];
  const seen = getSeenNotifIds();
  const unreadItems = items.filter((n) => !seen.has(n.id));
  const readItems = items.filter((n) => seen.has(n.id));
  const unreadCount = unreadItems.length;
  const badge = $("notif-badge");
  if (badge) {
    badge.textContent = String(unreadCount);
    badge.classList.toggle("hidden", unreadCount === 0);
  }
  const list = $("notif-list");
  if (!list) return;
  if (!items.length) {
    list.innerHTML = `<div class="empty-state" style="padding:20px"><p>Chưa có thông báo mới.</p></div>`;
    return;
  }

  const aiIcon = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a4 4 0 0 1 4 4v2h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2V6a4 4 0 0 1 4-4z"/><circle cx="9" cy="14" r="1"/><circle cx="15" cy="14" r="1"/></svg>`;
  const portalIcon = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;

  const renderItem = (n, isUnread) => {
    const tag = String(n.tag || "Cập nhật");
    const isAi = n.action === "open_cyber_chat" || /kế toán|ai/i.test(tag);
    return `
      <button type="button" class="notif-item ${isUnread ? "unread" : ""}" data-notif-id="${escapeHtml(n.id)}">
        <span class="notif-dot" aria-hidden="true"></span>
        <span class="notif-avatar ${isAi ? "ai" : "portal"}">${isAi ? aiIcon : portalIcon}</span>
        <div class="notif-content">
          <div class="notif-title">${escapeHtml(n.title || "")}</div>
          <div class="notif-body">${escapeHtml(n.body || "")}</div>
          <div class="notif-meta">
            <span>${escapeHtml(tag)}</span>
            <span>·</span>
            <span>${escapeHtml(n.date || "")}</span>
          </div>
        </div>
      </button>`;
  };

  let html = "";
  if (unreadItems.length) {
    html += `<div class="notif-section-label">Mới cập nhật</div>`;
    html += unreadItems.map((n) => renderItem(n, true)).join("");
  }
  if (unreadItems.length && readItems.length) {
    html += `<div class="notif-section-divider"></div>`;
  }
  if (readItems.length) {
    html += `<div class="notif-section-label">Các thông báo khác</div>`;
    html += readItems.map((n) => renderItem(n, false)).join("");
  }
  list.innerHTML = html;

  list.querySelectorAll(".notif-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.notifId;
      const item = items.find((x) => x.id === id);
      const s = getSeenNotifIds();
      if (id) {
        s.add(id);
        saveSeenNotifIds(s);
      }
      renderNotifications();
      $("notif-panel")?.classList.add("hidden");
      $("btn-notifications")?.setAttribute("aria-expanded", "false");
      if (item?.action === "open_cyber_chat") {
        $("chat-panel")?.classList.remove("hidden");
        setChatMode("cyber");
        $("chat-input")?.focus();
      }
    });
  });
}

function initNotificationsUi() {
  if (notifInitialized) {
    renderNotifications();
    return;
  }
  notifInitialized = true;
  renderNotifications();

  const btn = $("btn-notifications");
  const panel = $("notif-panel");
  const wrap = $("notif-wrap");
  if (!btn || !panel) return;

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = panel.classList.toggle("hidden");
    btn.setAttribute("aria-expanded", String(!isHidden));
    if (!isHidden) renderNotifications();
  });

  $("btn-notif-read-all")?.addEventListener("click", () => {
    const items = Array.isArray(CFG.NOTIFICATIONS) ? CFG.NOTIFICATIONS : [];
    const s = getSeenNotifIds();
    items.forEach((n) => s.add(n.id));
    saveSeenNotifIds(s);
    renderNotifications();
  });

  document.addEventListener("click", (e) => {
    if (wrap && !wrap.contains(e.target)) {
      panel.classList.add("hidden");
      btn.setAttribute("aria-expanded", "false");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      panel.classList.add("hidden");
      btn.setAttribute("aria-expanded", "false");
    }
  });

  const items = Array.isArray(CFG.NOTIFICATIONS) ? CFG.NOTIFICATIONS : [];
  const seen = getSeenNotifIds();
  const latestUnseen = items.find((n) => !seen.has(n.id));
  if (latestUnseen && !sessionStorage.getItem("portal_notif_toasted")) {
    sessionStorage.setItem("portal_notif_toasted", "1");
    showToast(`🔔 ${latestUnseen.title}`, "info");
  }
}
