'use strict';

function normalizeMemoRanges(ranges, length, base) {
    if (!Array.isArray(ranges)) return [];
    const result = [];
    const sorted = ranges.slice(0, 2000).filter(range => Number.isInteger(range?.start) && Number.isInteger(range.end))
        .sort((a, b) => a.start - b.start);
    let cursor = 0;
    for (const range of sorted) {
        const start = Math.max(cursor, range.start);
        const end = Math.min(length, range.end);
        if (end <= start) continue;
        const bold = typeof range.bold === 'boolean' && range.bold !== base.bold ? range.bold : undefined;
        const color = ['black', 'blue', 'red'].includes(range.color) && range.color !== base.color ? range.color : undefined;
        if (bold === undefined && color === undefined) continue;
        const previous = result[result.length - 1];
        if (previous?.end === start && previous.bold === bold && previous.color === color) {
            previous.end = end;
        } else {
            result.push({ start, end, ...(bold === undefined ? {} : { bold }), ...(color === undefined ? {} : { color }) });
        }
        cursor = end;
    }
    return result;
}

function normalizeMemoStyle(style, length = 2000) {
    const size = Number(style?.size);
    const base = {
        size: Number.isInteger(size) && size >= 8 && size <= 32 ? size : 10,
        bold: style?.bold === true,
        color: ['black', 'blue', 'red'].includes(style?.color) ? style.color : 'black'
    };
    const ranges = normalizeMemoRanges(style?.ranges, length, base);
    return ranges.length ? { ...base, ranges } : base;
}

function memoColorHex(color) {
    return { black: '#000000', blue: '#1d4ed8', red: '#c42020' }[color];
}

function renderMemoText(text, style) {
    const ranges = normalizeMemoStyle(style, text.length).ranges || [];
    let cursor = 0;
    let html = '';
    for (const { start, end, bold, color } of ranges) {
        html += esc(text.slice(cursor, start));
        const boldValue = bold === undefined ? '' : ` data-memo-bold="${bold}"`;
        const colorValue = color === undefined ? '' : ` data-memo-color="${color}"`;
        const fontWeight = bold === undefined ? '' : `font-weight:${bold ? 700 : 400};`;
        const fontColor = color === undefined ? '' : `color:${memoColorHex(color)};`;
        html += `<span${boldValue}${colorValue} style="${fontWeight}${fontColor}">${esc(text.slice(start, end))}</span>`;
        cursor = end;
    }
    return html + esc(text.slice(cursor));
}

function readMemoContent(editor) {
    let text = '';
    const formats = [];
    const offsets = new Map();
    const plain = {};
    const isBlock = node => node.nodeName === 'DIV' || node.nodeName === 'P';
    function append(value, format) {
        text += value.replace(/\u00a0/g, ' ');
        for (let i = 0; i < value.length; i++) formats.push(format);
    }
    function walk(node, inherited) {
        if (node.nodeType === Node.TEXT_NODE) {
            offsets.set(node, text.length);
            append(node.data, inherited);
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const format = { ...inherited };
        if (node.dataset.memoBold) format.bold = node.dataset.memoBold === 'true';
        if (node.dataset.memoColor) format.color = node.dataset.memoColor;
        const children = Array.from(node.childNodes);
        const edges = [];
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (i && (isBlock(child) || isBlock(children[i - 1]))) append('\n', plain);
            edges.push(text.length);
            if (child.nodeName === 'BR') {
                // The browser keeps a final BR as a caret placeholder.
                if (i < children.length - 1) append('\n', format);
            } else {
                walk(child, format);
            }
        }
        edges.push(text.length);
        offsets.set(node, edges);
    }
    walk(editor, plain);
    return { text, formats, offset: (node, index) => {
        const position = offsets.get(node);
        return typeof position === 'number' ? position + index : position?.[index];
    } };
}

function createMemoEditor(editor, sizeInput, boldButton, colorInput) {
    let base = normalizeMemoStyle();
    let rememberedSelection;

    function selectionIn(content) {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        const start = content.offset(range.startContainer, range.startOffset);
        const end = content.offset(range.endContainer, range.endOffset);
        if (start !== undefined && end !== undefined) return { start, end };
    }

    function selectedFormats(content, range) {
        return content.formats.slice(range.start, range.end);
    }

    function updateControls(content, range) {
        const formats = range ? selectedFormats(content, range) : [];
        const colors = new Set(formats.map(format => format.color ?? base.color));
        const weights = new Set(formats.map(format => format.bold ?? base.bold));
        colorInput.value = colors.size > 1 ? '' : colors.values().next().value ?? base.color;
        boldButton.setAttribute('aria-pressed', weights.size > 1 ? 'mixed' : weights.values().next().value ?? base.bold);
    }

    function rememberSelection() {
        const content = readMemoContent(editor);
        const range = selectionIn(content);
        if (range?.end > range?.start) {
            rememberedSelection = range;
        } else if (document.activeElement === editor) {
            rememberedSelection = undefined;
        }
        updateControls(content, rememberedSelection);
    }

    function collectStyle(formats, length) {
        const ranges = [];
        for (let start = 0; start < length;) {
            const { bold, color } = formats[start];
            let end = start + 1;
            while (end < length && formats[end].bold === bold && formats[end].color === color) end++;
            if (bold !== undefined || color !== undefined) ranges.push({ start, end, bold, color });
            start = end;
        }
        return normalizeMemoStyle({ ...base, ranges }, length);
    }

    function restoreSelection({ start, end }) {
        const range = document.createRange();
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
        let offset = 0;
        let startSet = false;
        while (walker.nextNode()) {
            const node = walker.currentNode;
            const limit = offset + node.length;
            if (!startSet && start <= limit) {
                range.setStart(node, start - offset);
                startSet = true;
            }
            if (end <= limit) {
                range.setEnd(node, end - offset);
                editor.focus({ preventScroll: true });
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                return;
            }
            offset = limit;
        }
    }

    function applyFormat(field, value) {
        const content = readMemoContent(editor);
        const current = selectionIn(content);
        const range = current?.end > current?.start ? current : rememberedSelection;
        const hasSelection = range?.end > range?.start && range.end <= content.text.length;
        const selected = hasSelection ? selectedFormats(content, range) : [];
        const nextValue = field === 'bold'
            ? !(hasSelection ? selected.every(format => format.bold ?? base.bold) : base.bold)
            : value;
        if (hasSelection) {
            for (let i = range.start; i < range.end; i++) {
                content.formats[i] = { ...content.formats[i], [field]: nextValue };
            }
            const top = editor.scrollTop;
            editor.innerHTML = renderMemoText(content.text, collectStyle(content.formats, content.text.length));
            rememberedSelection = range;
            restoreSelection(range);
            editor.scrollTop = top;
        } else {
            base[field] = nextValue;
            editor.style.cssText = memoStyleCSS(base);
        }
        rememberSelection();
    }

    boldButton.addEventListener('pointerdown', rememberSelection);
    colorInput.addEventListener('pointerdown', rememberSelection);
    boldButton.addEventListener('click', () => applyFormat('bold'));
    colorInput.addEventListener('change', () => applyFormat('color', colorInput.value));
    sizeInput.addEventListener('input', () => {
        base.size = normalizeMemoStyle({ size: sizeInput.value }).size;
        editor.style.cssText = memoStyleCSS(base);
    });
    editor.addEventListener('keydown', event => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
            event.key.toLowerCase() !== 'b' || event.isComposing) return;
        event.preventDefault();
        if (!event.repeat) applyFormat('bold');
    });
    editor.addEventListener('input', rememberSelection);
    document.addEventListener('selectionchange', () => {
        if (document.activeElement === editor) rememberSelection();
    });
    editor.addEventListener('paste', event => {
        event.preventDefault();
        const content = readMemoContent(editor);
        const range = selectionIn(content);
        const replaced = range ? range.end - range.start : 0;
        const remaining = Math.max(0, 2000 - content.text.length + replaced);
        const text = (event.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n').slice(0, remaining);
        if (text) document.execCommand('insertText', false, text);
    });
    editor.addEventListener('drop', event => event.preventDefault());

    return {
        load(text, style) {
            const normalized = normalizeMemoStyle(style, text.length);
            const { ranges, ...format } = normalized;
            base = format;
            rememberedSelection = undefined;
            sizeInput.value = base.size;
            editor.style.cssText = memoStyleCSS(base);
            editor.innerHTML = renderMemoText(text, normalized);
            editor.scrollTop = 0;
            updateControls({ formats: [] });
        },
        save() {
            const { text, formats } = readMemoContent(editor);
            const memo = text.trimEnd();
            return { memo, memoStyle: collectStyle(formats, memo.length) };
        }
    };
}
