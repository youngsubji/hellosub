import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { configuration, createHandler } from './index.js';
import { prepareRows, readSnapshot, revisionFor } from './sheet-data.js';

test('Google sign-in gates the schedule and Drive with one authenticated session', async t => {
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const config = configuration({
        PUBLIC_ORIGIN: origin,
        SESSION_SECRET: 'test-secret-for-local-fixture-and-not-for-production',
        GOOGLE_CLIENT_ID: 'client.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'fixture-secret',
        APPROVAL_SHEET_ID: 'approval',
        DASHBOARD_SHEET_ID: 'dashboard'
    });
    let allowed = false;
    let exchangeCalls = 0;
    let receivedUpload;
    const google = {
        loginUrl({ state, challenge }) {
            assert.equal(challenge.length, 43);
            return 'https://accounts.google.com/mock?state=' + state;
        },
        async exchangeGoogleCode(code, verifier) {
            assert.equal(code, 'google-code');
            assert.equal(verifier.length, 64);
            exchangeCalls++;
            return { email: 'approved@example.com', sub: 'google-account', authoritative: true };
        },
        async approved(account) {
            return allowed && account.email === 'approved@example.com';
        },
        async readDashboard() {
            return { data: { projects: [], tasks: [] }, revision: 'rev-1' };
        },
        async writeDashboard(snapshot, revision) {
            assert.deepEqual(snapshot, { projects: [], tasks: [] });
            return revision === 'rev-1' ? { revision: 'rev-2' } : { conflict: true };
        },
        async listDocuments() {
            return { folder: { id: config.documentsFolder, name: '자료실' }, files: [] };
        },
        async uploadDocument(stream, details) {
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            receivedUpload = { ...details, content: Buffer.concat(chunks).toString() };
            return { id: 'test-file', name: details.name };
        },
        async downloadDocument(id) {
            return id === 'test-file' ? { name: '테스트.txt', response: new Response('본문') } : null;
        }
    };
    server.on('request', createHandler(config, google));
    const request = (path, opts) => fetch(origin + path, { redirect: 'manual', ...opts });
    const plainCookie = (res, name) => res.headers.getSetCookie().find(line => line.startsWith(name + '='))?.split(';')[0];
    const login = async () => {
        const res = await request('/api/auth/login?next=/documents/');
        assert.equal(res.status, 303);
        return {
            state: new URL(res.headers.get('Location')).searchParams.get('state'),
            cookie: plainCookie(res, 'hellosub-oauth')
        };
    };

    assert.equal((await request('/api/dashboard')).status, 401);
    assert.equal((await request('/api/documents')).status, 401);
    const initial = await login();
    assert.equal((await request('/api/auth/callback?code=google-code&state=incorrect', {
        headers: { Cookie: initial.cookie }
    })).headers.get('Location'), origin + '/?login=login_failed');
    assert.equal(exchangeCalls, 0);

    const callback = async () => {
        const flow = await login();
        return request('/api/auth/callback?code=google-code&state=' + flow.state, { headers: { Cookie: flow.cookie } });
    };
    const rejected = await callback();
    assert.equal(rejected.headers.get('Location'), origin + '/documents/?login=not_approved');
    assert.equal(plainCookie(rejected, 'hellosub-session'), undefined);

    allowed = true;
    const passed = await callback();
    assert.equal(passed.headers.get('Location'), origin + '/documents/');
    assert.match(passed.headers.getSetCookie().find(line => line.startsWith('hellosub-session=')), /HttpOnly; SameSite=Lax/);
    const session = plainCookie(passed, 'hellosub-session');
    const headers = { Cookie: session, Origin: origin };
    assert.equal((await (await request('/api/session', { headers })).json()).email, 'approved@example.com');
    assert.equal((await request('/api/session', { headers: { Cookie: session + 'tampered' } })).status, 401);
    assert.equal((await (await request('/api/dashboard', { headers })).json()).revision, 'rev-1');
    assert.equal((await (await request('/api/documents', { headers })).json()).folder.id, config.documentsFolder);

    const data = JSON.stringify({ snapshot: { projects: [], tasks: [] }, revision: 'rev-1' });
    assert.equal((await request('/api/dashboard', {
        method: 'POST', body: data, headers: { ...headers, Origin: 'https://unrelated.example' }
    })).status, 403);
    assert.equal((await (await request('/api/dashboard', { method: 'POST', body: data, headers })).json()).revision, 'rev-2');
    const stale = await request('/api/dashboard', {
        method: 'POST', headers, body: JSON.stringify({ snapshot: { projects: [], tasks: [] }, revision: 'stale' })
    });
    assert.equal(stale.status, 409);
    const upload = await request('/api/documents?name=test.txt&category=기타', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body: 'document'
    });
    assert.equal((await upload.json()).file.id, 'test-file');
    assert.equal(receivedUpload.content, 'document');
    assert.equal((await request('/api/documents/outside-folder/download', { headers })).status, 404);
    const download = await request('/api/documents/test-file/download', { headers });
    assert.match(download.headers.get('Content-Disposition'), /^attachment; filename\*=UTF-8''/);
    assert.equal(await download.text(), '본문');
    const logout = await request('/api/auth/logout', { method: 'POST', headers });
    assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0/);
    allowed = false;
    assert.equal((await request('/api/documents', { headers })).status, 403);
});

test('the Sheets adapter reads legacy dates and round trips images and memo formatting', () => {
    const older = [
        [Array(9).fill('헤더'), ['p1', '일정', '담당자', 46000, '2026-12-10', '진행', '#4777ed', '메모', '']],
        [Array(9).fill('헤더'), ['t1', 'p1', '하위 업무', '담당자', '2026-12-01', '2026-12-03', '완료', '', '']]
    ];
    const initial = readSnapshot(older);
    assert.match(initial.projects[0].start, /^20\d\d-\d\d-\d\d$/);
    initial.projects[0].images = [{ name: '샘플.webp', dataUrl: 'data:image/webp;base64,AAAA' }];
    initial.projects[0].memoStyle = { size: 14, bold: false, color: 'black', ranges: [
        { start: 0, end: 1, color: 'red' }
    ] };
    const written = prepareRows(initial, older);
    assert.deepEqual(readSnapshot(written), initial);
    assert.notEqual(revisionFor(older), revisionFor(written));
    const userColumn = structuredClone(older);
    userColumn[0][1][12] = '보존해야 할 값';
    assert.throws(() => prepareRows(initial, userColumn), /M열/);
});
