import { GoogleAuth, Impersonated, OAuth2Client } from 'google-auth-library';
import { TABS, prepareRows, readSnapshot, revisionFor } from './sheet-data.js';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const FOLDER = 'application/vnd.google-apps.folder';
const SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
const FIELDS = 'id,name,description,mimeType,size,createdTime,properties,webViewLink,capabilities(canDownload)';
const CATEGORIES = ['매뉴얼', '서식', '규정', '기타'];
const exportsByMime = new Map([
    ['application/vnd.google-apps.document', ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx']],
    ['application/vnd.google-apps.spreadsheet', ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx']],
    ['application/vnd.google-apps.presentation', ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx']],
    ['application/vnd.google-apps.drawing', ['application/pdf', '.pdf']]
]);

function endpoint(base, params = {}) {
    const url = new URL(base);
    url.search = new URLSearchParams(params);
    return url;
}

export function googleServices(config) {
    const identity = new OAuth2Client(config.googleClientId, config.googleClientSecret, config.callback);
    const storageScopes = [
        'https://www.googleapis.com/auth/drive',
        'https://www.googleapis.com/auth/spreadsheets'
    ];
    const credentials = new GoogleAuth({ scopes: config.storageServiceAccount
        ? ['https://www.googleapis.com/auth/cloud-platform'] : storageScopes });
    let service;
    const fileUrl = id => DRIVE + '/files/' + encodeURIComponent(id);
    const sheetUrl = id => SHEETS + '/' + encodeURIComponent(id);

    async function request(url, options = {}) {
        if (!service) {
            service = credentials.getClient().then(client => config.storageServiceAccount
                ? new Impersonated({ sourceClient: client, targetPrincipal: config.storageServiceAccount, targetScopes: storageScopes })
                : client).catch(error => {
                    service = undefined;
                    throw error;
                });
        }
        const { token: accessToken } = await (await service).getAccessToken();
        if (!accessToken) throw Error('Google 서비스 계정 인증을 확인하세요.');
        const headers = new Headers(options.headers);
        headers.set('Authorization', 'Bearer ' + accessToken);
        const response = await fetch(url, { ...options, headers, redirect: 'error', signal: AbortSignal.timeout(120_000) });
        if (!response.ok) {
            throw Error('Google 저장소 요청 실패 (HTTP ' + response.status + '). 서버 계정의 파일 권한을 확인하세요.');
        }
        return response;
    }

    const readFile = async (id, fields) =>
        (await request(endpoint(fileUrl(id), { fields, supportsAllDrives: true }))).json();
    let approvals;
    let approvalsUntil = 0;
    let approvalRead;
    let writing = Promise.resolve();

    async function refreshApprovals() {
        const sheet = await readFile(config.approvalSheet, 'mimeType,parents,trashed');
        if (sheet.trashed || sheet.mimeType !== SPREADSHEET || !sheet.parents?.includes(config.approvalFolder)) {
            throw Error('승인 이메일 시트는 지정된 Drive 폴더에 있어야 합니다.');
        }
        const response = await request(endpoint(sheetUrl(config.approvalSheet) + '/values/A1:B', {
            valueRenderOption: 'UNFORMATTED_VALUE'
        }));
        const { values = [] } = await response.json();
        if (String(values[0]?.[0] ?? '').trim().toLowerCase() !== 'email') {
            throw Error('승인 이메일 시트의 A1 셀을 email로 설정하세요.');
        }
        approvals = new Map(values.slice(1).map(row => [
            String(row[0] ?? '').trim().toLowerCase(),
            String(row[1] ?? '').trim()
        ]).filter(([email]) => email));
        approvalsUntil = Date.now() + 15_000;
    }

    async function dashboardState() {
        const metadataUrl = endpoint(sheetUrl(config.dashboardSheet), {
            fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))'
        });
        const { sheets } = await (await request(metadataUrl)).json();
        const tabs = TABS.map(title => sheets.find(sheet => sheet.properties.title === title)?.properties);
        if (tabs.some(tab => !tab?.gridProperties)) throw Error('일정 시트에 프로젝트와 하위업무 탭이 필요합니다.');
        const url = endpoint(sheetUrl(config.dashboardSheet) + '/values:batchGet', {
            valueRenderOption: 'UNFORMATTED_VALUE',
            dateTimeRenderOption: 'SERIAL_NUMBER'
        });
        for (const tab of tabs) {
            const lastColumn = String.fromCharCode(64 + Math.min(13, tab.gridProperties.columnCount));
            url.searchParams.append('ranges', "'" + tab.title + "'!A:" + lastColumn);
        }
        const { valueRanges } = await (await request(url)).json();
        return { tabs, tables: tabs.map((_, i) => valueRanges[i]?.values ?? []) };
    }

    return {
        loginUrl({ state, challenge }) {
            return identity.generateAuthUrl({
                redirect_uri: config.callback,
                scope: ['openid', 'email'],
                state,
                code_challenge: challenge,
                code_challenge_method: 'S256',
                prompt: 'select_account'
            });
        },

        async exchangeGoogleCode(code, codeVerifier) {
            const { tokens } = await identity.getToken({ code, codeVerifier, redirect_uri: config.callback });
            if (!tokens.id_token) return;
            const verified = await identity.verifyIdToken({ idToken: tokens.id_token, audience: config.googleClientId });
            const payload = verified.getPayload();
            if (!payload?.email_verified || !payload.email || !payload.sub) return;
            // Google is authoritative for Gmail and Workspace email ownership.
            // For other domains use an administrator-approved Google subject alongside the email.
            const email = payload.email.trim().toLowerCase();
            return { email, sub: payload.sub, authoritative: email.endsWith('@gmail.com') || Boolean(payload.hd) };
        },

        async approved(account) {
            if (Date.now() >= approvalsUntil) {
                if (!approvalRead) approvalRead = refreshApprovals().finally(() => { approvalRead = null; });
                await approvalRead;
            }
            return approvals.has(account.email) &&
                (account.authoritative || approvals.get(account.email) === account.sub);
        },

        async readDashboard() {
            const { tables } = await dashboardState();
            return { data: readSnapshot(tables), revision: revisionFor(tables) };
        },

        writeDashboard(snapshot, revision) {
            const result = writing.then(async () => {
                const { tables, tabs } = await dashboardState();
                if (revisionFor(tables) !== revision) {
                    return { conflict: true };
                }
                const rows = prepareRows(snapshot, tables);
                const dimensions = tabs.flatMap(({ sheetId, gridProperties }, i) => [
                    ['ROWS', rows[i].length - gridProperties.rowCount],
                    ['COLUMNS', 13 - gridProperties.columnCount]
                ].filter(([, length]) => length > 0).map(([dimension, length]) => ({
                    appendDimension: { sheetId, dimension, length }
                })));
                if (dimensions.length) {
                    await request(sheetUrl(config.dashboardSheet) + ':batchUpdate', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ requests: dimensions })
                    });
                }
                await request(sheetUrl(config.dashboardSheet) + '/values:batchUpdate', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        valueInputOption: 'RAW',
                        data: TABS.map((tab, i) => ({ range: "'" + tab + "'!A1:M", values: rows[i] }))
                    })
                });
                // Google omits empty trailing cells; reread for the next exact revision.
                return { revision: revisionFor((await dashboardState()).tables) };
            });
            writing = result.catch(() => {});
            return result;
        },

        async listDocuments() {
            const folder = await readFile(config.documentsFolder, 'id,name,mimeType,driveId,trashed,capabilities(canAddChildren)');
            if (folder.trashed || folder.mimeType !== FOLDER) throw Error('지정된 자료 폴더에 접근할 수 없습니다.');
            const params = {
                q: "'" + config.documentsFolder + "' in parents and trashed = false",
                supportsAllDrives: true,
                includeItemsFromAllDrives: true,
                pageSize: 100,
                fields: 'nextPageToken,files(' + FIELDS + ')',
                ...(folder.driveId ? { corpora: 'drive', driveId: folder.driveId } : {})
            };
            const files = [];
            do {
                const page = await (await request(endpoint(DRIVE + '/files', params))).json();
                files.push(...(page.files ?? []));
                if (!page.nextPageToken) break;
                params.pageToken = page.nextPageToken;
            } while (true);
            return { folder, files };
        },

        async uploadDocument(stream, { name, category, description, mime, size }) {
            const upload = endpoint('https://www.googleapis.com/upload/drive/v3/files', {
                uploadType: 'resumable', supportsAllDrives: true, fields: FIELDS
            });
            const initialized = await request(upload, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Upload-Content-Type': mime,
                    'X-Upload-Content-Length': String(size)
                },
                body: JSON.stringify({
                    name, description, parents: [config.documentsFolder], mimeType: mime,
                    properties: { hellosubCategory: CATEGORIES.includes(category) ? category : '기타' }
                })
            });
            const location = new URL(initialized.headers.get('Location') || upload);
            if (location.origin !== upload.origin || !location.searchParams.has('upload_id')) {
                throw Error('Google Drive가 업로드 주소를 반환하지 않았습니다.');
            }
            return (await request(location, {
                method: 'PUT',
                headers: { 'Content-Type': mime, 'Content-Length': String(size) },
                body: stream, duplex: 'half'
            })).json();
        },

        async downloadDocument(id) {
            const file = await readFile(id, 'name,mimeType,parents,trashed,capabilities(canDownload)');
            if (file.trashed || !file.parents?.includes(config.documentsFolder) || !file.capabilities?.canDownload) return null;
            const type = exportsByMime.get(file.mimeType);
            if (!type && file.mimeType.startsWith('application/vnd.google-apps.')) return null;
            const url = type ? endpoint(fileUrl(id) + '/export', { mimeType: type[0] })
                : endpoint(fileUrl(id), { alt: 'media', supportsAllDrives: true });
            return { response: await request(url), name: file.name + (type?.[1] || '') };
        }
    };
}
