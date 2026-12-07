// Keep the existing value in this line when updating the deployed web app.
const SPREADSHEET_ID = '';
const GATEWAY_PROTOCOL = 'hellosub-schedule-gateway-v1';
const GATEWAY_MAX_CLOCK_SKEW = 120000;

function doGet() {
    return gatewayResponse({ status: 'error', message: '로그인 서버를 통해 일정을 열어주세요.' });
}

function gatewayResponse(body) {
    return ContentService.createTextOutput(JSON.stringify({ protocol: GATEWAY_PROTOCOL, ...body }))
        .setMimeType(ContentService.MimeType.JSON);
}

function gatewayBase64(bytes) {
    return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function gatewayVerify(event) {
    const properties = PropertiesService.getScriptProperties();
    const secret = properties.getProperty('HELLOSUB_GATEWAY_SECRET');
    if (!secret || Utilities.newBlob(secret).getBytes().length < 32) return;
    try {
        const { payload, signature } = JSON.parse(event.postData.contents);
        if (typeof payload !== 'string' || typeof signature !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return;
        const expected = gatewayBase64(Utilities.computeHmacSha256Signature(payload, secret, Utilities.Charset.UTF_8));
        let mismatch = expected.length ^ signature.length;
        for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
        if (mismatch) return;
        const request = JSON.parse(payload);
        if (request.protocol !== GATEWAY_PROTOCOL || !['read', 'write'].includes(request.action) ||
            !Number.isFinite(request.issuedAt) || Math.abs(Date.now() - request.issuedAt) > GATEWAY_MAX_CLOCK_SKEW ||
            typeof request.nonce !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(request.nonce)) return;
        return request;
    } catch { /* An invalid envelope never reaches Google Sheets. */ }
}

function gatewayTables(spreadsheet) {
    const tabs = TABS.map(title => spreadsheet.getSheetByName(title));
    if (tabs.some(tab => !tab)) throw Error('일정 시트에 프로젝트와 하위업무 탭이 필요합니다.');
    const timeZone = spreadsheet.getSpreadsheetTimeZone();
    const tables = tabs.map((tab, index) => {
        const height = tab.getLastRow();
        if (!height) return [];
        return tab.getRange(1, 1, height, Math.min(tab.getMaxColumns(), 13)).getValues().map((row, i) => {
            if (i === 0) return row;
            for (const column of index === 0 ? [3, 4] : [4, 5]) {
                if (row[column] instanceof Date) row[column] = Utilities.formatDate(row[column], timeZone, 'yyyy-MM-dd');
            }
            return row;
        });
    });
    return { tabs, tables };
}

function revisionFor(tables) {
    const normalized = tables.map(rows => {
        const trimmed = rows.map(row => {
            let length = row.length;
            while (length && row[length - 1] === '') length--;
            return row.slice(0, length);
        });
        while (trimmed.length && !trimmed[trimmed.length - 1].length) trimmed.pop();
        return trimmed;
    });
    return gatewayBase64(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
        JSON.stringify(normalized), Utilities.Charset.UTF_8));
}

function gatewayWrite(spreadsheet, tabs, rows) {
    tabs.forEach((tab, i) => {
        const columns = tab.getMaxColumns();
        const height = tab.getMaxRows();
        if (columns < 13) tab.insertColumnsAfter(columns, 13 - columns);
        if (height < rows[i].length) tab.insertRowsAfter(height, rows[i].length - height);
    });
    SpreadsheetApp.flush();
    const response = UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets/' +
        encodeURIComponent(spreadsheet.getId()) + '/values:batchUpdate', {
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        payload: JSON.stringify({ valueInputOption: 'RAW', data: TABS.map((tab, i) => ({
            range: "'" + tab + "'!A1:M" + rows[i].length,
            values: rows[i]
        })) }),
        muteHttpExceptions: true
    });
    if (response.getResponseCode() !== 200) throw Error('Google Sheets 저장에 실패했습니다. Sheets API와 실행자 권한을 확인하세요.');
}

function doPost(event) {
    const request = gatewayVerify(event);
    if (!request) return gatewayResponse({ status: 'error', message: '등록된 로그인 서버의 요청만 처리합니다.' });
    const lock = LockService.getScriptLock();
    let locked = false;
    try {
        lock.waitLock(15000);
        locked = true;
        const cache = CacheService.getScriptCache();
        const nonceKey = 'hellosub-gateway:' + request.nonce;
        if (cache.get(nonceKey)) return gatewayResponse({ status: 'error', message: '이미 처리한 요청입니다.' });
        cache.put(nonceKey, '1', 300);
        if (!SPREADSHEET_ID) throw Error('기존 Apps Script의 SPREADSHEET_ID 값을 유지해 주세요.');
        const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
        const { tabs, tables } = gatewayTables(spreadsheet);
        const revision = revisionFor(tables);
        if (request.action === 'read') return gatewayResponse({ status: 'success', data: readSnapshot(tables), revision });
        if (request.revision !== revision) return gatewayResponse({ status: 'conflict' });
        const rows = prepareRows(request.snapshot, tables);
        gatewayWrite(spreadsheet, tabs, rows);
        return gatewayResponse({ status: 'success', revision: revisionFor(rows) });
    } catch (error) {
        return gatewayResponse({ status: 'error', message: error.message });
    } finally {
        if (locked) lock.releaseLock();
    }
}
