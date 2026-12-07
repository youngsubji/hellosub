import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import { appsScriptDashboard } from './apps-script.js';
import { buildAppsScript } from './build-apps-script.js';
import { configuration } from './index.js';

const deployment = 'https://script.google.com/macros/s/test-web-app/exec';
const secret = 'fixture-shared-key-for-tests-only-not-production';

test('the Apps Script bundle avoids unsupported numeric separators', () => {
    assert.doesNotMatch(buildAppsScript(), /\b\d[\d_]*_\d/);
});

function appsScriptFixture() {
    const tables = [
        [Array(9).fill('기존 헤더'), ['p1', '기존 일정', '담당자', '2026-12-01', '2026-12-16', '진행', '#4777ed', '기존 메모', '']],
        [Array(9).fill('기존 헤더')]
    ];
    const grid = [9, 9];
    const seen = new Map();
    let loads = 0;
    let writes = 0;
    let locked = false;
    const spreadsheet = {
        getId: () => 'original-sheet',
        getSpreadsheetTimeZone: () => 'Asia/Seoul',
        getSheetByName(name) {
            const index = ['프로젝트', '하위업무'].indexOf(name);
            if (index < 0) return;
            return {
                getLastRow: () => tables[index].findLastIndex(row => row.some(value => value !== '')) + 1,
                getMaxColumns: () => grid[index],
                getMaxRows: () => 100,
                getRange(_start, _column, height, width) {
                    return { getValues: () => Array.from({ length: height }, (_, r) =>
                        Array.from({ length: width }, (_, c) => tables[index][r]?.[c] ?? '')) };
                },
                insertColumnsAfter(column, count) {
                    assert.equal(column, grid[index]);
                    grid[index] += count;
                },
            };
        }
    };
    const apps = vm.createContext({
        ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: body => ({
            setMimeType: () => JSON.parse(body)
        }) },
        PropertiesService: { getScriptProperties: () => ({ getProperty: key => key === 'HELLOSUB_GATEWAY_SECRET' && secret }) },
        Utilities: {
            Charset: { UTF_8: 'utf-8' },
            DigestAlgorithm: { SHA_256: 'sha-256' },
            newBlob: value => ({ getBytes: () => Buffer.from(value) }),
            base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'),
            computeHmacSha256Signature: (text, key) => createHmac('sha256', key).update(text).digest(),
            computeDigest: (_algorithm, text) => createHash('sha256').update(text).digest(),
        },
        CacheService: { getScriptCache: () => ({ get: key => seen.get(key), put: (key, value) => seen.set(key, value) }) },
        LockService: { getScriptLock: () => ({
            waitLock() { assert.equal(locked, false); locked = true; },
            releaseLock() { assert.equal(locked, true); locked = false; }
        }) },
        SpreadsheetApp: {
            openById(id) { assert.equal(id, 'original-sheet'); loads++; return spreadsheet; },
            flush() { assert.equal(locked, true); }
        },
        ScriptApp: { getOAuthToken: () => 'fixture-token-from-google' },
        UrlFetchApp: {
            fetch(url, options) {
                assert.match(url, /original-sheet\/values:batchUpdate$/);
                assert.equal(locked, true);
                const body = JSON.parse(options.payload);
                assert.equal(body.valueInputOption, 'RAW');
                tables[0] = body.data[0].values;
                tables[1] = body.data[1].values;
                writes++;
                return { getResponseCode: () => 200 };
            }
        }
    });
    vm.runInContext(buildAppsScript().replace("const SPREADSHEET_ID = '';", "const SPREADSHEET_ID = 'original-sheet';"), apps);
    return { apps, calls: () => ({ loads, writes }) };
}

test('the same deployment denies anonymous access and updates the original sheet through signed requests', async () => {
    const { apps, calls } = appsScriptFixture();
    assert.equal(apps.doGet().status, 'error');
    assert.equal(apps.doPost({ postData: { contents: '{"projects":[],"tasks":[]}' } }).status, 'error');
    assert.deepEqual(calls(), { loads: 0, writes: 0 });

    let lastEnvelope;
    const gatewayResults = [];
    const storage = appsScriptDashboard(deployment, secret, async (url, options) => {
        if (url === deployment) {
            assert.equal(options.redirect, 'manual');
            assert.equal(options.method, 'POST');
            lastEnvelope = options.body;
            gatewayResults.push(apps.doPost({ postData: { contents: options.body } }));
            return new Response(null, { status: 302, headers: {
                Location: 'https://script.googleusercontent.com/macros/echo?test=verified'
            } });
        }
        assert.equal(url, 'https://script.googleusercontent.com/macros/echo?test=verified');
        assert.equal(options.redirect, 'error');
        assert.equal(options.body, undefined);
        return Response.json(gatewayResults.shift());
    });

    const original = await storage.readDashboard();
    assert.equal(original.data.projects[0].name, '기존 일정');
    assert.equal(apps.doPost({ postData: { contents: lastEnvelope } }).status, 'error');
    assert.deepEqual(calls(), { loads: 1, writes: 0 });

    const edited = structuredClone(original.data);
    edited.projects[0].memo = '=수식처럼보이는 메모';
    const updated = await storage.writeDashboard(edited, original.revision);
    assert.notEqual(updated.revision, original.revision);
    assert.deepEqual(await storage.writeDashboard(original.data, original.revision), { conflict: true });
    const latest = await storage.readDashboard();
    assert.equal(latest.revision, updated.revision);
    assert.equal(latest.data.projects[0].memo, '=수식처럼보이는 메모');
    assert.equal(calls().writes, 1);
});

test('the server rejects a legacy deployment response and never sends credentials through an unrelated redirect', async () => {
    const legacy = appsScriptDashboard(deployment, secret, async () => Response.json({ status: 'success', data: {} }));
    await assert.rejects(legacy.readDashboard(), /업데이트/);
    const changed = appsScriptDashboard(deployment, secret, async (url) => {
        assert.equal(url, deployment);
        return new Response(null, { status: 302, headers: { Location: 'https://accounts.google.com/signin' } });
    });
    await assert.rejects(changed.readDashboard(), /배포 액세스/);
});

test('Apps Script mode configures the dashboard without exposing or requiring a spreadsheet ID', () => {
    const env = {
        SESSION_SECRET: 'server-cookie-key-not-the-gateway-secret-value',
        GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'oauth-key',
        APPROVAL_SHEET_ID: 'approval',
        DASHBOARD_APPS_SCRIPT_URL: deployment,
        DASHBOARD_GATEWAY_SECRET: secret
    };
    assert.equal(configuration(env).dashboardSheet, undefined);
    assert.equal(configuration(env).dashboardAppsScriptUrl, deployment);
    assert.throws(() => configuration({ ...env, DASHBOARD_SHEET_ID: 'some-other-id' }), /비워 두세요/);
    assert.throws(() => configuration({ ...env, DASHBOARD_GATEWAY_SECRET: env.SESSION_SECRET }), /서버 전용/);
});
