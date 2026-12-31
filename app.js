// ============================================================
// Dropbox OAuth 2.0 PKCE + API Client (Pure Frontend)
// ============================================================
const DBX_AUTH_URL = 'https://www.dropbox.com/oauth2/authorize';
const DBX_TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';
const DBX_API_URL = 'https://api.dropboxapi.com/2';
const DBX_CONTENT_URL = 'https://content.dropboxapi.com/2';

const DEFAULT_DAILY_ROOT = '/3.工程進行中/20260725(20260225-020) 誠美材光阻液工廠/工程日報';
const COMPANY_NAME = '昇揚製程股份有限公司';
const PROJECT_TITLE = '誠美材光阻產品生產線暨先導產品試驗線無塵室工程';
const FILE_PREFIX = '誠美材光阻產品生產線暨先導產品試驗線無塵室工程 工作日誌';

const Storage = {
  get appKey() { return (localStorage.getItem('dbx_app_key') || '').trim(); },
  set appKey(v) { localStorage.setItem('dbx_app_key', (v || '').trim()); },
  get dailyRoot() { return (localStorage.getItem('dbx_daily_root') || DEFAULT_DAILY_ROOT).trim().replace(/\/+$/, ''); },
  set dailyRoot(v) { localStorage.setItem('dbx_daily_root', (v || DEFAULT_DAILY_ROOT).trim().replace(/\/+$/, '')); },
  get accessToken() { return localStorage.getItem('dbx_access_token') || ''; },
  set accessToken(v) { localStorage.setItem('dbx_access_token', v || ''); },
  get refreshToken() { return localStorage.getItem('dbx_refresh_token') || ''; },
  set refreshToken(v) { localStorage.setItem('dbx_refresh_token', v || ''); },
  get expiresAt() { return parseInt(localStorage.getItem('dbx_expires_at') || '0', 10); },
  set expiresAt(v) { localStorage.setItem('dbx_expires_at', String(v || 0)); },
  clearAuth() {
    localStorage.removeItem('dbx_access_token');
    localStorage.removeItem('dbx_refresh_token');
    localStorage.removeItem('dbx_expires_at');
  },
};

function getRedirectUri() {
  return window.location.origin + window.location.pathname;
}

function base64UrlEncode(bytes) {
  let str = '';
  bytes.forEach((b) => (str += String.fromCharCode(b)));
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function startDropboxLogin(appKey) {
  if (!appKey) throw new Error('請先填入 Dropbox App Key');
  Storage.appKey = appKey;
  const randomBytes = new Uint8Array(64);
  crypto.getRandomValues(randomBytes);
  const verifier = base64UrlEncode(randomBytes);
  sessionStorage.setItem('dbx_pkce_verifier', verifier);

  const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(hashBuf));

  const params = new URLSearchParams({
    client_id: appKey,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    token_access_type: 'offline',
    redirect_uri: getRedirectUri(),
  });
  window.location.href = `${DBX_AUTH_URL}?${params.toString()}`;
}

async function handleOAuthCallbackIfPresent() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const err = params.get('error');
  if (err) {
    window.history.replaceState({}, '', getRedirectUri());
    throw new Error('Dropbox 授權失敗：' + (params.get('error_description') || err));
  }
  if (!code) return false;

  const verifier = sessionStorage.getItem('dbx_pkce_verifier');
  if (!verifier) {
    window.history.replaceState({}, '', getRedirectUri());
    throw new Error('授權工作階段已過期，請重新點擊登入');
  }

  const body = new URLSearchParams({
    code,
    grant_type: 'authorization_code',
    client_id: Storage.appKey,
    code_verifier: verifier,
    redirect_uri: getRedirectUri(),
  });

  const res = await fetch(DBX_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json();
  if (!res.ok) {
    window.history.replaceState({}, '', getRedirectUri());
    throw new Error(data.error_description || data.error || '換取 Token 失敗');
  }

  Storage.accessToken = data.access_token;
  if (data.refresh_token) Storage.refreshToken = data.refresh_token;
  Storage.expiresAt = Date.now() + (data.expires_in || 14400) * 1000 - 120000;
  sessionStorage.removeItem('dbx_pkce_verifier');
  window.history.replaceState({}, '', getRedirectUri());
  return true;
}

async function ensureValidToken() {
  if (!Storage.accessToken && !Storage.refreshToken) {
    throw new Error('NOT_LOGGED_IN');
  }
  if (Storage.accessToken && Date.now() < Storage.expiresAt) {
    return Storage.accessToken;
  }
  if (!Storage.refreshToken || !Storage.appKey) {
    Storage.clearAuth();
    throw new Error('NOT_LOGGED_IN');
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: Storage.refreshToken,
    client_id: Storage.appKey,
  });
  const res = await fetch(DBX_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json();
  if (!res.ok) {
    Storage.clearAuth();
    throw new Error('Dropbox 憑證已失效，請重新登入');
  }
  Storage.accessToken = data.access_token;
  Storage.expiresAt = Date.now() + (data.expires_in || 14400) * 1000 - 120000;
  return Storage.accessToken;
}

function dbxHeaderArg(obj) {
  return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, (c) =>
    '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4)
  );
}

async function dbxListAllXlsx(rootPath) {
  const token = await ensureValidToken();
  const entries = [];
  let res = await fetch(`${DBX_API_URL}/files/list_folder`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ path: rootPath, recursive: true }),
  });
  let data = await res.json();
  if (!res.ok) {
    throw new Error(`讀取 Dropbox 資料夾失敗 (${data.error_summary || res.status})，請確認路徑：${rootPath}`);
  }
  entries.push(...(data.entries || []));
  while (data.has_more) {
    res = await fetch(`${DBX_API_URL}/files/list_folder/continue`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ cursor: data.cursor }),
    });
    data = await res.json();
    if (!res.ok) break;
    entries.push(...(data.entries || []));
  }
  const xlsxFiles = [];
  for (const e of entries) {
    if (e['.tag'] === 'file' && /\.xlsx$/i.test(e.name) && !e.name.startsWith('~$')) {
      const m = e.name.match(/(\d{8})/);
      if (m) {
        xlsxFiles.push({ date: m[1], name: e.name, path: e.path_display });
      }
    }
  }
  xlsxFiles.sort((a, b) => a.date.localeCompare(b.date));
  return xlsxFiles;
}

async function dbxDownloadArrayBuffer(filePath) {
  const token = await ensureValidToken();
  const res = await fetch(`${DBX_CONTENT_URL}/files/download`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Dropbox-API-Arg': dbxHeaderArg({ path: filePath }),
    },
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`下載檔案失敗 (${res.status}): ${txt}`);
  }
  return await res.arrayBuffer();
}

async function dbxUploadBytes(filePath, bytesOrBlob) {
  const token = await ensureValidToken();
  const res = await fetch(`${DBX_CONTENT_URL}/files/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': dbxHeaderArg({
        path: filePath,
        mode: 'overwrite',
        autorename: false,
        mute: false,
      }),
    },
    body: bytesOrBlob,
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`上傳至 Dropbox 失敗 (${filePath}): ${txt}`);
  }
  return await res.json();
}

// ============================================================
// Pure-JS OOXML (.xlsx) Parser & Generator (JSZip + DOMParser)
// ============================================================
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';

function parseXml(str) {
  return new DOMParser().parseFromString(str, 'application/xml');
}

function serializeXml(doc) {
  let xml = new XMLSerializer().serializeToString(doc);
  if (!xml.startsWith('<?xml')) {
    xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml;
  }
  return xml;
}

function getDirectChild(parent, localName) {
  for (const ch of parent.childNodes) {
    if (ch.nodeType === 1 && ch.localName === localName) return ch;
  }
  return null;
}

function getDirectChildren(parent, localName) {
  const out = [];
  for (const ch of parent.childNodes) {
    if (ch.nodeType === 1 && ch.localName === localName) out.push(ch);
  }
  return out;
}

function getAllByLocal(docOrEl, localName) {
  return Array.from(docOrEl.getElementsByTagName('*')).filter((el) => el.localName === localName);
}

async function parseXlsxBuffer(arrayBuffer, includePhotos = false) {
  const zip = await JSZip.loadAsync(arrayBuffer);

  const ss = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    const ssDoc = parseXml(await ssFile.async('string'));
    for (const si of getAllByLocal(ssDoc, 'si')) {
      ss.push(si.textContent || '');
    }
  }

  const sh1Text = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const sh1Doc = parseXml(sh1Text);
  const cells = {};
  let maxRow = 0;

  for (const row of getAllByLocal(sh1Doc, 'row')) {
    const rNum = parseInt(row.getAttribute('r') || '0', 10);
    if (rNum > maxRow) maxRow = rNum;
    for (const c of getDirectChildren(row, 'c')) {
      const ref = c.getAttribute('r');
      const t = c.getAttribute('t') || '';
      const vEl = getDirectChild(c, 'v');
      const isEl = getDirectChild(c, 'is');
      let val = vEl ? vEl.textContent : '';
      if (t === 's' && val !== '') {
        const idx = parseInt(val, 10);
        if (idx >= 0 && idx < ss.length) val = ss[idx];
      } else if (t === 'inlineStr' && isEl) {
        val = isEl.textContent || '';
      }
      cells[ref] = val;
    }
  }

  // Extract next work date from I3 header (e.g. "2027/1/4\n預計施工要項")
  let nextDateStr = '';
  const i3Raw = cells['I3'] || '';
  const i3Match = i3Raw.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (i3Match) {
    nextDateStr = `${i3Match[1]}${i3Match[2].padStart(2, '0')}${i3Match[3].padStart(2, '0')}`;
  }

  let totalRow = maxRow;
  for (let r = 4; r <= maxRow; r++) {
    const a = (cells[`A${r}`] || '').trim();
    const b = (cells[`B${r}`] || '').trim();
    const d = (cells[`D${r}`] || '').trim();
    if (!a && !b && d) {
      totalRow = r;
      break;
    }
  }

  const items = [];
  for (let r = 4; r < totalRow; r++) {
    const a = (cells[`A${r}`] || '').trim();
    const b = (cells[`B${r}`] || '').replace(/\r?\n/g, '').trim();
    if (!a && !b) continue;
    const c = (cells[`C${r}`] || '').trim();
    const d = (cells[`D${r}`] || '').trim();
    const e = parseInt((cells[`E${r}`] || '0').trim(), 10) || 0;
    const f = parseInt((cells[`F${r}`] || '0').trim(), 10) || 0;
    const gRaw = (cells[`G${r}`] || '').trim();
    const gNum = gRaw !== '' && !isNaN(Number(gRaw)) ? Math.round(Number(gRaw) * 1000) / 10 : null;
    const h = (cells[`H${r}`] || '').replace(/\r?\n/g, ' ').trim();
    const i = (cells[`I${r}`] || '').replace(/\r?\n/g, ' ').trim();
    items.push({
      itemNo: a,
      name: b,
      startDateSerial: c,
      endDateSerial: d,
      dailyCount: e,
      cumCount: f,
      progressPct: gNum,
      workToday: h,
      workTomorrow: i,
    });
  }

  let logoDataUrl = '';
  const logoFile = zip.file('xl/media/image1.png');
  if (logoFile) {
    const b64 = await logoFile.async('base64');
    logoDataUrl = `data:image/png;base64,${b64}`;
  }

  const photos = [];
  if (includePhotos) {
    const sh2RelsFile = zip.file('xl/worksheets/_rels/sheet2.xml.rels');
    let drawingPath = null;
    if (sh2RelsFile) {
      const sh2RelsDoc = parseXml(await sh2RelsFile.async('string'));
      for (const rel of getAllByLocal(sh2RelsDoc, 'Relationship')) {
        if ((rel.getAttribute('Type') || '').endsWith('/drawing')) {
          drawingPath = 'xl/' + (rel.getAttribute('Target') || '').replace(/^\.\.\//, '');
          break;
        }
      }
    }
    if (drawingPath) {
      const drFile = zip.file(drawingPath);
      const drName = drawingPath.split('/').pop();
      const drRelsFile = zip.file(`xl/drawings/_rels/${drName}.rels`);
      if (drFile && drRelsFile) {
        const drRelsDoc = parseXml(await drRelsFile.async('string'));
        const ridToMedia = {};
        for (const rel of getAllByLocal(drRelsDoc, 'Relationship')) {
          ridToMedia[rel.getAttribute('Id')] = 'xl/' + (rel.getAttribute('Target') || '').replace(/^\.\.\//, '');
        }
        const drDoc = parseXml(await drFile.async('string'));
        const anchors = [];
        for (const anc of getAllByLocal(drDoc, 'twoCellAnchor').concat(getAllByLocal(drDoc, 'oneCellAnchor'))) {
          const blip = getAllByLocal(anc, 'blip')[0];
          if (!blip) continue;
          const embedId = blip.getAttributeNS(NS_REL, 'embed') || blip.getAttribute('r:embed');
          if (!embedId || !ridToMedia[embedId]) continue;
          const fromEl = getDirectChild(anc, 'from');
          const rEl = fromEl ? getDirectChild(fromEl, 'row') : null;
          const cEl = fromEl ? getDirectChild(fromEl, 'col') : null;
          const rIdx = rEl ? parseInt(rEl.textContent || '0', 10) : 0;
          const cIdx = cEl ? parseInt(cEl.textContent || '0', 10) : 0;
          anchors.push({ sortKey: rIdx * 100 + cIdx, mediaPath: ridToMedia[embedId] });
        }
        anchors.sort((a, b) => a.sortKey - b.sortKey);
        for (const a of anchors) {
          const mf = zip.file(a.mediaPath);
          if (!mf) continue;
          const u8 = await mf.async('uint8array');
          const b64 = await mf.async('base64');
          const mime = /\.png$/i.test(a.mediaPath) ? 'image/png' : 'image/jpeg';
          const dataUrl = `data:${mime};base64,${b64}`;
          const dims = await getDataUrlDims(dataUrl);
          photos.push({
            name: a.mediaPath.split('/').pop(),
            origSize: u8.length,
            compSize: u8.length,
            width: dims.width,
            height: dims.height,
            dataUrl,
          });
        }
      }
    }
  }

  return { items, photos, logoDataUrl, nextDateStr };
}

function getDataUrlDims(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 800, height: img.naturalHeight || 600 });
    img.onerror = () => resolve({ width: 800, height: 600 });
    img.src = dataUrl;
  });
}

function dateToExcelSerial(yyyymmdd) {
  const y = parseInt(yyyymmdd.slice(0, 4), 10);
  const m = parseInt(yyyymmdd.slice(4, 6), 10) - 1;
  const d = parseInt(yyyymmdd.slice(6, 8), 10);
  return Math.round((Date.UTC(y, m, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

function addDaysYYYYMMDD(yyyymmdd, days) {
  const y = parseInt(yyyymmdd.slice(0, 4), 10);
  const m = parseInt(yyyymmdd.slice(4, 6), 10) - 1;
  const d = parseInt(yyyymmdd.slice(6, 8), 10);
  const dt = new Date(y, m, d + days);
  return `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, '0')}${String(dt.getDate()).padStart(2, '0')}`;
}

function dataUrlToUint8Array(dataUrl) {
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

function setCellInlineStr(doc, cell, text) {
  if (!cell) return;
  ['v', 'f', 'is'].forEach((tag) => {
    const el = getDirectChild(cell, tag);
    if (el) cell.removeChild(el);
  });
  cell.removeAttribute('vm');
  if (!text) {
    cell.removeAttribute('t');
    return;
  }
  cell.setAttribute('t', 'inlineStr');
  const isEl = doc.createElementNS(NS_MAIN, 'is');
  const tEl = doc.createElementNS(NS_MAIN, 't');
  if (/^\s|\s$|\n/.test(text)) {
    tEl.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  }
  tEl.textContent = text;
  isEl.appendChild(tEl);
  cell.appendChild(isEl);
}

function setCellNum(doc, cell, numStr) {
  if (!cell) return;
  ['v', 'is'].forEach((tag) => {
    const el = getDirectChild(cell, tag);
    if (el) cell.removeChild(el);
  });
  cell.removeAttribute('t');
  cell.removeAttribute('vm');
  if (numStr === '' || numStr === null || numStr === undefined) return;
  const vEl = doc.createElementNS(NS_MAIN, 'v');
  vEl.textContent = String(numStr);
  cell.appendChild(vEl);
}

function ensureCell(doc, rowEl, colLetter, rowNum) {
  const ref = `${colLetter}${rowNum}`;
  for (const c of getDirectChildren(rowEl, 'c')) {
    if (c.getAttribute('r') === ref) return c;
  }
  const c = doc.createElementNS(NS_MAIN, 'c');
  c.setAttribute('r', ref);
  rowEl.appendChild(c);
  return c;
}

async function generateXlsxBytes(templateBuffer, { dateStr, nextDateStr, items, photos }) {
  const zip = await JSZip.loadAsync(templateBuffer);
  const resolvedNext = (nextDateStr && nextDateStr.length === 8) ? nextDateStr : addDaysYYYYMMDD(dateStr, 1);

  const y = parseInt(dateStr.slice(0, 4), 10);
  const m = parseInt(dateStr.slice(4, 6), 10);
  const d = parseInt(dateStr.slice(6, 8), 10);
  const ny = parseInt(resolvedNext.slice(0, 4), 10);
  const nm = parseInt(resolvedNext.slice(4, 6), 10);
  const nd = parseInt(resolvedNext.slice(6, 8), 10);

  const h3Text = `${y}/${m}/${d}\n本日施工要項`;
  const i3Text = `${ny}/${nm}/${nd}\n預計施工要項`;
  const photoDateText = `施工日期${dateStr}`;
  const todaySerial = String(dateToExcelSerial(dateStr));

  const sh1Doc = parseXml(await zip.file('xl/worksheets/sheet1.xml').async('string'));
  const sheetData = getAllByLocal(sh1Doc, 'sheetData')[0];
  const rows = getDirectChildren(sheetData, 'row');
  const findRow = (rn) => getDirectChildren(sheetData, 'row').find((r) => parseInt(r.getAttribute('r'), 10) === rn);

  const row3 = findRow(3);
  if (row3) {
    setCellInlineStr(sh1Doc, ensureCell(sh1Doc, row3, 'H', 3), h3Text);
    setCellInlineStr(sh1Doc, ensureCell(sh1Doc, row3, 'I', 3), i3Text);
  }

  let tplTotalRow = -1;
  for (const rNode of rows) {
    const rn = parseInt(rNode.getAttribute('r'), 10);
    if (rn < 4) continue;
    const cF = getDirectChildren(rNode, 'c').find((c) => c.getAttribute('r') === `F${rn}`);
    if (cF && getDirectChild(cF, 'f')) {
      tplTotalRow = rn;
      break;
    }
  }
  if (tplTotalRow < 0) tplTotalRow = 4 + items.length;

  const tplCapacity = tplTotalRow - 4;
  const deltaRows = items.length - tplCapacity;
  if (deltaRows > 0) {
    const rowsToShift = getDirectChildren(sheetData, 'row')
      .filter((r) => parseInt(r.getAttribute('r'), 10) >= tplTotalRow)
      .reverse();
    for (const rNode of rowsToShift) {
      const oldR = parseInt(rNode.getAttribute('r'), 10);
      const newR = oldR + deltaRows;
      rNode.setAttribute('r', String(newR));
      for (const cNode of getDirectChildren(rNode, 'c')) {
        const oldRef = cNode.getAttribute('r') || '';
        const mm = oldRef.match(/^([A-Z]+)\d+$/);
        if (mm) cNode.setAttribute('r', `${mm[1]}${newR}`);
      }
    }
    for (const mc of getAllByLocal(sh1Doc, 'mergeCell')) {
      const mref = mc.getAttribute('ref') || '';
      const mm = mref.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      if (mm) {
        let r1 = parseInt(mm[2], 10);
        let r2 = parseInt(mm[4], 10);
        if (r1 >= tplTotalRow) r1 += deltaRows;
        if (r2 >= tplTotalRow) r2 += deltaRows;
        mc.setAttribute('ref', `${mm[1]}${r1}:${mm[3]}${r2}`);
      }
    }
    const lastTplRow = findRow(tplTotalRow - 1);
    const shiftedTotRow = findRow(tplTotalRow + deltaRows);
    for (let k = 0; k < deltaRows; k++) {
      const newR = tplTotalRow + k;
      const cloneRow = lastTplRow.cloneNode(true);
      cloneRow.setAttribute('r', String(newR));
      for (const cNode of getDirectChildren(cloneRow, 'c')) {
        const mm = (cNode.getAttribute('r') || '').match(/^([A-Z]+)\d+$/);
        if (mm) cNode.setAttribute('r', `${mm[1]}${newR}`);
        ['v', 'f', 'is'].forEach((tag) => {
          const el = getDirectChild(cNode, tag);
          if (el) cNode.removeChild(el);
        });
        cNode.removeAttribute('t');
      }
      sheetData.insertBefore(cloneRow, shiftedTotRow);
    }
    tplTotalRow += deltaRows;
  }

  const lastItemRow = tplTotalRow - 1;
  let sumDaily = 0;
  let sumCum = 0;

  for (let i = 0; i < lastItemRow - 3; i++) {
    const rn = 4 + i;
    const rNode = findRow(rn);
    if (!rNode) continue;
    if (i < items.length) {
      const it = items[i];
      const eNum = Math.max(0, parseInt(it.todayCount, 10) || 0);
      const prevCum = parseInt(it.prevCum, 10) || 0;
      const fNum = prevCum + eNum;
      sumDaily += eNum;
      sumCum += fNum;

      setCellNum(sh1Doc, ensureCell(sh1Doc, rNode, 'A', rn), it.itemNo || String(i + 1));
      setCellInlineStr(sh1Doc, ensureCell(sh1Doc, rNode, 'B', rn), it.name || '');
      setCellNum(sh1Doc, ensureCell(sh1Doc, rNode, 'C', rn), it.startDateSerial || todaySerial);
      if (it.endDateSerial) setCellNum(sh1Doc, ensureCell(sh1Doc, rNode, 'D', rn), it.endDateSerial);
      setCellNum(sh1Doc, ensureCell(sh1Doc, rNode, 'E', rn), String(eNum));
      setCellNum(sh1Doc, ensureCell(sh1Doc, rNode, 'F', rn), String(fNum));

      const cG = ensureCell(sh1Doc, rNode, 'G', rn);
      if (it.progressPct !== null && it.progressPct !== '' && it.progressPct !== undefined && !isNaN(Number(it.progressPct))) {
        setCellNum(sh1Doc, cG, String(Number(it.progressPct) / 100));
      } else {
        setCellNum(sh1Doc, cG, '');
      }
      setCellInlineStr(sh1Doc, ensureCell(sh1Doc, rNode, 'H', rn), it.workToday || '');
      setCellInlineStr(sh1Doc, ensureCell(sh1Doc, rNode, 'I', rn), it.workTomorrow || '');
    } else {
      ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].forEach((colL) => {
        const c = getDirectChildren(rNode, 'c').find((x) => x.getAttribute('r') === `${colL}${rn}`);
        if (c) setCellNum(sh1Doc, c, '');
      });
    }
  }

  const row2 = findRow(2);
  if (row2) {
    const cJ2 = ensureCell(sh1Doc, row2, 'J', 2);
    let fJ2 = getDirectChild(cJ2, 'f');
    if (!fJ2) {
      fJ2 = sh1Doc.createElementNS(NS_MAIN, 'f');
      cJ2.insertBefore(fJ2, cJ2.firstChild);
    }
    fJ2.textContent = `SUM(E4:E${lastItemRow})`;
    setCellNum(sh1Doc, cJ2, String(sumDaily));
  }

  const totRowNode = findRow(tplTotalRow);
  if (totRowNode) {
    const cTotF = ensureCell(sh1Doc, totRowNode, 'F', tplTotalRow);
    let fTot = getDirectChild(cTotF, 'f');
    if (!fTot) {
      fTot = sh1Doc.createElementNS(NS_MAIN, 'f');
      cTotF.insertBefore(fTot, cTotF.firstChild);
    }
    fTot.textContent = `SUM(F4:F${lastItemRow})`;
    setCellNum(sh1Doc, cTotF, String(sumCum));
  }

  zip.file('xl/worksheets/sheet1.xml', serializeXml(sh1Doc));

  // --- 2. Update sheet2.xml (施工照片) ---
  const sh2Entry = zip.file('xl/worksheets/sheet2.xml');
  if (sh2Entry) {
    const sh2Doc = parseXml(await sh2Entry.async('string'));
    const s2Data = getAllByLocal(sh2Doc, 'sheetData')[0];
    const findS2Row = (rn) => getDirectChildren(s2Data, 'row').find((r) => parseInt(r.getAttribute('r'), 10) === rn);

    const s2Row2 = findS2Row(2);
    if (s2Row2) setCellInlineStr(sh2Doc, ensureCell(sh2Doc, s2Row2, 'A', 2), photoDateText);

    for (const c of getAllByLocal(sh2Doc, 'c')) {
      if (c.hasAttribute('vm')) {
        c.removeAttribute('vm');
        c.removeAttribute('t');
        const v = getDirectChild(c, 'v');
        if (v) c.removeChild(v);
      }
    }
    for (let pr = 3; pr <= 20; pr++) {
      const prNode = findS2Row(pr);
      if (prNode) {
        for (const pc of getDirectChildren(prNode, 'c')) {
          ['v', 'f', 'is'].forEach((tag) => {
            const el = getDirectChild(pc, tag);
            if (el) pc.removeChild(el);
          });
          pc.removeAttribute('t');
        }
      }
    }

    const keepMedia = new Set();
    const dr1Rels = zip.file('xl/drawings/_rels/drawing1.xml.rels');
    if (dr1Rels) {
      const dr1Doc = parseXml(await dr1Rels.async('string'));
      for (const rel of getAllByLocal(dr1Doc, 'Relationship')) {
        keepMedia.add(('xl/' + (rel.getAttribute('Target') || '').replace(/^\.\.\//, '')).toLowerCase());
      }
    }
    Object.keys(zip.files).forEach((k) => {
      if (k.startsWith('xl/media/') && !keepMedia.has(k.toLowerCase())) {
        zip.remove(k);
      }
    });

    const sh2RelsPath = 'xl/worksheets/_rels/sheet2.xml.rels';
    const sh2RelsFile = zip.file(sh2RelsPath);
    const sh2RelsDoc = sh2RelsFile
      ? parseXml(await sh2RelsFile.async('string'))
      : parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_REL}"/>`);

    let drawingPath = 'xl/drawings/drawing2.xml';
    let drawingRelsPath = 'xl/drawings/_rels/drawing2.xml.rels';
    const drNode = getAllByLocal(sh2Doc, 'drawing')[0];
    if (drNode) {
      const drRid = drNode.getAttributeNS(NS_REL, 'id') || drNode.getAttribute('r:id');
      for (const rel of getAllByLocal(sh2RelsDoc, 'Relationship')) {
        if (rel.getAttribute('Id') === drRid) {
          drawingPath = 'xl/' + (rel.getAttribute('Target') || '').replace(/^\.\.\//, '');
          drawingRelsPath = `xl/drawings/_rels/${drawingPath.split('/').pop()}.rels`;
          break;
        }
      }
    } else if (photos.length > 0) {
      const used = new Set(getAllByLocal(sh2RelsDoc, 'Relationship').map((r) => r.getAttribute('Id')));
      let n = 1;
      while (used.has(`rId${n}`)) n++;
      const newRid = `rId${n}`;
      const relEl = sh2RelsDoc.createElementNS(NS_PKG_REL, 'Relationship');
      relEl.setAttribute('Id', newRid);
      relEl.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing');
      relEl.setAttribute('Target', '../drawings/drawing2.xml');
      sh2RelsDoc.documentElement.appendChild(relEl);
      zip.file(sh2RelsPath, serializeXml(sh2RelsDoc));

      const drEl = sh2Doc.createElementNS(NS_MAIN, 'drawing');
      drEl.setAttributeNS(NS_REL, 'r:id', newRid);
      const extLst = getDirectChild(sh2Doc.documentElement, 'extLst');
      if (extLst) sh2Doc.documentElement.insertBefore(drEl, extLst);
      else sh2Doc.documentElement.appendChild(drEl);
    }

    let anchorsXml = '';
    let drRelsXml = '';
    const colW = { 1: 55.5, 2: 55.0 };
    for (const col of getAllByLocal(sh2Doc, 'col')) {
      const mn = parseInt(col.getAttribute('min') || '1', 10);
      const mx = parseInt(col.getAttribute('max') || '1', 10);
      const w = parseFloat(col.getAttribute('width') || '55');
      for (let ci = mn; ci <= mx; ci++) colW[ci] = w;
    }

    for (let pi = 0; pi < photos.length; pi++) {
      const ph = photos[pi];
      const col0 = pi % 2;
      const row0 = 2 + Math.floor(pi / 2);
      const row1 = row0 + 1;
      const prNode = findS2Row(row1);
      const rowHt = prNode && prNode.hasAttribute('ht') ? parseFloat(prNode.getAttribute('ht')) : 195.0;

      const mediaName = `photo_${pi + 1}.jpg`;
      zip.file(`xl/media/${mediaName}`, dataUrlToUint8Array(ph.dataUrl), { compression: 'STORE' });

      const rid = `rId${pi + 1}`;
      drRelsXml += `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mediaName}"/>`;

      const cellW = Math.round((colW[col0 + 1] || 55.0) * 67500);
      const cellH = Math.round(rowHt * 12700);
      const margin = 95250;
      const availW = Math.max(100000, cellW - 2 * margin);
      const availH = Math.max(100000, cellH - 2 * margin);
      const imgW = ph.width || 800;
      const imgH = ph.height || 600;
      const scale = Math.min(availW / imgW, availH / imgH);
      const picW = Math.round(imgW * scale);
      const picH = Math.round(imgH * scale);
      const colOffFrom = Math.round((cellW - picW) / 2);
      const rowOffFrom = Math.round((cellH - picH) / 2);
      const colOffTo = colOffFrom + picW;
      const rowOffTo = rowOffFrom + picH;

      anchorsXml += `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${col0}</xdr:col><xdr:colOff>${colOffFrom}</xdr:colOff><xdr:row>${row0}</xdr:row><xdr:rowOff>${rowOffFrom}</xdr:rowOff></xdr:from><xdr:to><xdr:col>${col0}</xdr:col><xdr:colOff>${colOffTo}</xdr:colOff><xdr:row>${row0}</xdr:row><xdr:rowOff>${rowOffTo}</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${10 + pi}" name="Photo ${pi + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="${NS_REL}" r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${picW}" cy="${picH}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;
    }

    if (photos.length > 0 || drNode) {
      zip.file(drawingPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}">${anchorsXml}</xdr:wsDr>`);
      zip.file(drawingRelsPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_REL}">${drRelsXml}</Relationships>`);
    }
    zip.file('xl/worksheets/sheet2.xml', serializeXml(sh2Doc));
  }

  Object.keys(zip.files).forEach((k) => {
    if (k === 'xl/metadata.xml' || k.startsWith('xl/richData/')) zip.remove(k);
  });

  const ctFile = zip.file('[Content_Types].xml');
  if (ctFile) {
    const ctDoc = parseXml(await ctFile.async('string'));
    const ctNs = ctDoc.documentElement.namespaceURI;
    let hasJpg = false;
    let hasDr2 = false;
    for (const node of Array.from(ctDoc.documentElement.childNodes)) {
      if (node.nodeType !== 1) continue;
      if (node.localName === 'Default' && (node.getAttribute('Extension') || '').toLowerCase() === 'jpg') hasJpg = true;
      if (node.localName === 'Override') {
        const pn = node.getAttribute('PartName') || '';
        if (pn === '/xl/drawings/drawing2.xml') hasDr2 = true;
        if (pn === '/xl/metadata.xml' || pn.startsWith('/xl/richData/')) {
          ctDoc.documentElement.removeChild(node);
        }
      }
    }
    if (!hasJpg) {
      const def = ctDoc.createElementNS(ctNs, 'Default');
      def.setAttribute('Extension', 'jpg');
      def.setAttribute('ContentType', 'image/jpeg');
      ctDoc.documentElement.insertBefore(def, ctDoc.documentElement.firstChild);
    }
    if (!hasDr2 && zip.file('xl/drawings/drawing2.xml')) {
      const ov = ctDoc.createElementNS(ctNs, 'Override');
      ov.setAttribute('PartName', '/xl/drawings/drawing2.xml');
      ov.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.drawing+xml');
      ctDoc.documentElement.appendChild(ov);
    }
    zip.file('[Content_Types].xml', serializeXml(ctDoc));
  }

  const xlsxBlob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    compression: 'DEFLATE',
  });
  return { xlsxBlob, sumDaily, sumCum };
}

// ============================================================
// Pure-JS A4 PDF Generator (1:1 Replica of Original Excel PDF)
// Page 1: A4 Landscape (工作日誌簡表)
// Page 2+: A4 Portrait (施工照片, 2x4 = 8 photos/page)
// ============================================================
function excelSerialToStr(serial) {
  const n = parseInt(serial, 10);
  if (!n || isNaN(n)) return '';
  const dt = new Date(Date.UTC(1899, 11, 30) + n * 86400000);
  return `${dt.getUTCFullYear()}/${dt.getUTCMonth() + 1}/${dt.getUTCDate()}`;
}

async function generatePdfBlob({ dateStr, nextDateStr, items, photos, logoDataUrl, sumDaily, sumCum }) {
  const resolvedNext = (nextDateStr && nextDateStr.length === 8) ? nextDateStr : addDaysYYYYMMDD(dateStr, 1);
  const y = parseInt(dateStr.slice(0, 4), 10);
  const m = parseInt(dateStr.slice(4, 6), 10);
  const d = parseInt(dateStr.slice(6, 8), 10);
  const ny = parseInt(resolvedNext.slice(0, 4), 10);
  const nm = parseInt(resolvedNext.slice(4, 6), 10);
  const nd = parseInt(resolvedNext.slice(6, 8), 10);

  const stage = document.getElementById('pdfRenderStage');
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  const kaiFont = "'DFKai-SB','BiauKai','標楷體','Kaiti TC','KaiTi','Noto Serif TC',serif";
  const rowsHtml = items.map((it) => {
    const eNum = Math.max(0, parseInt(it.todayCount, 10) || 0);
    const fNum = (parseInt(it.prevCum, 10) || 0) + eNum;
    const pct = (it.progressPct !== null && it.progressPct !== '' && it.progressPct !== undefined)
      ? `${it.progressPct}%` : '';
    return `
      <tr style="height:26px;">
        <td style="border:1.2px solid #000;text-align:center;font-size:15px;">${esc(it.itemNo)}</td>
        <td style="border:1.2px solid #000;text-align:center;font-size:12px;line-height:1.15;padding:2px 3px;">${esc(it.name)}</td>
        <td style="border:1.2px solid #000;text-align:center;font-size:12px;">${excelSerialToStr(it.startDateSerial)}</td>
        <td style="border:1.2px solid #000;text-align:center;font-size:12px;">${excelSerialToStr(it.endDateSerial)}</td>
        <td style="border:1.2px solid #000;text-align:right;padding-right:5px;font-size:13px;">${eNum}</td>
        <td style="border:1.2px solid #000;text-align:right;padding-right:5px;font-size:13px;">${fNum}</td>
        <td style="border:1.2px solid #000;text-align:center;font-size:13px;">${pct}</td>
        <td style="border:1.2px solid #000;text-align:center;font-size:12px;padding:2px 6px;">${esc(it.workToday || '')}</td>
        <td colspan="2" style="border:1.2px solid #000;text-align:center;font-size:12px;padding:2px 6px;">${esc(it.workTomorrow || '')}</td>
      </tr>
    `;
  }).join('');

  stage.innerHTML = `
    <div id="pdfPage1" style="width:1123px;height:794px;background:#fff;padding:34px 76px;font-family:${kaiFont};color:#000;box-sizing:border-box;display:flex;align-items:center;justify-content:center;">
      <table style="width:100%;border-collapse:collapse;border:2px solid #000;table-layout:fixed;background:#fff;">
        <colgroup>
          <col style="width:5.5%;" />
          <col style="width:9.5%;" />
          <col style="width:9%;" />
          <col style="width:10.5%;" />
          <col style="width:5%;" />
          <col style="width:5.5%;" />
          <col style="width:5%;" />
          <col style="width:26%;" />
          <col style="width:12%;" />
          <col style="width:12%;" />
        </colgroup>
        <tbody>
          <tr style="height:64px;">
            <td colspan="10" style="border:1.5px solid #000;position:relative;text-align:center;vertical-align:middle;">
              ${logoDataUrl ? `<img src="${logoDataUrl}" style="position:absolute;left:12px;top:50%;transform:translateY(-50%);height:46px;object-fit:contain;" />` : ''}
              <span style="font-size:34px;font-weight:700;letter-spacing:4px;">${COMPANY_NAME}</span>
            </td>
          </tr>
          <tr style="height:36px;">
            <td colspan="8" style="border:1.5px solid #000;text-align:center;font-size:18px;font-weight:700;letter-spacing:1px;">
              ${PROJECT_TITLE}工作日誌
            </td>
            <td style="border:1.5px solid #000;text-align:center;font-size:13px;line-height:1.2;">
              今日<br/>總出工人數:
            </td>
            <td style="border:1.5px solid #000;text-align:center;font-size:15px;">
              ${sumDaily}
            </td>
          </tr>
          <tr style="height:42px;font-weight:700;">
            <td style="border:1.5px solid #000;text-align:center;"></td>
            <td style="border:1.5px solid #000;text-align:center;font-size:14px;">工程項目</td>
            <td style="border:1.5px solid #000;text-align:center;font-size:14px;line-height:1.2;">進場<br/>日期</td>
            <td style="border:1.5px solid #000;text-align:center;font-size:14px;line-height:1.2;">預計完成日<br/>期</td>
            <td style="border:1.5px solid #000;text-align:center;font-size:14px;line-height:1.2;">出工<br/>人數</td>
            <td style="border:1.5px solid #000;text-align:center;font-size:14px;line-height:1.2;">累積<br/>出工</td>
            <td style="border:1.5px solid #000;text-align:center;font-size:14px;line-height:1.2;">完成<br/>進度</td>
            <td style="border:1.5px solid #000;text-align:center;font-size:15px;line-height:1.25;">${y}/${m}/${d}<br/>本日施工要項</td>
            <td colspan="2" style="border:1.5px solid #000;text-align:center;font-size:15px;line-height:1.25;">${ny}/${nm}/${nd}<br/>預計施工要項</td>
          </tr>
          ${rowsHtml}
          <tr style="height:28px;">
            <td style="border:1.2px solid #000;"></td>
            <td style="border:1.2px solid #000;"></td>
            <td style="border:1.2px solid #000;"></td>
            <td style="border:1.2px solid #000;text-align:center;font-size:13px;font-weight:700;">總出工數</td>
            <td style="border:1.2px solid #000;"></td>
            <td style="border:1.2px solid #000;text-align:right;padding-right:5px;font-size:13px;">${sumCum}</td>
            <td style="border:1.2px solid #000;"></td>
            <td style="border:1.2px solid #000;"></td>
            <td colspan="2" style="border:1.2px solid #000;"></td>
          </tr>
          <tr style="height:112px;">
            <td colspan="2" style="border:1.5px solid #000;text-align:center;vertical-align:middle;font-size:17px;">預期施工內容</td>
            <td colspan="8" style="border:1.5px solid #000;"></td>
          </tr>
        </tbody>
      </table>
    </div>
  `;

  const canvas1 = await html2canvas(document.getElementById('pdfPage1'), { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
  pdf.addImage(canvas1.toDataURL('image/jpeg', 0.94), 'JPEG', 0, 0, 297, 210);

  const perPage = 8;
  const totalPhotoPages = Math.max(1, Math.ceil(photos.length / perPage));
  for (let p = 0; p < totalPhotoPages; p++) {
    const slice = photos.slice(p * perPage, (p + 1) * perPage);
    let gridRowsHtml = '';
    for (let r = 0; r < 4; r++) {
      const pLeft = slice[r * 2];
      const pRight = slice[r * 2 + 1];
      gridRowsHtml += `
        <tr style="height:224px;">
          <td style="border:1.3px solid #000;width:50%;text-align:center;vertical-align:middle;padding:8px;">
            ${pLeft ? `<img src="${pLeft.dataUrl}" style="max-width:100%;max-height:204px;object-fit:contain;display:block;margin:0 auto;" />` : ''}
          </td>
          <td style="border:1.3px solid #000;width:50%;text-align:center;vertical-align:middle;padding:8px;">
            ${pRight ? `<img src="${pRight.dataUrl}" style="max-width:100%;max-height:204px;object-fit:contain;display:block;margin:0 auto;" />` : ''}
          </td>
        </tr>
      `;
    }

    stage.innerHTML = `
      <div id="pdfPhotoPage" style="width:794px;height:1123px;background:#fff;padding:64px 26px 54px;font-family:${kaiFont};color:#000;box-sizing:border-box;">
        <table style="width:100%;border-collapse:collapse;border:1.8px solid #000;table-layout:fixed;background:#fff;">
          <tbody>
            <tr style="height:38px;">
              <td colspan="2" style="border:1.3px solid #000;text-align:center;vertical-align:middle;font-size:21px;font-weight:700;">
                <span style="text-decoration:underline;text-underline-offset:4px;">${PROJECT_TITLE}</span>
              </td>
            </tr>
            <tr style="height:34px;">
              <td colspan="2" style="border:1.3px solid #000;text-align:center;vertical-align:middle;font-size:18px;">
                施工日期${dateStr}
              </td>
            </tr>
            ${gridRowsHtml}
          </tbody>
        </table>
      </div>
    `;
    const canvasP = await html2canvas(document.getElementById('pdfPhotoPage'), { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
    pdf.addPage('a4', 'portrait');
    pdf.addImage(canvasP.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297);
  }

  stage.innerHTML = '';
  return pdf.output('blob');
}

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
