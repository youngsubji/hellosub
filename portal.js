'use strict';

(() => {
    const endpoint = window.HELLOSUB_SITE?.apiOrigin || location.origin;
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('hellosub-portal-auth') : null;
    const next = location.pathname.startsWith('/documents') ? '/documents/' : '/';
    const loginMessages = {
        not_approved: '승인 목록에 등록된 Google 계정으로 로그인하세요.',
        cancelled: '로그인이 취소되었습니다.',
        login_failed: 'Google 로그인을 완료하지 못했습니다. 잠시 후 다시 시도하세요.'
    };
    let login;
    let status;
    let loginButton;
    let clearView = () => {};
    let accessGeneration = 0;

    function lock(text = '') {
        accessGeneration++;
        document.body.setAttribute('data-portal-locked', '');
        if (login) login.hidden = false;
        if (status) status.textContent = text;
        document.querySelectorAll('[data-portal-email]').forEach(element => { element.textContent = ''; });
        clearView();
        if (text && loginButton) loginButton.focus({ preventScroll: true });
    }

    async function request(path, options = {}) {
        const response = await fetch(new URL(path, endpoint), {
            ...options, credentials: 'include', cache: 'no-store'
        });
        if (response.ok && options.download) return response;
        const contentType = response.headers.get('Content-Type') || '';
        if (!contentType.includes('application/json')) throw Error('로그인 서버 주소와 배포 상태를 확인하세요.');
        const data = await response.json();
        if (!response.ok) {
            const error = Object.assign(Error(data.message || '요청을 처리하지 못했습니다.'), { status: response.status });
            if ((response.status === 401 || response.status === 403) && path !== '/api/auth/logout') lock(error.message);
            throw error;
        }
        return data;
    }

    async function logout() {
        try {
            await request('/api/auth/logout', { method: 'POST' });
            channel?.postMessage('logout');
            lock('로그아웃했습니다.');
        } catch {
            const button = document.querySelector('[data-portal-logout]');
            let notice = document.getElementById('portal-action-status');
            if (!notice) {
                notice = document.createElement('span');
                notice.id = 'portal-action-status';
                notice.setAttribute('role', 'status');
                button?.after(notice);
            }
            notice.textContent = '로그아웃 요청을 완료하지 못했습니다. 다시 시도하세요.';
        }
    }

    async function start({ authorized, signedOut } = {}) {
        clearView = signedOut || (() => {});
        login = document.createElement('section');
        login.className = 'portal-login';
        login.setAttribute('aria-labelledby', 'portal-login-title');
        login.innerHTML = `<div class="portal-login-content">
            <h1 id="portal-login-title">로그인</h1>
            <a class="portal-login-button" href="#">Google 계정으로 로그인</a>
            <p class="portal-login-status" role="status">로그인 상태를 확인하는 중입니다.</p>
            </div><div class="portal-login-support">사전 승인된 이메일로 로그인할 수 있습니다.</div>`;
        document.body.prepend(login);
        status = login.querySelector('[role="status"]');
        loginButton = login.querySelector('a');
        const url = new URL('/api/auth/login', endpoint);
        url.searchParams.set('next', next);
        loginButton.href = url.href;
        document.querySelectorAll('[data-portal-logout]').forEach(button => button.addEventListener('click', logout));
        channel?.addEventListener('message', event => {
            if (event.data === 'logout') lock('다른 탭에서 로그아웃했습니다.');
        });
        const locationUrl = new URL(location.href);
        const result = locationUrl.searchParams.get('login');
        if (result && Object.hasOwn(loginMessages, result)) {
            status.textContent = loginMessages[result];
            locationUrl.searchParams.delete('login');
            history.replaceState(null, '', locationUrl);
            return;
        }
        try {
            const generation = accessGeneration;
            const account = await request('/api/session');
            if (generation !== accessGeneration) return;
            document.querySelectorAll('[data-portal-email]').forEach(element => { element.textContent = account.email; });
            await authorized?.(account);
            if (generation !== accessGeneration) return;
            login.hidden = true;
            document.body.removeAttribute('data-portal-locked');
            window.dispatchEvent(new Event('hellosub:ready'));
        } catch (error) {
            if (error.status === 401 || error.status === 403) {
                status.textContent = error.status === 403 ? error.message : '';
            } else {
                status.textContent = '저장소 연결을 확인하지 못했습니다. ' + error.message;
            }
        }
    }

    window.HelloSubPortal = Object.freeze({ request, start, isLocked: () => document.body.hasAttribute('data-portal-locked') });
})();
