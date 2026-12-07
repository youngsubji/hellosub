import { createHash } from 'node:crypto';

export const TABS = ['프로젝트', '하위업무'];
const DETAILS = ['첨부 이미지 1', '첨부 이미지 2', '첨부 이미지 3', '메모 서식 (JSON)'];
const HEADERS = [
    ['프로젝트 ID', '프로젝트명', '담당자', '시작일', '종료일', '진행상태', '색상', '메모', '최종수정일시'],
    ['업무 ID', '소속 프로젝트 ID', '업무명', '담당자', '시작일', '종료일', '진행상태', '메모', '최종수정일시']
];
const COLORS = ['black', 'blue', 'red'];
const asText = value => String(value ?? '');

export function revisionFor(tables) {
    return createHash('sha256').update(JSON.stringify(tables)).digest('hex');
}

function dateValue(value) {
    if (typeof value === 'number') return new Date((value - 25569) * 86400000).toISOString().slice(0, 10);
    return asText(value).trim();
}

function memoStyle(value, length) {
    if (!value || typeof value !== 'object') return undefined;
    const size = Number(value.size);
    const style = {
        size: Number.isInteger(size) && size >= 8 && size <= 32 ? size : 10,
        bold: value.bold === true,
        color: COLORS.includes(value.color) ? value.color : 'black'
    };
    const input = Array.isArray(value.packedRanges)
        ? value.packedRanges.slice(0, 2000).filter(Array.isArray).map(([start, end, weight, color]) => ({
            start, end, bold: weight === 0 ? undefined : weight === 2, color: COLORS[color - 1]
        }))
        : Array.isArray(value.ranges) ? value.ranges.slice(0, 2000) : [];
    let previousEnd = 0;
    const ranges = [];
    for (const range of input) {
        if (!Number.isInteger(range?.start) || !Number.isInteger(range.end)) continue;
        const start = Math.max(previousEnd, range.start);
        const end = Math.min(length, range.end);
        if (start >= end) continue;
        const bold = typeof range.bold === 'boolean' && range.bold !== style.bold ? range.bold : undefined;
        const color = COLORS.includes(range.color) && range.color !== style.color ? range.color : undefined;
        if (bold === undefined && color === undefined) continue;
        ranges.push({ start, end, ...(bold === undefined ? {} : { bold }), ...(color === undefined ? {} : { color }) });
        previousEnd = end;
    }
    if (ranges.length) style.ranges = ranges;
    return style;
}

function memoCell(style) {
    if (!style) return '';
    const { ranges, ...base } = style;
    if (ranges?.length) base.packedRanges = ranges.map(({ start, end, bold, color }) =>
        [start, end, bold === undefined ? 0 : bold ? 2 : 1, COLORS.indexOf(color) + 1]);
    return JSON.stringify(base);
}

function validImage(image) {
    return typeof image?.name === 'string' && image.name.length > 0 && image.name.length <= 100 &&
        typeof image.dataUrl === 'string' && image.dataUrl.length <= 36000 &&
        /^data:image\/(?:webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(image.dataUrl);
}

function rowsToItems(table, task) {
    const [header = [], ...rows] = table;
    const hasImages = DETAILS.slice(0, 3).every((label, i) => header[9 + i] === label);
    return rows.filter(row => row[0] && row[task ? 2 : 1]).map(row => {
        const memo = asText(row[7]);
        const item = {
            id: asText(row[0]),
            name: asText(row[task ? 2 : 1]),
            owner: asText(row[task ? 3 : 2]),
            start: dateValue(row[task ? 4 : 3]),
            end: dateValue(row[task ? 5 : 4]),
            status: asText(row[task ? 6 : 5]) || '대기',
            memo,
            images: hasImages ? row.slice(9, 12).filter(Boolean).map(cell => {
                const image = JSON.parse(cell);
                if (!validImage(image)) throw Error('시트의 이미지 데이터 형식을 확인하세요.');
                return image;
            }) : []
        };
        if (task) item.projectId = asText(row[1]);
        else item.color = asText(row[6]) || '#4777ed';
        if (header[12] === DETAILS[3] && row[12]) {
            item.memoStyle = memoStyle(JSON.parse(row[12]), memo.length);
        }
        return item;
    });
}

export function readSnapshot(tables) {
    return { version: '1.3.2', projects: rowsToItems(tables[0], false), tasks: rowsToItems(tables[1], true) };
}

export function prepareRows(snapshot, tables) {
    const current = readSnapshot(tables);
    if (!Array.isArray(snapshot?.projects) || !Array.isArray(snapshot?.tasks)) throw Error('일정 데이터 형식을 확인하세요.');
    const projectIds = new Set(snapshot.projects.map(row => row?.id));
    if (projectIds.size !== snapshot.projects.length || new Set(snapshot.tasks.map(row => row?.id)).size !== snapshot.tasks.length) {
        throw Error('중복된 일정 ID가 있습니다.');
    }
    const now = new Date().toISOString();
    let imageChars = 0;
    return [snapshot.projects, snapshot.tasks].map((items, tab) => {
        const [header = [], ...oldRows] = tables[tab];
        if (header[12] !== DETAILS[3] && (header[12] || oldRows.some(row => row[12]))) {
            throw Error('메모 서식에 사용할 M열의 기존 데이터를 확인하세요.');
        }
        if (!DETAILS.slice(0, 3).every((label, i) => header[9 + i] === label) &&
            tables[tab].some(row => row.slice(9, 12).some(Boolean))) {
            throw Error('첨부 이미지에 사용할 J~L열의 기존 데이터를 확인하세요.');
        }
        const previous = new Map((tab ? current.tasks : current.projects).map(item => [item.id, item]));
        const rows = [[...HEADERS[tab], ...DETAILS]];
        for (const item of items) {
            if (!item || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string' ||
                typeof item.owner !== 'string' || typeof item.start !== 'string' || typeof item.end !== 'string' ||
                (tab && !projectIds.has(item.projectId))) throw Error('일정 항목의 필수값을 확인하세요.');
            const saved = previous.get(item.id);
            const memo = asText(item.memo);
            const style = item.memoStyle === undefined
                ? (saved?.memo === memo ? saved.memoStyle : saved?.memoStyle && memoStyle({ ...saved.memoStyle, ranges: [] }, memo.length))
                : memoStyle(item.memoStyle, memo.length);
            const images = item.images ?? saved?.images ?? [];
            if (!Array.isArray(images) || images.length > 3 || !images.every(validImage)) throw Error('첨부 이미지 형식을 확인하세요.');
            imageChars += images.reduce((total, image) => total + image.dataUrl.length + image.name.length, 0);
            if (imageChars > 2_000_000) throw Error('전체 첨부 이미지 용량을 초과했습니다.');
            const imageCells = images.map(({ name, dataUrl }) => JSON.stringify({ name, dataUrl }));
            while (imageCells.length < 3) imageCells.push('');
            const common = [item.name, item.owner, item.start, item.end, asText(item.status)];
            const values = tab ? [item.id, item.projectId, ...common] : [item.id, ...common, asText(item.color) || '#4777ed'];
            rows.push([...values, memo, now, ...imageCells, memoCell(style)]);
        }
        while (rows.length < tables[tab].length) rows.push(Array(13).fill(''));
        return rows;
    });
}
