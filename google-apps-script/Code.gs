/**
 * ============================================================================
 * DDC GAS CONTROL v2 — Google Apps Script Backend
 * Đồng bộ trực tiếp với cấu trúc 6 sheet:
 *   Data_SoLuong | DeNghi | LichSuCapPhat | DanhMucBoPhan | ZaloLogs | _RawState
 * ============================================================================
 * HƯỚNG DẪN TRIỂN KHAI (1 PHÚT):
 * 1. Mở Google Sheet này → Tiện ích mở rộng (Extensions) → Apps Script.
 * 2. Dán toàn bộ code này vào Code.gs → Lưu (Ctrl+S).
 * 3. Bấm Triển khai (Deploy) → Tùy chọn triển khai mới (New deployment):
 *    - Loại: Ứng dụng web (Web app)
 *    - Thực thi dưới tên: Tôi (Me)
 *    - Người có quyền truy cập: Bất kỳ ai (Anyone)
 *    → Copy Web App URL (đuôi /exec) → Dán vào App Quản lý → Báo cáo & Cấu hình.
 * ============================================================================
 */

var SPREADSHEET_ID = '1Gee9NfCRuGr9aRfWKeBAyZy0XRdgJFv846gtt-vSy8s';
var DRIVE_FOLDER_ID = '1UYCG2F0V5IKAtcn3wY6yAhZZW5YSMy96';
var PHOTO_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
var SHEET_RAW = '_RawState';

function getTargetSpreadsheet() {
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}
var SHEET_STOCK = 'Data_SoLuong';
var SHEET_REQUESTS = 'DeNghi';
var SHEET_TRANSACTIONS = 'LichSuCapPhat';
var SHEET_DEPARTMENTS = 'DanhMucBoPhan';
var SHEET_ZALO = 'ZaloLogs';
var SHEET_AUDIT = 'AuditLogs';
var CHUNK_SIZE = 45000;

function jsonOutput(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateSheet(ss, name, hideSheet) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
  }
  if (hideSheet && !sh.isSheetHidden()) {
    sh.hideSheet();
  }
  return sh;
}

function sanitizeSheetCell(val) {
  if (val === null || val === undefined) return '';
  var s = String(val);
  if (/^[\s]*[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function getFormulaArgSeparator(ss) {
  var locale = '';
  try {
    locale = String(ss.getSpreadsheetLocale() || '').toLowerCase();
  } catch (_) {
    locale = '';
  }
  // Locales with comma decimal separator use semicolon for formula arguments
  if (/^(vi|de|fr|es|it|pt|ru|nl|pl|cs|sk|hu|ro|bg|uk|tr|sv|da|nb|nn|no|fi|el|hr|sr|sl|et|lv|lt|id|ca|eu|gl)(_|$)/.test(locale)) {
    return ';';
  }
  return ',';
}

function parseExpectedRevision(val) {
  if (val === undefined || val === null || typeof val === 'boolean') return NaN;
  if (typeof val === 'string' && val.trim() === '') return NaN;
  if (typeof val !== 'number' && typeof val !== 'string') return NaN;
  var n = Number(val);
  if (!isFinite(n) || n < 0 || Math.floor(n) !== n) return NaN;
  return n;
}

function readRawState(ss) {
  var sh = ss.getSheetByName(SHEET_RAW);
  if (!sh || sh.getLastRow() < 1) return null;
  var values = sh.getRange(1, 1, sh.getLastRow(), 1).getValues();
  var chunks = [];
  for (var i = 0; i < values.length; i++) {
    if (values[i][0] !== '' && values[i][0] !== null) {
      chunks.push(String(values[i][0]));
    }
  }
  if (!chunks.length) return null;
  try {
    return JSON.parse(chunks.join(''));
  } catch (e) {
    throw new Error('Dữ liệu _RawState bị lỗi định dạng JSON: ' + (e && e.message ? e.message : e));
  }
}

function writeRawState(ss, stateObj) {
  var sh = getOrCreateSheet(ss, SHEET_RAW, true);
  var jsonStr = JSON.stringify(stateObj);
  var rows = [];
  for (var i = 0; i < jsonStr.length; i += CHUNK_SIZE) {
    rows.push([jsonStr.substring(i, i + CHUNK_SIZE)]);
  }
  var prevLastRow = sh.getLastRow();
  if (rows.length > 0) {
    var range = sh.getRange(1, 1, rows.length, 1);
    range.setNumberFormat('@');
    range.setValues(rows);
  }
  if (prevLastRow > rows.length) {
    sh.getRange(rows.length + 1, 1, prevLastRow - rows.length, 1).clearContent();
  }
}

function isValidStateObj(obj) {
  return Boolean(
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    Array.isArray(obj.gases) &&
    obj.gases.length > 0 &&
    Array.isArray(obj.requests) &&
    Array.isArray(obj.transactions) &&
    Array.isArray(obj.departments) &&
    Array.isArray(obj.zaloLogs)
  );
}

/**
 * Syncs non-empty manual edits to Data_SoLuong!H:I (Tồn Đầu Đầy / Tồn Đầu Vỏ)
 * into state.gases matched by code/id.
 * - When baselineState is null (doGet): always applies non-empty Sheet H:I values.
 * - When baselineState is provided (doPost): preserves Sheet H:I edits for any gas
 *   whose opening stock was not explicitly modified by the incoming client payload.
 */
function syncOpeningStockFromSheet(ss, state, baselineState) {
  if (!state || !Array.isArray(state.gases) || !state.gases.length) return;
  var shStock = ss.getSheetByName(SHEET_STOCK);
  if (!shStock || shStock.getLastRow() < 2) return;

  var numRows = shStock.getLastRow() - 1;
  // Columns C..I (3..9): C=Mã Vật Tư (idx 0), H=Tồn Đầu Đầy (idx 5), I=Tồn Đầu Vỏ (idx 6)
  var values = shStock.getRange(2, 3, numRows, 7).getValues();
  var sheetMap = {};
  for (var i = 0; i < values.length; i++) {
    var rawCode = values[i][0];
    if (rawCode === '' || rawCode === null || rawCode === undefined) continue;
    var key = String(rawCode).trim();
    if (!key) continue;

    var rawFull = values[i][5];
    var rawEmpty = values[i][6];
    var hasFull = rawFull !== '' && rawFull !== null && rawFull !== undefined &&
      typeof rawFull !== 'boolean' && isFinite(Number(rawFull));
    var hasEmpty = rawEmpty !== '' && rawEmpty !== null && rawEmpty !== undefined &&
      typeof rawEmpty !== 'boolean' && isFinite(Number(rawEmpty));

    if (hasFull || hasEmpty) {
      sheetMap[key] = {
        hasFull: hasFull,
        openingFull: hasFull ? Number(rawFull) : 0,
        hasEmpty: hasEmpty,
        openingEmpty: hasEmpty ? Number(rawEmpty) : 0
      };
    }
  }

  var baselineMap = null;
  if (baselineState && Array.isArray(baselineState.gases)) {
    baselineMap = {};
    for (var b = 0; b < baselineState.gases.length; b++) {
      var bg = baselineState.gases[b];
      if (!bg) continue;
      if (bg.code !== undefined && bg.code !== null && String(bg.code).trim()) {
        baselineMap[String(bg.code).trim()] = bg;
      }
      if (bg.id !== undefined && bg.id !== null && String(bg.id).trim()) {
        baselineMap[String(bg.id).trim()] = bg;
      }
    }
  }

  for (var j = 0; j < state.gases.length; j++) {
    var g = state.gases[j];
    if (!g) continue;
    var codeKey = (g.code !== undefined && g.code !== null) ? String(g.code).trim() : '';
    var idKey = (g.id !== undefined && g.id !== null) ? String(g.id).trim() : '';
    var entry = (codeKey && sheetMap[codeKey]) || (idKey && sheetMap[idKey]) || null;
    if (!entry) continue;

    if (!baselineMap) {
      if (entry.hasFull) g.openingFull = entry.openingFull;
      if (entry.hasEmpty) g.openingEmpty = entry.openingEmpty;
    } else {
      var baseGas = (codeKey && baselineMap[codeKey]) || (idKey && baselineMap[idKey]) || null;
      if (baseGas) {
        if (entry.hasFull && Number(g.openingFull || 0) === Number(baseGas.openingFull || 0)) {
          g.openingFull = entry.openingFull;
        }
        if (entry.hasEmpty && Number(g.openingEmpty || 0) === Number(baseGas.openingEmpty || 0)) {
          g.openingEmpty = entry.openingEmpty;
        }
      }
    }
  }
}

function syncReadableSheets(ss, state) {
  var sep = getFormulaArgSeparator(ss);
  var gasMap = {};
  (state.gases || []).forEach(function (g) {
    if (!g) return;
    if (g.id !== undefined && g.id !== null) gasMap[String(g.id)] = g;
    if (g.code !== undefined && g.code !== null && !gasMap[String(g.code)]) {
      gasMap[String(g.code)] = g;
    }
  });

  // 1. DeNghi
  var shReq = getOrCreateSheet(ss, SHEET_REQUESTS, false);
  var reqHeader = [
    'Mã ĐN', 'Ngày', 'Giờ', 'Người Đề Nghị', 'Bộ Phận',
    'Mã Vật Tư', 'Loại Khí', 'Số Lượng', 'ĐVT', 'Vỏ Trả Kèm',
    'Trạng Thái', 'Mã Phiếu Xuất', 'Bot Zalo', 'Ghi Chú'
  ];
  var reqRows = [reqHeader];
  (state.requests || []).forEach(function (r) {
    var g = gasMap[String(r.gasId)] || { code: r.gasId, name: r.gasId, unit: 'chai' };
    var st = r.status === 'approved' ? 'Đã duyệt (Đã cấp)'
      : r.status === 'rejected' ? 'Từ chối' : 'Chờ duyệt';
    var noteText = r.rejectReason ? ('Từ chối: ' + r.rejectReason) : (r.note || '');
    reqRows.push([
      sanitizeSheetCell(r.id || ''),
      sanitizeSheetCell(r.requestDate || ''),
      sanitizeSheetCell(r.requestTime || ''),
      sanitizeSheetCell(r.requesterName || ''),
      sanitizeSheetCell(r.department || ''),
      sanitizeSheetCell(String(g.code || r.gasId || '')),
      sanitizeSheetCell(g.name || r.gasId || ''),
      Number(r.quantity || 0),
      sanitizeSheetCell(g.unit || 'chai'),
      Number(r.emptyReturn || 0),
      st,
      sanitizeSheetCell(r.transactionId || ''),
      sanitizeSheetCell(r.zaloStatus || ''),
      sanitizeSheetCell(noteText)
    ]);
  });
  shReq.clearContents();
  shReq.getRange(1, 6, reqRows.length, 1).setNumberFormat('@');
  shReq.getRange(1, 1, reqRows.length, reqHeader.length).setValues(reqRows);

  // 2. LichSuCapPhat (17 cột: bổ sung cột P Ảnh Công Nhân & cột Q Ảnh Nhập NCC lưu link Drive)
  var shTx = getOrCreateSheet(ss, SHEET_TRANSACTIONS, false);
  var txHeader = [
    'Mã GD', 'Ngày', 'Giờ', 'Loại GD', 'Đơn Vị / NCC', 'Người Giao/Nhận',
    'Mã Vật Tư', 'Loại Khí', 'Chai Đầy (+/-)', 'Vỏ Rỗng (+/-)',
    'Chứng Từ', 'Số Phiếu YC', 'Số Phiếu Kho', 'Ngày Phiếu', 'Ghi Chú',
    'Ảnh Công Nhân (Link Drive)', 'Ảnh Nhập NCC (Link Drive)'
  ];
  var txRows = [txHeader];
  (state.transactions || []).forEach(function (t) {
    var g = gasMap[String(t.gasId)] || { code: t.gasId, name: t.gasId };
    var typeLabel = t.type === 'supplier' ? 'Nhà cung cấp' : (t.type === 'adjustment' ? 'Điều chỉnh' : 'Sản xuất');
    var workerLinks = Array.isArray(t.workerPhotos)
      ? t.workerPhotos
      : (t.type !== 'supplier' && Array.isArray(t.photos) ? t.photos : []);
    var supplierLinks = Array.isArray(t.supplierPhotos)
      ? t.supplierPhotos
      : (t.type === 'supplier' && Array.isArray(t.photos) ? t.photos : []);
    var workerLinksText = workerLinks.filter(function (u) { return typeof u === 'string' && /^https?:\/\//i.test(u); }).join('\n');
    var supplierLinksText = supplierLinks.filter(function (u) { return typeof u === 'string' && /^https?:\/\//i.test(u); }).join('\n');

    txRows.push([
      sanitizeSheetCell(t.id || ''),
      sanitizeSheetCell(t.date || ''),
      sanitizeSheetCell(t.time || ''),
      typeLabel,
      sanitizeSheetCell(t.unit || ''),
      sanitizeSheetCell(t.personName || ''),
      sanitizeSheetCell(String(g.code || t.gasId || '')),
      sanitizeSheetCell(g.name || t.gasId || ''),
      Number(t.fullDelta || 0),
      Number(t.emptyDelta || 0),
      t.voucherStatus === 'completed' ? 'Đã hoàn tất' : 'Nợ phiếu',
      sanitizeSheetCell(t.requestVoucherNo || ''),
      sanitizeSheetCell(t.issueVoucherNo || ''),
      sanitizeSheetCell(t.voucherDate || ''),
      sanitizeSheetCell(t.note || ''),
      workerLinksText,
      supplierLinksText
    ]);
  });
  shTx.clearContents();
  shTx.getRange(1, 7, txRows.length, 1).setNumberFormat('@');
  shTx.getRange(1, 1, txRows.length, txHeader.length).setValues(txRows);

  // 3. Data_SoLuong (giữ công thức tính tồn động từ LichSuCapPhat, tương thích locale vi_VN / en_US)
  var shStock = getOrCreateSheet(ss, SHEET_STOCK, false);
  var stockHeader = [
    'STT', 'Phân Loại', 'Mã Vật Tư', 'Tên Vật Tư', 'Lô',
    'Số Lượng (Đầy)', 'ĐVT', 'Tồn Đầu Đầy', 'Tồn Đầu Vỏ', 'Vỏ Rỗng Hiện Tại', 'Nợ Phiếu'
  ];
  var stockRows = [stockHeader];
  (state.gases || []).forEach(function (g, idx) {
    var r = idx + 2;
    stockRows.push([
      idx + 1,
      'Khí công nghiệp',
      sanitizeSheetCell(String(g.code || g.id || '')),
      sanitizeSheetCell(g.name || g.id || ''),
      sanitizeSheetCell(g.lot || ''),
      '=H' + r + '+SUMIFS(LichSuCapPhat!$I$2:$I' + sep + 'LichSuCapPhat!$G$2:$G' + sep + 'C' + r + ')',
      sanitizeSheetCell(g.unit || 'chai'),
      Number(g.openingFull || 0),
      Number(g.openingEmpty || 0),
      '=I' + r + '+SUMIFS(LichSuCapPhat!$J$2:$J' + sep + 'LichSuCapPhat!$G$2:$G' + sep + 'C' + r + ')',
      '=COUNTIFS(LichSuCapPhat!$G$2:$G' + sep + 'C' + r + sep + 'LichSuCapPhat!$K$2:$K' + sep + '"Nợ phiếu")'
    ]);
  });
  shStock.clearContents();
  shStock.getRange(1, 3, stockRows.length, 1).setNumberFormat('@');
  shStock.getRange(1, 1, stockRows.length, stockHeader.length).setValues(stockRows);

  // 4. DanhMucBoPhan (giữ lại cột C Ghi Chú đã nhập trên Google Sheet)
  var shDept = getOrCreateSheet(ss, SHEET_DEPARTMENTS, false);
  var existingDeptNotes = {};
  if (shDept.getLastRow() >= 2) {
    var existingDeptVals = shDept.getRange(2, 2, shDept.getLastRow() - 1, 2).getValues();
    for (var dIdx = 0; dIdx < existingDeptVals.length; dIdx++) {
      var deptKey = String(existingDeptVals[dIdx][0] || '').trim();
      var deptNote = existingDeptVals[dIdx][1];
      if (deptKey && deptNote !== '' && deptNote !== null && deptNote !== undefined) {
        existingDeptNotes[deptKey] = String(deptNote);
      }
    }
  }
  var deptRows = [['STT', 'Tên Bộ Phận', 'Ghi Chú']];
  (state.departments || []).forEach(function (d, idx) {
    var deptName = String(d || '');
    var preservedNote = existingDeptNotes[deptName.trim()] || '';
    deptRows.push([
      idx + 1,
      sanitizeSheetCell(deptName),
      sanitizeSheetCell(preservedNote)
    ]);
  });
  shDept.clearContents();
  shDept.getRange(1, 1, deptRows.length, 3).setValues(deptRows);

  // 5. ZaloLogs
  var shZalo = getOrCreateSheet(ss, SHEET_ZALO, false);
  var zaloHeader = ['Mã Log', 'Thời Gian', 'Group Zalo', 'Chế Độ', 'Trạng Thái', 'Chi Tiết', 'Nội Dung Tin Nhắn'];
  var zaloRows = [zaloHeader];
  (state.zaloLogs || []).forEach(function (z) {
    zaloRows.push([
      sanitizeSheetCell(z.id || ''),
      sanitizeSheetCell(z.timeLabel || z.timestamp || ''),
      sanitizeSheetCell(z.groupName || ''),
      sanitizeSheetCell(z.mode || ''),
      sanitizeSheetCell(z.status || ''),
      sanitizeSheetCell(z.detail || ''),
      sanitizeSheetCell(z.message || '')
    ]);
  });
  shZalo.clearContents();
  shZalo.getRange(1, 1, zaloRows.length, zaloHeader.length).setValues(zaloRows);

  // 6. AuditLogs (Lưu người sửa, thời gian, lý do, dữ liệu trước/sau)
  var shAudit = getOrCreateSheet(ss, SHEET_AUDIT, false);
  var auditHeader = ['Mã Audit', 'Mã ĐN', 'Thời Gian', 'Người Sửa', 'Lý Do', 'Chi Tiết Thay Đổi', 'Dữ Liệu Trước (JSON)', 'Dữ Liệu Sau (JSON)'];
  var auditRows = [auditHeader];
  (state.auditLogs || []).forEach(function (a) {
    var diffSummary = (a.changes || []).map(function (c) {
      return (c.field || '') + ': ' + (c.before || '') + ' -> ' + (c.after || '');
    }).join(' | ');
    auditRows.push([
      sanitizeSheetCell(a.id || ''),
      sanitizeSheetCell(a.requestId || ''),
      sanitizeSheetCell(a.timeLabel || a.editedAt || ''),
      sanitizeSheetCell(a.editorName || ''),
      sanitizeSheetCell(a.reason || ''),
      sanitizeSheetCell(diffSummary),
      sanitizeSheetCell(JSON.stringify(a.before || {})),
      sanitizeSheetCell(JSON.stringify(a.after || {}))
    ]);
  });
  shAudit.clearContents();
  shAudit.getRange(1, 1, auditRows.length, auditHeader.length).setValues(auditRows);
}

function doGet(e) {
  var lock = null;
  try {
    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : 'load';
    var ss = getTargetSpreadsheet();
    if (action === 'ping') {
      return jsonOutput({
        ok: true,
        app: 'DDC GAS CONTROL v2',
        sheetName: ss.getName(),
        time: new Date().toISOString()
      });
    }
    lock = LockService.getScriptLock();
    lock.waitLock(10000);
    var state = readRawState(ss);
    if (!state) return jsonOutput({ ok: true, empty: true, state: {} });
    syncOpeningStockFromSheet(ss, state, null);
    return jsonOutput({ ok: true, state: state });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    if (lock) {
      try { lock.releaseLock(); } catch (_) {}
    }
  }
}

function handleZaloNotify(parsed) {
  var mode = String(parsed.mode || 'webhook');
  var message = String(parsed.message || '').trim();
  if (!message) {
    return jsonOutput({ ok: false, error: 'Thiếu nội dung tin nhắn (message).' });
  }

  if (mode === 'webhook') {
    var targetUrl = String(parsed.webhookUrl || '').trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return jsonOutput({ ok: false, error: 'Webhook URL không hợp lệ (phải bắt đầu bằng https:// hoặc http://).' });
    }
    var headers = {};
    if (parsed.webhookToken) {
      headers['Authorization'] = 'Bearer ' + String(parsed.webhookToken).trim();
    }
    var bodyObj = {
      event: 'gas_request_approved',
      groupName: String(parsed.groupName || ''),
      message: message,
      text: message,
      data: parsed.data || {}
    };
    var resp = UrlFetchApp.fetch(targetUrl, {
      method: 'post',
      contentType: 'application/json; charset=utf-8',
      headers: headers,
      payload: JSON.stringify(bodyObj),
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    var respText = String(resp.getContentText() || '');
    if (code < 200 || code >= 300) {
      return jsonOutput({
        ok: false,
        error: 'Webhook Zalo trả về lỗi HTTP ' + code + ': ' + respText.substring(0, 180)
      });
    }
    return jsonOutput({
      ok: true,
      detail: 'Đã gửi qua Apps Script → Webhook Zalo (HTTP ' + code + ').'
    });
  }

  if (mode === 'zalo_oa') {
    var token = String(parsed.oaAccessToken || '').trim();
    var groupId = String(parsed.oaGroupId || '').trim();
    if (!token || !groupId) {
      return jsonOutput({ ok: false, error: 'Chưa nhập đủ OA Access Token và Group ID.' });
    }
    var oaResp = UrlFetchApp.fetch('https://openapi.zalo.me/v3.0/oa/group/message', {
      method: 'post',
      contentType: 'application/json; charset=utf-8',
      headers: { access_token: token },
      payload: JSON.stringify({
        recipient: { group_id: groupId },
        message: { text: message }
      }),
      muteHttpExceptions: true
    });
    var oaCode = oaResp.getResponseCode();
    var oaJson = {};
    try { oaJson = JSON.parse(oaResp.getContentText() || '{}'); } catch (_) {}
    if (oaCode < 200 || oaCode >= 300 || (typeof oaJson.error === 'number' && oaJson.error !== 0)) {
      return jsonOutput({
        ok: false,
        error: 'Zalo OA API lỗi: ' + (oaJson.message || ('HTTP ' + oaCode))
      });
    }
    return jsonOutput({
      ok: true,
      detail: 'Đã gửi qua Apps Script → Zalo OA Group API.'
    });
  }

  return jsonOutput({ ok: false, error: 'Chế độ Bot Zalo không hỗ trợ: ' + mode });
}

function pruneOldDriveImages(folder) {
  try {
    var cutoff = Date.now() - PHOTO_MAX_AGE_MS;
    var files = folder.getFiles();
    var removed = 0;
    while (files.hasNext() && removed < 40) {
      var f = files.next();
      var fname = f.getName() || '';
      if (fname.indexOf('DDC_') !== 0) continue;
      var created = f.getDateCreated();
      if (created && created.getTime() < cutoff) {
        f.setTrashed(true);
        removed++;
      }
    }
  } catch (_) {}
}

function handleUploadPhotos(parsed) {
  var photos = Array.isArray(parsed.photos) ? parsed.photos : [];
  if (!photos.length) {
    return jsonOutput({ ok: true, urls: [] });
  }
  var prefix = String(parsed.prefix || 'IMG').replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 32) || 'IMG';
  var folder = DriveApp.getFolderById(DRIVE_FOLDER_ID);
  var stamp = Utilities.formatDate(new Date(), 'GMT+7', 'yyyyMMdd_HHmmss');
  var urls = [];

  for (var i = 0; i < photos.length; i++) {
    var item = photos[i];
    var dataUrl = (typeof item === 'string') ? item : (item && item.dataUrl ? String(item.dataUrl) : '');
    if (!dataUrl) continue;
    if (/^https?:\/\//i.test(dataUrl)) {
      urls.push(dataUrl);
      continue;
    }
    var match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) continue;
    var mimeType = match[1];
    var b64 = match[2];
    var ext = mimeType.indexOf('png') >= 0 ? 'png' : 'jpg';
    var bytes = Utilities.base64Decode(b64);
    var fileName = 'DDC_' + prefix + '_' + stamp + '_' + (i + 1) + '.' + ext;
    var blob = Utilities.newBlob(bytes, mimeType, fileName);
    var file = folder.createFile(blob);
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (_) {}
    urls.push('https://drive.google.com/file/d/' + file.getId() + '/view');
  }

  pruneOldDriveImages(folder);
  return jsonOutput({ ok: true, urls: urls });
}

function doPost(e) {
  var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '';
  if (!rawBody) return jsonOutput({ ok: false, error: 'Body rỗng.' });

  var parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch (_) {
    return jsonOutput({ ok: false, error: 'JSON không hợp lệ.' });
  }

  // Upload ảnh minh chứng vào thư mục Google Drive "Khí" (tự xóa ảnh quá 7 ngày)
  if (parsed && parsed.action === 'upload_photos') {
    try {
      return handleUploadPhotos(parsed);
    } catch (uErr) {
      return jsonOutput({ ok: false, error: 'Lỗi tải ảnh lên Google Drive: ' + String(uErr && uErr.message ? uErr.message : uErr) });
    }
  }

  // Relay Bot Zalo trực tiếp từ Apps Script (chạy tốt trên GitHub Pages, không bị CORS)
  if (parsed && parsed.action === 'zalo_notify') {
    try {
      return handleZaloNotify(parsed);
    } catch (zErr) {
      return jsonOutput({ ok: false, error: 'Lỗi gửi Bot Zalo từ Apps Script: ' + String(zErr && zErr.message ? zErr.message : zErr) });
    }
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    var incomingState = (parsed && parsed.state) ? parsed.state : parsed;
    var expectedRevision = parseExpectedRevision(parsed ? parsed.expectedRevision : undefined);
    var isForceReset = Boolean(parsed && parsed.forceReset === true);

    if (!isValidStateObj(incomingState)) {
      return jsonOutput({ ok: false, error: 'Dữ liệu không đúng cấu trúc DDC GAS CONTROL.' });
    }

    var ss = getTargetSpreadsheet();
    var currentState = readRawState(ss);
    var currentRev = (currentState && Number(currentState.revision) > 0) ? Number(currentState.revision) : 0;

    if (currentRev > 0) {
      if (isNaN(expectedRevision) || expectedRevision !== currentRev) {
        return jsonOutput({
          ok: false,
          conflict: true,
          error: isNaN(expectedRevision) ? 'Thiếu hoặc sai định dạng expectedRevision.' : undefined,
          currentRevision: currentRev,
          serverState: currentState || {}
        });
      }
    } else if (!isNaN(expectedRevision) && expectedRevision !== 0) {
      return jsonOutput({
        ok: false,
        conflict: true,
        currentRevision: 0,
        serverState: currentState || {}
      });
    }

    if (!isForceReset && currentState) {
      syncOpeningStockFromSheet(ss, incomingState, currentState);
    }

    // Server-side guard: chống trùng giao dịch cho cùng 1 đề nghị (2 thủ kho duyệt cùng lúc)
    if (Array.isArray(incomingState.transactions)) {
      var seenSrc = {};
      var dedupedTxs = [];
      for (var ti = 0; ti < incomingState.transactions.length; ti++) {
        var txItem = incomingState.transactions[ti];
        if (!txItem) continue;
        if (txItem.sourceRequestId) {
          var sKey = String(txItem.sourceRequestId) + '::' + String(txItem.gasId || '') + '::' + String(txItem.type || '');
          if (seenSrc[sKey]) continue;
          seenSrc[sKey] = true;
        }
        dedupedTxs.push(txItem);
      }
      incomingState.transactions = dedupedTxs;
    }

    incomingState.revision = currentRev + 1;
    incomingState.updatedAt = new Date().toISOString();

    writeRawState(ss, incomingState);
    syncReadableSheets(ss, incomingState);
    SpreadsheetApp.flush();

    return jsonOutput({
      ok: true,
      revision: incomingState.revision,
      sheetName: ss.getName()
    });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}
