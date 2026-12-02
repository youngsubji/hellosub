const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_ID = '0AHvVUliaKZBmUk9PVA';
const FILE_FIELDS = 'id,name,description,mimeType,size,createdTime,properties,webViewLink,capabilities(canDownload)';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

const exportTypes = new Map([
    ['application/vnd.google-apps.document', ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx']],
    ['application/vnd.google-apps.spreadsheet', ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx']],
    ['application/vnd.google-apps.presentation', ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx']],
    ['application/vnd.google-apps.drawing', ['application/pdf', '.pdf']],
]);

export function canDownload(file) {
    return Boolean(file.capabilities?.canDownload) &&
        (!file.mimeType.startsWith('application/vnd.google-apps.') || exportTypes.has(file.mimeType));
}

export function driveLink(file) {
    if (file.webViewLink) {
        const url = new URL(file.webViewLink, 'https://drive.google.com');
        if (url.protocol === 'https:' && ['drive.google.com', 'docs.google.com'].includes(url.hostname)) {
            return url.href;
        }
    }
    const path = file.mimeType === FOLDER_MIME ? '/drive/folders/' : '/file/d/';
    return 'https://drive.google.com' + path + encodeURIComponent(file.id) +
        (file.mimeType === FOLDER_MIME ? '' : '/view');
}

function endpoint(base, path, params) {
    const url = new URL(base + path);
    url.search = new URLSearchParams(params);
    return url;
}

export function openDrive(accessToken) {
    async function request(url, options = {}) {
        const headers = new Headers(options.headers);
        headers.set('Authorization', 'Bearer ' + accessToken);
        const response = await fetch(url, { ...options, headers });
        if (response.ok) return response;

        const detail = await response.json().catch(() => null);
        const reason = detail?.error?.errors?.[0]?.reason;
        let message = 'Google Drive 요청에 실패했습니다 (HTTP ' + response.status + ').';
        if (response.status === 401) message = 'Google Drive 세션이 만료되었습니다. 다시 연결하세요.';
        if (response.status === 403) {
            if (reason === 'accessNotConfigured' || reason === 'serviceDisabled') {
                message = 'OAuth 프로젝트에서 Google Drive API를 사용 설정하세요.';
            } else if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
                message = 'Google Drive 요청 한도를 초과했습니다. 잠시 후 다시 시도하세요.';
            } else {
                message = '이 작업을 수행할 Drive 권한이 없습니다. 폴더 권한과 Google 계정을 확인하세요.';
            }
        }
        if (response.status === 404) message = 'Drive에서 자료를 찾을 수 없습니다. 공유 폴더 접근 권한을 확인하세요.';
        const error = new Error(message);
        error.status = response.status;
        throw error;
    }

    return {
        async accountEmail() {
            const response = await request(endpoint(API, '/about', { fields: 'user(emailAddress)' }));
            return (await response.json()).user?.emailAddress;
        },

        async list() {
            const folderResponse = await request(endpoint(API, '/files/' + FOLDER_ID, {
                supportsAllDrives: true,
                fields: 'id,name,mimeType,driveId,capabilities(canAddChildren)',
            }));
            const folder = await folderResponse.json();
            if (folder.mimeType !== FOLDER_MIME) throw new Error('설정된 Drive 위치가 폴더가 아닙니다.');

            const files = [];
            const query = {
                q: "'" + FOLDER_ID + "' in parents and trashed = false",
                supportsAllDrives: true,
                includeItemsFromAllDrives: true,
                pageSize: 100,
                fields: 'nextPageToken,files(' + FILE_FIELDS + ')',
            };
            if (folder.driveId) {
                query.corpora = 'drive';
                query.driveId = folder.driveId;
            }

            do {
                const response = await request(endpoint(API, '/files', query));
                const data = await response.json();
                files.push(...data.files);
                query.pageToken = data.nextPageToken || '';
            } while (query.pageToken);

            return { folder, files };
        },

        async upload(file, category, description) {
            const type = file.type || 'application/octet-stream';
            const metadata = {
                name: file.name,
                parents: [FOLDER_ID],
                mimeType: type,
                properties: { hellosubCategory: category },
                description,
            };
            const params = { supportsAllDrives: true, fields: FILE_FIELDS };

            if (file.size <= 5 * 1024 * 1024) {
                const boundary = 'hellosub-' + crypto.randomUUID();
                const body = new Blob([
                    '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
                    JSON.stringify(metadata),
                    '\r\n--' + boundary + '\r\nContent-Type: ' + type + '\r\n\r\n',
                    file,
                    '\r\n--' + boundary + '--\r\n',
                ]);
                const response = await request(endpoint(UPLOAD_API, '/files', { ...params, uploadType: 'multipart' }), {
                    method: 'POST',
                    headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
                    body,
                });
                return response.json();
            }

            const session = await request(endpoint(UPLOAD_API, '/files', { ...params, uploadType: 'resumable' }), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json; charset=UTF-8',
                    'X-Upload-Content-Type': type,
                    'X-Upload-Content-Length': String(file.size),
                },
                body: JSON.stringify(metadata),
            });
            const sessionUrl = new URL(session.headers.get('Location') || '', UPLOAD_API);
            if (sessionUrl.origin !== new URL(UPLOAD_API).origin ||
                !sessionUrl.searchParams.has('upload_id')) {
                throw new Error('Google Drive가 유효한 업로드 주소를 반환하지 않았습니다.');
            }
            const response = await request(sessionUrl, {
                method: 'PUT',
                headers: { 'Content-Type': type },
                body: file,
            });
            return response.json();
        },

        async download(file) {
            const path = '/files/' + encodeURIComponent(file.id);
            const exportType = exportTypes.get(file.mimeType);
            const url = exportType
                ? endpoint(API, path + '/export', { mimeType: exportType[0] })
                : endpoint(API, path, { alt: 'media', supportsAllDrives: true });
            const response = await request(url);
            return { blob: await response.blob(), name: file.name + (exportType?.[1] || '') };
        },
    };
}
