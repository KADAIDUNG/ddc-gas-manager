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
  let editingRequestId = null;
  let editingSupItems = [];
  let isSavingEdit = false;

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
          ${statusMap[log.status] || ''}
        </div>
        <pre class="zalo-bubble-body">${DDCStore.escapeHTML(log.message)}</pre>
        <div class="zalo-bubble-foot">
          <span>${DDCStore.escapeHTML(log.timeLabel || '')}</span>
          <span>${DDCStore.escapeHTML(log.detail || '')}</span>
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
          const gas = DDCStore.getGasById(state, r.gasId);
          const stock = DDCStore.computeStockOnDate(state, r.gasId, today);
          const isLow = !isSup && r.status === 'pending' && Number(r.quantity || 0) > 0 && stock.closingFull < r.quantity;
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
            !isSup && r.exchangeType !== 'return_only' && r.hasVoucher !== undefined && r.hasVoucher !== null
              ? r.hasVoucher
                ? `<span class="badge badge-approved">Đã có phiếu YC${r.voucherNo ? ': ' + DDCStore.escapeHTML(r.voucherNo) : ''}</span>`
                : '<span class="badge badge-pending">Chưa có phiếu YC</span>'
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
            metaHtml = `
              <div class="req-meta-grid tabular">
                <div>👤 Người đổi khí: <strong>${DDCStore.escapeHTML(r.requesterName)}</strong>${r.phone ? ` · 📞 <strong>${DDCStore.escapeHTML(r.phone)}</strong>` : ''}</div>
                <div>🏭 Bộ phận: <strong>${DDCStore.escapeHTML(r.department)}</strong></div>
                <div>🧯 Loại khí: <strong>${DDCStore.escapeHTML(gas.name)}</strong></div>
                <div>📦 Lấy mới: <strong style="color:var(--ddc-red);font-size:15px;">${r.quantity || 0}</strong> ${DDCStore.escapeHTML(gas.unit || 'chai')} · Trả vỏ: <strong style="color:var(--ok);">${r.emptyReturn || 0}</strong></div>
              </div>
            `;
          }

          const photos = Array.isArray(r.photos) ? r.photos : [];
          const photosHtml = photos.length
            ? `<div class="mgr-photo-row">${photos
                .map((src, idx) => `<img src="${DDCStore.escapeHTML(src)}" alt="Ảnh minh chứng ${idx + 1}" class="mgr-photo-thumb" />`)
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
              ${isLow ? `<div class="text-sm mb-3" style="color:var(--danger);font-weight:700;">⛔ Không đủ tồn kho! Hiện chỉ còn ${stock.closingFull} ${DDCStore.escapeHTML(gas.unit || 'chai')} (không cho phép xuất âm — hãy nhập thêm NCC hoặc bấm Sửa &amp; Duyệt).</div>` : ''}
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

      const gasSel = document.getElementById('edit-gas');
      gasSel.innerHTML = (state.gases || [])
        .map((g) => `<option value="${DDCStore.escapeHTML(g.id)}">${DDCStore.escapeHTML(g.name)}</option>`)
        .join('');
      gasSel.value = req.gasId || '';

      document.getElementById('edit-name').value = req.requesterName || '';
      document.getElementById('edit-phone').value = req.phone || '';
      document.getElementById('edit-qty').value = Number(req.quantity || 0);
      document.getElementById('edit-empty').value = Number(req.emptyReturn || 0);
      document.getElementById('edit-has-voucher').value =
        req.hasVoucher === true ? 'yes' : req.hasVoucher === false ? 'no' : 'none';
      document.getElementById('edit-voucher-no').value = req.voucherNo || '';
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
        const newGasId = document.getElementById('edit-gas').value;
        const newQty = Math.max(0, parseInt(document.getElementById('edit-qty').value, 10) || 0);
        const newEmpty = Math.max(0, parseInt(document.getElementById('edit-empty').value, 10) || 0);
        const vSel = document.getElementById('edit-has-voucher').value;
        const newHasVoucher = newQty === 0 ? null : vSel === 'yes' ? true : vSel === 'no' ? false : null;
        const newVoucherNo = newHasVoucher === true ? document.getElementById('edit-voucher-no').value.trim() : '';

        if (!newName || !newDept || !newGasId || (newQty === 0 && newEmpty === 0)) {
          DDCStore.showToast('Vui lòng nhập đầy đủ tên, bộ phận, loại khí và số lượng (> 0).', 'error');
          return;
        }

        const oldGas = DDCStore.getGasById(state, req.gasId);
        const newGas = DDCStore.getGasById(state, newGasId);
        const oldVLabel = req.hasVoucher === true ? `Đã có (${req.voucherNo || '-'})` : req.hasVoucher === false ? 'Chưa có' : 'Không áp dụng';
        const newVLabel = newHasVoucher === true ? `Đã có (${newVoucherNo || '-'})` : newHasVoucher === false ? 'Chưa có' : 'Không áp dụng';

        beforeSnap.requesterName = req.requesterName;
        beforeSnap.phone = req.phone || '';
        beforeSnap.department = req.department;
        beforeSnap.gasId = req.gasId;
        beforeSnap.quantity = Number(req.quantity || 0);
        beforeSnap.emptyReturn = Number(req.emptyReturn || 0);
        beforeSnap.hasVoucher = req.hasVoucher;
        beforeSnap.voucherNo = req.voucherNo || '';
        beforeSnap.note = req.note || '';

        trackChange('Người đổi khí', req.requesterName, newName);
        trackChange('SĐT', req.phone || '', newPhone);
        trackChange('Bộ phận', req.department, newDept);
        trackChange('Loại khí', oldGas.name, newGas.name);
        trackChange('Lấy khí mới', Number(req.quantity || 0), newQty);
        trackChange('Trả vỏ rỗng', Number(req.emptyReturn || 0), newEmpty);
        trackChange('Phiếu yêu cầu', oldVLabel, newVLabel);
        trackChange('Ghi chú', req.note || '', newNote);

        const exMeta = detectProdExchangeMeta(newQty, newEmpty);
        req.requesterName = newName;
        req.phone = newPhone;
        req.department = newDept;
        req.gasId = newGasId;
        req.quantity = newQty;
        req.emptyReturn = newEmpty;
        req.exchangeType = exMeta.code;
        req.exchangeLabel = exMeta.label;
        req.hasVoucher = newHasVoucher;
        req.voucherNo = newVoucherNo;
        req.note = newNote;

        afterSnap.requesterName = req.requesterName;
        afterSnap.phone = req.phone;
        afterSnap.department = req.department;
        afterSnap.gasId = req.gasId;
        afterSnap.quantity = req.quantity;
        afterSnap.emptyReturn = req.emptyReturn;
        afterSnap.hasVoucher = req.hasVoucher;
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
        const gas = DDCStore.getGasById(state, req.gasId);
        const stock = DDCStore.computeStockOnDate(state, req.gasId, today);
        const qty = Math.abs(Number(req.quantity || 0));
        const emptyRet = Math.abs(Number(req.emptyReturn || 0));
        const afterFull = stock.closingFull - qty;

        // HARD BLOCK: Chặn hoàn toàn xuất âm kho (không cho phép xác nhận vượt tồn)
        if (qty > 0 && afterFull < 0) {
          DDCStore.showToast(
            `⛔ Không thể duyệt! Tồn kho "${gas.name}" chỉ còn ${stock.closingFull} ${gas.unit || 'chai'} đầy, không đủ để xuất ${qty}. Hệ thống không cho phép xuất âm kho!`,
            'error'
          );
          return;
        }

        const txId = DDCStore.nextId('KHI', state.transactions || []);
        const isReturnOnly = req.exchangeType === 'return_only' || qty === 0;
        const newTx = {
          id: txId,
          type: 'issue',
          date: today,
          time: nowTime,
          unit: req.department,
          personName: req.requesterName,
          phone: req.phone || '',
          gasId: req.gasId,
          fullDelta: -qty,
          emptyDelta: emptyRet,
          voucherStatus: isReturnOnly ? 'completed' : 'pending',
          requestVoucherNo: req.voucherNo || req.id,
          issueVoucherNo: isReturnOnly ? 'TRA-VO' : '',
          voucherDate: isReturnOnly ? today : '',
          note: req.note || `Duyệt từ đề nghị ${req.id}`,
          sourceRequestId: req.id
        };
        state.transactions = [newTx, ...(state.transactions || [])];
        txIdSummary = txId;
        zaloPayload = {
          requestType: 'production',
          requesterName: req.requesterName,
          phone: req.phone || '',
          department: req.department,
          gasName: gas.name,
          unit: gas.unit || 'chai',
          quantity: qty,
          emptyReturn: emptyRet,
          exchangeLabel: req.exchangeLabel || '',
          hasVoucher: req.hasVoucher,
          voucherNo: req.voucherNo || '',
          txId,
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

  /* ================= VOUCHERS TAB ================= */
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
                ${tx.issueVoucherNo ? ` · Phiếu kho: <strong>${DDCStore.escapeHTML(tx.issueVoucherNo)}</strong>` : ''}
              </div>
            </div>
          `;
        })
        .join('');

      container.querySelectorAll('.voucher-cb').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) selectedVoucherIds.add(cb.value);
          else selectedVoucherIds.delete(cb.value);
          updateVoucherSelectionSummary();
        });
      });
    }
    updateVoucherSelectionSummary();
  }

  function updateVoucherSelectionSummary() {
    const el = document.getElementById('voucher-selected-summary');
    const n = selectedVoucherIds.size;
    el.textContent = n > 0 ? `Đã chọn ${n} giao dịch` : 'Chưa chọn giao dịch nào';
    el.className = n > 0 ? 'badge badge-approved' : 'badge badge-neutral';
  }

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
      document.getElementById('tx-full-label').textContent = isSupplier ? 'Nhập mới từ NCC (chai đầy) *' : 'Số lượng lấy mới (chai đầy) *';
      document.getElementById('tx-empty-label').textContent = isSupplier ? 'Trả vỏ rỗng cho NCC' : 'Số vỏ rỗng trả về kho';
      document.getElementById('tx-zalo-opt-wrap').style.display = isSupplier ? 'none' : 'block';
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
    const gasId = document.getElementById('tx-gas').value;
    const fullQty = Math.max(0, parseInt(document.getElementById('tx-full-qty').value, 10) || 0);
    const emptyQty = Math.max(0, parseInt(document.getElementById('tx-empty-qty').value, 10) || 0);
    const note = document.getElementById('tx-note').value.trim();

    if (!unit || !personName || !gasId || (fullQty === 0 && emptyQty === 0)) {
      DDCStore.showToast('Vui lòng nhập đầy đủ đơn vị, người giao/nhận, loại khí và số lượng.', 'error');
      return;
    }

    const submitBtn = ev.target.querySelector('button[type="submit"]');
    isSubmittingTx = true;
    const origText = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang lưu...';
    }

    try {
      const latest = await DDCStore.loadDB();
      state = latest.state;

      const gas = DDCStore.getGasById(state, gasId);
      const stock = DDCStore.computeStockOnDate(state, gasId, activeDate);
      const fullDelta = isSupplier ? fullQty : -fullQty;
      const emptyDelta = isSupplier ? -emptyQty : emptyQty;
      const afterFull = stock.closingFull + fullDelta;
      const afterEmpty = stock.closingEmpty + emptyDelta;

      // HARD BLOCK: Không cho phép xuất âm kho (chặn hoàn toàn, không cho xác nhận vượt tồn)
      if (!isSupplier && fullQty > 0 && afterFull < 0) {
        DDCStore.showToast(
          `⛔ Không thể xuất kho! "${gas.name}" chỉ còn ${stock.closingFull} ${gas.unit || 'chai'} đầy, không đủ để xuất ${fullQty} (cấm xuất âm kho).`,
          'error'
        );
        return;
      }
      if (isSupplier && emptyQty > 0 && afterEmpty < 0) {
        DDCStore.showToast(
          `⛔ Không thể trả vỏ NCC! "${gas.name}" chỉ còn ${stock.closingEmpty} vỏ rỗng, không đủ để trả ${emptyQty} vỏ (cấm âm tồn vỏ).`,
          'error'
        );
        return;
      }

      const txId = DDCStore.nextId('KHI', state.transactions || []);
      const nowTime = DDCStore.nowTimeHM();

      const tx = {
        id: txId,
        type: txMode,
        date: activeDate,
        time: nowTime,
        unit,
        personName,
        phone: '',
        gasId,
        fullDelta,
        emptyDelta,
        voucherStatus: 'pending',
        requestVoucherNo: '',
        issueVoucherNo: '',
        voucherDate: '',
        note,
        sourceRequestId: null
      };
      state.transactions = [tx, ...(state.transactions || [])];

      if (!isSupplier && fullQty > 0 && document.getElementById('tx-notify-zalo').checked) {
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
      document.getElementById('tx-supplier-input').value = '';
      DDCStore.showToast(`Đã lưu giao nhận ${txId}.`, 'success');
      renderAll();
    } finally {
      isSubmittingTx = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = origText;
      }
    }
  });

  document.getElementById('tx-search').addEventListener('input', renderTransactionsTable);
  document.getElementById('tx-filter-gas').addEventListener('change', renderTransactionsTable);

  document.getElementById('voucher-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (selectedVoucherIds.size === 0) {
      DDCStore.showToast('Vui lòng tích chọn ít nhất 1 giao dịch cần ghép phiếu.', 'warn');
      return;
    }
    const reqNo = document.getElementById('v-req-no').value.trim();
    const issueNo = document.getElementById('v-issue-no').value.trim();
    const vDate = document.getElementById('v-date').value;

    if (!issueNo) {
      DDCStore.showToast('Vui lòng nhập Số phiếu xuất / nhập kho hợp lệ.', 'error');
      return;
    }
    if (!vDate) {
      DDCStore.showToast('Vui lòng chọn Ngày phiếu kho.', 'error');
      return;
    }

    const latest = await DDCStore.loadDB();
    state = latest.state;
    const matchedTxs = (state.transactions || []).filter(
      (tx) => selectedVoucherIds.has(tx.id) && tx.voucherStatus === 'pending'
    );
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

    const uniqueUnits = new Set(matchedTxs.map((tx) => tx.unit));
    if (uniqueUnits.size > 1) {
      const unitList = Array.from(uniqueUnits).join(', ');
      const ok = window.confirm(
        `Các giao dịch đã chọn thuộc nhiều đơn vị khác nhau (${unitList}).\nBạn có chắc chắn muốn ghép chung vào số phiếu "${issueNo}"?`
      );
      if (!ok) return;
    }

    for (const tx of matchedTxs) {
      tx.voucherStatus = 'completed';
      if (reqNo) tx.requestVoucherNo = reqNo;
      tx.issueVoucherNo = issueNo;
      tx.voucherDate = vDate;
    }
    const saveRes = await DDCStore.saveDB(state, 'complete_vouchers');
    if (!saveRes.ok) {
      notifySaveFailure(saveRes, 'hoàn tất chứng từ');
      renderAll();
      return;
    }
    selectedVoucherIds.clear();
    document.getElementById('v-req-no').value = '';
    document.getElementById('v-issue-no').value = '';
    DDCStore.showToast('Đã hoàn tất chứng từ cho các giao dịch đã chọn!', 'success');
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
      return res;
    } finally {
      isRefreshing = false;
    }
  }

  DDCStore.onSync(refresh);
  refresh();
  setInterval(refresh, 4000);
})();
