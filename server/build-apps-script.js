import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function buildAppsScript() {
    const source = readFileSync(new URL('./sheet-data.js', import.meta.url), 'utf8');
    const revision = /^export function revisionFor\(tables\) \{\n[^\n]*\n\}\n/m;
    if (!revision.test(source)) throw Error('Apps Script 번들의 시트 버전 계산을 확인하세요.');
    const dataHelpers = source.replace(/^import [^\n]*\n/gm, '').replace(revision, '').replace(/^export /gm, '');
    const gateway = readFileSync(new URL('./apps-script/gateway.gs', import.meta.url), 'utf8');
    return gateway + '\n' + dataHelpers;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(buildAppsScript());
