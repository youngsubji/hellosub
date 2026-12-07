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
        try {
            const url = new URL(file.webViewLink, 'https://drive.google.com');
            if (url.protocol === 'https:' && ['drive.google.com', 'docs.google.com'].includes(url.hostname)) return url.href;
        } catch { /* Fall back to the file's Drive ID. */ }
    }
    const path = file.mimeType === FOLDER_MIME ? '/drive/folders/' : '/file/d/';
    return 'https://drive.google.com' + path + encodeURIComponent(file.id) +
        (file.mimeType === FOLDER_MIME ? '' : '/view');
}

export function openDrive() {
    return {
        list() {
            return window.HelloSubPortal.request('/api/documents');
        },

        async upload(file, category, description) {
            const query = new URLSearchParams({ name: file.name, category, description });
            const result = await window.HelloSubPortal.request('/api/documents?' + query, {
                method: 'POST',
                headers: { 'Content-Type': file.type || 'application/octet-stream' },
                body: file,
            });
            return result.file;
        },

        async download(file) {
            const response = await window.HelloSubPortal.request('/api/documents/' + encodeURIComponent(file.id) + '/download', {
                download: true
            });
            return { blob: await response.blob(), name: file.name + (exportTypes.get(file.mimeType)?.[1] || '') };
        }
    };
}
