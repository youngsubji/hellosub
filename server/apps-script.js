import { createHmac, randomBytes } from 'node:crypto';

const PROTOCOL = 'hellosub-schedule-gateway-v1';

export function isAppsScriptDeployment(url) {
    return typeof url === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{1,150}\/exec$/.test(url);
}

export function appsScriptDashboard(url, secret, transport = fetch) {
    if (!isAppsScriptDeployment(url)) throw Error('올바른 Apps Script 웹 앱 주소를 사용하세요.');

    async function invoke(action, values = {}) {
        const payload = JSON.stringify({ protocol: PROTOCOL, action, issuedAt: Date.now(),
            nonce: randomBytes(24).toString('base64url'), ...values });
        const signature = createHmac('sha256', secret).update(payload).digest('base64url');
        const signal = AbortSignal.timeout(30_000);
        let response = await transport(url, {
            method: 'POST', redirect: 'manual', signal, headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ payload, signature })
        });
        if (response.status === 302 || response.status === 303) {
            let target;
            try { target = new URL(response.headers.get('Location') || '', url); }
            catch { /* An invalid redirect is rejected below. */ }
            if (target?.origin !== 'https://script.googleusercontent.com' || target.username || target.password) {
                throw Object.assign(Error('Apps Script 웹 앱의 배포 액세스 설정을 확인하세요.'), { status: 503 });
            }
            await response.body?.cancel();
            response = await transport(target.href, { redirect: 'error', signal });
        }
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.protocol !== PROTOCOL) {
            throw Object.assign(Error('기존 Apps Script 웹 앱을 최신 로그인 연동 코드로 업데이트하세요.'), { status: 503 });
        }
        if (result.status === 'conflict') return { conflict: true };
        if (result.status !== 'success') {
            throw Object.assign(Error(result.message || 'Apps Script 일정 요청에 실패했습니다.'), { status: 503 });
        }
        return result;
    }

    return {
        async readDashboard() {
            const { data, revision } = await invoke('read');
            if (!Array.isArray(data?.projects) || !Array.isArray(data?.tasks) || typeof revision !== 'string') {
                throw Error('Apps Script의 일정 응답을 확인하세요.');
            }
            return { data, revision };
        },

        async writeDashboard(snapshot, revision) {
            const result = await invoke('write', { snapshot, revision });
            if (result.conflict) return { conflict: true };
            if (typeof result.revision !== 'string') throw Error('Apps Script의 저장 응답을 확인하세요.');
            return { revision: result.revision };
        }
    };
}
