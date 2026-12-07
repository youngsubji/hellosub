import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { googleServices } from './google.js';
import { appsScriptDashboard, isAppsScriptDeployment } from './apps-script.js';

const DEFAULT_APPROVAL_FOLDER = '1AoiPTtZ4OEbw_DdIjH6KsjMdsASAW30t';
const DEFAULT_DOCUMENTS_FOLDER = '0AHvVUliaKZBmUk9PVA';
const SESSION_SECONDS = 8 * 60 * 60;
const OAUTH_SECONDS = 10 * 60;
const CAPABILITIES = { imageSchema: 1, memoStyleSchema: 1, memoRangeSchema: 1 };
const originFor = value => new URL(value).origin;
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(value);
const appRoot = new URL('../', import.meta.url);

export function configuration(env) {
    const publicOrigin = originFor(env.PUBLIC_ORIGIN || 'http://localhost:3000');
    const apiOrigin = originFor(env.API_ORIGIN || publicOrigin);
    const config = {
        publicOrigin, apiOrigin,
        secureCookies: apiOrigin.startsWith('https:'),
        callback: apiOrigin + '/api/auth/callback',
        sessionSecret: env.SESSION_SECRET,
        googleClientId: env.GOOGLE_CLIENT_ID,
        googleClientSecret: env.GOOGLE_CLIENT_SECRET,
        approvalSheet: env.APPROVAL_SHEET_ID,
        dashboardSheet: env.DASHBOARD_SHEET_ID,
        dashboardAppsScriptUrl: env.DASHBOARD_APPS_SCRIPT_URL,
        dashboardGatewaySecret: env.DASHBOARD_GATEWAY_SECRET,
        storageServiceAccount: env.GOOGLE_STORAGE_SERVICE_ACCOUNT,
        approvalFolder: DEFAULT_APPROVAL_FOLDER,
        documentsFolder: DEFAULT_DOCUMENTS_FOLDER
    };
    if (!config.sessionSecret || Buffer.byteLength(config.sessionSecret) < 32 ||
        !config.googleClientId || !config.googleClientSecret ||
        !validId(config.approvalSheet)) {
        throw Error('서버의 OAuth, 세션 비밀키 및 승인 목록 시트 설정을 확인하세요.');
    }
    if (config.dashboardAppsScriptUrl) {
        if (config.dashboardSheet || !isAppsScriptDeployment(config.dashboardAppsScriptUrl) ||
            !config.dashboardGatewaySecret || Buffer.byteLength(config.dashboardGatewaySecret) < 32 ||
            config.dashboardGatewaySecret === config.sessionSecret) {
            throw Error('Apps Script 배포 주소와 서버 전용 비밀키를 설정하고 DASHBOARD_SHEET_ID는 비워 두세요.');
        }
    } else if (!validId(config.dashboardSheet) || config.approvalSheet === config.dashboardSheet) {
        throw Error('일정 시트 ID나 기존 Apps Script 배포 주소를 설정하세요.');
    }
    if (!config.secureCookies && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(apiOrigin)) {
        throw Error('운영 API는 HTTPS 주소를 사용해야 합니다.');
    }
    return config;
}

function sign(payload, secret) {
    const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const mac = createHmac('sha256', secret).update(data).digest('base64url');
    return data + '.' + mac;
}

function verify(value, kind, secret) {
    if (typeof value !== 'string' || value.length > 4096) return;
    const parts = value.split('.');
    if (parts.length !== 2) return;
    const [data, mac] = parts;
    const expected = createHmac('sha256', secret).update(data).digest();
    const provided = Buffer.from(mac, 'base64url');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return;
    try {
        const body = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
        if (body.kind === kind && Number.isFinite(body.exp) && body.exp > Date.now()) return body;
    } catch { /* An invalid cookie is signed out. */ }
}

function cookieValue(req, name) {
    return req.headers.cookie?.split('; ').find(value => value.startsWith(name + '='))?.slice(name.length + 1);
}

function cookie(name, value, secure, maxAge) {
    return name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax' +
        (secure ? '; Secure' : '') + (maxAge === undefined ? '' : '; Max-Age=' + maxAge);
}

function reply(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

function redirect(res, location, cookies = []) {
    res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Set-Cookie': cookies });
    res.end();
}

async function jsonBody(req) {
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) throw Object.assign(Error('일정 데이터가 너무 큽니다.'), { status: 413 });
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks)); }
    catch { throw Object.assign(Error('올바른 JSON 요청이 아닙니다.'), { status: 400 }); }
}

const assets = new Map([
    ['/', ['index.html', 'text/html']],
    ['/index.html', ['index.html', 'text/html']],
    ['/documents/', ['documents/index.html', 'text/html']],
    ['/documents/index.html', ['documents/index.html', 'text/html']],
    ['/documents/archive.css', ['documents/archive.css', 'text/css']],
    ['/documents/archive.js', ['documents/archive.js', 'text/javascript']],
    ['/documents/drive.js', ['documents/drive.js', 'text/javascript']],
    ['/inspection/', ['inspection/index.html', 'text/html']],
    ['/inspection/index.html', ['inspection/index.html', 'text/html']],
    ['/Quality/', ['Quality/index.html', 'text/html']],
    ['/Quality/index.html', ['Quality/index.html', 'text/html']],
    ['/memo-editor.js', ['memo-editor.js', 'text/javascript']],
    ['/site-config.js', ['site-config.js', 'text/javascript']],
    ['/portal.js', ['portal.js', 'text/javascript']],
    ['/portal.css', ['portal.css', 'text/css']]
]);

const returnPaths = new Set(['/', '/documents/']);
const failures = new Set(['not_approved', 'cancelled', 'login_failed']);
const oauthProblem = () => ({ status: 'error', message: '로그인이 필요합니다.' });

export function createHandler(config, google) {
    const sessionName = config.secureCookies ? '__Host-hellosub-session' : 'hellosub-session';
    const oauthName = config.secureCookies ? '__Host-hellosub-oauth' : 'hellosub-oauth';
    const setCookie = (name, value, maxAge) => cookie(name, value, config.secureCookies, maxAge);
    const clear = name => setCookie(name, '', 0);
    const decode = (req, name, kind) => verify(cookieValue(req, name), kind, config.sessionSecret);
    const loginRedirect = (res, path, error) => {
        const destination = new URL(path, config.publicOrigin);
        if (failures.has(error)) destination.searchParams.set('login', error);
        redirect(res, destination.href, [clear(oauthName)]);
    };

    return async function handler(req, res) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        try {
            const url = new URL(req.url, config.apiOrigin);
            const path = url.pathname;
            if (!path.startsWith('/api/')) {
                if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, { message: '허용되지 않은 요청입니다.' });
                if (path === '/documents') return redirect(res, config.publicOrigin + '/documents/');
                const asset = assets.get(path);
                if (!asset) return reply(res, 404, { message: '페이지를 찾을 수 없습니다.' });
                if (path.startsWith('/Quality/') || path.startsWith('/inspection/')) {
                    const session = decode(req, sessionName, 'session');
                    if (!session || !await google.approved(session.account)) return redirect(res, config.publicOrigin + '/');
                }
                const [name, mime] = asset;
                const body = await readFile(new URL(name, appRoot));
                res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-cache' });
                return res.end(req.method === 'HEAD' ? undefined : body);
            }

            if (req.headers.origin === config.publicOrigin) {
                res.setHeader('Access-Control-Allow-Origin', config.publicOrigin);
                res.setHeader('Access-Control-Allow-Credentials', 'true');
                res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
                res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
                res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
                res.setHeader('Vary', 'Origin');
            }
            if (req.method === 'OPTIONS') {
                if (req.headers.origin !== config.publicOrigin) return reply(res, 403, oauthProblem());
                res.writeHead(204);
                return res.end();
            }
            if (req.method === 'POST' && req.headers.origin !== config.publicOrigin) return reply(res, 403, oauthProblem());

            if (req.method === 'GET' && path === '/api/auth/login') {
                const next = returnPaths.has(url.searchParams.get('next')) ? url.searchParams.get('next') : '/';
                const state = randomBytes(24).toString('base64url');
                const verifier = randomBytes(48).toString('base64url');
                const challenge = createHash('sha256').update(verifier).digest('base64url');
                const signed = sign({ kind: 'oauth', next, state, verifier, exp: Date.now() + OAUTH_SECONDS * 1000 }, config.sessionSecret);
                return redirect(res, google.loginUrl({ state, challenge }), [clear(sessionName), setCookie(oauthName, signed, OAUTH_SECONDS)]);
            }

            if (req.method === 'GET' && path === '/api/auth/callback') {
                const flow = decode(req, oauthName, 'oauth');
                if (!flow || url.searchParams.get('state') !== flow.state) {
                    return loginRedirect(res, '/', 'login_failed');
                }
                if (url.searchParams.has('error') || !url.searchParams.get('code')) return loginRedirect(res, flow.next, 'cancelled');
                try {
                    const account = await google.exchangeGoogleCode(url.searchParams.get('code'), flow.verifier);
                    if (!account || !await google.approved(account)) return loginRedirect(res, flow.next, 'not_approved');
                    const signed = sign({ kind: 'session', account, exp: Date.now() + SESSION_SECONDS * 1000 }, config.sessionSecret);
                    return redirect(res, new URL(flow.next, config.publicOrigin).href, [clear(oauthName), setCookie(sessionName, signed)]);
                } catch {
                    return loginRedirect(res, flow.next, 'login_failed');
                }
            }

            if (req.method === 'POST' && path === '/api/auth/logout') {
                res.setHeader('Set-Cookie', clear(sessionName));
                return reply(res, 200, { status: 'success' });
            }
            const session = decode(req, sessionName, 'session');
            if (!session) return reply(res, 401, oauthProblem());
            if (!await google.approved(session.account)) {
                res.setHeader('Set-Cookie', clear(sessionName));
                return reply(res, 403, { status: 'error', message: '승인이 만료되었거나 삭제되었습니다.' });
            }

            if (req.method === 'GET' && path === '/api/session') {
                return reply(res, 200, { status: 'success', email: session.account.email, folderId: config.documentsFolder });
            }
            if (req.method === 'GET' && path === '/api/dashboard') {
                return reply(res, 200, { status: 'success', ...CAPABILITIES, ...await google.readDashboard() });
            }
            if (req.method === 'POST' && path === '/api/dashboard') {
                const { snapshot, revision } = await jsonBody(req);
                if (typeof revision !== 'string') return reply(res, 409, { message: '최신 일정 데이터를 먼저 불러오세요.' });
                const result = await google.writeDashboard(snapshot, revision);
                if (result.conflict) {
                    return reply(res, 409, { message: '다른 사용자가 일정을 변경했습니다. 현재 편집 내용을 JSON으로 백업하고 페이지를 새로고침하세요.' });
                }
                return reply(res, 200, { status: 'success', ...CAPABILITIES, revision: result.revision });
            }
            if (req.method === 'GET' && path === '/api/documents') {
                return reply(res, 200, { status: 'success', ...await google.listDocuments() });
            }
            if (req.method === 'POST' && path === '/api/documents') {
                const name = url.searchParams.get('name')?.trim();
                const mime = req.headers['content-type'] || 'application/octet-stream';
                const size = Number(req.headers['content-length']);
                if (!name || name.length > 255 || /[\x00-\x1f]/.test(name) ||
                    !/^[\w.+-]+\/[\w.+-]+$/.test(mime) || !Number.isSafeInteger(size) || size <= 0) {
                    return reply(res, 400, { message: '파일 이름, 종류 또는 크기를 확인하세요.' });
                }
                const file = await google.uploadDocument(req, {
                    name, mime, size, category: url.searchParams.get('category'),
                    description: (url.searchParams.get('description') || '').slice(0, 1000)
                });
                return reply(res, 200, { status: 'success', file });
            }
            const id = path.match(/^\/api\/documents\/([A-Za-z0-9_-]+)\/download$/)?.[1];
            if (req.method === 'GET' && validId(id)) {
                const file = await google.downloadDocument(id);
                if (!file) return reply(res, 404, { message: '이 자료를 다운로드할 수 없습니다.' });
                const filename = encodeURIComponent(file.name).replace(/['()*]/g, character =>
                    '%' + character.charCodeAt(0).toString(16).toUpperCase());
                res.writeHead(200, {
                    'Content-Type': 'application/octet-stream',
                    'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
                    'Cache-Control': 'no-store'
                });
                return await pipeline(Readable.fromWeb(file.response.body), res);
            }
            return reply(res, 404, { message: '요청을 찾을 수 없습니다.' });
        } catch (error) {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            reply(res, error.status || 503, {
                status: 'error',
                message: error.status ? error.message : '저장소 요청을 처리하지 못했습니다. 서버의 설정과 Google 파일 권한을 확인하세요.'
            });
        }
    };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const config = configuration(process.env);
    const google = googleServices(config);
    const schedule = config.dashboardAppsScriptUrl
        ? appsScriptDashboard(config.dashboardAppsScriptUrl, config.dashboardGatewaySecret)
        : google;
    const server = createServer(createHandler(config, {
        ...google, readDashboard: schedule.readDashboard, writeDashboard: schedule.writeDashboard
    }));
    server.listen(Number(process.env.PORT || 3000), '0.0.0.0');
}
