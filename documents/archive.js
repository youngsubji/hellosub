import { canDownload, driveLink, DRIVE_SCOPE, FOLDER_MIME, openDrive } from './drive.js';
import { connectToDashboard } from './dashboard-session.js';

const settingsKey = 'hellosub.documents.oauthClientId';
const expiredMessage = 'Google Drive 세션이 만료되었습니다. 다시 연결하세요.';
const categories = ['매뉴얼', '서식', '규정', '기타'];
const pageSize = 6;
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' });
const byId = id => document.getElementById(id);
const defaults = document.querySelector('meta[name="google-drive-client-id"]').content.trim();
const ui = Object.fromEntries([
    'connect', 'settings', 'categories', 'search', 'sort', 'refresh', 'add-file', 'status',
    'select-page', 'files', 'empty', 'file-count', 'pagination', 'page-info', 'previous', 'next',
    'selection', 'selected-count', 'clear-selection', 'download-selection',
    'settings-dialog', 'settings-form', 'client-id', 'site-origin',
    'upload-dialog', 'upload-form', 'upload-file', 'upload-category', 'upload-description',
    'upload-status', 'submit-upload', 'detail-dialog', 'detail-type', 'detail-title',
    'detail-category', 'detail-size', 'detail-date', 'detail-description', 'detail-status',
    'detail-open', 'detail-download',
].map(id => [id, byId(id)]));

let clientId = defaults;
try {
    clientId = localStorage.getItem(settingsKey) || defaults;
    localStorage.removeItem('hellosub.documents.driveSession');
} catch { /* The ID can still be set for this tab. */ }

let drive;
let activeSession;
let folder;
let files = [];
let category = '';
let page = 1;
let busy = false;
let detailFile;
let sessionTimer;
let sdkPromise;
let dashboardSession;
const selected = new Set();
const dashboard = connectToDashboard(onDashboardUpdate);

function message(element, text, isError = false) {
    element.textContent = text;
    element.classList.toggle('error', isError);
}

function categoryOf(file) {
    const value = file.properties?.hellosubCategory;
    if (value === '계약/서식') return '서식';
    if (value === '정책/규정') return '규정';
    return categories.includes(value) ? value : '기타';
}

function typeOf(file) {
    if (file.mimeType === FOLDER_MIME) return '폴더';
    const extension = file.name.split('.').pop().toUpperCase();
    if (file.name.includes('.') && /^[A-Z0-9]{1,8}$/.test(extension)) return extension;
    if (file.mimeType.startsWith('application/vnd.google-apps.')) return 'Drive';
    return '파일';
}

function sizeOf(file) {
    if (file.size == null) return '—';
    let size = Number(file.size);
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
        size /= 1024;
        unit += 1;
    }
    return new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 }).format(size) + ' ' + units[unit];
}

function dateOf(file) {
    return file.createdTime ? dateFormat.format(new Date(file.createdTime)) : '—';
}

function filteredFiles() {
    const query = ui.search.value.trim().toLocaleLowerCase('ko');
    const matches = files.filter(file => (!category || categoryOf(file) === category) &&
        (file.name + ' ' + (file.description || '')).toLocaleLowerCase('ko').includes(query));
    return matches.sort((a, b) => {
        if (ui.sort.value === 'size') return (Number(b.size) || 0) - (Number(a.size) || 0);
        if (ui.sort.value === 'name') return a.name.localeCompare(b.name, 'ko', { numeric: true });
        return (b.createdTime || '').localeCompare(a.createdTime || '');
    });
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function makeRow(file) {
    const row = element('tr');
    const check = element('input');
    check.type = 'checkbox';
    check.checked = selected.has(file.id);
    check.disabled = !canDownload(file);
    check.setAttribute('aria-label', file.name + ' 선택');
    check.dataset.fileId = file.id;
    check.addEventListener('change', () => {
        if (check.checked) selected.add(file.id);
        else selected.delete(file.id);
        renderSelection();
    });
    const checkCell = element('td', 'check-cell');
    checkCell.append(check);

    const nameCell = element('td');
    const name = element('button', 'file-title', file.name);
    name.type = 'button';
    name.addEventListener('click', () => showDetail(file));
    const fileInfo = element('div', 'file-info');
    fileInfo.append(element('span', 'file-type', typeOf(file)), name);
    nameCell.append(fileInfo);

    const categoryCell = element('td');
    categoryCell.append(element('span', 'category-tag', categoryOf(file)));
    const actionCell = element('td');
    const actions = element('div', 'actions row-actions');
    const open = element('a', 'button', '열기');
    open.href = driveLink(file);
    open.target = '_blank';
    open.rel = 'noopener';
    actions.append(open);
    if (canDownload(file)) {
        const download = element('button', '', '다운로드');
        download.type = 'button';
        download.dataset.download = '';
        download.disabled = busy;
        download.addEventListener('click', () => downloadFiles([file]));
        actions.append(download);
    }
    actionCell.append(actions);
    row.append(checkCell, nameCell, categoryCell, element('td', '', sizeOf(file)),
        element('td', '', dateOf(file)), actionCell);
    return row;
}

function renderSelection() {
    const checks = [...ui.files.querySelectorAll('input[type="checkbox"]:enabled')];
    let checked = 0;
    for (const check of checks) {
        check.checked = selected.has(check.dataset.fileId);
        check.closest('tr').classList.toggle('selected', check.checked);
        if (check.checked) checked += 1;
    }
    ui['select-page'].disabled = !checks.length;
    ui['select-page'].checked = checked > 0 && checked === checks.length;
    ui['select-page'].indeterminate = checked > 0 && checked < checks.length;
    ui.selection.hidden = !selected.size;
    ui['selected-count'].textContent = selected.size + '개 파일 선택됨';
}

function render() {
    const filtered = filteredFiles();
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, pages);
    const start = (page - 1) * pageSize;
    ui.files.replaceChildren(...filtered.slice(start, start + pageSize).map(makeRow));
    ui['file-count'].hidden = !folder;
    ui['file-count'].textContent = '총 ' + filtered.length + '건';
    ui.empty.hidden = filtered.length > 0;
    ui.empty.textContent = folder
        ? files.length ? '검색 조건에 일치하는 문서가 없습니다.' : '이 폴더에는 아직 자료가 없습니다.'
        : drive ? '자료를 불러오면 여기에 표시됩니다.' : 'Google Drive를 연결해 문서를 확인하세요.';
    ui.pagination.hidden = !filtered.length;
    ui['page-info'].textContent = '전체 ' + filtered.length + '건 중 ' + (start + 1) +
        '–' + Math.min(start + pageSize, filtered.length) + ' 표시';
    ui.previous.disabled = page === 1;
    ui.next.disabled = page === pages;
    renderSelection();
    updateControls();
}

function updateControls() {
    ui.connect.textContent = drive ? '연결 종료' : 'Google Drive 연결';
    ui.connect.disabled = busy;
    ui.settings.disabled = busy;
    ui.refresh.disabled = !drive || busy;
    ui['add-file'].disabled = !folder?.capabilities?.canAddChildren || busy;
    ui['download-selection'].disabled = busy;
    ui['detail-download'].disabled = !detailFile || !canDownload(detailFile) || busy;
    for (const button of ui.files.querySelectorAll('[data-download]')) button.disabled = busy;
}

function canRestore(session) {
    return session?.clientId === clientId && typeof session.accessToken === 'string' &&
        session.accessToken && Number.isFinite(session.expiresAt) && session.expiresAt > Date.now();
}

function startConnection(session) {
    drive = openDrive(session.accessToken);
    activeSession = session;
    if (session.expiresAt) {
        sessionTimer = setTimeout(() => expireConnection(), session.expiresAt - Date.now());
    }
}

function expireConnection() {
    dashboard?.clear(activeSession?.accessToken, true);
    resetConnection();
    message(ui.status, expiredMessage, true);
}

function forgetConnection() {
    dashboard?.clear(dashboardSession?.accessToken ?? activeSession?.accessToken, false);
    dashboardSession = undefined;
    resetConnection();
}

function resetConnection() {
    clearTimeout(sessionTimer);
    activeSession = undefined;
    drive = undefined;
    folder = undefined;
    files = [];
    page = 1;
    selected.clear();
    render();
}

function acceptDashboardSession(session) {
    dashboardSession = session?.clientId === clientId ? session : undefined;
    if (activeSession && activeSession.accessToken !== dashboardSession?.accessToken) {
        resetConnection();
        message(ui.status, '다른 탭에서 Google Drive 연결이 변경되었습니다.');
    }
    if (!drive && !busy && canRestore(dashboardSession)) {
        startConnection(dashboardSession);
        refreshFiles();
    }
}

async function restoreFromDashboard() {
    if (busy) return;
    busy = true;
    updateControls();
    const session = await dashboard.read();
    busy = false;
    acceptDashboardSession(session);
    updateControls();
}

function onDashboardUpdate({ type, session }) {
    if (type === 'away') {
        dashboardSession = undefined;
        if (drive) {
            resetConnection();
            message(ui.status, '대시보드 탭의 Google Drive 연결이 종료되었습니다.');
        }
    } else if (type === 'ready') {
        if (!drive) restoreFromDashboard();
    } else {
        acceptDashboardSession(session);
    }
}

function reportError(error, target = ui.status) {
    if (error.status === 401 && drive) expireConnection();
    message(target, error.message || '요청에 실패했습니다.', true);
}

async function loadFiles() {
    const connection = drive;
    message(ui.status, 'Drive 폴더의 자료를 불러오는 중입니다.');
    const result = await connection.list();
    if (drive !== connection) return;
    ({ folder, files } = result);
    const available = new Set(files.filter(canDownload).map(file => file.id));
    for (const id of selected) {
        if (!available.has(id)) selected.delete(id);
    }
    const note = folder.capabilities?.canAddChildren ? '' : ' · 업로드 권한 없음';
    message(ui.status, '연결된 폴더 · ' + folder.name + note);
    render();
}

async function refreshFiles() {
    const connection = drive;
    busy = true;
    updateControls();
    try {
        await loadFiles();
    } catch (error) {
        if (drive === connection) reportError(error);
    } finally {
        busy = false;
        updateControls();
    }
}

function loadIdentity() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (!sdkPromise) {
        sdkPromise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://accounts.google.com/gsi/client';
            script.onload = resolve;
            script.onerror = () => {
                script.remove();
                reject(new Error('Google 로그인 스크립트를 불러오지 못했습니다. 네트워크를 확인하세요.'));
            };
            document.head.append(script);
        }).catch(error => {
            sdkPromise = undefined;
            throw error;
        });
    }
    return sdkPromise;
}

function showSettings() {
    ui['client-id'].value = clientId;
    ui['site-origin'].value = location.origin;
    ui['settings-dialog'].showModal();
}

async function connect() {
    if (drive) {
        forgetConnection();
        message(ui.status, 'Google Drive 연결을 종료했습니다.');
        return;
    }
    if (!clientId) {
        showSettings();
        return;
    }
    const requestedClientId = clientId;
    const loginHint = dashboardSession?.loginHint;
    busy = true;
    updateControls();
    try {
        await loadIdentity();
        const oauth = window.google.accounts.oauth2;
        const response = await new Promise((resolve, reject) => {
            oauth.initTokenClient({
                client_id: requestedClientId,
                scope: DRIVE_SCOPE,
                include_granted_scopes: false,
                callback: resolve,
                error_callback: error => reject(new Error(error.type === 'popup_closed'
                    ? 'Google 로그인 창이 닫혔습니다.'
                    : 'Google 로그인 창을 열지 못했습니다. 팝업 허용 설정을 확인하세요.')),
            }).requestAccessToken(loginHint ? { login_hint: loginHint, prompt: '' } : { prompt: 'select_account' });
        });
        if (clientId !== requestedClientId) {
            throw new Error('Google Drive 연결 설정이 변경되었습니다. 다시 연결하세요.');
        }
        if (!response.access_token || !oauth.hasGrantedAllScopes(response, DRIVE_SCOPE)) {
            if (loginHint) forgetConnection();
            throw new Error('Google Drive 권한이 승인되지 않았습니다. 계정 연결과 OAuth 설정을 확인하세요.');
        }
        const lifetime = Number(response.expires_in) * 1000;
        const session = {
            clientId: requestedClientId,
            accessToken: response.access_token,
            expiresAt: Number.isFinite(lifetime) && lifetime > 0 ? Date.now() + lifetime : 0,
        };
        startConnection(session);
        const email = dashboard ? await drive.accountEmail().catch(() => undefined) : undefined;
        if (activeSession !== session) return;
        await loadFiles();
        if (activeSession === session && session.expiresAt > Date.now()) {
            session.loginHint = email || loginHint;
            dashboard?.save(session);
        }
    } catch (error) {
        resetConnection();
        reportError(error);
    } finally {
        busy = false;
        updateControls();
    }
}

function showDetail(file) {
    detailFile = file;
    ui['detail-type'].textContent = typeOf(file);
    ui['detail-title'].textContent = file.name;
    ui['detail-category'].textContent = categoryOf(file);
    ui['detail-size'].textContent = sizeOf(file);
    ui['detail-date'].textContent = dateOf(file);
    ui['detail-description'].textContent = file.description || '등록된 설명이 없습니다.';
    ui['detail-open'].href = driveLink(file);
    message(ui['detail-status'], '');
    updateControls();
    ui['detail-dialog'].showModal();
}

async function downloadFiles(items, status = ui.status) {
    if (busy || !drive || !items.length) return;
    const connection = drive;
    busy = true;
    updateControls();
    let completed = 0;
    let failure;
    try {
        for (const file of items) {
            if (drive !== connection) break;
            message(status, '다운로드 중 · ' + file.name);
            try {
                const { blob, name } = await connection.download(file);
                if (drive !== connection) return;
                const url = URL.createObjectURL(blob);
                const link = element('a');
                link.href = url;
                link.download = name;
                document.body.append(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
                completed += 1;
                selected.delete(file.id);
            } catch (error) {
                if (drive !== connection) return;
                failure = error;
                if (error.status === 401) break;
            }
        }
        if (failure?.status === 401) reportError(failure, status);
        else if (failure) {
            message(status, completed + '개 다운로드 시작 · ' + (items.length - completed) +
                '개 실패 · ' + failure.message, true);
        } else if (completed < items.length) {
            message(status, '세션이 만료되어 ' + completed + '개 파일의 다운로드만 시작했습니다.', true);
        } else {
            message(status, completed + '개 파일의 다운로드를 시작했습니다.');
        }
    } finally {
        busy = false;
        renderSelection();
        updateControls();
    }
}

async function uploadFile(event) {
    event.preventDefault();
    const file = ui['upload-file'].files[0];
    if (!file || !drive || !folder?.capabilities?.canAddChildren || busy) return;
    const connection = drive;
    busy = true;
    const controls = [...ui['upload-form'].querySelectorAll('input, select, textarea, button')];
    for (const control of controls) control.disabled = true;
    updateControls();
    message(ui['upload-status'], 'Drive에 파일을 저장하는 중입니다.');
    try {
        const saved = await connection.upload(file, ui['upload-category'].value, ui['upload-description'].value.trim());
        ui['upload-dialog'].close();
        if (drive !== connection) return;
        files = [...files.filter(item => item.id !== saved.id), saved];
        page = 1;
        render();
        message(ui.status, 'Drive에 저장했습니다 · ' + saved.name);
    } catch (error) {
        if (drive === connection) reportError(error, ui['upload-status']);
    } finally {
        busy = false;
        for (const control of controls) control.disabled = false;
        updateControls();
    }
}

for (const value of ['', ...categories]) {
    const button = element('button', '', value || '전체');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(!value));
    button.addEventListener('click', () => {
        ui.categories.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
        button.setAttribute('aria-pressed', 'true');
        category = value;
        page = 1;
        render();
    });
    ui.categories.append(button);
    if (value) ui['upload-category'].add(new Option(value, value));
}
for (const dialog of document.querySelectorAll('dialog')) {
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
}
ui['upload-dialog'].addEventListener('cancel', event => {
    if (busy) event.preventDefault();
});
ui.connect.addEventListener('click', connect);
ui.settings.addEventListener('click', showSettings);
ui['settings-form'].addEventListener('submit', event => {
    event.preventDefault();
    const value = ui['client-id'].value.trim();
    if (value !== clientId) forgetConnection();
    clientId = value;
    ui['settings-dialog'].close();
    try {
        localStorage.setItem(settingsKey, clientId);
        message(ui.status, '연결 설정을 저장했습니다. Google Drive 연결을 선택하세요.');
    } catch {
        message(ui.status, '이 탭에 연결 설정을 적용했습니다. Google Drive 연결을 선택하세요.');
    }
    loadIdentity().catch(error => reportError(error));
});
ui.refresh.addEventListener('click', refreshFiles);
ui['add-file'].addEventListener('click', () => {
    ui['upload-form'].reset();
    ui['upload-category'].value = category || '기타';
    message(ui['upload-status'], '');
    ui['upload-dialog'].showModal();
});
ui['upload-form'].addEventListener('submit', uploadFile);
ui['detail-download'].addEventListener('click', () => downloadFiles([detailFile], ui['detail-status']));
ui.search.addEventListener('input', () => { page = 1; render(); });
ui.sort.addEventListener('change', () => { page = 1; render(); });
ui.previous.addEventListener('click', () => { page -= 1; render(); });
ui.next.addEventListener('click', () => { page += 1; render(); });
ui['select-page'].addEventListener('change', event => {
    for (const check of ui.files.querySelectorAll('input[type="checkbox"]:enabled')) {
        if (event.target.checked) selected.add(check.dataset.fileId);
        else selected.delete(check.dataset.fileId);
    }
    renderSelection();
});
ui['clear-selection'].addEventListener('click', () => { selected.clear(); renderSelection(); });
ui['download-selection'].addEventListener('click', () => downloadFiles(files.filter(file => selected.has(file.id))));
window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage) return;
    if (event.key !== null && event.key !== settingsKey) return;
    const updatedClientId = event.newValue || defaults;
    if (updatedClientId === clientId) return;
    forgetConnection();
    clientId = updatedClientId;
    message(ui.status, '다른 탭에서 Google Drive 연결 설정이 변경되었습니다.');
});

render();
if (dashboard) restoreFromDashboard();
if (clientId) {
    loadIdentity().catch(() => { /* Connection attempts report SDK errors. */ });
}
