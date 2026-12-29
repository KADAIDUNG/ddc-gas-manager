(function () {
  let state = null;
  let activeTab = 'overview';
  let activeDate = DDCStore.todayISO();
  let reqFilter = 'pending';
  let voucherFilter = 'pending';
  let txMode = 'issue';
  const selectedVoucherIds = new Set();
  const approvingIds = new Set();
  let isSubmittingTx = false;
  let isRefreshing = false;
  let lastStorageMode = 'local';
  let zaloConfigInitialized = false;
  let zaloConfigDirty = false;
  let sheetsUrlDirty = false;
  let isSheetsActionBusy = false;

  const MANAGER_NAME_KEY = 'ddc_manager_name_v2';
  const MAX_SUP_PHOTOS = 40;
  let editingRequestId = null;
  let editingSupItems = [];
  let editingProdItems = [];
  let isSavingEdit = false;
  let txSupRows = [];
  let txSupPhotos = [];
  let knownPendingIds = null;
  let notifyEnabled = false;

  const btnEnableNotify = document.getElementById('btn-enable-notify');

  function updateNotifyBtnUI() {
    if (!btnEnableNotify) return;
    if (notifyEnabled) {
      btnEnableNotify.textContent = '🔔 Thông báo: ĐANG BẬT';
      btnEnableNotify.style.background = '#0f766e';
      btnEnableNotify.style.borderColor = '#10b981';
    } else {
      btnEnableNotify.textContent = '🔔 Bật thông báo';
      btnEnableNotify.style.background = '';
      btnEnableNotify.style.borderColor = '';
    }
  }

  function playAlertChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      [880, 1174].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.14);
        gain.gain.setValueAtTime(0.18, now + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.14);
        osc.stop(now + i * 0.14 + 0.26);
      });
    } catch (_) {}
  }

  function triggerNewRequestPhoneAlert(newReqs) {
    if (!newReqs.length) return;
    const first = newReqs[0];
    const title = `🔔 Có ${newReqs.length} yêu cầu cấp khí mới!`;
    const body = `${first.id} · ${first.requesterName} (${first.department}) · ${first.exchangeLabel || 'Chờ phê duyệt'}`;

    try {
      if (navigator.vibrate) navigator.vibrate([220, 100, 220]);
    } catch (_) {}
    playAlertChime();
    DDCStore.showToast(`${title} ${body}`, 'warn');

    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification(title, {
          body,
          icon: './logo-daidung.png',
          tag: 'ddc-gas-new-req'
        });
        n.onclick = () => {
          window.focus();
          switchTab('approvals');
        };
      } catch (_) {}
    }
  }

  if (btnEnableNotify) {
    if ('Notification' in window && Notification.permission === 'granted') {
      notifyEnabled = true;
    }
    updateNotifyBtnUI();
    btnEnableNotify.addEventListener('click', async () => {
      if (!('Notification' in window)) {
        notifyEnabled = !notifyEnabled;
        updateNotifyBtnUI();
        if (notifyEnabled) playAlertChime();
        DDCStore.showToast(
          notifyEnabled
            ? 'Đã bật chuông & rung cảnh báo trên thiết bị này!'
            : 'Đã tắt cảnh báo yêu cầu mới.',
          'info'
        );
        return;
      }
      if (Notification.permission === 'granted') {
        notifyEnabled = !notifyEnabled;
        updateNotifyBtnUI();
        if (notifyEnabled) playAlertChime();
        DDCStore.showToast(notifyEnabled ? 'Đã bật thông báo điện thoại!' : 'Đã tắt thông báo.', 'info');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        notifyEnabled = true;
        updateNotifyBtnUI();
        playAlertChime();
        try {
          new Notification('DDC GAS CONTROL', {
            body: 'Đã bật thông báo yêu cầu phê duyệt mới trên điện thoại!',
            icon: './logo-daidung.png'
          });
        } catch (_) {}
        DDCStore.showToast('Đã bật thông báo điện thoại thành công!', 'success');
      } else {
        DDCStore.showToast('Trình duyệt chưa cấp quyền thông báo. Vẫn sẽ phát chuông & rung khi đang mở trang.', 'warn');
      }
    });
  }

  function getProdReqItems(r) {
    if (Array.isArray(r.items) && r.items.length) {
      return r.items.map((it) => ({
        gasId: it.gasId,
        fullQty: Math.abs(Number(it.fullQty != null ? it.fullQty : it.quantity || 0)),
        emptyReturn: Math.abs(Number(it.emptyReturn || 0)),
        voucherMode: it.voucherMode || (it.voucherNo ? 'new' : 'none'),
        voucherQty: Math.max(0, Number(it.voucherQty || 0)),
        voucherNo: it.voucherNo || '',
        oldOffset: Math.max(0, Number(it.oldOffset || 0))
      }));
    }
    return [{
      gasId: r.gasId,
      fullQty: Math.abs(Number(r.quantity || 0)),
      emptyReturn: Math.abs(Number(r.emptyReturn || 0)),
      voucherMode: r.voucherNo ? 'new' : 'none',
      voucherQty: Math.abs(Number(r.quantity || 0)),
      voucherNo: r.voucherNo || '',
      oldOffset: 0
    }];
  }

  const managerNameInput = document.getElementById('manager-name');
  function getManagerName() {
    const val = (managerNameInput && managerNameInput.value || '').trim();
    if (val) return val;
    try {
      return (localStorage.getItem(MANAGER_NAME_KEY) || '').trim() || 'Thủ kho';
    } catch (_) {
      return 'Thủ kho';
    }
  }
  if (managerNameInput) {
    try {
      managerNameInput.value = localStorage.getItem(MANAGER_NAME_KEY) || '';
    } catch (_) {}
    managerNameInput.addEventListener('input', () => {
      try {
        localStorage.setItem(MANAGER_NAME_KEY, managerNameInput.value.trim());
      } catch (_) {}
    });
  }

  function notifySaveFailure(saveRes, actionLabel) {
    const detail = saveRes && saveRes.error ? ` (${saveRes.error})` : '';
    DDCStore.showToast(
      `Lưu "${actionLabel}" lên Google Sheets thất bại${detail}. Dữ liệu CHƯA được đồng bộ — vui lòng thử lại!`,
      'error'
    );
  }

  const globalDateInput = document.getElementById('global-date');
  const connStatus = document.getElementById('conn-status');
  const headerZaloMode = document.getElementById('header-zalo-mode');

  function syncHeaderHeightVar() {
    const header = document.querySelector('.ddc-header');
    if (header) {
      document.documentElement.style.setProperty('--header-height', `${header.offsetHeight}px`);
    }
  }
  syncHeaderHeightVar();
  window.addEventListener('resize', syncHeaderHeightVar);

  globalDateInput.value = activeDate;
  document.getElementById('v-date').value = activeDate;

  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `panel-${tabName}`);
    });
    renderAll();
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.jump));
  });

  document.getElementById('btn-zalo-shortcut').addEventListener('click', () => {
    switchTab('reports');
    document.getElementById('zalo-config-section').scrollIntoView({ behavior: 'smooth' });
  });

  document.getElementById('btn-goto-zalo-cfg').addEventListener('click', () => {
    switchTab('reports');
    document.getElementById('zalo-config-section').scrollIntoView({ behavior: 'smooth' });
  });

  globalDateInput.addEventListener('change', () => {
    if (globalDateInput.value) {
      activeDate = globalDateInput.value;
      renderAll();
    }
  });

  document.getElementById('btn-today').addEventListener('click', () => {
    activeDate = DDCStore.todayISO();
    globalDateInput.value = activeDate;
    renderAll();
  });

  document.getElementById('btn-sync-now').addEventListener('click', async () => {
    const res = await refresh();
    const mode = (res && res.storageMode) || lastStorageMode;
    if (mode === 'sheets_offline') {
      DDCStore.showToast('Không thể đồng bộ Google Sheets (đang mất kết nối).', 'error');
    } else {
      DDCStore.showToast('Đã đồng bộ dữ liệu mới nhất.', 'success');
    }
  });

  /* ================= RENDER HELPERS ================= */
  function renderBadges() {
    const pendingReqs = (state.requests || []).filter((r) => r.status === 'pending').length;
    const reqBadge = document.getElementById('tab-pending-count');
    reqBadge.textContent = pendingReqs;
    reqBadge.style.display = pendingReqs > 0 ? 'inline-block' : 'none';

    const pendingVouchers = (state.transactions || []).filter((t) => t.voucherStatus === 'pending').length;
    const vBadge = document.getElementById('tab-voucher-count');
    vBadge.textContent = pendingVouchers;
    vBadge.style.display = pendingVouchers > 0 ? 'inline-block' : 'none';

    const cfg = state.zaloConfig || {};
    const modeLabels = {
      simulate: 'Mô phỏng',
      webhook: 'Webhook',
      zalo_oa: 'Zalo OA'
    };
    headerZaloMode.textContent = cfg.enabled ? (modeLabels[cfg.mode] || 'Bật') : 'Đang tắt';
  }

  function renderOverview() {
    const pendingReqs = (state.requests || []).filter((r) => r.status === 'pending');
    const alertEl = document.getElementById('overview-pending-alert');
    if (pendingReqs.length > 0) {
      alertEl.innerHTML = `
        <div class="alert-pending-bar">
          <div>
            <strong>🔔 Có ${pendingReqs.length} đề nghị cấp khí mới từ App Đề nghị đang chờ duyệt!</strong>
            <div class="text-sm text-muted">Bấm duyệt để xuất kho và tự động báo Bot Zalo lên Group.</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-alert-jump">Xem &amp; Duyệt ngay →</button>
        </div>
      `;
      document.getElementById('btn-alert-jump').addEventListener('click', () => switchTab('approvals'));
    } else {
      alertEl.innerHTML = '';
    }

    const grid = document.getElementById('overview-stock-grid');
    // Cảnh báo tồn kho cuối ngày (chỉ hiển thị nội bộ trên Web quản lý — KHÔNG gửi Nhóm Zalo)
    const lowStockList = (state.gases || [])
      .map((g) => {
        const s = DDCStore.computeStockOnDate(state, g.id, activeDate);
        const minThr = Number.isFinite(Number(g.minStock)) ? Number(g.minStock) : 10;
        return { gas: g, stock: s, minThr };
      })
      .filter((x) => x.stock.closingFull <= x.minThr);
    const lowStockAlertEl = document.getElementById('overview-low-stock-alert');
    if (lowStockAlertEl) {
      if (lowStockList.length > 0) {
        lowStockAlertEl.innerHTML = `
          <div class="alert-pending-bar" style="background:#fef2f2;border-color:#ef4444;color:#991b1b;">
            <div>
              <strong>⚠️ Cảnh báo tồn kho cuối ngày (${lowStockList.length} loại khí sắp hết — chỉ hiện nội bộ):</strong>
              <div class="text-sm">${lowStockList
                .map((x) => `<strong>${DDCStore.escapeHTML(x.gas.shortName || x.gas.name)}</strong>: còn ${x.stock.closingFull} ${DDCStore.escapeHTML(x.gas.unit || 'chai')} (ngưỡng ≤ ${x.minThr})`)
                .join(' · ')}</div>
            </div>
          </div>
        `;
      } else {
        lowStockAlertEl.innerHTML = '';
      }
    }
    grid.innerHTML = (state.gases || [])
      .map((g) => {
        const s = DDCStore.computeStockOnDate(state, g.id, activeDate);
        return `
          <article class="stock-card">
            <div class="flex items-center justify-between gap-2">
              <div>
                <h3 class="card-title">${DDCStore.escapeHTML(g.name)}</h3>
                <div class="text-sm text-muted">Mã vật tư: ${DDCStore.escapeHTML(g.code || '—')} · ĐVT: ${DDCStore.escapeHTML(g.unit || 'chai')}</div>
              </div>
              <span class="badge ${s.pendingVouchers > 0 ? 'badge-pending' : 'badge-approved'}">
                ${s.pendingVouchers > 0 ? `${s.pendingVouchers} nợ phiếu` : 'Đủ chứng từ'}
              </span>
            </div>
            <div class="stock-big-row">
              <div class="stock-big-box full">
                <div class="stock-big-label">CHAI ĐẦY TỒN KHO</div>
                <div class="stock-big-val tabular">${s.closingFull}</div>
              </div>
              <div class="stock-big-box">
                <div class="stock-big-label">VỎ RỖNG TẠI KHO</div>
                <div class="stock-big-val tabular">${s.closingEmpty}</div>
              </div>
            </div>
            <div class="mini-stats tabular">
              <div class="mini-stat">
                <div class="mini-stat-label">Nhập NCC</div>
                <div class="mini-stat-val" style="color:var(--ok);">+${s.inFull}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Xuất SX</div>
                <div class="mini-stat-val" style="color:var(--ddc-red);">−${s.outFull}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Nhận vỏ</div>
                <div class="mini-stat-val">+${s.inEmpty}</div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-label">Trả vỏ NCC</div>
                <div class="mini-stat-val">−${s.outEmpty}</div>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    const latestZalo = document.getElementById('overview-zalo-latest');
    const logs = (state.zaloLogs || []).slice(0, 2);
    if (!logs.length) {
      latestZalo.innerHTML =
        '<div class="text-sm text-muted">Chưa có tin nhắn Zalo nào được gửi. Hãy duyệt một đề nghị để xem Bot Zalo hoạt động.</div>';
    } else {
      latestZalo.innerHTML = logs.map(renderZaloBubbleHTML).join('');
    }
  }

  function renderZaloBubbleHTML(log) {
    const statusMap = {
      sent: '<span class="badge badge-approved">Đã gửi thật</span>',
      simulated: '<span class="badge badge-zalo">Mô phỏng</span>',
      error: '<span class="badge badge-rejected">Lỗi gửi</span>',
      skipped: '<span class="badge badge-neutral">Đã bỏ qua</span>'
    };
    return `
      <div class="zalo-bubble">
        <div class="zalo-bubble-head">
          <span class="zalo-bot-name">🤖 ${DDCStore.escapeHTML((state.zaloConfig && state.zaloConfig.botName) || 'DDC Gas Bot')}</span>
          ${log.manualSent ? '<span class="badge badge-approved">Đã gửi thủ công</span>' : (statusMap[log.status] || '')}
        </div>
        <pre class="zalo-bubble-body">${DDCStore.escapeHTML(log.message)}</pre>
        <div class="zalo-bubble-foot" style="flex-wrap:wrap;align-items:center;">
          <span>${DDCStore.escapeHTML(log.timeLabel || '')}</span>
          <div class="flex gap-2">
            <button type="button" class="btn btn-outline btn-sm btn-copy-zalo-log" data-zlog-id="${DDCStore.escapeHTML(log.id)}" style="padding:2px 8px;font-size:11.5px;">Sao chép</button>
            ${!log.manualSent && log.status !== 'sent' ? `<button type="button" class="btn btn-outline btn-sm btn-mark-zalo-sent" data-zlog-id="${DDCStore.escapeHTML(log.id)}" style="padding:2px 8px;font-size:11.5px;">Đánh dấu đã gửi</button>` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function formatZaloStatusLabel(status) {
    const map = {
      sent: 'Đã gửi Group Zalo',
      simulated: 'Đã ghi nhật ký mô phỏng',
      error: 'Lỗi gửi Zalo',
      skipped: 'Đã tắt Bot Zalo'
    };
    return map[status] || DDCStore.escapeHTML(status);
  }

  function openMgrLightbox(src) {
    const lb = document.getElementById('mgr-photo-lightbox');
    const img = document.getElementById('mgr-lightbox-img');
    if (lb && img) {
      img.src = src;
      lb.classList.add('open');
    }
  }
  const mgrLbEl = document.getElementById('mgr-photo-lightbox');
  if (mgrLbEl) {
    mgrLbEl.addEventListener('click', () => mgrLbEl.classList.remove('open'));
  }

  function renderApprovals() {
    const q = (document.getElementById('req-search').value || '').trim().toLowerCase();
    const list = (state.requests || []).filter((r) => {
      if (reqFilter !== 'all' && r.status !== reqFilter) return false;
      if (!q) return true;
      const itemsText = Array.isArray(r.items)
        ? r.items.map((it) => DDCStore.getGasById(state, it.gasId).name).join(' ')
        : DDCStore.getGasById(state, r.gasId).name;
      const hay = `${r.id} ${r.requesterName} ${r.phone || ''} ${r.department} ${itemsText} ${r.exchangeLabel || ''} ${r.voucherNo || ''}`.toLowerCase();
      return hay.includes(q);
    });

    const container = document.getElementById('requests-list');
    if (!list.length) {
      container.innerHTML =
        '<div class="card empty-state"><strong>Không có đề nghị nào trong mục này</strong>Các yêu cầu gửi từ App Đề nghị sẽ xuất hiện tự động tại đây.</div>';
    } else {
      const today = DDCStore.todayISO();
      container.innerHTML = list
        .map((r) => {
          const isSup = r.requestType === 'supplier';
          const prodItems = isSup ? [] : getProdReqItems(r);
          const lowMessages = [];
          if (!isSup && r.status === 'pending') {
            for (const it of prodItems) {
              const g = DDCStore.getGasById(state, it.gasId);
              const s = DDCStore.computeStockOnDate(state, it.gasId, today);
              if (it.fullQty > 0 && s.closingFull < it.fullQty) {
                lowMessages.push(`"${g.name}" chỉ còn ${s.closingFull}/${it.fullQty} ${g.unit || 'chai'}`);
              }
            }
          }
          const isLow = lowMessages.length > 0;
          const statusBadge =
            r.status === 'approved'
              ? '<span class="badge badge-approved">✓ Đã duyệt</span>'
              : r.status === 'rejected'
              ? '<span class="badge badge-rejected">✕ Đã từ chối</span>'
              : '<span class="badge badge-pending">⏳ Chờ duyệt</span>';

          const exchangeBadge = r.exchangeLabel
            ? `<span class="badge badge-neutral">${DDCStore.escapeHTML(r.exchangeLabel)}</span>`
            : '';

          const voucherBadge =
            !isSup && r.exchangeType !== 'return_only'
              ? r.voucherNo
                ? `<span class="badge badge-approved">${r.isPreCreatedVoucher ? 'Phiếu lập trước: ' : 'Phiếu YC: '}${DDCStore.escapeHTML(r.voucherNo)}</span>`
                : '<span class="badge badge-pending">Chưa có số phiếu YC</span>'
              : '';

          const isBusy = approvingIds.has(r.id);
          const safeStatusClass = ['pending', 'approved', 'rejected'].includes(r.status) ? `is-${r.status}` : '';
          const approveLabel = isSup ? '✓ Duyệt nhập NCC &amp; Báo Zalo' : '✓ Duyệt (Cấp) &amp; Báo Group Zalo';
          const actionsHtml =
            r.status === 'pending'
              ? `
                <div class="flex gap-2" style="flex-wrap:wrap;">
                  <button type="button" class="btn btn-success btn-approve" data-id="${DDCStore.escapeHTML(r.id)}" ${isBusy ? 'disabled' : ''}>
                    ${isBusy ? '⏳ Đang duyệt...' : approveLabel}
                  </button>
                  <button type="button" class="btn btn-outline btn-edit-req" data-id="${DDCStore.escapeHTML(r.id)}" ${isBusy ? 'disabled' : ''}>
                    ✏️ Sửa &amp; Duyệt
                  </button>
                  <button type="button" class="btn btn-danger-outline btn-reject" data-id="${DDCStore.escapeHTML(r.id)}" ${isBusy ? 'disabled' : ''}>
                    ✕ Từ chối
                  </button>
                </div>
              `
              : `
                <div class="text-sm text-muted">
                  ${r.approvedBy ? `Người duyệt: <strong>${DDCStore.escapeHTML(r.approvedBy)}</strong> · ` : ''}
                  ${r.transactionId ? `Mã phiếu kho: <strong>${DDCStore.escapeHTML(r.transactionId)}</strong> · ` : ''}
                  ${r.zaloStatus ? `Bot Zalo: <strong>${formatZaloStatusLabel(r.zaloStatus)}</strong>` : ''}
                  ${r.rejectReason ? `Lý do từ chối: <strong style="color:var(--danger);">${DDCStore.escapeHTML(r.rejectReason)}</strong>` : ''}
                </div>
              `;

          let metaHtml = '';
          if (isSup && Array.isArray(r.items)) {
            const rowsHtml = r.items
              .map((it) => {
                const g = DDCStore.getGasById(state, it.gasId);
                return `<div>• <strong>${DDCStore.escapeHTML(g.name)}</strong>: Nhập <strong style="color:var(--ok);">+${it.inQty}</strong> đầy · Trả vỏ <strong style="color:var(--ddc-red);">−${it.emptyReturn}</strong></div>`;
              })
              .join('');
            metaHtml = `
              <div class="req-meta-grid tabular">
                <div>🚚 Nhà cung cấp: <strong>${DDCStore.escapeHTML(r.department)}</strong></div>
                <div>👤 Người giao/nhận: <strong>${DDCStore.escapeHTML(r.requesterName)}</strong>${r.phone ? ` (${DDCStore.escapeHTML(r.phone)})` : ''}</div>
                <div style="grid-column:1 / -1;">${rowsHtml}</div>
              </div>
            `;
          } else {
            const prodRowsHtml = prodItems
              .map((it) => {
                const g = DDCStore.getGasById(state, it.gasId);
                return `<div>• <strong>${DDCStore.escapeHTML(g.name)}</strong>: Lấy <strong style="color:var(--ddc-red);">${it.fullQty}</strong> ${DDCStore.escapeHTML(g.unit || 'chai')} · Trả vỏ <strong style="color:var(--ok);">${it.emptyReturn}</strong></div>`;
              })
              .join('');
            metaHtml = `
              <div class="req-meta-grid tabular">
                <div>👤 Người đổi khí: <strong>${DDCStore.escapeHTML(r.requesterName)}</strong>${r.phone ? ` · 📞 <strong>${DDCStore.escapeHTML(r.phone)}</strong>` : ''}</div>
                <div>🏭 Bộ phận: <strong>${DDCStore.escapeHTML(r.department)}</strong></div>
                <div style="grid-column:1 / -1;">${prodRowsHtml}</div>
              </div>
            `;
          }

          const photos = Array.isArray(r.photos) ? r.photos : [];
          const photosHtml = photos.length
            ? `<div class="mgr-photo-row">${photos
                .map((src, idx) => `<img src="${DDCStore.escapeHTML(DDCStore.getPhotoThumbUrl(src))}" data-full-src="${DDCStore.escapeHTML(src)}" alt="Ảnh minh chứng ${idx + 1}" class="mgr-photo-thumb" />`)
                .join('')}</div>`
            : '';

          const edits = Array.isArray(r.editHistory) ? r.editHistory : [];
          const editHistoryHtml = edits.length
            ? `<details class="audit-details">
                <summary>🕒 Lịch sử chỉnh sửa (${edits.length} lần)</summary>
                ${edits
                  .map(
                    (ed) => `
                    <div class="audit-entry">
                      <div><strong>${DDCStore.escapeHTML(ed.editorName)}</strong> · <span class="text-muted">${DDCStore.escapeHTML(ed.timeLabel || '')}</span></div>
                      <div>Lý do: <em>${DDCStore.escapeHTML(ed.reason || '')}</em></div>
                      <div>${(ed.changes || [])
                        .map(
                          (c) =>
                            `• ${DDCStore.escapeHTML(c.field)}: <span class="diff-old">${DDCStore.escapeHTML(c.before)}</span> → <span class="diff-new">${DDCStore.escapeHTML(c.after)}</span>`
                        )
                        .join('<br/>')}</div>
                    </div>`
                  )
                  .join('')}
              </details>`
            : '';

          return `
            <article class="req-card ${safeStatusClass}">
              <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;">
                <div>
                  <strong>${DDCStore.escapeHTML(r.id)}</strong>
                  <span class="text-sm text-muted"> · Gửi lúc ${DDCStore.escapeHTML(r.requestTime || '')} (${DDCStore.escapeHTML(DDCStore.formatDateVN(r.requestDate))})</span>
                </div>
                <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                  ${exchangeBadge}
                  ${voucherBadge}
                  ${statusBadge}
                </div>
              </div>

              ${metaHtml}
              ${photosHtml}
              ${editHistoryHtml}
              ${r.note ? `<div class="text-sm text-muted mb-3">📝 Ghi chú: ${DDCStore.escapeHTML(r.note)}</div>` : ''}
              ${isLow ? `<div class="text-sm mb-3" style="color:var(--danger);font-weight:700;">⛔ Không đủ tồn kho: ${DDCStore.escapeHTML(lowMessages.join('; '))} (không cho phép xuất âm — hãy nhập thêm NCC hoặc bấm Sửa &amp; Duyệt).</div>` : ''}
              ${actionsHtml}
            </article>
          `;
        })
        .join('');

      container.querySelectorAll('.btn-approve').forEach((btn) => {
        btn.addEventListener('click', () => handleApproveRequest(btn.dataset.id));
      });
      container.querySelectorAll('.btn-edit-req').forEach((btn) => {
        btn.addEventListener('click', () => openEditRequestModal(btn.dataset.id));
      });
      container.querySelectorAll('.btn-reject').forEach((btn) => {
        btn.addEventListener('click', () => handleRejectRequest(btn.dataset.id));
      });
      container.querySelectorAll('.mgr-photo-thumb').forEach((img) => {
        img.addEventListener('click', () => openMgrLightbox(img.src));
      });
    }

    // Zalo Live Feed
    document.getElementById('zalo-group-label').textContent =
      (state.zaloConfig && state.zaloConfig.groupName) || 'GROUP KHO KHÍ — ĐẠI DŨNG SHIPYARD';
    const feed = document.getElementById('zalo-live-feed');
    const logs = state.zaloLogs || [];
    if (!logs.length) {
      feed.innerHTML =
        '<div class="empty-state" style="padding:20px 10px;"><strong>Chưa có thông báo Zalo</strong>Khi bạn bấm <em>Duyệt (Cấp)</em>, tin nhắn Bot Zalo gửi lên Group sẽ hiện ngay tại đây.</div>';
    } else {
      feed.innerHTML = logs.slice(0, 15).map(renderZaloBubbleHTML).join('');
      feed.querySelectorAll('.btn-copy-zalo-log').forEach((b) => {
        b.addEventListener('click', async () => {
          const item = (state.zaloLogs || []).find((x) => x.id === b.dataset.zlogId);
          if (!item) return;
          try {
            await navigator.clipboard.writeText(item.message);
            DDCStore.showToast('Đã sao chép tin nhắn Zalo dự phòng!', 'success');
          } catch (_) {
            DDCStore.showToast('Không thể sao chép tự động.', 'warn');
          }
        });
      });
      feed.querySelectorAll('.btn-mark-zalo-sent').forEach((b) => {
        b.addEventListener('click', async () => {
          const latest = await DDCStore.loadDB();
          state = latest.state;
          const item = (state.zaloLogs || []).find((x) => x.id === b.dataset.zlogId);
          if (!item) return;
          item.manualSent = true;
          item.status = 'sent';
          item.detail = `Đã đánh dấu gửi thủ công bởi ${getManagerName()}`;
          await DDCStore.saveDB(state, 'zalo_manual_mark');
          DDCStore.showToast('Đã đánh dấu gửi Zalo thủ công!', 'zalo');
          renderAll();
        });
      });
    }
  }

  /* ================= EDIT & AUDIT TRAIL MODAL ================= */
  const editModal = document.getElementById('edit-req-modal');
  const editForm = document.getElementById('edit-req-form');

  function closeEditModal() {
    editingRequestId = null;
    editingSupItems = [];
    if (editModal) editModal.classList.remove('open');
  }

  document.getElementById('btn-close-edit-modal').addEventListener('click', closeEditModal);
  editModal.addEventListener('click', (ev) => {
    if (ev.target === editModal) closeEditModal();
  });

  function formatSupplierItemsSummary(items) {
    return (items || [])
      .map((it) => {
        const g = DDCStore.getGasById(state, it.gasId);
        return `${g.shortName || g.name}: +${it.inQty} đầy / -${it.emptyReturn} vỏ`;
      })
      .join('; ');
  }

  function renderEditSupplierItems() {
    const wrap = document.getElementById('edit-sup-items');
    wrap.innerHTML = editingSupItems
      .map((it, idx) => {
        const g = DDCStore.getGasById(state, it.gasId);
        return `
          <div class="sup-edit-row" data-idx="${idx}">
            <div class="form-group">
              <label class="form-label">Loại khí</label>
              <input type="text" class="form-control" value="${DDCStore.escapeHTML(g.name)}" disabled />
            </div>
            <div class="form-group">
              <label class="form-label">Nhập mới</label>
              <input type="number" min="0" max="2000" value="${it.inQty}" class="form-control tabular edit-sup-in" />
            </div>
            <div class="form-group">
              <label class="form-label">Trả vỏ</label>
              <input type="number" min="0" max="2000" value="${it.emptyReturn}" class="form-control tabular edit-sup-empty" />
            </div>
          </div>
        `;
      })
      .join('');
    wrap.querySelectorAll('.sup-edit-row').forEach((rowEl) => {
      const idx = parseInt(rowEl.dataset.idx, 10);
      rowEl.querySelector('.edit-sup-in').addEventListener('input', (ev) => {
        editingSupItems[idx].inQty = Math.max(0, parseInt(ev.target.value, 10) || 0);
      });
      rowEl.querySelector('.edit-sup-empty').addEventListener('input', (ev) => {
        editingSupItems[idx].emptyReturn = Math.max(0, parseInt(ev.target.value, 10) || 0);
      });
    });
  }

  function formatProdItemsSummary(items) {
    return (items || [])
      .map((it) => {
        const g = DDCStore.getGasById(state, it.gasId);
        return `${g.shortName || g.name}: lấy ${it.fullQty} / trả ${it.emptyReturn} vỏ`;
      })
      .join('; ');
  }

  function renderEditProdItems() {
    const wrap = document.getElementById('edit-prod-items');
    if (!wrap) return;
    const gases = state.gases || [];
    const currentUnit = (document.getElementById('edit-dept') && document.getElementById('edit-dept').value) || '';
    wrap.innerHTML = editingProdItems
      .map((it, idx) => {
        const opts = gases
          .map((g) => `<option value="${DDCStore.escapeHTML(g.id)}" ${g.id === it.gasId ? 'selected' : ''}>${DDCStore.escapeHTML(g.name)}</option>`)
          .join('');
        const oldDebtTotal = (state.transactions || [])
          .filter((t) => t.unit === currentUnit && String(t.gasId) === String(it.gasId))
          .reduce((s, t) => s + DDCStore.getTxDebt(t), 0);
        const availV = DDCStore.getAvailableVouchers(state, it.gasId, currentUnit);
        const vMode = it.voucherMode || 'none';
        return `
          <div class="sup-edit-row" style="grid-template-columns:1.4fr 1fr 1fr;" data-pidx="${idx}">
            <div class="form-group">
              <label class="form-label">Loại khí #${idx + 1}</label>
              <select class="form-control edit-prod-gas">${opts}</select>
            </div>
            <div class="form-group">
              <label class="form-label">Lấy mới</label>
              <input type="number" min="0" max="500" value="${it.fullQty}" class="form-control tabular edit-prod-full" />
            </div>
            <div class="form-group">
              <label class="form-label">Trả vỏ</label>
              <input type="number" min="0" max="500" value="${it.emptyReturn}" class="form-control tabular edit-prod-empty" />
            </div>
            <div class="form-group">
              <label class="form-label">Chứng từ</label>
              <select class="form-control edit-prod-vmode">
                <option value="none" ${vMode === 'none' ? 'selected' : ''}>Chưa có</option>
                <option value="new" ${vMode === 'new' ? 'selected' : ''}>Phiếu mới</option>
                ${availV.map((v) => `<option value="${DDCStore.escapeHTML(v.id)}" ${vMode === v.id ? 'selected' : ''}>${DDCStore.escapeHTML(v.id)} · còn ${DDCStore.getVoucherLeft(state, v, it.gasId)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Số phiếu / SL phiếu</label>
              <div class="flex gap-2">
                <input type="text" value="${DDCStore.escapeHTML(it.voucherNo || '')}" placeholder="YC-001" class="form-control edit-prod-vno" style="flex:1;" />
                <input type="number" min="0" max="500" value="${it.voucherQty || 0}" placeholder="SL" class="form-control tabular edit-prod-vqty" style="width:72px;" />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Bù nợ cũ ${oldDebtTotal > 0 ? `(tối đa ${oldDebtTotal})` : ''}</label>
              <input type="number" min="0" max="${oldDebtTotal}" value="${it.oldOffset || 0}" class="form-control tabular edit-prod-old" ${oldDebtTotal === 0 ? 'disabled' : ''} />
            </div>
          </div>
        `;
      })
      .join('');
    wrap.querySelectorAll('.sup-edit-row').forEach((rowEl) => {
      const idx = parseInt(rowEl.dataset.pidx, 10);
      rowEl.querySelector('.edit-prod-gas').addEventListener('change', (ev) => {
        editingProdItems[idx].gasId = ev.target.value;
        renderEditProdItems();
      });
      rowEl.querySelector('.edit-prod-full').addEventListener('input', (ev) => {
        editingProdItems[idx].fullQty = Math.min(500, Math.max(0, parseInt(ev.target.value, 10) || 0));
      });
      rowEl.querySelector('.edit-prod-empty').addEventListener('input', (ev) => {
        editingProdItems[idx].emptyReturn = Math.min(500, Math.max(0, parseInt(ev.target.value, 10) || 0));
      });
      rowEl.querySelector('.edit-prod-vmode').addEventListener('change', (ev) => {
        editingProdItems[idx].voucherMode = ev.target.value;
        if (ev.target.value !== 'none' && ev.target.value !== 'new') {
          editingProdItems[idx].voucherNo = ev.target.value;
        }
      });
      rowEl.querySelector('.edit-prod-vno').addEventListener('input', (ev) => {
        editingProdItems[idx].voucherNo = ev.target.value.trim().toUpperCase();
      });
      rowEl.querySelector('.edit-prod-vqty').addEventListener('input', (ev) => {
        editingProdItems[idx].voucherQty = Math.min(500, Math.max(0, parseInt(ev.target.value, 10) || 0));
      });
      rowEl.querySelector('.edit-prod-old').addEventListener('input', (ev) => {
        editingProdItems[idx].oldOffset = Math.min(500, Math.max(0, parseInt(ev.target.value, 10) || 0));
      });
    });
  }

  function openEditRequestModal(requestId) {
    const req = (state.requests || []).find((r) => r.id === requestId);
    if (!req || req.status !== 'pending') {
      DDCStore.showToast('Chỉ có thể chỉnh sửa yêu cầu đang chờ duyệt.', 'warn');
      return;
    }
    editingRequestId = requestId;
    document.getElementById('edit-req-id').value = requestId;
    document.getElementById('edit-modal-title').textContent = `✏️ Chỉnh sửa yêu cầu ${requestId}`;
    document.getElementById('edit-note').value = req.note || '';
    document.getElementById('edit-editor-name').value = getManagerName() === 'Thủ kho' ? '' : getManagerName();
    document.getElementById('edit-reason').value = '';

    const isSup = req.requestType === 'supplier' && Array.isArray(req.items);
    document.getElementById('edit-prod-fields').style.display = isSup ? 'none' : 'grid';
    document.getElementById('edit-sup-fields').style.display = isSup ? 'block' : 'none';

    if (isSup) {
      document.getElementById('edit-sup-name').value = req.department || '';
      document.getElementById('edit-sup-person').value = req.requesterName || '';
      document.getElementById('edit-sup-phone').value = req.phone || '';
      editingSupItems = req.items.map((x) => ({ gasId: x.gasId, inQty: Number(x.inQty || 0), emptyReturn: Number(x.emptyReturn || 0) }));
      renderEditSupplierItems();
    } else {
      const deptSel = document.getElementById('edit-dept');
      const depts = Array.from(new Set([...(state.departments || []), req.department].filter(Boolean)));
      deptSel.innerHTML = depts.map((d) => `<option value="${DDCStore.escapeHTML(d)}">${DDCStore.escapeHTML(d)}</option>`).join('');
      deptSel.value = req.department || '';

      document.getElementById('edit-name').value = req.requesterName || '';
      document.getElementById('edit-phone').value = req.phone || '';
      document.getElementById('edit-voucher-no').value = req.voucherNo || '';
      editingProdItems = getProdReqItems(req);
      renderEditProdItems();
    }

    editModal.classList.add('open');
  }

  function detectProdExchangeMeta(fullQty, emptyQty) {
    if (fullQty === 0 && emptyQty > 0) return { code: 'return_only', label: 'Chỉ trả vỏ rỗng' };
    if (fullQty > 0 && emptyQty === 0) return { code: 'new_only', label: 'Lấy mới không trả vỏ' };
    if (fullQty > 0 && fullQty === emptyQty) return { code: 'exchange_1_1', label: 'Đổi vỏ 1-1' };
    return { code: 'exchange_diff', label: 'Đổi khí lệch vỏ' };
  }

  async function saveEditedRequest(andApprove) {
    if (isSavingEdit || !editingRequestId) return;
    const editorName = document.getElementById('edit-editor-name').value.trim();
    const reason = document.getElementById('edit-reason').value.trim();
    if (!editorName) {
      DDCStore.showToast('Vui lòng nhập tên quản trị viên / người sửa.', 'error');
      return;
    }
    if (!reason) {
      DDCStore.showToast('Vui lòng nhập lý do chỉnh sửa để lưu vào nhật ký.', 'error');
      return;
    }

    // Save manager name for convenience
    if (managerNameInput) {
      managerNameInput.value = editorName;
      try { localStorage.setItem(MANAGER_NAME_KEY, editorName); } catch (_) {}
    }

    isSavingEdit = true;
    const btnOnly = document.getElementById('btn-save-edit-only');
    const btnApp = document.getElementById('btn-save-and-approve');
    btnOnly.disabled = true;
    btnApp.disabled = true;

    try {
      const latest = await DDCStore.loadDB();
      state = latest.state;
      const req = (state.requests || []).find((r) => r.id === editingRequestId);
      if (!req || req.status !== 'pending') {
        DDCStore.showToast('Yêu cầu này đã được duyệt hoặc từ chối trước đó!', 'warn');
        closeEditModal();
        renderAll();
        return;
      }

      const isSup = req.requestType === 'supplier' && Array.isArray(req.items);
      const beforeSnap = {};
      const afterSnap = {};
      const changes = [];
      const newNote = document.getElementById('edit-note').value.trim();

      function trackChange(fieldLabel, oldVal, newVal) {
        const oStr = String(oldVal ?? '');
        const nStr = String(newVal ?? '');
        if (oStr !== nStr) {
          changes.push({ field: fieldLabel, before: oStr || '(trống)', after: nStr || '(trống)' });
        }
      }

      if (isSup) {
        const newSupName = document.getElementById('edit-sup-name').value.trim();
        const newSupPerson = document.getElementById('edit-sup-person').value.trim();
        const newSupPhone = document.getElementById('edit-sup-phone').value.trim();
        if (!newSupName || !newSupPerson) {
          DDCStore.showToast('Vui lòng nhập đủ tên Nhà cung cấp và người giao/nhận.', 'error');
          return;
        }
        const cleanedItems = editingSupItems.map((x) => ({
          gasId: x.gasId,
          inQty: Math.max(0, parseInt(x.inQty, 10) || 0),
          emptyReturn: Math.max(0, parseInt(x.emptyReturn, 10) || 0)
        }));
        if (!cleanedItems.some((x) => x.inQty > 0 || x.emptyReturn > 0)) {
          DDCStore.showToast('Phải có ít nhất 1 loại khí có số lượng > 0.', 'error');
          return;
        }

        beforeSnap.department = req.department;
        beforeSnap.requesterName = req.requesterName;
        beforeSnap.phone = req.phone || '';
        beforeSnap.items = req.items;
        beforeSnap.note = req.note || '';

        trackChange('Nhà cung cấp', req.department, newSupName);
        trackChange('Người giao/nhận', req.requesterName, newSupPerson);
        trackChange('SĐT', req.phone || '', newSupPhone);
        trackChange('Chi tiết khí NCC', formatSupplierItemsSummary(req.items), formatSupplierItemsSummary(cleanedItems));
        trackChange('Ghi chú', req.note || '', newNote);

        req.department = newSupName;
        req.requesterName = newSupPerson;
        req.phone = newSupPhone;
        req.items = cleanedItems;
        req.quantity = cleanedItems.reduce((s, x) => s + x.inQty, 0);
        req.emptyReturn = cleanedItems.reduce((s, x) => s + x.emptyReturn, 0);
        req.note = newNote;

        afterSnap.department = req.department;
        afterSnap.requesterName = req.requesterName;
        afterSnap.phone = req.phone;
        afterSnap.items = req.items;
        afterSnap.note = req.note;
      } else {
        const newName = document.getElementById('edit-name').value.trim();
        const newPhone = document.getElementById('edit-phone').value.trim();
        const newDept = document.getElementById('edit-dept').value;
        const cleanedProd = editingProdItems
          .map((x) => ({
            gasId: x.gasId,
            fullQty: Math.min(500, Math.max(0, parseInt(x.fullQty, 10) || 0)),
            emptyReturn: Math.min(500, Math.max(0, parseInt(x.emptyReturn, 10) || 0)),
            voucherMode: x.voucherMode || 'none',
            voucherQty: Math.min(500, Math.max(0, parseInt(x.voucherQty, 10) || 0)),
            voucherNo: (x.voucherNo || '').trim().toUpperCase(),
            oldOffset: Math.min(500, Math.max(0, parseInt(x.oldOffset, 10) || 0))
          }))
          .filter((x) => x.gasId && (x.fullQty > 0 || x.emptyReturn > 0));
        const totalFull = cleanedProd.reduce((s, x) => s + x.fullQty, 0);
        const totalEmpty = cleanedProd.reduce((s, x) => s + x.emptyReturn, 0);
        const newVoucherNo = totalFull === 0 ? '' : document.getElementById('edit-voucher-no').value.trim();
        const newHasVoucher = totalFull === 0 ? null : Boolean(newVoucherNo);

        if (!newName || !newDept || !cleanedProd.length) {
          DDCStore.showToast('Vui lòng nhập đầy đủ tên, bộ phận và ít nhất 1 loại khí có số lượng > 0.', 'error');
          return;
        }

        const oldItems = getProdReqItems(req);
        beforeSnap.requesterName = req.requesterName;
        beforeSnap.phone = req.phone || '';
        beforeSnap.department = req.department;
        beforeSnap.items = oldItems;
        beforeSnap.voucherNo = req.voucherNo || '';
        beforeSnap.note = req.note || '';

        trackChange('Người đổi khí', req.requesterName, newName);
        trackChange('SĐT', req.phone || '', newPhone);
        trackChange('Bộ phận', req.department, newDept);
        trackChange('Chi tiết khí', formatProdItemsSummary(oldItems), formatProdItemsSummary(cleanedProd));
        trackChange('Số phiếu YC', req.voucherNo || '', newVoucherNo);
        trackChange('Ghi chú', req.note || '', newNote);

        const exMeta = detectProdExchangeMeta(totalFull, totalEmpty);
        req.requesterName = newName;
        req.phone = newPhone;
        req.department = newDept;
        req.gasId = cleanedProd[0].gasId;
        req.items = cleanedProd;
        req.quantity = totalFull;
        req.emptyReturn = totalEmpty;
        req.exchangeType = exMeta.code;
        req.exchangeLabel = cleanedProd.length > 1 ? `${exMeta.label} (${cleanedProd.length} loại)` : exMeta.label;
        req.hasVoucher = newHasVoucher;
        req.voucherNo = newVoucherNo;
        req.note = newNote;

        afterSnap.requesterName = req.requesterName;
        afterSnap.phone = req.phone;
        afterSnap.department = req.department;
        afterSnap.items = req.items;
        afterSnap.voucherNo = req.voucherNo;
        afterSnap.note = req.note;
      }

      if (changes.length === 0) {
        changes.push({ field: 'Kiểm tra xác nhận', before: 'Không đổi dữ liệu', after: 'Đã xác nhận đúng' });
      }

      const auditEntry = {
        id: DDCStore.nextId('AUD', state.auditLogs || []),
        requestId: req.id,
        editorName,
        editedAt: new Date().toISOString(),
        timeLabel: `${DDCStore.nowTimeHM()} ${DDCStore.formatDateVN(DDCStore.todayISO())}`,
        reason,
        before: beforeSnap,
        after: afterSnap,
        changes
      };

      req.editHistory = [auditEntry, ...(req.editHistory || [])];
      state.auditLogs = [auditEntry, ...(state.auditLogs || [])].slice(0, 200);

      const saveRes = await DDCStore.saveDB(state, 'edit_request', { noMergeOnConflict: true });
      if (!saveRes.ok) {
        if (saveRes.conflict) {
          DDCStore.showToast('Yêu cầu vừa được thủ kho khác cập nhật, vui lòng kiểm tra lại.', 'warn');
          await refresh();
          closeEditModal();
          return;
        }
        notifySaveFailure(saveRes, `chỉnh sửa ${req.id}`);
        return;
      }

      const targetId = req.id;
      closeEditModal();
      DDCStore.showToast(`Đã lưu chỉnh sửa ${targetId} & ghi nhật ký Audit Log!`, 'success');
      renderAll();

      if (andApprove) {
        await handleApproveRequest(targetId);
      }
    } finally {
      isSavingEdit = false;
      btnOnly.disabled = false;
      btnApp.disabled = false;
    }
  }

  document.getElementById('btn-save-edit-only').addEventListener('click', () => saveEditedRequest(false));
  editForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    saveEditedRequest(true);
  });

  async function handleApproveRequest(requestId, retryCount = 0) {
    if (approvingIds.has(requestId) && retryCount === 0) return;
    approvingIds.add(requestId);
    renderApprovals();

    try {
      const latest = await DDCStore.loadDB();
      state = latest.state;
      const req = (state.requests || []).find((r) => r.id === requestId);
      const alreadyHasTx = (state.transactions || []).some((t) => t.sourceRequestId === requestId);
      if (!req || req.status !== 'pending' || alreadyHasTx) {
        DDCStore.showToast(
          `⚠️ Đề nghị ${requestId} đã được thủ kho khác duyệt trước đó — hệ thống đã chặn trừ tồn lần 2!`,
          'warn'
        );
        renderAll();
        return;
      }

      const today = DDCStore.todayISO();
      const nowTime = DDCStore.nowTimeHM();
      const approverName = getManagerName();
      const isSup = req.requestType === 'supplier' && Array.isArray(req.items) && req.items.length > 0;
      let txIdSummary = '';
      let zaloPayload = null;

      if (isSup) {
        // HARD BLOCK: Không cho phép trả vỏ rỗng vượt tồn vỏ
        for (const it of req.items) {
          const g = DDCStore.getGasById(state, it.gasId);
          const s = DDCStore.computeStockOnDate(state, it.gasId, today);
          const retEmpty = Math.abs(Number(it.emptyReturn || 0));
          if (retEmpty > 0 && s.closingEmpty - retEmpty < 0) {
            DDCStore.showToast(
              `⛔ Không thể duyệt! Tồn vỏ rỗng "${g.name}" chỉ còn ${s.closingEmpty} vỏ, không đủ để trả ${retEmpty} vỏ cho NCC (cấm xuất âm kho).`,
              'error'
            );
            return;
          }
        }

        const createdIds = [];
        const zaloItems = [];
        for (const it of req.items) {
          const g = DDCStore.getGasById(state, it.gasId);
          const txId = DDCStore.nextId('KHI', state.transactions || []);
          const inQty = Math.abs(Number(it.inQty || 0));
          const retEmpty = Math.abs(Number(it.emptyReturn || 0));
          const newTx = {
            id: txId,
            type: 'supplier',
            date: today,
            time: nowTime,
            unit: req.department,
            personName: req.requesterName,
            phone: req.phone || '',
            gasId: it.gasId,
            fullDelta: inQty,
            emptyDelta: -retEmpty,
            voucherStatus: 'pending',
            requestVoucherNo: req.id,
            issueVoucherNo: '',
            voucherDate: '',
            note: req.note || `Nhập NCC từ đề nghị ${req.id}`,
            sourceRequestId: req.id
          };
          state.transactions = [newTx, ...(state.transactions || [])];
          createdIds.push(txId);
          zaloItems.push({ gasName: g.name, unit: g.unit || 'chai', inQty, emptyReturn: retEmpty });
        }
        txIdSummary = createdIds.join(', ');
        zaloPayload = {
          requestType: 'supplier',
          requesterName: req.requesterName,
          phone: req.phone || '',
          department: req.department,
          supplierItems: zaloItems,
          txId: txIdSummary,
          requestId: req.id,
          timeStr: nowTime,
          dateStr: DDCStore.formatDateVN(today)
        };
      } else {
        const prodItems = getProdReqItems(req);
        // HARD BLOCK: Kiểm tra tồn kho từng loại khí trong yêu cầu trước khi trừ
        for (const it of prodItems) {
          const g = DDCStore.getGasById(state, it.gasId);
          const s = DDCStore.computeStockOnDate(state, it.gasId, today);
          if (it.fullQty > 0 && s.closingFull - it.fullQty < 0) {
            DDCStore.showToast(
              `⛔ Không thể duyệt! Tồn kho "${g.name}" chỉ còn ${s.closingFull} ${g.unit || 'chai'} đầy, không đủ để xuất ${it.fullQty}. Hệ thống không cho phép xuất âm kho!`,
              'error'
            );
            return;
          }
        }

        const createdIds = [];
        const zaloProdItems = [];
        const reqWorkerPhotos = Array.isArray(req.photos) ? [...req.photos] : [];
        if (!Array.isArray(state.vouchers)) state.vouchers = [];

        prodItems.forEach((it, idx) => {
          const g = DDCStore.getGasById(state, it.gasId);
          const txId = DDCStore.nextId('KHI', state.transactions || []);
          const isReturnOnly = it.fullQty === 0;
          const vMode = isReturnOnly ? 'none' : (it.voucherMode || (req.voucherNo ? 'new' : 'none'));
          const vNo = (it.voucherNo || req.voucherNo || '').trim().toUpperCase();
          const allocations = [];
          let txVoucherStatus = isReturnOnly ? 'completed' : 'pending';
          let issueVNo = isReturnOnly ? 'TRA-VO' : '';

          if (!isReturnOnly && vMode === 'new' && vNo) {
            const vQty = Math.max(it.fullQty, parseInt(it.voucherQty, 10) || it.fullQty);
            let oldOffset = Math.max(0, parseInt(it.oldOffset, 10) || 0);

            // Tạo hoặc ghép chung số phiếu vào Sổ phiếu yêu cầu (Hỗ trợ Scenario #4 Chung một phiếu & #5 Phiếu cấp trước)
            let vDoc = state.vouchers.find((v) => v.id === vNo);
            if (!vDoc) {
              vDoc = { id: vNo, date: today, unit: req.department, lines: {}, handedOverAt: null, handedOverBy: null };
              state.vouchers.unshift(vDoc);
            }
            vDoc.lines[it.gasId] = Math.max(Number(vDoc.lines[it.gasId] || 0), vQty);

            // Scenario #6: Bù cho nợ phiếu lần trước của cùng đơn vị + loại khí (không trừ tồn thêm!)
            if (oldOffset > 0) {
              const oldDebtTxs = (state.transactions || [])
                .filter((t) => t.unit === req.department && String(t.gasId) === String(it.gasId) && DDCStore.getTxDebt(t) > 0)
                .reverse();
              for (const ot of oldDebtTxs) {
                if (oldOffset <= 0) break;
                const d = DDCStore.getTxDebt(ot);
                const part = Math.min(oldOffset, d);
                if (part > 0) {
                  if (!Array.isArray(ot.allocations)) ot.allocations = [];
                  ot.allocations.push({ voucherId: vNo, qty: part });
                  ot.issueVoucherNo = ot.allocations.map((a) => `${a.voucherId}×${a.qty}`).join(', ');
                  if (DDCStore.getTxDebt(ot) === 0) {
                    ot.voucherStatus = 'completed';
                    ot.voucherDate = today;
                  }
                  oldOffset -= part;
                }
              }
            }

            const leftOnDoc = DDCStore.getVoucherLeft(state, vDoc, it.gasId);
            const take = Math.min(it.fullQty, leftOnDoc);
            if (take > 0) {
              allocations.push({ voucherId: vNo, qty: take });
              issueVNo = `${vNo}×${take}`;
              if (take >= it.fullQty) txVoucherStatus = 'completed';
            }
          } else if (!isReturnOnly && vMode !== 'none' && vMode !== 'new') {
            // Scenario #5 & #8: Dùng phiếu có sẵn (cấp tiếp / lấy vượt phần còn lại thì phần dư tự ghi nợ!)
            const vDoc = state.vouchers.find((v) => v.id === vMode);
            if (vDoc) {
              const leftOnDoc = DDCStore.getVoucherLeft(state, vDoc, it.gasId);
              const take = Math.min(it.fullQty, leftOnDoc);
              if (take > 0) {
                allocations.push({ voucherId: vDoc.id, qty: take });
                issueVNo = `${vDoc.id}×${take}`;
                if (take >= it.fullQty) txVoucherStatus = 'completed';
              }
            }
          }

          const newTx = {
            id: txId,
            type: 'issue',
            date: today,
            time: nowTime,
            unit: req.department,
            personName: req.requesterName,
            phone: req.phone || '',
            gasId: it.gasId,
            fullDelta: -it.fullQty,
            emptyDelta: it.emptyReturn,
            voucherStatus: txVoucherStatus,
            allocations,
            requestVoucherNo: vNo || req.id,
            issueVoucherNo: issueVNo,
            voucherDate: txVoucherStatus === 'completed' ? today : '',
            workerPhotos: idx === 0 ? reqWorkerPhotos : [],
            photos: idx === 0 ? reqWorkerPhotos : [],
            photosSavedAt: idx === 0 && reqWorkerPhotos.length ? (req.photosSavedAt || new Date().toISOString()) : null,
            note: req.note || `Duyệt từ đề nghị ${req.id}`,
            sourceRequestId: req.id
          };
          state.transactions = [newTx, ...(state.transactions || [])];
          createdIds.push(txId);
          zaloProdItems.push({ gasName: g.name, unit: g.unit || 'chai', fullQty: it.fullQty, emptyReturn: it.emptyReturn });
        });
        txIdSummary = createdIds.join(', ');
        zaloPayload = {
          requestType: 'production',
          requesterName: req.requesterName,
          phone: req.phone || '',
          department: req.department,
          productionItems: zaloProdItems,
          exchangeLabel: req.exchangeLabel || '',
          hasVoucher: req.hasVoucher,
          voucherNo: req.voucherNo || '',
          isPreCreatedVoucher: Boolean(req.isPreCreatedVoucher),
          photoCount: Array.isArray(req.photos) ? req.photos.length : 0,
          txId: txIdSummary,
          requestId: req.id,
          timeStr: nowTime,
          dateStr: DDCStore.formatDateVN(today)
        };
      }

      // Mark approved & SAVE ATOMICALLY FIRST with noMergeOnConflict:true
      // -> Nếu 2 thủ kho bấm duyệt cùng lúc, chỉ 1 người ghi thành công và trừ tồn 1 lần!
      req.status = 'approved';
      req.approvedAt = new Date().toISOString();
      req.approvedBy = approverName;
      req.transactionId = txIdSummary;

      const saveRes = await DDCStore.saveDB(state, 'approve_request', { noMergeOnConflict: true });
      if (!saveRes.ok) {
        if (saveRes.conflict) {
          const fresh = saveRes.serverState || (await DDCStore.loadDB()).state;
          state = fresh;
          const freshReq = (fresh.requests || []).find((r) => r.id === requestId);
          const freshHasTx = (fresh.transactions || []).some((t) => t.sourceRequestId === requestId);
          if (!freshReq || freshReq.status !== 'pending' || freshHasTx) {
            DDCStore.showToast(
              `⚠️ Đề nghị ${requestId} vừa được thủ kho khác duyệt trước đó — hệ thống đã chặn trừ tồn lần 2!`,
              'warn'
            );
            return;
          }
          // Unrelated concurrent update (e.g. another request added) -> retry once safely
          if (retryCount < 1) {
            return await handleApproveRequest(requestId, retryCount + 1);
          }
        }
        notifySaveFailure(saveRes, `duyệt ${req.id}`);
        return;
      }

      // Chỉ bắn Bot Zalo SAU KHI trừ tồn & lưu duyệt thành công (không bắn trùng!)
      const zaloLog = await DDCStore.dispatchZaloNotification(state, zaloPayload);
      req.zaloStatus = zaloLog.status;
      await DDCStore.saveDB(state, 'zalo_log_update');

      if (zaloLog.status === 'sent') {
        DDCStore.showToast(`Đã duyệt ${req.id} (${txIdSummary}) & Bot Zalo đã báo lên Group!`, 'zalo');
      } else if (zaloLog.status === 'simulated') {
        DDCStore.showToast(`Đã duyệt ${req.id} (${txIdSummary}) & tạo tin nhắn Bot Zalo (Mô phỏng).`, 'zalo');
      } else if (zaloLog.status === 'error') {
        DDCStore.showToast(`Đã duyệt ${req.id}, nhưng gửi Zalo lỗi: ${zaloLog.detail}`, 'warn');
      } else {
        DDCStore.showToast(`Đã duyệt & cập nhật kho ${req.id} (${txIdSummary}).`, 'success');
      }
    } finally {
      approvingIds.delete(requestId);
      renderAll();
    }
  }

  async function handleRejectRequest(requestId) {
    const reason = window.prompt('Nhập lý do từ chối đề nghị (có thể để trống):', 'Tạm hết khí / Chờ bổ sung');
    if (reason === null) return;

    const latest = await DDCStore.loadDB();
    state = latest.state;
    const req = (state.requests || []).find((r) => r.id === requestId);
    if (!req || req.status !== 'pending') return;

    req.status = 'rejected';
    req.rejectReason = reason.trim() || 'Kho từ chối đề nghị';
    const saveRes = await DDCStore.saveDB(state, 'reject_request');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, `từ chối ${req.id}`);
    } else {
      DDCStore.showToast(`Đã từ chối đề nghị ${req.id}.`, 'warn');
    }
    renderAll();
  }

  /* ================= TRANSACTIONS TAB ================= */
  function renderTransactionsFormOptions() {
    const depts = state.departments || [];
    const gases = state.gases || [];
    const gasIds = gases.map((g) => g.id);

    const unitSel = document.getElementById('tx-unit-select');
    const unitSig = JSON.stringify(depts);
    if (unitSel.dataset.optionsSig !== unitSig && document.activeElement !== unitSel) {
      const prevUnit = unitSel.value;
      unitSel.innerHTML = depts
        .map((d) => `<option value="${DDCStore.escapeHTML(d)}">${DDCStore.escapeHTML(d)}</option>`)
        .join('');
      unitSel.dataset.optionsSig = unitSig;
      if (prevUnit && depts.includes(prevUnit)) {
        unitSel.value = prevUnit;
      } else if (depts.length > 0) {
        unitSel.value = depts[0];
      }
    }

    const gasSel = document.getElementById('tx-gas');
    const gasSig = JSON.stringify(gases.map((g) => [g.id, g.name]));
    if (gasSel.dataset.optionsSig !== gasSig && document.activeElement !== gasSel) {
      const prevGas = gasSel.value;
      gasSel.innerHTML = gases
        .map((g) => `<option value="${DDCStore.escapeHTML(g.id)}">${DDCStore.escapeHTML(g.name)}</option>`)
        .join('');
      gasSel.dataset.optionsSig = gasSig;
      if (prevGas && gasIds.includes(prevGas)) {
        gasSel.value = prevGas;
      } else if (gasIds.length > 0) {
        gasSel.value = gasIds[0];
      } else {
        gasSel.value = '';
      }
    }

    const filterGas = document.getElementById('tx-filter-gas');
    const filterSig = JSON.stringify(gases.map((g) => [g.id, g.shortName || g.name]));
    if (filterGas.dataset.optionsSig !== filterSig && document.activeElement !== filterGas) {
      const prevFilter = filterGas.value;
      filterGas.innerHTML =
        '<option value="">Tất cả loại khí</option>' +
        gases
          .map((g) => `<option value="${DDCStore.escapeHTML(g.id)}">${DDCStore.escapeHTML(g.shortName || g.name)}</option>`)
          .join('');
      filterGas.dataset.optionsSig = filterSig;
      filterGas.value = prevFilter && gasIds.includes(prevFilter) ? prevFilter : '';
    }
  }

  function renderTransactionsTable() {
    const q = (document.getElementById('tx-search').value || '').trim().toLowerCase();
    const gasFilter = document.getElementById('tx-filter-gas').value;

    const rows = (state.transactions || []).filter((tx) => {
      if (gasFilter && tx.gasId !== gasFilter) return false;
      if (!q) return true;
      const gas = DDCStore.getGasById(state, tx.gasId);
      return `${tx.id} ${tx.unit} ${tx.personName} ${gas.name} ${tx.note || ''}`.toLowerCase().includes(q);
    });

    const tbody = document.getElementById('tx-history-body');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-state">Chưa có giao dịch nào phù hợp.</td></tr>';
      return;
    }

    tbody.innerHTML = rows
      .map((tx) => {
        const gas = DDCStore.getGasById(state, tx.gasId);
        const fullTxt = tx.fullDelta > 0 ? `+${tx.fullDelta}` : `${tx.fullDelta}`;
        const emptyTxt = tx.emptyDelta > 0 ? `+${tx.emptyDelta}` : `${tx.emptyDelta}`;
        const fullColor = tx.fullDelta > 0 ? 'var(--ok)' : tx.fullDelta < 0 ? 'var(--ddc-red)' : 'var(--text-muted)';
        return `
          <tr class="tabular">
            <td>
              <strong>${DDCStore.escapeHTML(tx.id)}</strong><br/>
              <span class="text-sm text-muted">${DDCStore.escapeHTML(DDCStore.formatDateVN(tx.date))} ${DDCStore.escapeHTML(tx.time || '')}</span>
            </td>
            <td>${tx.type === 'supplier' ? '<span class="badge badge-zalo">NCC</span>' : '<span class="badge badge-neutral">Sản xuất</span>'}</td>
            <td>
              <strong>${DDCStore.escapeHTML(tx.unit)}</strong><br/>
              <span class="text-sm text-muted">${DDCStore.escapeHTML(tx.personName || '—')}</span>
            </td>
            <td>${DDCStore.escapeHTML(gas.shortName || gas.name)}</td>
            <td style="font-weight:700;color:${fullColor};">${fullTxt}</td>
            <td style="font-weight:600;">${emptyTxt}</td>
            <td>
              ${tx.voucherStatus === 'completed'
                ? `<span class="badge badge-approved">Đủ phiếu (${DDCStore.escapeHTML(tx.issueVoucherNo || 'OK')})</span>`
                : '<span class="badge badge-pending">Nợ phiếu</span>'}
            </td>
          </tr>
        `;
      })
      .join('');
  }

  /* ================= VOUCHERS TAB (PARTIAL ALLOCATION + VOUCHER LEDGER) ================= */
  function renderVouchers() {
    const pendingIds = new Set(
      (state.transactions || []).filter((t) => t.voucherStatus === 'pending').map((t) => t.id)
    );
    for (const id of Array.from(selectedVoucherIds)) {
      if (!pendingIds.has(id)) selectedVoucherIds.delete(id);
    }

    const list = (state.transactions || []).filter((t) => t.voucherStatus === voucherFilter);
    const container = document.getElementById('vouchers-list');
    if (!list.length) {
      container.innerHTML = `<div class="empty-state"><strong>Không có chứng từ ${voucherFilter === 'pending' ? 'chưa hoàn tất' : 'đã hoàn tất'}</strong></div>`;
    } else {
      container.innerHTML = list
        .map((tx) => {
          const gas = DDCStore.getGasById(state, tx.gasId);
          const checked = selectedVoucherIds.has(tx.id) ? 'checked' : '';
          const debtQty = DDCStore.getTxDebt(tx);
          const allocs = Array.isArray(tx.allocations) && tx.allocations.length
            ? tx.allocations.map((a) => `${DDCStore.escapeHTML(a.voucherId)}×${a.qty}`).join(', ')
            : '';
          return `
            <div class="req-card" style="padding:12px 14px;">
              <div class="flex items-center justify-between gap-2">
                <label class="flex items-center gap-2" style="cursor:pointer;">
                  ${voucherFilter === 'pending' ? `<input type="checkbox" class="voucher-cb" value="${DDCStore.escapeHTML(tx.id)}" ${checked} />` : ''}
                  <strong>${DDCStore.escapeHTML(tx.id)}</strong> · ${DDCStore.escapeHTML(tx.unit)}
                </label>
                <span class="text-sm text-muted">${DDCStore.escapeHTML(DDCStore.formatDateVN(tx.date))}</span>
              </div>
              <div class="text-sm text-muted mt-2 tabular">
                Người nhận: <strong>${DDCStore.escapeHTML(tx.personName || '—')}</strong> ·
                ${DDCStore.escapeHTML(gas.name)} ·
                Chai đầy: <strong>${tx.fullDelta}</strong> · Vỏ: <strong>${tx.emptyDelta}</strong>
                ${voucherFilter === 'pending' && debtQty > 0 ? ` · <strong style="color:var(--warn);">Còn thiếu phiếu: ${debtQty}</strong>` : ''}
                ${allocs ? ` · Đã ghép: <strong>${allocs}</strong>` : (tx.issueVoucherNo ? ` · Phiếu kho: <strong>${DDCStore.escapeHTML(tx.issueVoucherNo)}</strong>` : '')}
              </div>
            </div>
          `;
        })
        .join('');

      container.querySelectorAll('.voucher-cb').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) selectedVoucherIds.add(cb.value);
          else selectedVoucherIds.delete(cb.value);
          updateVoucherSelectionSummary(true);
        });
      });
    }
    updateVoucherSelectionSummary(false);
    renderVoucherLedger();
  }

  function updateVoucherSelectionSummary(autoFillQty = false) {
    const el = document.getElementById('voucher-selected-summary');
    const qtyInput = document.getElementById('v-qty');
    const previewEl = document.getElementById('v-match-preview');
    const saveBtn = document.getElementById('btn-save-voucher');
    const matched = (state.transactions || []).filter((t) => selectedVoucherIds.has(t.id) && t.voucherStatus === 'pending');
    const totalDebt = matched.reduce((s, t) => s + (DDCStore.getTxDebt(t) || Math.abs(Number(t.fullDelta || 0))), 0);

    el.textContent = matched.length > 0 ? `Đã chọn ${matched.length} lượt · Tổng thiếu: ${totalDebt}` : 'Chưa chọn giao dịch nào';
    el.className = matched.length > 0 ? 'badge badge-approved' : 'badge badge-neutral';

    if (qtyInput && autoFillQty) {
      qtyInput.value = totalDebt > 0 ? totalDebt : '';
    }
    const typedQty = qtyInput ? parseInt(qtyInput.value, 10) : totalDebt;
    if (previewEl) {
      if (!matched.length) {
        previewEl.innerHTML = '';
      } else if (typedQty > 0 && typedQty < totalDebt) {
        previewEl.innerHTML = `<div class="badge badge-pending">Lưu phiếu một phần: ghép ${typedQty}/${totalDebt} (còn thiếu ${totalDebt - typedQty})</div>`;
      } else if (typedQty > totalDebt) {
        previewEl.innerHTML = `<div class="badge badge-rejected">Số lượng phiếu (${typedQty}) vượt quá tổng thiếu (${totalDebt})</div>`;
      } else {
        previewEl.innerHTML = `<div class="badge badge-approved">Đủ phiếu cho toàn bộ ${matched.length} lượt đã chọn</div>`;
      }
    }
    if (saveBtn) {
      saveBtn.textContent = matched.length && typedQty > 0 && typedQty < totalDebt
        ? 'Lưu phiếu một phần'
        : 'Hoàn tất chứng từ đã chọn';
    }
  }

  function renderVoucherLedger() {
    const vouchers = state.vouchers || [];
    const countEl = document.getElementById('voucher-ledger-count');
    const bodyEl = document.getElementById('voucher-ledger-body');
    if (countEl) countEl.textContent = `${vouchers.length} phiếu`;
    if (!bodyEl) return;
    if (!vouchers.length) {
      bodyEl.innerHTML = '<div class="empty-state"><strong>Chưa có phiếu yêu cầu trong sổ</strong>Khi duyệt phiếu mới hoặc ghép nợ phiếu, sổ phiếu sẽ tự động theo dõi tiến độ tại đây.</div>';
      return;
    }

    bodyEl.innerHTML = vouchers
      .map((v) => {
        const hasRem = DDCStore.voucherHasRemaining(state, v);
        const statusBadge = v.handedOverAt
          ? `<span class="badge badge-approved">✓ Đã bàn giao (${DDCStore.escapeHTML(v.handedOverAt)})</span>`
          : hasRem
          ? '<span class="badge badge-pending">Chưa cấp hết</span>'
          : '<span class="badge badge-zalo">Chờ bàn giao nhập liệu</span>';

        const linesHtml = Object.entries(v.lines || {})
          .map(([gId, cap]) => {
            const g = DDCStore.getGasById(state, gId);
            const usedQty = DDCStore.getVoucherUsed(state, v.id, gId);
            const leftQty = Math.max(0, Number(cap || 0) - usedQty);
            const pct = cap > 0 ? Math.min(100, Math.round((usedQty * 100) / cap)) : 100;
            return `
              <div class="mb-2">
                <div class="flex justify-between text-sm tabular">
                  <strong>${DDCStore.escapeHTML(g.name)}</strong>
                  <span>Trên phiếu: <strong>${cap}</strong> · Đã lấy: <strong>${usedQty}</strong> · Còn: <strong style="color:${leftQty > 0 ? 'var(--warn)' : 'var(--ok)'};">${leftQty}</strong></span>
                </div>
                <div style="height:6px;background:#e2e8f0;border-radius:6px;overflow:hidden;margin-top:4px;">
                  <div style="height:100%;width:${pct}%;background:${leftQty > 0 ? 'var(--ddc-zalo)' : 'var(--ok)'};"></div>
                </div>
              </div>
            `;
          })
          .join('');

        return `
          <div class="req-card" style="padding:14px 16px;">
            <div class="flex items-center justify-between gap-2 mb-2" style="flex-wrap:wrap;">
              <div>
                <strong>${DDCStore.escapeHTML(v.id)}</strong>
                <span class="text-sm text-muted"> · ${DDCStore.escapeHTML(v.unit || '')} · ${DDCStore.escapeHTML(DDCStore.formatDateVN(v.date))}</span>
              </div>
              ${statusBadge}
            </div>
            ${linesHtml}
            ${!hasRem && !v.handedOverAt ? `<div class="mt-2"><button type="button" class="btn btn-primary btn-sm btn-handover-voucher" data-vid="${DDCStore.escapeHTML(v.id)}">✓ Xác nhận bàn giao nhập liệu</button></div>` : ''}
          </div>
        `;
      })
      .join('');

    bodyEl.querySelectorAll('.btn-handover-voucher').forEach((b) => {
      b.addEventListener('click', async () => {
        const latest = await DDCStore.loadDB();
        state = latest.state;
        const vDoc = (state.vouchers || []).find((x) => x.id === b.dataset.vid);
        if (!vDoc || vDoc.handedOverAt) return;
        vDoc.handedOverAt = `${DDCStore.nowTimeHM()} ${DDCStore.formatDateVN(DDCStore.todayISO())}`;
        vDoc.handedOverBy = getManagerName();
        const saveRes = await DDCStore.saveDB(state, 'voucher_handover');
        if (!saveRes.ok) {
          notifySaveFailure(saveRes, `bàn giao ${vDoc.id}`);
          return;
        }
        DDCStore.showToast(`Đã xác nhận bàn giao nhập liệu phiếu ${vDoc.id}!`, 'success');
        renderAll();
      });
    });
  }

  const vQtyEl = document.getElementById('v-qty');
  if (vQtyEl) vQtyEl.addEventListener('input', () => updateVoucherSelectionSummary(false));

  /* ================= REPORTS & CONFIG TAB ================= */
  function renderReportsAndConfig() {
    document.getElementById('report-date-label').textContent = `Ngày báo cáo: ${DDCStore.formatDateVN(activeDate)}`;
    const tbody = document.getElementById('report-table-body');
    tbody.innerHTML = (state.gases || [])
      .map((g) => {
        const s = DDCStore.computeStockOnDate(state, g.id, activeDate);
        return `
          <tr class="tabular">
            <td><strong>${DDCStore.escapeHTML(g.name)}</strong></td>
            <td>${s.openingFull} / ${s.openingEmpty}</td>
            <td style="color:var(--ok);font-weight:600;">+${s.inFull}</td>
            <td style="color:var(--ddc-red);font-weight:600;">−${s.outFull}</td>
            <td>+${s.inEmpty}</td>
            <td>−${s.outEmpty}</td>
            <td><strong>${s.closingFull} / ${s.closingEmpty}</strong></td>
            <td>${s.pendingVouchers}</td>
          </tr>
        `;
      })
      .join('');

    // Zalo Config form (preserve unsaved edits across 4s auto-refresh)
    populateZaloConfigForm(false);

    // 1. Tổng hợp thiếu phiếu cuối ngày (Web = Có · Nhóm Zalo = Có)
    const missingSummary = computeMissingVoucherSummary(activeDate);
    const missingBody = document.getElementById('missing-voucher-summary-body');
    if (missingBody) {
      if (!missingSummary.groups.length) {
        missingBody.innerHTML = '<div class="badge badge-approved">✅ Không còn giao dịch nào thiếu phiếu!</div>';
      } else {
        missingBody.innerHTML = `
          <div class="text-sm mb-2">Tổng cộng: <strong style="color:var(--warn);">${missingSummary.totalCount} lượt</strong> chưa đủ phiếu xuất/nhập kho:</div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${missingSummary.groups
              .map(
                (g) =>
                  `<div class="text-sm tabular" style="padding:7px 10px;background:var(--bg-subtle);border-radius:8px;border:1px solid var(--border);">
                    <strong>${DDCStore.escapeHTML(g.unit)}</strong> — ${DDCStore.escapeHTML(g.gasName)}:
                    <strong>${g.count} lượt</strong> (${g.totalQty} ${DDCStore.escapeHTML(g.unitLabel || 'chai')})
                  </div>`
              )
              .join('')}
          </div>
        `;
      }
    }

    // 2. Cảnh báo tồn kho cuối ngày (Web = Có · Nhóm Zalo = Không)
    const eodLowBody = document.getElementById('eod-low-stock-body');
    if (eodLowBody) {
      const alerts = (state.gases || []).map((g) => {
        const s = DDCStore.computeStockOnDate(state, g.id, activeDate);
        const minThr = Number.isFinite(Number(g.minStock)) ? Number(g.minStock) : 10;
        return { gas: g, stock: s, minThr, isLow: s.closingFull <= minThr };
      });
      const lowOnes = alerts.filter((a) => a.isLow);
      if (!lowOnes.length) {
        eodLowBody.innerHTML = '<div class="badge badge-approved">✅ Tất cả loại khí đều trên ngưỡng an toàn cuối ngày.</div>';
      } else {
        eodLowBody.innerHTML = lowOnes
          .map(
            (a) => `
            <div class="text-sm tabular" style="padding:8px 10px;margin-bottom:6px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#991b1b;">
              ⚠️ <strong>${DDCStore.escapeHTML(a.gas.name)}</strong>: Tồn cuối ngày còn <strong>${a.stock.closingFull} ${DDCStore.escapeHTML(a.gas.unit || 'chai')}</strong> (ngưỡng cảnh báo ≤ ${a.minThr}). Cần đặt bổ sung từ NCC.
            </div>`
          )
          .join('');
      }
    }

    // Chi tiết nhập - xuất trong ngày
    const dailyTxs = (state.transactions || []).filter((tx) => tx.date === activeDate);
    const dailyCountEl = document.getElementById('daily-detail-count');
    if (dailyCountEl) dailyCountEl.textContent = `${dailyTxs.length} lượt`;
    const dailyBody = document.getElementById('daily-detail-body');
    if (dailyBody) {
      if (!dailyTxs.length) {
        dailyBody.innerHTML = '<tr><td colspan="7" class="empty-state">Chưa có giao dịch nhập – xuất nào trong ngày này.</td></tr>';
      } else {
        dailyBody.innerHTML = dailyTxs
          .map((tx) => {
            const g = DDCStore.getGasById(state, tx.gasId);
            const fullTxt = tx.fullDelta > 0 ? `+${tx.fullDelta}` : `${tx.fullDelta}`;
            const emptyTxt = tx.emptyDelta > 0 ? `+${tx.emptyDelta}` : `${tx.emptyDelta}`;
            const fullColor = tx.fullDelta > 0 ? 'var(--ok)' : tx.fullDelta < 0 ? 'var(--ddc-red)' : 'var(--text-muted)';
            const typeBadge =
              tx.type === 'supplier'
                ? '<span class="badge badge-zalo">Nhập NCC</span>'
                : tx.type === 'adjustment'
                ? '<span class="badge badge-pending">Điều chỉnh</span>'
                : '<span class="badge badge-neutral">Sản xuất</span>';
            const photos = Array.isArray(tx.photos) ? tx.photos : [];
            const photoBtn = photos.length
              ? `<button type="button" class="btn btn-outline btn-sm btn-view-tx-photos" data-txid="${DDCStore.escapeHTML(tx.id)}">📷 ${photos.length} ảnh</button>`
              : '';
            return `
              <tr class="tabular">
                <td><strong>${DDCStore.escapeHTML(tx.id)}</strong><br/><span class="text-sm text-muted">${DDCStore.escapeHTML(tx.time || '')}</span></td>
                <td>${typeBadge}</td>
                <td><strong>${DDCStore.escapeHTML(tx.unit)}</strong><br/><span class="text-sm text-muted">${DDCStore.escapeHTML(tx.personName || '—')}</span></td>
                <td>${DDCStore.escapeHTML(g.shortName || g.name)}</td>
                <td style="font-weight:700;color:${fullColor};">${fullTxt}</td>
                <td style="font-weight:600;">${emptyTxt}</td>
                <td>
                  ${tx.issueVoucherNo ? `<strong>${DDCStore.escapeHTML(tx.issueVoucherNo)}</strong>` : (tx.requestVoucherNo ? DDCStore.escapeHTML(tx.requestVoucherNo) : '—')}
                  ${photoBtn ? `<div class="mt-2">${photoBtn}</div>` : ''}
                </td>
              </tr>
            `;
          })
          .join('');
        dailyBody.querySelectorAll('.btn-view-tx-photos').forEach((b) => {
          b.addEventListener('click', () => {
            const tx = (state.transactions || []).find((x) => x.id === b.dataset.txid);
            const list = (tx && (tx.supplierPhotos || tx.workerPhotos || tx.photos)) || [];
            if (list.length) openMgrLightbox(DDCStore.getPhotoThumbUrl(list[0]));
          });
        });
      }
    }

    // Chỉnh sửa tay / Kiểm đếm cuối ngày (không ghi đè khi người dùng đang gõ)
    const eodSection = document.getElementById('eod-adjust-section');
    const eodBody = document.getElementById('eod-adjust-body');
    if (eodBody && (!eodSection || !eodSection.contains(document.activeElement))) {
      eodBody.innerHTML = (state.gases || [])
        .map((g) => {
          const s = DDCStore.computeStockOnDate(state, g.id, activeDate);
          return `
            <tr class="tabular" data-eod-gas="${DDCStore.escapeHTML(g.id)}" data-book-full="${s.closingFull}" data-book-empty="${s.closingEmpty}">
              <td><strong>${DDCStore.escapeHTML(g.name)}</strong></td>
              <td>${s.closingFull} / ${s.closingEmpty}</td>
              <td><input type="number" min="0" value="${s.closingFull}" class="form-control tabular eod-full-in" style="width:92px;padding:6px 8px;" /></td>
              <td><input type="number" min="0" value="${s.closingEmpty}" class="form-control tabular eod-empty-in" style="width:92px;padding:6px 8px;" /></td>
              <td class="eod-diff-cell text-muted">0 / 0</td>
            </tr>
          `;
        })
        .join('');
      eodBody.querySelectorAll('tr[data-eod-gas]').forEach((tr) => {
        const bf = parseInt(tr.dataset.bookFull, 10) || 0;
        const be = parseInt(tr.dataset.bookEmpty, 10) || 0;
        const fIn = tr.querySelector('.eod-full-in');
        const eIn = tr.querySelector('.eod-empty-in');
        const diffCell = tr.querySelector('.eod-diff-cell');
        const updateDiff = () => {
          const df = (parseInt(fIn.value, 10) || 0) - bf;
          const de = (parseInt(eIn.value, 10) || 0) - be;
          diffCell.textContent = `${df > 0 ? '+' + df : df} / ${de > 0 ? '+' + de : de}`;
          diffCell.style.color = df !== 0 || de !== 0 ? 'var(--ddc-red)' : 'var(--ok)';
          diffCell.style.fontWeight = df !== 0 || de !== 0 ? '700' : '500';
        };
        fIn.addEventListener('input', updateDiff);
        eIn.addEventListener('input', updateDiff);
      });
    }

    // Render Audit Log table
    const auditLogs = state.auditLogs || [];
    const auditCountEl = document.getElementById('audit-log-count');
    if (auditCountEl) auditCountEl.textContent = `${auditLogs.length} lượt sửa`;
    const auditBody = document.getElementById('audit-log-body');
    if (auditBody) {
      if (!auditLogs.length) {
        auditBody.innerHTML = '<tr><td colspan="4" class="empty-state">Chưa có lượt chỉnh sửa yêu cầu nào.</td></tr>';
      } else {
        auditBody.innerHTML = auditLogs
          .slice(0, 50)
          .map(
            (a) => `
            <tr>
              <td class="tabular">
                <strong>${DDCStore.escapeHTML(a.requestId || a.id)}</strong><br/>
                <span class="text-sm text-muted">${DDCStore.escapeHTML(a.timeLabel || '')}</span>
              </td>
              <td><strong>${DDCStore.escapeHTML(a.editorName || '—')}</strong></td>
              <td>${DDCStore.escapeHTML(a.reason || '—')}</td>
              <td class="text-sm">
                ${(a.changes || [])
                  .map(
                    (c) =>
                      `• ${DDCStore.escapeHTML(c.field)}: <span class="diff-old">${DDCStore.escapeHTML(c.before)}</span> → <span class="diff-new">${DDCStore.escapeHTML(c.after)}</span>`
                  )
                  .join('<br/>')}
              </td>
            </tr>`
          )
          .join('');
      }
    }

    // Catalogs
    const deptWrap = document.getElementById('catalog-depts');
    deptWrap.innerHTML = (state.departments || [])
      .map(
        (d) => `
          <span class="catalog-chip">
            ${DDCStore.escapeHTML(d)}
            <button type="button" data-del-dept="${DDCStore.escapeHTML(d)}" title="Xóa">×</button>
          </span>
        `
      )
      .join('');
    deptWrap.querySelectorAll('[data-del-dept]').forEach((b) => {
      b.addEventListener('click', async () => {
        const deptName = b.dataset.delDept;
        if (!window.confirm(`Xóa bộ phận "${deptName}" khỏi danh mục?`)) return;

        const latest = await DDCStore.loadDB();
        state = latest.state;
        if ((state.departments || []).length <= 1) {
          DDCStore.showToast('Phải giữ lại ít nhất 1 bộ phận.', 'warn');
          renderAll();
          return;
        }
        state.departments = (state.departments || []).filter((x) => x !== deptName);
        const saveRes = await DDCStore.saveDB(state, 'catalog');
        if (!saveRes.ok) {
          notifySaveFailure(saveRes, `xóa bộ phận "${deptName}"`);
        } else {
          DDCStore.showToast(`Đã xóa bộ phận "${deptName}".`, 'success');
        }
        renderAll();
      });
    });

    const gasWrap = document.getElementById('catalog-gases');
    gasWrap.innerHTML = (state.gases || [])
      .map(
        (g) => `
          <span class="catalog-chip">
            ${DDCStore.escapeHTML(g.name)} (${DDCStore.escapeHTML(g.unit || 'chai')})
            <button type="button" data-del-gas="${DDCStore.escapeHTML(g.id)}" title="Xóa">×</button>
          </span>
        `
      )
      .join('');
    gasWrap.querySelectorAll('[data-del-gas]').forEach((b) => {
      b.addEventListener('click', async () => {
        const gasId = b.dataset.delGas;
        const latest = await DDCStore.loadDB();
        state = latest.state;

        if ((state.gases || []).length <= 1) {
          DDCStore.showToast('Phải giữ lại ít nhất 1 loại khí.', 'warn');
          renderAll();
          return;
        }
        const gasObj = (state.gases || []).find((x) => x.id === gasId);
        if (!gasObj) {
          renderAll();
          return;
        }

        const isReferenced =
          (state.requests || []).some((r) => r.gasId === gasId) ||
          (state.transactions || []).some((t) => t.gasId === gasId);
        if (isReferenced) {
          DDCStore.showToast(
            `Không thể xóa "${gasObj.name}" vì đang được tham chiếu trong đề nghị hoặc lịch sử giao nhận.`,
            'error'
          );
          return;
        }

        if (!window.confirm(`Xóa loại khí "${gasObj.name}" khỏi danh mục?`)) return;

        state.gases = (state.gases || []).filter((x) => x.id !== gasId);
        const saveRes = await DDCStore.saveDB(state, 'catalog');
        if (!saveRes.ok) {
          notifySaveFailure(saveRes, `xóa loại khí "${gasObj.name}"`);
        } else {
          DDCStore.showToast(`Đã xóa loại khí "${gasObj.name}".`, 'success');
        }
        renderAll();
      });
    });
  }

  function populateZaloConfigForm(force = false) {
    const section = document.getElementById('zalo-config-section');
    if (!force && zaloConfigInitialized) {
      if (zaloConfigDirty || (section && section.contains(document.activeElement))) {
        return;
      }
    }
    const cfg = state.zaloConfig || {};
    document.getElementById('cfg-zalo-enabled').checked = Boolean(cfg.enabled);
    document.getElementById('cfg-zalo-mode').value = cfg.mode || 'simulate';
    document.getElementById('cfg-zalo-group-name').value = cfg.groupName || '';
    document.getElementById('cfg-webhook-url').value = cfg.webhookUrl || '';
    document.getElementById('cfg-webhook-token').value = cfg.webhookToken || '';
    document.getElementById('cfg-oa-token').value = cfg.oaAccessToken || '';
    document.getElementById('cfg-oa-group-id').value = cfg.oaGroupId || '';
    toggleZaloModeFields(cfg.mode || 'simulate');
    zaloConfigInitialized = true;
    zaloConfigDirty = false;
  }

  function readZaloConfigInputs() {
    return {
      enabled: document.getElementById('cfg-zalo-enabled').checked,
      mode: document.getElementById('cfg-zalo-mode').value,
      groupName: document.getElementById('cfg-zalo-group-name').value.trim() || 'GROUP KHO KHÍ — ĐẠI DŨNG SHIPYARD',
      webhookUrl: document.getElementById('cfg-webhook-url').value.trim(),
      webhookToken: document.getElementById('cfg-webhook-token').value.trim(),
      oaAccessToken: document.getElementById('cfg-oa-token').value.trim(),
      oaGroupId: document.getElementById('cfg-oa-group-id').value.trim()
    };
  }

  function toggleZaloModeFields(mode) {
    const isWebhook = mode === 'webhook';
    const isOA = mode === 'zalo_oa';
    document.querySelectorAll('.zalo-mode-webhook').forEach((el) => {
      el.style.display = isWebhook ? 'flex' : 'none';
    });
    document.querySelectorAll('.zalo-mode-oa').forEach((el) => {
      el.style.display = isOA ? 'flex' : 'none';
    });
    document.getElementById('cfg-webhook-url').disabled = !isWebhook;
    document.getElementById('cfg-webhook-token').disabled = !isWebhook;
    document.getElementById('cfg-oa-token').disabled = !isOA;
    document.getElementById('cfg-oa-group-id').disabled = !isOA;
  }

  function renderAll() {
    if (!state) return;
    renderBadges();
    renderOverview();
    renderApprovals();
    renderTransactionsFormOptions();
    renderTransactionsTable();
    renderVouchers();
    renderReportsAndConfig();
  }

  /* ================= EVENT LISTENERS ================= */
  document.querySelectorAll('#req-filter-pills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      reqFilter = btn.dataset.filter;
      document.querySelectorAll('#req-filter-pills .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderApprovals();
    });
  });

  document.getElementById('req-search').addEventListener('input', renderApprovals);

  document.querySelectorAll('#voucher-filter-pills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      voucherFilter = btn.dataset.vfilter;
      selectedVoucherIds.clear();
      document.querySelectorAll('#voucher-filter-pills .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderVouchers();
    });
  });

  function computeMissingVoucherSummary(dateISO) {
    const pendingTxs = (state.transactions || []).filter(
      (tx) => tx && tx.voucherStatus === 'pending' && tx.type !== 'internal_extra' && (!dateISO || tx.date <= dateISO)
    );
    const map = new Map();
    for (const tx of pendingTxs) {
      const g = DDCStore.getGasById(state, tx.gasId);
      const key = `${tx.unit}::${tx.gasId}`;
      const qty = Math.abs(Number(tx.fullDelta || 0));
      if (!map.has(key)) {
        map.set(key, {
          unit: tx.unit || '—',
          gasName: g.shortName || g.name,
          unitLabel: g.unit || 'chai',
          count: 0,
          totalQty: 0
        });
      }
      const row = map.get(key);
      row.count += 1;
      row.totalQty += qty;
    }
    return {
      totalCount: pendingTxs.length,
      groups: Array.from(map.values())
    };
  }

  const btnSendMissingZalo = document.getElementById('btn-send-zalo-missing-vouchers');
  if (btnSendMissingZalo) {
    btnSendMissingZalo.addEventListener('click', async () => {
      btnSendMissingZalo.disabled = true;
      try {
        const latest = await DDCStore.loadDB();
        state = latest.state;
        const summary = computeMissingVoucherSummary(activeDate);
        const log = await DDCStore.dispatchZaloNotification(state, {
          requestType: 'missing_voucher_summary',
          missingVoucherSummary: summary,
          timeStr: DDCStore.nowTimeHM(),
          dateStr: DDCStore.formatDateVN(activeDate)
        });
        await DDCStore.saveDB(state, 'zalo_missing_summary');
        if (log.status === 'error') {
          DDCStore.showToast(`Gửi tổng hợp thiếu phiếu Zalo lỗi: ${log.detail}`, 'error');
        } else {
          DDCStore.showToast(`Đã gửi Tổng hợp thiếu phiếu cuối ngày (${summary.totalCount} lượt) lên Nhóm Zalo!`, 'zalo');
        }
        renderAll();
      } finally {
        btnSendMissingZalo.disabled = false;
      }
    });
  }

  const txInternalExtraCb = document.getElementById('tx-internal-extra');
  if (txInternalExtraCb) {
    txInternalExtraCb.addEventListener('change', () => {
      const zaloCb = document.getElementById('tx-notify-zalo');
      if (txInternalExtraCb.checked) {
        zaloCb.checked = false;
        zaloCb.disabled = true;
      } else {
        zaloCb.disabled = false;
        zaloCb.checked = true;
      }
    });
  }

  /* ================= DIRECT SUPPLIER (NCC) MULTI-GAS + 40 PHOTOS ================= */
  function compressSupImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('File không phải ảnh hợp lệ.'));
        img.onload = () => {
          const MAX_W = 640;
          let w = img.width;
          let h = img.height;
          if (w > MAX_W) {
            h = Math.round((h * MAX_W) / w);
            w = MAX_W;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.55));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function renderTxSupPhotos() {
    const cnt = document.getElementById('tx-sup-photo-count');
    const grid = document.getElementById('tx-sup-photo-grid');
    if (cnt) cnt.textContent = `${txSupPhotos.length}/${MAX_SUP_PHOTOS}`;
    if (!grid) return;
    grid.innerHTML = txSupPhotos
      .map(
        (src, i) => `
        <div style="position:relative;display:inline-block;">
          <img src="${src}" alt="Ảnh NCC ${i + 1}" class="mgr-photo-thumb tx-sup-thumb" />
          <button type="button" data-rm-sup-photo="${i}" style="position:absolute;top:-5px;right:-5px;width:20px;height:20px;border-radius:50%;border:none;background:#0f172a;color:#fff;font-size:12px;cursor:pointer;">×</button>
        </div>`
      )
      .join('');
    grid.querySelectorAll('.tx-sup-thumb').forEach((img) => {
      img.addEventListener('click', () => openMgrLightbox(img.src));
    });
    grid.querySelectorAll('[data-rm-sup-photo]').forEach((b) => {
      b.addEventListener('click', () => {
        txSupPhotos.splice(parseInt(b.dataset.rmSupPhoto, 10), 1);
        renderTxSupPhotos();
      });
    });
  }

  async function handleTxSupPhotoFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      if (txSupPhotos.length >= MAX_SUP_PHOTOS) {
        DDCStore.showToast(`Tối đa ${MAX_SUP_PHOTOS} ảnh minh chứng cho 1 lần nhập khí NCC.`, 'warn');
        break;
      }
      try {
        const dataUrl = await compressSupImage(file);
        txSupPhotos.push(dataUrl);
      } catch (err) {
        DDCStore.showToast(err.message || 'Lỗi xử lý ảnh.', 'error');
      }
    }
    renderTxSupPhotos();
  }

  const txSupCam = document.getElementById('tx-sup-camera');
  const txSupGal = document.getElementById('tx-sup-gallery');
  if (txSupCam) txSupCam.addEventListener('change', async (ev) => { await handleTxSupPhotoFiles(ev.target.files); ev.target.value = ''; });
  if (txSupGal) txSupGal.addEventListener('change', async (ev) => { await handleTxSupPhotoFiles(ev.target.files); ev.target.value = ''; });

  function renderTxSupRows() {
    const wrap = document.getElementById('tx-sup-items-wrap');
    if (!wrap || !state || !state.gases || !state.gases.length) return;
    if (!txSupRows.length) {
      txSupRows = [{ gasId: state.gases[0].id, inQty: 10, emptyReturn: 0 }];
    }
    wrap.innerHTML = txSupRows
      .map((row, idx) => {
        const opts = state.gases
          .map((g) => `<option value="${DDCStore.escapeHTML(g.id)}" ${g.id === row.gasId ? 'selected' : ''}>${DDCStore.escapeHTML(g.name)} (${DDCStore.escapeHTML(g.unit || 'chai')})</option>`)
          .join('');
        return `
          <div class="sup-edit-row" style="grid-template-columns:1.5fr 1fr 1fr auto;align-items:end;" data-sidx="${idx}">
            <div class="form-group">
              <label class="form-label">Loại khí #${idx + 1}</label>
              <select class="form-control tx-sup-gas">${opts}</select>
            </div>
            <div class="form-group">
              <label class="form-label">Nhập mới (đầy)</label>
              <input type="number" min="0" max="2000" value="${row.inQty}" class="form-control tabular tx-sup-in" />
            </div>
            <div class="form-group">
              <label class="form-label">Trả vỏ rỗng NCC</label>
              <input type="number" min="0" max="2000" value="${row.emptyReturn}" class="form-control tabular tx-sup-empty" />
            </div>
            <button type="button" class="btn btn-danger-outline btn-sm tx-sup-del" ${txSupRows.length <= 1 ? 'disabled' : ''}>✕</button>
          </div>
        `;
      })
      .join('');
    wrap.querySelectorAll('[data-sidx]').forEach((el) => {
      const idx = parseInt(el.dataset.sidx, 10);
      el.querySelector('.tx-sup-gas').addEventListener('change', (ev) => { txSupRows[idx].gasId = ev.target.value; });
      el.querySelector('.tx-sup-in').addEventListener('input', (ev) => { txSupRows[idx].inQty = Math.max(0, parseInt(ev.target.value, 10) || 0); });
      el.querySelector('.tx-sup-empty').addEventListener('input', (ev) => { txSupRows[idx].emptyReturn = Math.max(0, parseInt(ev.target.value, 10) || 0); });
      el.querySelector('.tx-sup-del').addEventListener('click', () => {
        if (txSupRows.length <= 1) return;
        txSupRows.splice(idx, 1);
        renderTxSupRows();
      });
    });
  }

  const btnAddTxSupRow = document.getElementById('btn-add-tx-sup-row');
  if (btnAddTxSupRow) {
    btnAddTxSupRow.addEventListener('click', () => {
      const gases = (state && state.gases) || [];
      const used = new Set(txSupRows.map((r) => r.gasId));
      const nextGas = gases.find((g) => !used.has(g.id)) || gases[0];
      txSupRows.push({ gasId: nextGas ? nextGas.id : '', inQty: 0, emptyReturn: 0 });
      renderTxSupRows();
    });
  }

  document.querySelectorAll('#tx-mode-switch button').forEach((btn) => {
    btn.addEventListener('click', () => {
      txMode = btn.dataset.mode;
      document.querySelectorAll('#tx-mode-switch button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const isSupplier = txMode === 'supplier';
      document.getElementById('tx-unit-select').style.display = isSupplier ? 'none' : 'block';
      document.getElementById('tx-supplier-input').style.display = isSupplier ? 'block' : 'none';
      const unitLabel = document.getElementById('tx-unit-label');
      unitLabel.textContent = isSupplier ? 'Nhà cung cấp *' : 'Bộ phận / Tổ sản xuất *';
      unitLabel.setAttribute('for', isSupplier ? 'tx-supplier-input' : 'tx-unit-select');
      document.querySelectorAll('.tx-issue-only').forEach((el) => { el.style.display = isSupplier ? 'none' : 'flex'; });
      document.querySelectorAll('.tx-supplier-only').forEach((el) => { el.style.display = isSupplier ? 'flex' : 'none'; });
      document.getElementById('btn-submit-tx').textContent = isSupplier
        ? 'Lưu nhập khí NCC & Báo Bot Zalo'
        : 'Lưu giao nhận';
      if (isSupplier) renderTxSupRows();
    });
  });

  document.getElementById('tx-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (isSubmittingTx) return;

    const isSupplier = txMode === 'supplier';
    const unit = isSupplier
      ? document.getElementById('tx-supplier-input').value.trim()
      : document.getElementById('tx-unit-select').value;
    const personName = document.getElementById('tx-person').value.trim();
    const note = document.getElementById('tx-note').value.trim();
    const notifyZalo = document.getElementById('tx-notify-zalo').checked;

    const submitBtn = document.getElementById('btn-submit-tx');
    const origText = submitBtn ? submitBtn.textContent : '';

    if (isSupplier) {
      const supVoucherNo = document.getElementById('tx-sup-voucher-no').value.trim();
      const supPhone = document.getElementById('tx-sup-phone').value.trim();
      if (!unit || !personName) {
        DDCStore.showToast('Vui lòng nhập tên Nhà cung cấp và người giao/nhận.', 'error');
        return;
      }
      if (!supVoucherNo) {
        DDCStore.showToast('Vui lòng nhập Số phiếu nhập kho khi nhập khí từ NCC.', 'error');
        return;
      }
      const validRows = txSupRows
        .filter((r) => r.gasId && (Number(r.inQty) > 0 || Number(r.emptyReturn) > 0))
        .map((r) => ({
          gasId: r.gasId,
          inQty: Math.max(0, parseInt(r.inQty, 10) || 0),
          emptyReturn: Math.max(0, parseInt(r.emptyReturn, 10) || 0)
        }));
      if (!validRows.length) {
        DDCStore.showToast('Vui lòng nhập ít nhất 1 loại khí có số lượng nhập mới hoặc trả vỏ > 0.', 'error');
        return;
      }

      isSubmittingTx = true;
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Đang lưu nhập kho...'; }
      try {
        const latest = await DDCStore.loadDB();
        state = latest.state;

        // HARD BLOCK: Kiểm tra không cho âm tồn vỏ rỗng khi trả vỏ NCC
        for (const it of validRows) {
          const g = DDCStore.getGasById(state, it.gasId);
          const s = DDCStore.computeStockOnDate(state, it.gasId, activeDate);
          if (it.emptyReturn > 0 && s.closingEmpty - it.emptyReturn < 0) {
            DDCStore.showToast(
              `⛔ Không thể trả vỏ NCC! "${g.name}" chỉ còn ${s.closingEmpty} vỏ rỗng, không đủ để trả ${it.emptyReturn} vỏ.`,
              'error'
            );
            return;
          }
        }

        // Upload ảnh nhập NCC lên thư mục Google Drive "Khí" theo lô (tối đa 40 ảnh)
        let uploadedSupUrls = [];
        if (txSupPhotos.length > 0) {
          const upRes = await DDCStore.uploadPhotosToDrive(txSupPhotos, `NCC_${supVoucherNo}`, (done, total) => {
            if (submitBtn) submitBtn.textContent = `Đang tải ảnh lên Drive (${done}/${total})...`;
          });
          if (!upRes.ok) {
            DDCStore.showToast(`Lỗi tải ảnh NCC lên Google Drive: ${upRes.error}`, 'error');
            return;
          }
          uploadedSupUrls = upRes.urls || [];
        }

        if (submitBtn) submitBtn.textContent = 'Đang lưu phiếu nhập kho...';
        const nowTime = DDCStore.nowTimeHM();
        const nowIso = new Date().toISOString();
        const createdIds = [];
        const zaloItems = [];
        validRows.forEach((it, idx) => {
          const g = DDCStore.getGasById(state, it.gasId);
          const txId = DDCStore.nextId('KHI', state.transactions || []);
          const newTx = {
            id: txId,
            type: 'supplier',
            date: activeDate,
            time: nowTime,
            unit,
            personName,
            phone: supPhone,
            gasId: it.gasId,
            fullDelta: it.inQty,
            emptyDelta: -it.emptyReturn,
            voucherStatus: 'completed',
            requestVoucherNo: supVoucherNo,
            issueVoucherNo: supVoucherNo,
            voucherDate: activeDate,
            supplierPhotos: idx === 0 ? uploadedSupUrls : [],
            photos: idx === 0 ? uploadedSupUrls : [],
            photosSavedAt: idx === 0 && uploadedSupUrls.length ? nowIso : null,
            note,
            sourceRequestId: null
          };
          state.transactions = [newTx, ...(state.transactions || [])];
          createdIds.push(txId);
          zaloItems.push({ gasName: g.name, unit: g.unit || 'chai', inQty: it.inQty, emptyReturn: it.emptyReturn });
        });

        if (notifyZalo) {
          await DDCStore.dispatchZaloNotification(state, {
            requestType: 'supplier',
            requesterName: personName,
            phone: supPhone,
            department: unit,
            voucherNo: supVoucherNo,
            photoCount: txSupPhotos.length,
            supplierItems: zaloItems,
            txId: createdIds.join(', '),
            timeStr: nowTime,
            dateStr: DDCStore.formatDateVN(activeDate)
          });
        }

        const saveRes = await DDCStore.saveDB(state, 'new_tx');
        if (!saveRes.ok) {
          notifySaveFailure(saveRes, `nhập NCC ${supVoucherNo}`);
          renderAll();
          return;
        }

        document.getElementById('tx-supplier-input').value = '';
        document.getElementById('tx-person').value = '';
        document.getElementById('tx-sup-voucher-no').value = '';
        document.getElementById('tx-sup-phone').value = '';
        document.getElementById('tx-note').value = '';
        txSupPhotos = [];
        renderTxSupPhotos();
        txSupRows = state.gases[0] ? [{ gasId: state.gases[0].id, inQty: 10, emptyReturn: 0 }] : [];
        renderTxSupRows();
        DDCStore.showToast(`Đã nhập kho NCC (${supVoucherNo}) thành công & cập nhật tồn ngay!`, 'zalo');
        renderAll();
      } finally {
        isSubmittingTx = false;
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = origText; }
      }
      return;
    }

    // Chế độ xuất sản xuất trực tiếp (hoặc Cấp phát sinh ngoài tổ — lưu nội bộ, KHÔNG gửi Zalo)
    const isInternalExtra = Boolean(txInternalExtraCb && txInternalExtraCb.checked);
    const gasId = document.getElementById('tx-gas').value;
    const fullQty = Math.max(0, parseInt(document.getElementById('tx-full-qty').value, 10) || 0);
    const emptyQty = Math.max(0, parseInt(document.getElementById('tx-empty-qty').value, 10) || 0);

    if (!unit || !personName || !gasId || (fullQty === 0 && emptyQty === 0)) {
      DDCStore.showToast('Vui lòng nhập đầy đủ đơn vị, người giao/nhận, loại khí và số lượng.', 'error');
      return;
    }

    isSubmittingTx = true;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Đang lưu...'; }
    try {
      const latest = await DDCStore.loadDB();
      state = latest.state;

      const gas = DDCStore.getGasById(state, gasId);
      const stock = DDCStore.computeStockOnDate(state, gasId, activeDate);
      const fullDelta = -fullQty;
      const emptyDelta = emptyQty;
      const afterFull = stock.closingFull + fullDelta;

      if (fullQty > 0 && afterFull < 0) {
        DDCStore.showToast(
          `⛔ Không thể xuất kho! "${gas.name}" chỉ còn ${stock.closingFull} ${gas.unit || 'chai'} đầy, không đủ để xuất ${fullQty} (cấm xuất âm kho).`,
          'error'
        );
        return;
      }

      const txId = DDCStore.nextId('KHI', state.transactions || []);
      const nowTime = DDCStore.nowTimeHM();

      const tx = {
        id: txId,
        type: isInternalExtra ? 'internal_extra' : 'issue',
        isInternalExtra,
        date: activeDate,
        time: nowTime,
        unit: isInternalExtra ? `${unit} (Ngoài tổ)` : unit,
        personName,
        phone: '',
        gasId,
        fullDelta,
        emptyDelta,
        voucherStatus: fullQty === 0 ? 'completed' : 'pending',
        requestVoucherNo: '',
        issueVoucherNo: fullQty === 0 ? 'TRA-VO' : '',
        voucherDate: fullQty === 0 ? activeDate : '',
        note,
        sourceRequestId: null
      };
      state.transactions = [tx, ...(state.transactions || [])];

      // Cấp phát sinh ngoài tổ: TUYỆT ĐỐI KHÔNG gửi Nhóm Zalo (chỉ lưu nội bộ)
      if (!isInternalExtra && fullQty > 0 && notifyZalo) {
        await DDCStore.dispatchZaloNotification(state, {
          requesterName: personName,
          department: unit,
          gasName: gas.name,
          unit: gas.unit || 'chai',
          quantity: fullQty,
          emptyReturn: emptyQty,
          txId,
          requestId: 'Cấp trực tiếp',
          timeStr: nowTime,
          dateStr: DDCStore.formatDateVN(activeDate)
        });
      }

      const saveRes = await DDCStore.saveDB(state, 'new_tx');
      if (!saveRes.ok) {
        notifySaveFailure(saveRes, `giao nhận ${txId}`);
        renderAll();
        return;
      }
      document.getElementById('tx-person').value = '';
      document.getElementById('tx-note').value = '';
      document.getElementById('tx-full-qty').value = 1;
      document.getElementById('tx-empty-qty').value = 0;
      if (txInternalExtraCb) {
        txInternalExtraCb.checked = false;
        const zaloCb = document.getElementById('tx-notify-zalo');
        zaloCb.disabled = false;
        zaloCb.checked = true;
      }
      DDCStore.showToast(
        isInternalExtra
          ? `Đã lưu nội bộ cấp phát sinh ngoài tổ ${txId} (không gửi Nhóm Zalo).`
          : `Đã lưu giao nhận ${txId}.`,
        'success'
      );
      renderAll();
    } finally {
      isSubmittingTx = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = origText; }
    }
  });

  // Lưu chỉnh sửa tay cập nhật tồn cuối ngày (Kiểm đếm thực tế)
  const btnSaveEod = document.getElementById('btn-save-eod-adjust');
  if (btnSaveEod) {
    btnSaveEod.addEventListener('click', async () => {
      const reason = (document.getElementById('eod-adjust-reason').value || '').trim();
      const rows = Array.from(document.querySelectorAll('#eod-adjust-body tr[data-eod-gas]'));
      const diffs = [];
      for (const tr of rows) {
        const gasId = tr.dataset.eodGas;
        const bf = parseInt(tr.dataset.bookFull, 10) || 0;
        const be = parseInt(tr.dataset.bookEmpty, 10) || 0;
        const af = Math.max(0, parseInt(tr.querySelector('.eod-full-in').value, 10) || 0);
        const ae = Math.max(0, parseInt(tr.querySelector('.eod-empty-in').value, 10) || 0);
        if (af !== bf || ae !== be) {
          diffs.push({ gasId, bf, be, af, ae, df: af - bf, de: ae - be });
        }
      }
      if (!diffs.length) {
        DDCStore.showToast('Số kiểm đếm thực tế trùng khớp sổ sách (không có chênh lệch).', 'info');
        return;
      }
      if (!reason) {
        DDCStore.showToast('Vui lòng nhập lý do điều chỉnh chênh lệch cuối ngày.', 'warn');
        document.getElementById('eod-adjust-reason').focus();
        return;
      }

      btnSaveEod.disabled = true;
      try {
        const latest = await DDCStore.loadDB();
        state = latest.state;
        const nowTime = DDCStore.nowTimeHM();
        const editorName = getManagerName();
        const changes = [];

        for (const d of diffs) {
          const g = DDCStore.getGasById(state, d.gasId);
          const txId = DDCStore.nextId('DCK', state.transactions || []);
          state.transactions = [
            {
              id: txId,
              type: 'adjustment',
              date: activeDate,
              time: nowTime,
              unit: 'Kiểm kê cuối ngày',
              personName: editorName,
              phone: '',
              gasId: d.gasId,
              fullDelta: d.df,
              emptyDelta: d.de,
              voucherStatus: 'completed',
              requestVoucherNo: txId,
              issueVoucherNo: 'DIEU-CHINH',
              voucherDate: activeDate,
              note: reason,
              sourceRequestId: null
            },
            ...(state.transactions || [])
          ];
          changes.push({
            field: `${g.shortName || g.name} (Đầy/Vỏ)`,
            before: `${d.bf}/${d.be}`,
            after: `${d.af}/${d.ae}`
          });
        }

        const auditEntry = {
          id: DDCStore.nextId('AUD', state.auditLogs || []),
          requestId: `KIEM-KE-${activeDate}`,
          editorName,
          editedAt: new Date().toISOString(),
          timeLabel: `${nowTime} ${DDCStore.formatDateVN(activeDate)}`,
          reason,
          before: {},
          after: {},
          changes
        };
        state.auditLogs = [auditEntry, ...(state.auditLogs || [])].slice(0, 200);

        const saveRes = await DDCStore.saveDB(state, 'eod_adjust');
        if (!saveRes.ok) {
          notifySaveFailure(saveRes, 'cập nhật tồn cuối ngày');
          return;
        }
        document.getElementById('eod-adjust-reason').value = '';
        DDCStore.showToast(`Đã cập nhật điều chỉnh tồn cuối ngày (${diffs.length} loại khí) & lưu nhật ký!`, 'success');
        renderAll();
      } finally {
        btnSaveEod.disabled = false;
      }
    });
  }

  document.getElementById('tx-search').addEventListener('input', renderTransactionsTable);
  document.getElementById('tx-filter-gas').addEventListener('change', renderTransactionsTable);

  document.getElementById('voucher-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (selectedVoucherIds.size === 0) {
      DDCStore.showToast('Vui lòng tích chọn ít nhất 1 giao dịch cần ghép phiếu.', 'warn');
      return;
    }
    const reqNo = document.getElementById('v-req-no').value.trim().toUpperCase();
    const issueNo = document.getElementById('v-issue-no').value.trim().toUpperCase();
    const vDate = document.getElementById('v-date').value;
    const vQtyInput = document.getElementById('v-qty');
    const requestedQty = vQtyInput && vQtyInput.value ? parseInt(vQtyInput.value, 10) : 0;

    if (!issueNo) {
      DDCStore.showToast('Vui lòng nhập Số phiếu yêu cầu / phiếu kho hợp lệ.', 'error');
      return;
    }
    if (!vDate) {
      DDCStore.showToast('Vui lòng chọn Ngày phiếu.', 'error');
      return;
    }

    const latest = await DDCStore.loadDB();
    state = latest.state;
    const matchedTxs = (state.transactions || [])
      .filter((tx) => selectedVoucherIds.has(tx.id) && tx.voucherStatus === 'pending')
      .reverse(); // Phân bổ từ lượt sớm nhất trước (giống v4!)
    if (!matchedTxs.length) {
      selectedVoucherIds.clear();
      DDCStore.showToast('Các giao dịch đã chọn không còn ở trạng thái nợ phiếu.', 'warn');
      renderAll();
      return;
    }

    const uniqueTypes = new Set(matchedTxs.map((tx) => tx.type));
    if (uniqueTypes.size > 1) {
      DDCStore.showToast(
        'Không thể ghép chung giao dịch Cấp sản xuất và Giao nhận NCC vào cùng một số phiếu.',
        'error'
      );
      return;
    }

    const totalDebt = matchedTxs.reduce((s, t) => s + (DDCStore.getTxDebt(t) || Math.abs(Number(t.fullDelta || 0))), 0);
    let remainingToAllocate = requestedQty > 0 ? requestedQty : totalDebt;
    if (remainingToAllocate > totalDebt) {
      DDCStore.showToast(`Số lượng trên phiếu (${remainingToAllocate}) vượt quá tổng thiếu (${totalDebt}).`, 'error');
      return;
    }

    if (!Array.isArray(state.vouchers)) state.vouchers = [];
    let vDoc = state.vouchers.find((v) => v.id === issueNo);
    if (!vDoc) {
      vDoc = { id: issueNo, date: vDate, unit: matchedTxs[0].unit, lines: {}, handedOverAt: null, handedOverBy: null };
      state.vouchers.unshift(vDoc);
    }

    let allocatedSum = 0;
    for (const tx of matchedTxs) {
      if (remainingToAllocate <= 0) break;
      const d = DDCStore.getTxDebt(tx) || Math.abs(Number(tx.fullDelta || 0));
      const part = Math.min(remainingToAllocate, d);
      if (part <= 0) continue;
      if (!Array.isArray(tx.allocations)) tx.allocations = [];
      tx.allocations.push({ voucherId: issueNo, qty: part });
      vDoc.lines[tx.gasId] = Number(vDoc.lines[tx.gasId] || 0) + part;
      if (reqNo) tx.requestVoucherNo = reqNo;
      tx.issueVoucherNo = tx.allocations.map((a) => `${a.voucherId}×${a.qty}`).join(', ');
      if (DDCStore.getTxDebt(tx) === 0) {
        tx.voucherStatus = 'completed';
        tx.voucherDate = vDate;
      }
      remainingToAllocate -= part;
      allocatedSum += part;
    }

    const saveRes = await DDCStore.saveDB(state, 'complete_vouchers');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, 'ghép chứng từ');
      renderAll();
      return;
    }
    selectedVoucherIds.clear();
    document.getElementById('v-req-no').value = '';
    document.getElementById('v-issue-no').value = '';
    if (vQtyInput) vQtyInput.value = '';
    DDCStore.showToast(
      allocatedSum < totalDebt
        ? `Đã lưu phiếu một phần ${issueNo} (${allocatedSum}/${totalDebt} — còn thiếu ${totalDebt - allocatedSum})!`
        : `Đã hoàn tất phiếu ${issueNo} (${allocatedSum} chai/bình) — tồn kho giữ nguyên!`,
      'success'
    );
    renderAll();
  });

  const zaloSection = document.getElementById('zalo-config-section');
  zaloSection.addEventListener('input', () => {
    zaloConfigDirty = true;
  });
  zaloSection.addEventListener('change', () => {
    zaloConfigDirty = true;
  });

  document.getElementById('cfg-zalo-mode').addEventListener('change', (ev) => {
    zaloConfigDirty = true;
    toggleZaloModeFields(ev.target.value);
  });

  document.getElementById('zalo-config-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const newCfg = readZaloConfigInputs();
    const latest = await DDCStore.loadDB();
    state = latest.state;
    state.zaloConfig = {
      ...(state.zaloConfig || {}),
      ...newCfg
    };
    const saveRes = await DDCStore.saveDB(state, 'zalo_config');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, 'cấu hình Bot Zalo');
      renderAll();
      return;
    }
    zaloConfigDirty = false;
    populateZaloConfigForm(true);
    DDCStore.showToast('Đã lưu cấu hình Bot Zalo!', 'zalo');
    renderAll();
  });

  document.getElementById('btn-test-zalo').addEventListener('click', async () => {
    const newCfg = readZaloConfigInputs();
    const latest = await DDCStore.loadDB();
    state = latest.state;
    state.zaloConfig = {
      ...(state.zaloConfig || {}),
      ...newCfg
    };

    const log = await DDCStore.dispatchZaloNotification(state, {
      requesterName: 'Nguyễn Văn Test',
      department: 'VT1 TỔ HÀN 1',
      gasName: (state.gases[0] && state.gases[0].name) || 'Khí CO₂ – 40L',
      unit: (state.gases[0] && state.gases[0].unit) || 'chai',
      quantity: 5,
      emptyReturn: 5,
      txId: 'TEST-001',
      requestId: 'DN-TEST',
      timeStr: DDCStore.nowTimeHM(),
      dateStr: DDCStore.formatDateVN(DDCStore.todayISO())
    });
    const saveRes = await DDCStore.saveDB(state, 'test_zalo');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, 'lưu log test Bot Zalo');
      renderAll();
      return;
    }
    zaloConfigDirty = false;
    populateZaloConfigForm(true);
    DDCStore.showToast(
      log.status === 'error'
        ? `Gửi test lỗi: ${log.detail}`
        : `Đã gửi tin nhắn test Bot Zalo (${formatZaloStatusLabel(log.status)})!`,
      log.status === 'error' ? 'error' : 'zalo'
    );
    renderAll();
  });

  document.getElementById('btn-add-dept').addEventListener('click', async () => {
    const val = document.getElementById('new-dept-name').value.trim();
    if (!val) {
      DDCStore.showToast('Vui lòng nhập tên bộ phận.', 'warn');
      return;
    }
    const latest = await DDCStore.loadDB();
    state = latest.state;
    if ((state.departments || []).some((d) => d.trim().toLowerCase() === val.toLowerCase())) {
      DDCStore.showToast(`Bộ phận "${val}" đã tồn tại.`, 'warn');
      return;
    }
    state.departments = [...(state.departments || []), val];
    const saveRes = await DDCStore.saveDB(state, 'catalog');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, `thêm bộ phận "${val}"`);
      renderAll();
      return;
    }
    document.getElementById('new-dept-name').value = '';
    DDCStore.showToast(`Đã thêm bộ phận "${val}".`, 'success');
    renderAll();
  });

  document.getElementById('btn-add-gas').addEventListener('click', async () => {
    const name = document.getElementById('new-gas-name').value.trim();
    const unit = document.getElementById('new-gas-unit').value.trim() || 'chai';
    if (!name) {
      DDCStore.showToast('Vui lòng nhập tên loại khí.', 'warn');
      return;
    }
    const latest = await DDCStore.loadDB();
    state = latest.state;
    if ((state.gases || []).some((g) => (g.name || '').trim().toLowerCase() === name.toLowerCase())) {
      DDCStore.showToast(`Loại khí "${name}" đã tồn tại.`, 'warn');
      return;
    }
    const id = 'gas-' + Date.now();
    state.gases = [
      ...(state.gases || []),
      {
        id,
        code: '',
        name,
        shortName: name,
        unit,
        openingFull: 0,
        openingEmpty: 0
      }
    ];
    const saveRes = await DDCStore.saveDB(state, 'catalog');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, `thêm loại khí "${name}"`);
      renderAll();
      return;
    }
    document.getElementById('new-gas-name').value = '';
    DDCStore.showToast(`Đã thêm loại khí "${name}".`, 'success');
    renderAll();
  });

  document.getElementById('btn-copy-report').addEventListener('click', async () => {
    const lines = [`BÁO CÁO NHẬP - XUẤT - TỒN KHO KHÍ (${DDCStore.formatDateVN(activeDate)})`];
    for (const g of state.gases || []) {
      const s = DDCStore.computeStockOnDate(state, g.id, activeDate);
      lines.push(
        `- ${g.name}: Đầu ${s.openingFull}/${s.openingEmpty} | Nhập +${s.inFull} | Xuất -${s.outFull} | Nhận vỏ +${s.inEmpty} | Trả vỏ NCC -${s.outEmpty} | Cuối ${s.closingFull}/${s.closingEmpty} | Nợ phiếu: ${s.pendingVouchers}`
      );
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      DDCStore.showToast('Đã sao chép báo cáo vào clipboard!', 'success');
    } catch (_) {
      DDCStore.showToast('Không thể sao chép tự động.', 'warn');
    }
  });

  document.getElementById('btn-print-report').addEventListener('click', () => window.print());

  document.getElementById('btn-reset-demo').addEventListener('click', async () => {
    if (!window.confirm('Khôi phục toàn bộ dữ liệu mẫu ban đầu?')) return;
    const latest = await DDCStore.loadDB();
    const fresh = DDCStore.createDefaultState();
    if (latest && latest.state && Number.isFinite(Number(latest.state.revision))) {
      fresh.revision = Number(latest.state.revision);
    }
    state = fresh;
    selectedVoucherIds.clear();
    const saveRes = await DDCStore.saveDB(state, 'reset');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, 'đặt lại dữ liệu mẫu');
      renderAll();
      return;
    }
    zaloConfigDirty = false;
    populateZaloConfigForm(true);
    DDCStore.showToast('Đã đặt lại dữ liệu mẫu.', 'success');
    renderAll();
  });

  // Google Sheets (Apps Script) config handlers
  const sheetsConfigForm = document.getElementById('sheets-config-form');
  const sheetsUrlInput = document.getElementById('cfg-sheets-url');
  const sheetsStatusBadge = document.getElementById('sheets-status-badge');
  const sheetsSaveBtn = sheetsConfigForm.querySelector('button[type="submit"]');
  const sheetsTestBtn = document.getElementById('btn-test-sheets');

  sheetsUrlInput.addEventListener('input', () => {
    sheetsUrlDirty = true;
  });
  sheetsUrlInput.addEventListener('change', () => {
    sheetsUrlDirty = true;
  });

  function syncSheetsConfigUI(storageMode = lastStorageMode) {
    const currentUrl = DDCStore.getSheetsUrl();
    if (!sheetsUrlDirty && document.activeElement !== sheetsUrlInput) {
      sheetsUrlInput.value = currentUrl;
    }
    if (currentUrl && storageMode === 'sheets_offline') {
      sheetsStatusBadge.textContent = '● Mất kết nối Sheet';
      sheetsStatusBadge.className = 'badge badge-rejected';
    } else if (currentUrl) {
      sheetsStatusBadge.textContent = '● Đã cấu hình Google Sheets';
      sheetsStatusBadge.className = 'badge badge-approved';
    } else {
      sheetsStatusBadge.textContent = 'Chưa kết nối Sheet (đang dùng Local)';
      sheetsStatusBadge.className = 'badge badge-neutral';
    }
  }

  function setSheetsBusy(busy, activeLabel) {
    isSheetsActionBusy = busy;
    if (sheetsSaveBtn) {
      if (!sheetsSaveBtn.dataset.origText) sheetsSaveBtn.dataset.origText = sheetsSaveBtn.textContent;
      sheetsSaveBtn.disabled = busy;
      sheetsSaveBtn.textContent = busy && activeLabel === 'save' ? 'Đang kết nối...' : sheetsSaveBtn.dataset.origText;
    }
    if (sheetsTestBtn) {
      if (!sheetsTestBtn.dataset.origText) sheetsTestBtn.dataset.origText = sheetsTestBtn.textContent;
      sheetsTestBtn.disabled = busy;
      sheetsTestBtn.textContent = busy && activeLabel === 'test' ? 'Đang kiểm tra...' : sheetsTestBtn.dataset.origText;
    }
  }

  sheetsConfigForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (isSheetsActionBusy) return;
    const url = sheetsUrlInput.value.trim();
    if (!url) {
      DDCStore.showToast('Vui lòng dán Web App URL của Google Apps Script.', 'warn');
      return;
    }
    setSheetsBusy(true, 'save');
    try {
      DDCStore.showToast('Đang kiểm tra kết nối Google Sheets...', 'info');
      const check = await DDCStore.testSheetsConnection(url);
      if (!check.ok) {
        DDCStore.showToast(`Kết nối Google Sheets thất bại: ${check.error}`, 'error');
        return;
      }
      DDCStore.setSheetsUrl(url);
      sheetsUrlDirty = false;
      syncSheetsConfigUI('sheets');
      DDCStore.showToast(`Đã kết nối Google Sheets "${check.sheetName}" thành công!`, 'success');
      await refresh();
    } finally {
      setSheetsBusy(false);
    }
  });

  sheetsTestBtn.addEventListener('click', async () => {
    if (isSheetsActionBusy) return;
    const url = sheetsUrlInput.value.trim() || DDCStore.getSheetsUrl();
    setSheetsBusy(true, 'test');
    try {
      const check = await DDCStore.testSheetsConnection(url);
      if (check.ok) {
        DDCStore.showToast(`Kết nối OK! File Sheet: "${check.sheetName}"`, 'success');
      } else {
        DDCStore.showToast(`Lỗi kết nối: ${check.error}`, 'error');
      }
    } finally {
      setSheetsBusy(false);
    }
  });

  document.getElementById('btn-copy-req-with-sheet').addEventListener('click', async () => {
    const hasSheet = Boolean(DDCStore.getSheetsUrl());
    const shareUrl = DDCStore.buildShareableUrl('https://kadaidung.github.io/ddc-gas-request/');
    try {
      await navigator.clipboard.writeText(shareUrl);
      if (hasSheet) {
        DDCStore.showToast('Đã sao chép link App Đề nghị (tự động kèm kết nối Google Sheets)!', 'success');
      } else {
        DDCStore.showToast('Chưa kết nối Google Sheets — đã sao chép link App Đề nghị cục bộ.', 'warn');
      }
    } catch (_) {
      DDCStore.showToast(shareUrl, 'info');
    }
  });

  document.getElementById('btn-disconnect-sheets').addEventListener('click', async () => {
    if (!DDCStore.getSheetsUrl()) {
      DDCStore.showToast('Hiện đang dùng chế độ Local.', 'info');
      return;
    }
    if (!window.confirm('Ngắt kết nối Google Sheets và quay lại lưu dữ liệu cục bộ?')) return;
    DDCStore.setSheetsUrl('');
    sheetsUrlDirty = false;
    sheetsUrlInput.value = '';
    syncSheetsConfigUI('local');
    DDCStore.showToast('Đã ngắt kết nối Google Sheets.', 'warn');
    await refresh();
  });

  async function refresh() {
    if (isRefreshing) return null;
    isRefreshing = true;
    try {
      const res = await DDCStore.loadDB();
      state = res.state;
      lastStorageMode = res.storageMode || 'local';
      syncSheetsConfigUI(lastStorageMode);
      if (res.storageMode === 'sheets') {
        connStatus.textContent = '● Google Sheets';
        connStatus.className = 'badge badge-approved';
      } else if (res.storageMode === 'sheets_offline') {
        connStatus.textContent = '● Mất kết nối Sheet';
        connStatus.className = 'badge badge-rejected';
      } else if (res.serverConnected) {
        connStatus.textContent = '● Đã kết nối máy chủ';
        connStatus.className = 'badge badge-approved';
      } else {
        connStatus.textContent = '● Đồng bộ trình duyệt';
        connStatus.className = 'badge badge-zalo';
      }
      renderAll();

      // Phát hiện yêu cầu chờ duyệt MỚI -> Thông báo + chuông + rung trên điện thoại
      const currentPending = (state.requests || []).filter((r) => r && r.status === 'pending');
      if (knownPendingIds === null) {
        knownPendingIds = new Set(currentPending.map((r) => r.id));
      } else {
        const newlyArrived = currentPending.filter((r) => !knownPendingIds.has(r.id));
        knownPendingIds = new Set(currentPending.map((r) => r.id));
        if (newlyArrived.length > 0 && notifyEnabled) {
          triggerNewRequestPhoneAlert(newlyArrived);
        }
      }
      return res;
    } finally {
      isRefreshing = false;
    }
  }

  DDCStore.onSync(refresh);
  refresh();
  setInterval(refresh, 4000);
})();
