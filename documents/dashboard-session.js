const dashboardKey = 'hellosub.documents.dashboardSession';
const fragmentPrefix = '#dashboard-';
const channelPrefix = 'hellosub.documents.dashboard.';

export function bindDashboardSession(link) {
    if (!globalThis.BroadcastChannel || !globalThis.crypto?.randomUUID) return;

    let previous;
    try {
        if (performance.getEntriesByType('navigation')[0]?.type === 'reload') {
            previous = JSON.parse(sessionStorage.getItem(dashboardKey));
        }
    } catch { /* A dashboard can keep its connection in memory. */ }

    const id = previous?.id || crypto.randomUUID();
    let session = previous?.session;
    function save() {
        try {
            sessionStorage.setItem(dashboardKey, JSON.stringify({ id, session }));
        } catch { /* The current dashboard still holds the connection. */ }
    }
    save();

    const url = new URL(link.href);
    url.hash = fragmentPrefix + id;
    link.href = url.href;

    const channel = new BroadcastChannel(channelPrefix + id);
    channel.addEventListener('message', ({ data }) => {
        if (data?.type === 'read') {
            channel.postMessage({ type: 'session', request: data.request, session });
        } else if (data?.type === 'save') {
            session = data.session;
            save();
            channel.postMessage({ type: 'changed', session });
        } else if (data?.type === 'clear' && session?.accessToken === data.accessToken) {
            session = data.expired && session?.loginHint
                ? { clientId: session.clientId, loginHint: session.loginHint }
                : undefined;
            save();
            channel.postMessage({ type: 'changed', session });
        }
    });
    const ready = () => channel.postMessage({ type: 'ready' });
    window.addEventListener('pageshow', ready);
    window.addEventListener('pagehide', () => channel.postMessage({ type: 'away' }));
    ready();
}

export function connectToDashboard(onUpdate) {
    if (!globalThis.BroadcastChannel || !globalThis.crypto?.randomUUID ||
        !location.hash.startsWith(fragmentPrefix)) return;

    const id = location.hash.slice(fragmentPrefix.length);
    if (!/^[a-f0-9-]{36}$/.test(id)) return;

    const channel = new BroadcastChannel(channelPrefix + id);
    channel.addEventListener('message', ({ data }) => {
        if (data?.type === 'ready' || data?.type === 'away' || data?.type === 'changed') {
            onUpdate(data);
        }
    });

    return {
        read() {
            return new Promise(resolve => {
                const request = crypto.randomUUID();
                function finish(session) {
                    clearTimeout(timeout);
                    channel.removeEventListener('message', receive);
                    resolve(session);
                }
                function receive({ data }) {
                    if (data?.type === 'session' && data.request === request) finish(data.session);
                }
                const timeout = setTimeout(finish, 1500);
                channel.addEventListener('message', receive);
                channel.postMessage({ type: 'read', request });
            });
        },
        save(session) {
            channel.postMessage({ type: 'save', session });
        },
        clear(accessToken, expired) {
            channel.postMessage({ type: 'clear', accessToken, expired });
        },
    };
}
