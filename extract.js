// ════════════════════════════════════════════════════════════
//  TestFunda Extractor  –  extract.js
// ════════════════════════════════════════════════════════════

// ── Utility ─────────────────────────────────────────────────
function updateProgress(text, percent) {
    try { chrome.runtime.sendMessage({ type: "UPDATE_PROGRESS", text, percent: Math.round(percent) }); } catch (e) { }
}
const delay = ms => new Promise(res => setTimeout(res, ms));

// Polls until predicate() returns truthy, or maxMs elapsed.
async function waitFor(predicate, maxMs = 2000, intervalMs = 50) {
    let elapsed = 0;
    while (elapsed < maxMs) {
        if (predicate()) return true;
        await delay(intervalMs);
        elapsed += intervalMs;
    }
    return false;
}

function norm(s) {
    return s ? s.replace(/\s+/g, ' ').trim().toLowerCase() : '';
}

// ── Helper: switch dropdown to a section by index, wait for reload ──
async function switchSection(selectEl, idx) {
    if (!selectEl || idx < 0 || idx >= selectEl.options.length) return;
    if (selectEl.selectedIndex === idx) return;

    let prevLinks = document.querySelectorAll('a.fa-stack');
    let prevCount = prevLinks.length;
    let prevContent = Array.from(prevLinks).map(a => a.innerText.trim()).join('|');

    selectEl.selectedIndex = idx;
    selectEl.dispatchEvent(new Event('change', { bubbles: true }));

    await waitFor(() => {
        let links = document.querySelectorAll('a.fa-stack');
        let count = links.length;
        let content = Array.from(links).map(a => a.innerText.trim()).join('|');
        return count !== prevCount || content !== prevContent;
    }, 2500);

    await delay(50); // small settle for Angular $apply to finish
}

function parseTimeToSeconds(t) {
    if (!t) return 0;
    let s = 0;
    let h = t.match(/(\d+)\s*hr/); if (h) s += +h[1] * 3600;
    let m = t.match(/(\d+)\s*min/); if (m) s += +m[1] * 60;
    let sc = t.match(/(\d+)\s*s\b/); if (sc) s += +sc[1];
    return s;
}

// ── Parse per-question stats from Sectional Analysis overview table ──
// textContent reads display:none cells; innerText does NOT.
function extractOverviewStats() {
    let qStats = {};  // { sectionName: { "1": {...}, "2": {...} } }
    let globalStats = {}; // fallback: { "1": {...} } (cross-section)

    // Target rows with sly-repeat → only the per-question data rows
    let dataRows = document.querySelectorAll('tr[sly-repeat]');

    dataRows.forEach(row => {
        let tds = row.querySelectorAll('td');
        if (tds.length < 5) return;

        // Q# — first td.  textContent avoids display:none issues.
        let rawFirst = tds[0].textContent.trim();
        let qNum = rawFirst.split(/[\s\n]/)[0].trim();
        if (!qNum || isNaN(+qNum)) return;

        // Section name — walk up to the enclosing accordion panel heading
        let panel = row.closest('[uib-accordion-group], .panel.ng-scope, .panel');
        let secName = '';
        if (panel) {
            let headClone = panel.querySelector('.panel-heading')?.cloneNode(true);
            if (headClone) {
                headClone.querySelectorAll('i').forEach(i => i.remove()); // strip FA icons
                secName = headClone.textContent.replace(/\s+/g, ' ').trim();
            }
        }
        if (!secName) return;
        if (!qStats[secName]) qStats[secName] = {};

        // Difficulty — span.cLOD[data-value]
        let dSpan = row.querySelector('span.cLOD[data-value]');
        let dVal = dSpan ? dSpan.getAttribute('data-value') : '';
        let diff = { 1: 'Easy', 2: 'Moderate', 3: 'Difficult' }[dVal] || '';

        // Time Taken — scan all tds with textContent; find first that looks like a duration
        // Must: contain a time unit | must NOT contain "/" (marks) or "%" or "N.A"
        let timeTaken = '';
        for (let td of tds) {
            let txt = td.textContent.trim();
            if (txt.length < 60 &&
                /\d+\s*(hr|hour|min|minute|s)\b/i.test(txt) &&
                !txt.includes('/') &&
                !txt.includes('%') &&
                !txt.includes('N.A')) {
                timeTaken = txt.replace(/\s+/g, ' ').trim();
                break;
            }
        }

        // Status — span.cURT[data-value]
        // Confirmed from Exam Reports.html: data-value "1"=Correct, "2"=Wrong, else=Unattempted
        let sSpan = row.querySelector('span.cURT[data-value]');
        let sVal = sSpan ? sSpan.getAttribute('data-value') : '';
        let status = 'Unattempted';
        if (sVal === '1') status = 'Correct';
        else if (sVal === '2') status = 'Wrong';

        let entry = { diff, timeTaken, status };
        qStats[secName][qNum] = entry;
        globalStats[qNum] = entry; // cross-section fallback
    });

    console.log('[TestFunda Extractor] Overview stats:', Object.keys(qStats).map(k => `${k}(${Object.keys(qStats[k]).length})`).join(', '));
    return { qStats, globalStats };
}

// ── Parse question content HTML + detect answer from option colours ──
// Returns { html, yourLetter, correctLetter, detectedStatus }
function parseContent(element, sectionName) {
    let el = element.cloneNode(true);

    // Fix relative image URLs
    el.querySelectorAll('img').forEach(img => {
        let src = img.getAttribute('src') || img.getAttribute('ng-src');
        if (src && !src.startsWith('http') && !src.startsWith('data:')) {
            img.src = new URL(src, window.location.href).href;
        } else if (src) {
            img.src = src;
        }
        img.removeAttribute('ng-src');
    });

    // Expand accordion panels
    el.querySelectorAll('.panel-collapse').forEach(p => {
        p.style.height = 'auto';
        p.classList.add('in');
        p.classList.remove('collapse');
    });

    // ── First pass: strip inline typography styles so our CSS cascade applies ──────────────
    // TestFunda inlines its own font-size on nearly every element.
    el.querySelectorAll('*').forEach(child => {
        if (['IMG', 'STYLE', 'SCRIPT', 'SVG'].includes(child.tagName)) return;
        let s = child.getAttribute('style');
        if (s) {
            s = s.replace(/(?:^|;)\s*font-size\s*:[^;]+/gi, '')
                .replace(/(?:^|;)\s*font-weight\s*:[^;]+/gi, '')
                .replace(/(?:^|;)\s*font-family\s*:[^;]+/gi, '')
                .replace(/(?:^|;)\s*line-height\s*:[^;]+/gi, '');
            s = s.replace(/^;+/, '').trim();
            if (s === '') child.removeAttribute('style');
            else child.setAttribute('style', s);
        }
    });

    // ── Option parsing ──────────────────────────────────────
    const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    let optIdx = 0;
    let yourLetter = '';
    let correctLetter = '';
    let dividerInserted = false;

    el.querySelectorAll('.fa-stack i.fa-circle-thin').forEach(icon => {
        let stack = icon.closest('.fa-stack');
        if (!stack) return;
        let label = stack.nextElementSibling;
        let circle = stack.querySelector('i.fa-circle');
        let isYours = circle && circle.classList.contains('color-red');
        let isCorrect = circle && circle.classList.contains('color-green');

        // ── Insert "ANSWER OPTIONS" divider before the first option ──
        if (!dividerInserted) {
            let optRow = stack.parentElement;
            if (optRow) {
                let divEl = document.createElement('div');
                divEl.className = 'tf-options-start-divider';
                divEl.setAttribute('style',
                    'font-size:10px !important;font-weight:700 !important;letter-spacing:1.2px;color:#6366f1;' +
                    'text-transform:uppercase;margin:18px 0 8px;padding-top:14px;' +
                    'border-top:2px solid #e0e7ff;line-height:1 !important;');
                divEl.textContent = '▸  Answer Options';
                optRow.insertAdjacentElement('beforebegin', divEl);
            }
            dividerInserted = true;
        }


        if (label) {
            let letter = LETTERS[optIdx] || String(optIdx + 1);
            if (isYours) yourLetter = letter;
            if (isCorrect) correctLetter = letter;

            // Style the option row
            let rowBg, badge = '';
            if (isYours) {
                rowBg = 'background:#fff1f2;border-left:4px solid #f87171;border-radius:7px;padding:10px 14px;margin-bottom:6px;';
                badge = `<span style="background:#ef4444;color:#fff;font-size:10px;font-weight:700;padding:2px 10px;border-radius:12px;margin-left:10px;white-space:nowrap;flex-shrink:0;">Your Answer ✗</span>`;
            } else if (isCorrect) {
                rowBg = 'background:#f0fdf4;border-left:4px solid #4ade80;border-radius:7px;padding:10px 14px;margin-bottom:6px;';
                badge = `<span style="background:#16a34a;color:#fff;font-size:10px;font-weight:700;padding:2px 10px;border-radius:12px;margin-left:10px;white-space:nowrap;flex-shrink:0;">✓ Correct</span>`;
            } else {
                rowBg = 'border-left:4px solid transparent;padding:8px 14px;margin-bottom:4px;';
            }

            // For AR sections, cap images inside option labels to prevent huge diagrams
            let isAR = sectionName && /abstract/i.test(sectionName);
            let optInnerHTML = label.innerHTML;
            if (isAR) {
                // Temporarily parse to DOM to set max-height on imgs inside this option
                let tmpDiv = document.createElement('div');
                tmpDiv.innerHTML = optInnerHTML;
                tmpDiv.querySelectorAll('img').forEach(img => {
                    img.style.maxHeight = '120px';
                    img.style.width = 'auto';
                    img.style.objectFit = 'contain';
                });
                optInnerHTML = tmpDiv.innerHTML;
            }
            label.innerHTML =
                `<strong style="flex-shrink:0;font-size:13px;min-width:32px;color:#6366f1;font-weight:700;">(${letter})</strong>` +
                `<span style="margin:0 8px;word-break:break-word;font-size:14.5px;font-weight:500;color:#374151;">${optInnerHTML}</span>` +
                badge;
            label.setAttribute('style', `display:flex;align-items:center;${rowBg}`);
            optIdx++;
        }
        stack.remove();
    });

    // derive status from colours (fallback when overview data absent)
    let detectedStatus = 'Unattempted';
    if (yourLetter) detectedStatus = 'Wrong';
    else if (correctLetter && !yourLetter) detectedStatus = 'Correct'; // single green = user chose correctly
    // Note: both Correct and Unattempted can have just a green option – overview data is authoritative.

    // Remove noisy links
    el.querySelectorAll('*').forEach(node => {
        let t = (node.childElementCount === 0 && node.textContent) ? node.textContent.trim().toLowerCase() : '';
        if (['continue reading', 'view video explanation', 'view solution', 'video explanation:', 'collapse', 'read passage'].includes(t))
            node.remove();
    });

    // ── Fourth pass: Force Question Text to be ultra-bold! ──
    let divStart = el.querySelector('.tf-options-start-divider');
    if (divStart) {
        let walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
        let node;
        let textNodesToBold = [];

        while ((node = walker.nextNode())) {
            // Skip text nodes inside scripts or styles
            let parentTag = node.parentNode ? node.parentNode.tagName : '';
            if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(parentTag)) continue;

            // If the node appears before the first Option divider, it is question text!
            if (divStart.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) {
                if (node.nodeValue.trim() !== '') {
                    textNodesToBold.push(node);
                }
            }
        }

        textNodesToBold.forEach(n => {
            let span = document.createElement('span');
            span.setAttribute('style', 'font-size: 17px !important; font-weight: 800 !important; color: #000 !important;');
            n.parentNode.insertBefore(span, n);
            span.appendChild(n);
        });
    }

    // ── Conditionally apply 2-column GRID layout to long solutions ──────
    // TestFunda wraps solutions in table>tbody>tr>td>div>div>div — CSS
    // column-count can't split tables.  So we deep-unwrap, collect content
    // blocks, split by character midpoint, and place into a real CSS Grid.
    el.querySelectorAll('#oPODSolution, .solution').forEach(solEl => {
        // Count lines: text \n splits + <br> tags (cloned nodes don't render <br> as \n) + image heights
        let textLines = (solEl.innerText !== undefined ? solEl.innerText : solEl.textContent).split('\n').length;
        let brLines = solEl.querySelectorAll('br').length;
        let imgLines = 0;
        solEl.querySelectorAll('img').forEach(img => {
            let h = img.naturalHeight || img.offsetHeight || img.height || 0;
            if (h > 0) imgLines += Math.ceil(h / 20);
        });
        let solLines = textLines + brLines + imgLines;
        if (solLines > 12) {
            solEl.classList.add('solution-2col');
            // Extra compact for very long solutions
            if (solLines > 30) solEl.classList.add('solution-compact');

            // ── Step 1: Deep-unwrap tables (table>tbody>tr>td → td content) ──
            let tbl = solEl.querySelector('table');
            while (tbl) {
                let td = tbl.querySelector('td');
                if (td) {
                    let parent = tbl.parentNode;
                    while (td.firstChild) parent.insertBefore(td.firstChild, tbl);
                }
                tbl.remove();
                tbl = solEl.querySelector('table');
            }

            // ── Step 2: Unwrap single-child div chains (div>div>div → content) ──
            let unwrapPass = true;
            while (unwrapPass) {
                unwrapPass = false;
                Array.from(solEl.querySelectorAll('div')).forEach(d => {
                    if (d.classList.contains('sol-header') || d.classList.contains('sol-grid')
                        || d.classList.contains('sol-col')) return;
                    // If this div only has one child that is also a div, unwrap it
                    let kids = Array.from(d.children);
                    if (kids.length === 1 && kids[0].tagName === 'DIV'
                        && !kids[0].classList.contains('sol-header')) {
                        let inner = kids[0];
                        while (inner.firstChild) d.insertBefore(inner.firstChild, inner);
                        inner.remove();
                        unwrapPass = true;
                    }
                });
            }

            // ── Step 2.5: Unwrap remaining content-wrapper divs ──────────
            // After table + div-chain unwrap, a wrapper like <div class="clearfix">
            // may still hold ALL the content.  Flatten it so children become
            // direct children of solEl for proper block splitting.
            // Unwrap any div wrapper (regardless of text length) that still holds
            // multiple child elements — these are content containers, not meaningful blocks.
            let unwrapMore = true;
            while (unwrapMore) {
                unwrapMore = false;
                Array.from(solEl.children).forEach(ch => {
                    if (ch.tagName !== 'DIV') return;
                    if (ch.classList.contains('sol-header') || ch.classList.contains('sol-grid') || ch.classList.contains('sol-col')) return;
                    if (ch.children.length > 1) {
                        while (ch.firstChild) solEl.insertBefore(ch.firstChild, ch);
                        ch.remove();
                        unwrapMore = true;
                    }
                });
            }

            // ── Step 3: Collect content blocks ──
            // Split <br> sequences into paragraph boundaries.
            // First, flatten: convert BR pairs into sentinel divs.
            solEl.querySelectorAll('br').forEach(br => {
                let next = br.nextSibling;
                // Detect <br> <br> (with possible whitespace text between)
                if (next && next.nodeType === Node.TEXT_NODE && !next.textContent.trim()) next = next.nextSibling;
                if (next && next.tagName === 'BR') {
                    // Replace both <br>s with a paragraph break marker
                    let marker = document.createElement('div');
                    marker.className = '_sol_break';
                    br.parentNode.insertBefore(marker, br);
                    br.remove();
                    next.remove();
                }
            });

            // Gather all direct child elements as content blocks
            // (ignore "Correct Answer:" and "Solution:" labels)
            let blocks = [];
            Array.from(solEl.childNodes).forEach(node => {
                // Skip sol-header, it goes above the grid
                if (node.nodeType === Node.ELEMENT_NODE && node.classList?.contains('sol-header')) return;
                // Skip empty whitespace text nodes
                if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) return;
                // Skip the "Correct Answer:" / "Solution:" labels
                if (node.nodeType === Node.ELEMENT_NODE) {
                    let txt = node.textContent.trim().toLowerCase();
                    if (txt === 'correct answer:' || txt === 'solution:') return;
                }
                blocks.push(node);
            });

            // ── Fallback: if only 1 block survived and it has children, use its children ──
            if (blocks.length === 1 && blocks[0].nodeType === Node.ELEMENT_NODE && blocks[0].children.length > 1) {
                let parent = blocks[0];
                blocks = Array.from(parent.childNodes).filter(n =>
                    !(n.nodeType === Node.TEXT_NODE && !n.textContent.trim())
                );
                // Move those nodes up to solEl so the grid logic can redistribute them
                blocks.forEach(b => solEl.insertBefore(b, parent));
                parent.remove();
            }

            // ── Step 4: Split blocks into two halves by line count (incl. blank lines + image height) ──
            // Each image contributes ceil(naturalHeight / 20) extra lines (≈ 20px per text line).
            function blockLines(b) {
                let t = (b.innerText !== undefined ? b.innerText : b.textContent) || '';
                let textLines = t === '' ? 1 : t.split('\n').length;
                let brLines = 0, imgLines = 0;
                if (b.nodeType === Node.ELEMENT_NODE) {
                    brLines = b.querySelectorAll('br').length;
                    b.querySelectorAll('img').forEach(img => {
                        let h = img.naturalHeight || img.offsetHeight || img.height || 0;
                        if (h > 0) imgLines += Math.ceil(h / 20);
                    });
                }
                return textLines + brLines + imgLines;
            }
            let totalLines = blocks.reduce((s, b) => s + blockLines(b), 0);
            let halfLines = totalLines / 2;
            let running = 0, splitIdx = Math.ceil(blocks.length / 2); // default: middle
            for (let i = 0; i < blocks.length; i++) {
                running += blockLines(blocks[i]);
                if (running >= halfLines) { splitIdx = i + 1; break; }
            }
            // Ensure at least 1 block in each column
            if (splitIdx <= 0) splitIdx = 1;
            if (splitIdx >= blocks.length) splitIdx = blocks.length - 1;

            // ── Step 5: Build CSS Grid ──
            let grid = document.createElement('div');
            grid.className = 'sol-grid';
            let col1 = document.createElement('div');
            let col2 = document.createElement('div');
            col1.className = 'sol-col';
            col2.className = 'sol-col';
            blocks.slice(0, splitIdx).forEach(b => col1.appendChild(b));
            blocks.slice(splitIdx).forEach(b => col2.appendChild(b));
            grid.appendChild(col1);
            grid.appendChild(col2);

            // ── Step 6: Rebuild the solution element ──
            let hdr = document.createElement('div');
            hdr.className = 'sol-header';
            hdr.textContent = '✦  Solution';
            solEl.innerHTML = '';
            solEl.appendChild(hdr);
            solEl.appendChild(grid);
        }
    });

    let html = el.innerHTML
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/ on\w+="[^"]*"/gi, '')
        .replace(/ on\w+='[^']*'/gi, '')
        .replace(/href="javascript:[^"]*"/gi, 'href="#"')
        .replace(/href='javascript:[^']*'/gi, "href='#'")
        .replace(/ng-[a-zA-Z0-9\-]+="[^"]*"/gi, '')
        .replace(/<!--.*?-->/gs, '');

    return { html, yourLetter, correctLetter, detectedStatus };
}

// ── Build the header block (title + speed badge + difficulty) ──────────
function buildHeader(qTitle, subTitle, qInfo) {
    let title = subTitle ? `${qTitle} — ${subTitle}` : qTitle;

    let timeBadgeHTML = '';
    if (qInfo.timeTaken && qInfo.timeTaken.trim()) {
        let secs = parseTimeToSeconds(qInfo.timeTaken);
        let cls, lbl;
        if (secs > 150) { cls = 'time-slow'; lbl = '● Slow'; }
        else if (secs > 75) { cls = 'time-slow'; lbl = '⚠ Danger Zone'; }
        else if (secs >= 46) { cls = 'time-normal'; lbl = '● Normal'; }
        else if (secs >= 20) { cls = 'time-fast'; lbl = '● Fast'; }
        else { cls = 'time-vfast'; lbl = '★ Reflex'; }
        timeBadgeHTML = `<span class="badge ${cls}">${qInfo.timeTaken.trim()} · ${lbl}</span>`;
    }

    let diffBadgeHTML = '';
    if (qInfo.diff) {
        let cls = qInfo.diff === 'Easy' ? 'time-vfast' : qInfo.diff === 'Moderate' ? 'time-normal' : 'time-slow';
        diffBadgeHTML = `<span class="badge ${cls}">${qInfo.diff}</span>`;
    }

    return `<div class="q-header">
        <h3 class="q-title">${title}</h3>
        <div class="q-badges">${diffBadgeHTML}${timeBadgeHTML}</div>
    </div>`;
}

// ── Build the answer-result bar (like Mock Extractor 2's status-box) ──
// Shows status, what the user picked, and the correct option.
function buildResultBar(status, yourLetter, correctLetter) {
    let cls, html;
    if (status === 'Correct') {
        cls = 'correct';
        html = `✓ <strong>Correct</strong>${yourLetter ? ` — You marked: <b>(${yourLetter})</b>` : ''}`;
    } else if (status === 'Wrong') {
        cls = 'wrong';
        html = `✕ <strong>Wrong</strong>`
            + (yourLetter ? ` — You marked: <b>(${yourLetter})</b>` : '')
            + (correctLetter ? ` &nbsp;|&nbsp; Correct: <b>(${correctLetter})</b>` : '');
    } else {
        cls = 'unattempted';
        html = `○ <strong>Unattempted</strong>${correctLetter ? ` — Correct answer: <b>(${correctLetter})</b>` : ''}`;
    }
    return `<div class="result-bar result-${cls}">${html}</div>`;
}

// ═══════════════════════════════════════════════════════════════
//  MAIN EXTRACTION
// ═══════════════════════════════════════════════════════════════
async function startExtraction(config) {

    // ── 0. Capture initial section state ──
    let initialSecSelect = document.querySelector('select[name="frnSectionSelect"]');
    let initialSectionIdx = initialSecSelect ? initialSecSelect.selectedIndex : 0;

    let css = `
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        body   { font-family: 'Inter', system-ui, sans-serif; background: #f0f2f5; color: #1e293b; }

        /* ── Question box ── */
        .q-box  {
            background: #fff;
            margin: 16px 24px;
            padding: 28px 34px;
            border-radius: 14px;
            box-shadow: 0 1px 6px rgba(0,0,0,.07);
            border: 1px solid #e2e8f0;
            break-after: always;
            page-break-after: always;
        }

        /* ── Header ── */
        .q-header { display: flex; align-items: center; justify-content: flex-start;
                    gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
        .q-title  { font-size: 19px; font-weight: 700; color: #0f172a; }
        .q-badges { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }

        /* ── Generic pill badge ── */
        .badge { padding: 4px 13px; border-radius: 20px; font-size: 12px;
                 font-weight: 600; white-space: nowrap; }
        .time-slow   { background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; }
        .time-normal { background: #fef9c3; color: #856404; border: 1px solid #fef08a; }
        .time-fast   { background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; }
        .time-vfast  { background: #dbeafe; color: #1e40af; border: 1px solid #bfdbfe; }

        /* ── Result bar ── */
        .result-bar {
            display: inline-flex; align-items: center; gap: 6px;
            padding: 8px 18px; border-radius: 24px;
            font-size: 14px; margin-bottom: 18px; margin-top: 4px;
        }
        .result-correct    { background: #dcfce7; color: #166534; border: 1px solid #86efac; }
        .result-wrong      { background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; }
        .result-unattempted{ background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; }

        /* ── Testfunda element clean-up ── */
        .color-green { color: #15803d !important; font-weight: bold; }
        .color-red   { color: #dc2626 !important; }
        .panel       { border: none !important; box-shadow: none !important; }
        .panel-heading { background: #f1f5f9 !important; border-bottom: 2px solid #e2e8f0;
                         padding: 10px 14px; font-weight: 700; font-size: 14px;
                         border-radius: 8px; margin-bottom: 6px; color: #1e293b; }
        .panel-body  { padding: 12px 0; }

        /* ── Question body text ── */
        .q-stem-text, .q-sub-text, .q-single-text { font-size: 16px; font-weight: 600; line-height: 1.7; color: #1e293b; }
        .q-direction-text { font-size: 15px; font-weight: 500; line-height: 1.7; color: #334155; }
        section p, .clearfix p { margin-bottom: 8px; }
        .q-box table td, .q-box table th { font-size: 14px; font-weight: 500; padding: 6px 10px; }

        /* ── Solution box (default: single column) ── */
        #oPODSolution, .solution {
            background: #f0fdf4; padding: 16px 20px; margin-top: 20px;
            border-radius: 10px; border: 1px solid #bbf7d0;
            border-left: 4px solid #22c55e;
            font-size: 13px !important; font-weight: 400 !important; line-height: 1.75; color: #334155 !important;
        }
        /* ── 2-column GRID layout — applied via JS when solution text > 12 lines ── */
        .solution-2col .sol-header {
            display: block; font-size: 14.5px; font-weight: 700;
            letter-spacing: 1px; color: #15803d; text-transform: uppercase;
            margin-bottom: 8px; padding-bottom: 6px;
            border-bottom: 1px dashed #86efac;
        }
        .sol-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 2px 18px;
            overflow: hidden;   /* safety net for any stray overflow */
        }
        .sol-col {
            font-size: 12px !important; line-height: 1.55; color: #334155;
            border-right: 1px dashed #86efac; padding-right: 14px;
            min-width: 0;       /* CRITICAL: lets grid columns shrink below content size */
            overflow: hidden;   /* clip anything that still escapes */
        }
        .sol-col:last-child { border-right: none; padding-right: 0; padding-left: 4px; }
        .sol-col div, .sol-col p { margin-bottom: 2px; }
        .sol-col img { max-width: 100%; height: auto; border-radius: 4px; margin: 4px 0; display: block; }
        .sol-col br { line-height: 0.8; }
        /* Extra compact mode for very long solutions (>1500 chars) */
        .solution-compact .sol-col {
            font-size: 11px !important; line-height: 1.45;
        }
        .solution-compact .sol-col * { font-size: 11px !important; }
        .solution-compact .sol-col img { max-width: 100%; max-height: 140px; object-fit: contain; margin: 2px 0; }
        .solution-compact .sol-col div, .solution-compact .sol-col p { margin-bottom: 1px; }
        .solution-compact .sol-grid { gap: 1px 14px; }
        /* Non-2col solutions still get the header via ::before */
        #oPODSolution:not(.solution-2col)::before, .solution:not(.solution-2col)::before {
            content: '✦  Solution';
            display: block; font-size: 14.5px; font-weight: 700;
            letter-spacing: 1px; color: #15803d; text-transform: uppercase;
            margin-bottom: 10px; padding-bottom: 8px;
            border-bottom: 1px dashed #86efac;
        }
        /* Keep text sizes uniform inside solution */
        #oPODSolution *, .solution * { font-size: 12px !important; }
        .solution-compact *, .solution-compact * { font-size: 11px !important; }
        img { max-width: 100%; height: auto; border-radius: 6px; display: block; margin: 10px 0; }

        /* ── Page title ── */
        .page-title {
            text-align: center; color: #1e293b;
            padding: 36px 20px 12px; font-size: 24px; font-weight: 700;
            letter-spacing: -.4px; text-transform: uppercase;
        }
        .page-title::after {
            content: ''; display: block; width: 60px; height: 3px;
            border-radius: 2px;
            background: linear-gradient(90deg, #6366f1, #8b5cf6);
            margin: 10px auto 0;
        }

        @media print {
            body { background: #fff; }
            .q-box { box-shadow: none; margin: 0; border: none;
                     border-radius: 0; break-after: page; page-break-after: always; }
        }
    `;

    let generatedHTML = `<!DOCTYPE html><html><head>
        <meta charset="UTF-8">
        <title>TestFunda Mock Solutions</title>
        <style>${css}</style>
        <script>
        // ── Auto-fit: shrink each q-box to fit on one A4 page when printing ──
        // PAGE_H is the max CSS height a box may have so it fits at 70%+ Chrome print scale.
        // Math: A4 usable = ~1046px CSS. At 70% scale each CSS px = 0.7 physical px.
        // Target: box × 0.70 ≤ 1046 → box ≤ 1494px. We use 780px for a comfortable margin.
        (function(){
            var PAGE_H = 700;

            function fitBoxes(){
                document.querySelectorAll('.q-box').forEach(function(b){
                    b.style.zoom = '';                 // reset to measure natural height
                    var h = b.scrollHeight;
                    if(h > PAGE_H) b.style.zoom = (PAGE_H / h).toFixed(4);
                });
            }

            function resetBoxes(){
                document.querySelectorAll('.q-box').forEach(function(b){ b.style.zoom = ''; });
            }

            // Wait for all images to load before measuring — external S3 images
            // may not be loaded yet at window.load, causing scrollHeight underestimate.
            function fitAfterImages(){
                var imgs = Array.from(document.querySelectorAll('.q-box img'));
                if(!imgs.length){ fitBoxes(); return; }
                var pending = imgs.length;
                function done(){ if(--pending <= 0) fitBoxes(); }
                imgs.forEach(function(img){
                    if(img.complete){ done(); }
                    else{ img.addEventListener('load', done); img.addEventListener('error', done); }
                });
            }

            window.addEventListener('load', fitAfterImages);
            window.addEventListener('beforeprint', fitBoxes);    // re-measure at print time
            window.addEventListener('afterprint', resetBoxes);   // restore for screen view
        })();
        <\/script>
        </head><body>`;

    // ── 1. Navigate to Overview tab and parse per-question stats ──────
    updateProgress('Reading Overview stats…', 2);

    let overviewLink =
        document.querySelector('a[href*="overview"]') ||
        document.querySelector('.menuicon[title="Overview"]')?.closest('a') ||
        Array.from(document.querySelectorAll('a')).find(a => a.innerText.trim() === 'Overview');
    if (overviewLink) {
        overviewLink.click();
        await waitFor(() => document.querySelectorAll('tr[sly-repeat]').length > 0, 3000);
    }

    let { qStats, globalStats } = extractOverviewStats();

    // ── 2. Navigate to Solution Key ───────────────────────────────────
    updateProgress('Loading Solution Key…', 6);
    let solutionLink =
        document.querySelector('a[href*="Question"]') ||
        document.querySelector('.menuicon[title="Solution Key"]')?.closest('a') ||
        Array.from(document.querySelectorAll('a')).find(a => a.innerText.trim() === 'Solution Key');
    if (solutionLink) {
        solutionLink.click();
        await waitFor(() => document.querySelectorAll('a.fa-stack').length > 0, 3000);
    }

    // ── 2.5 RESTORE SECTION STATE FOR SINGLE EXTRACTION ──────
    if (!config.extractAll) {
        let currentSecSelect = document.querySelector('select[name="frnSectionSelect"]');
        if (currentSecSelect && initialSectionIdx >= 0) {
            await switchSection(currentSecSelect, initialSectionIdx);
        }
    }


    // ── Helper: extract all questions from the currently displayed section ──
    async function extractOneSection(sectionName, secStats, progressStart, progressEnd) {
        generatedHTML += `<h1 class="page-title">${sectionName} — Solutions</h1>`;

        let qLinks = Array.from(document.querySelectorAll('a.fa-stack')).filter(a => {
            let t = a.innerText.trim();
            return t && !isNaN(+t);
        });
        if (!qLinks.length)
            qLinks = Array.from(document.querySelectorAll('a[ng-click*="fncSelectQuestion"]'));

        let total = qLinks.length;
        let seenTitles = new Set();

        for (let i = 0; i < total; i++) {
            let link = qLinks[i];
            let qNum = link.innerText.trim().split('\n')[0].trim();
            let pct = progressStart + ((i / total) * (progressEnd - progressStart));
            updateProgress(`${sectionName} — Q${qNum} (${i + 1}/${total})`, pct);

            link.click();
            await delay(50); // Fast delay, relying on defensive stripping of .ng-hide and .ng-leave

            let titleEl = document.querySelector('div.bg-gray-2.p-10');
            let qTitle = titleEl
                ? titleEl.innerText.trim().replace(/[\n\r]+/g, ' ').trim()
                : `Question ${qNum}`;

            // --- New Format Handling ---
            let isNewFormatGroup = false;
            let matchNewFormat = qTitle.match(/^Question\s+(\d+)\s*-\s*(\d+)$/i);
            if (matchNewFormat) {
                if (matchNewFormat[1] === matchNewFormat[2]) {
                    qTitle = `Question ${matchNewFormat[1]}`;
                } else {
                    isNewFormatGroup = true;
                }
            }

            if (seenTitles.has(qTitle)) continue;
            seenTitles.add(qTitle);

            let qInfo = secStats[qNum] || globalStats[qNum] || { diff: '', timeTaken: '', status: '' };
            let contentSection = document.querySelector('section.clearfix');
            if (!contentSection) continue;

            // ── Extract main passage / direction pane ───────────────────
            let directionHTML = '';
            let dirElements = document.querySelectorAll('[ng-bind-html*="irection" i], [ng-bind-html*="assage" i], .direction, .passage, .q-direction, testfunda-direction');
            let dirEl = Array.from(dirElements).find(el => el.offsetParent !== null && !contentSection.contains(el));

            if (!dirEl) {
                // If explicit direction isn't found, check for a 50/50 split-pane format (common for RC/DI)
                let row = contentSection.closest('.row');
                if (row) {
                    let halfCols = Array.from(row.children).filter(c => c.className.match(/col-(md|sm)-6\b/));
                    if (halfCols.length === 2) {
                        dirEl = halfCols.find(c => !c.contains(contentSection) && c.offsetParent !== null);
                    }
                }
            }

            if (dirEl) {
                let dClone = dirEl.cloneNode(true);
                dClone.querySelectorAll('.ng-hide').forEach(n => {
                    if (n.querySelector('table, img, .table')) {
                        n.classList.remove('ng-hide');
                    } else {
                        n.remove();
                    }
                });
                directionHTML = parseContent(dClone, sectionName).html;
            }

            let accordion = contentSection.querySelector('uib-accordion');
            let panels = contentSection.querySelectorAll('.panel');
            let hasSubQuestions = (accordion && accordion.offsetParent !== null) || panels.length > 1 || (isNewFormatGroup && panels.length > 0);

            if (hasSubQuestions) {
                let clone = contentSection.cloneNode(true);
                if (accordion) {
                    clone.querySelector('uib-accordion')?.remove();
                } else {
                    clone.querySelectorAll('.panel').forEach(p => p.remove());
                }
                
                clone.querySelectorAll('.ng-hide, .ng-leave').forEach(n => {
                    if (n.querySelector('table, img, .table')) {
                        n.classList.remove('ng-hide', 'ng-leave');
                    } else {
                        n.remove();
                    }
                });
                let stemHTML = parseContent(clone, sectionName).html;

                if (directionHTML) {
                    // Combine the left-pane direction with the right-pane stem instruction
                    stemHTML = `<div class="q-direction-text" style="margin-bottom:15px;padding-bottom:15px;border-bottom:2px dashed #cbd5e1;">${directionHTML}</div>` + stemHTML;
                }

                let panelsToIterate = accordion ? contentSection.querySelectorAll('uib-accordion .panel') : panels;
                panelsToIterate.forEach(panel => {
                    let subHeading = panel.querySelector('.panel-heading');
                    let subTitle = subHeading ? subHeading.innerText.trim() : '';
                    let subNumMatch = subTitle.match(/\b(\d+)\b/);
                    let subQNum = subNumMatch ? subNumMatch[1] : qNum;
                    let subInfo = secStats[subQNum] || globalStats[subQNum] || qInfo;
                    let panelBody = panel.querySelector('.panel-body');
                    let { html: subHTML, yourLetter, correctLetter, detectedStatus }
                        = parseContent(panelBody || panel, sectionName);

                    let finalStatus = (subInfo.status && subInfo.status !== 'Unattempted')
                        ? subInfo.status : detectedStatus;
                    if (!subInfo.status && yourLetter) finalStatus = 'Wrong';
                    if (!subInfo.status && correctLetter && !yourLetter) finalStatus = 'Correct';

                    let displayQTitle = qTitle;
                    let displaySubTitle = subTitle;
                    
                    if (panelsToIterate.length === 1 && !isNewFormatGroup) {
                        displaySubTitle = ''; // Single question: avoid redundant subtitles
                    } else if (subNumMatch) {
                        displaySubTitle = `Question ${subNumMatch[1]}`; // Group: number them individually but keep main range
                    }

                    generatedHTML +=
                        `<div class="q-box">` +
                        buildHeader(displayQTitle, displaySubTitle, subInfo) +
                        buildResultBar(finalStatus, yourLetter, correctLetter) +
                        `<div class="q-stem-text" style="margin-bottom:18px;padding-bottom:18px;border-bottom:2px dashed #e2e8f0;">${stemHTML}</div>` +
                        `<div class="q-sub-text">${subHTML}</div>` +
                        `</div>`;
                });
            } else {
                let clone = contentSection.cloneNode(true);
                clone.querySelectorAll('.ng-hide, .ng-leave').forEach(n => {
                    if (n.querySelector('table, img, .table')) {
                        n.classList.remove('ng-hide', 'ng-leave');
                    } else {
                        n.remove();
                    }
                });
                let { html: cHTML, yourLetter, correctLetter, detectedStatus }
                    = parseContent(clone, sectionName);
                let finalStatus = (qInfo.status && qInfo.status !== 'Unattempted')
                    ? qInfo.status : detectedStatus;
                if (!qInfo.status && yourLetter) finalStatus = 'Wrong';
                if (!qInfo.status && correctLetter && !yourLetter) finalStatus = 'Correct';

                if (directionHTML) {
                    cHTML = `<div class="q-direction-text" style="margin-bottom:15px;padding-bottom:15px;border-bottom:2px dashed #cbd5e1;">${directionHTML}</div>` + cHTML;
                }

                generatedHTML +=
                    `<div class="q-box">` +
                    buildHeader(qTitle, '', qInfo) +
                    buildResultBar(finalStatus, yourLetter, correctLetter) +
                    `<div class="q-single-text">${cHTML}</div>` +
                    `</div>`;
            }
        }
    }

    // ── 3. Determine which section(s) to extract ──────────────────────
    let sectionSelect = document.querySelector('select[name="frnSectionSelect"]');

    if (!config.extractAll || !sectionSelect || sectionSelect.options.length <= 1) {
        // ── Single section ────────────────────────────────────────────
        let sectionName = sectionSelect?.options[sectionSelect.selectedIndex]?.text.trim() || 'Mock Solutions';
        let secStats = qStats[sectionName] || {};
        if (!Object.keys(secStats).length) {
            let key = Object.keys(qStats).find(k => norm(k) === norm(sectionName))
                || Object.keys(qStats).find(k => norm(k).includes(norm(sectionName)) || norm(sectionName).includes(norm(k)));
            if (key) secStats = qStats[key];
        }
        await extractOneSection(sectionName, secStats, 10, 99);

    } else {
        // ── All sections ──────────────────────────────────────────────
        let opts = Array.from(sectionSelect.options);
        let totalSecs = opts.length;

        for (let si = 0; si < totalSecs; si++) {
            let sectionName = opts[si].text.trim();
            updateProgress(`Switching to: ${sectionName}…`, (si / totalSecs) * 10 + 8);

            // Switch to this section in the dropdown
            await switchSection(sectionSelect, si);

            // Find stats bucket
            let secStats = qStats[sectionName] || {};
            if (!Object.keys(secStats).length) {
                let key = Object.keys(qStats).find(k => norm(k) === norm(sectionName))
                    || Object.keys(qStats).find(k => norm(k).includes(norm(sectionName)) || norm(sectionName).includes(norm(k)));
                if (key) secStats = qStats[key];
            }

            let pStart = 10 + (si / totalSecs) * 88;
            let pEnd = 10 + ((si + 1) / totalSecs) * 88;
            await extractOneSection(sectionName, secStats, pStart, pEnd);
        }
    }

    generatedHTML += `</body></html>`;
    updateProgress('Done! Preparing PDF…', 100);
    chrome.runtime.sendMessage({ type: 'EXTRACTION_COMPLETE', html: generatedHTML });
}


// ── Convert time text like "1 min 53 s" or "45 s" → integer seconds ──
function parseTimeToSeconds(text) {
    if (!text) return 0;
    let total = 0;
    let hr = text.match(/(\d+)\s*h(?:r|our)?/i);
    let min = text.match(/(\d+)\s*m(?:in)?/i);
    let sec = text.match(/(\d+)\s*s(?:ec)?/i);
    if (hr) total += parseInt(hr[1]) * 3600;
    if (min) total += parseInt(min[1]) * 60;
    if (sec) total += parseInt(sec[1]);
    // Fallback: plain number
    if (total === 0) { let n = parseInt(text); if (!isNaN(n)) total = n; }
    return total;
}

// ═══════════════════════════════════════════════════════════════
//  AI ANALYTICS
// ═══════════════════════════════════════════════════════════════
async function startAI(config) {

    const SECTIONS = {
        'Logical Reasoning': [
            'Analogy', 'Classification', 'Coding-Decoding', 'Alphabet Test & Logical Word Arrangement',
            'Blood Relation', 'Direction and Distance', 'Ranking Test', 'Series', 'Input-Output',
            'Clock and Calendar', 'Logical Venn Diagram', 'Syllogism', 'Cube & Dice',
            'Number Puzzle & Diagrammatic Puzzle', 'Coded Inequalities',
            'Analytical Reasoning (Problem Solving)', 'Assertion and Reason',
            'Statement and Assumptions', 'Statement and Arguments',
            'Statement and Courses of Action', 'Statement and Conclusions',
            'Logical Deduction', 'Critical Reasoning', 'Cause & Effect', 'Data Sufficiency'
        ],
        'Abstract Reasoning': [
            'Non-Verbal Reasoning (Series)', 'Non-Verbal Reasoning (Analogy)',
            'Non-Verbal Reasoning (Classification)', 'Paper Cutting-Folding',
            'Mirror and Water Image', 'Embedded Figure', 'Figure Completion'
        ],
        'Quantitative Aptitude': [
            'Number System', 'Simplification & Approximation', 'Average',
            'Algebraic Expressions & Inequalities', 'Percentage', 'Profit and Loss',
            'Ratio and Proportion', 'Partnership', 'Mixtures and Alligations', 'Interest',
            'Time and Work', 'Pipes and Cisterns', 'Time, Speed & Distance', 'Boats and Streams',
            'Geometry', 'Mensuration', 'Trigonometry', 'Set Theory',
            'Sequence, Series and Logarithm', 'Permutation and Combination',
            'Probability & Statistics', 'Data Interpretation', 'Data Analysis & Sufficiency'
        ],
        'Verbal Ability and Reading Comprehension': [
            'Synonyms & Antonyms', 'One Word Substitution', 'Cloze Test',
            'Spotting Errors & Sentence Improvement', 'Fill in the Blanks', 'Parajumbles',
            'Idioms and Proverbs', 'Reading Comprehension', 'Miscellaneous'
        ]
    };

    let allRequired = new Set([...config.kw, ...config.nr, ...config.nw, ...config.kr]);
    let maxQ = Math.max(...allRequired);

    // ── 1. Overview → get timing + status per question ─────────────
    updateProgress('Reading Overview stats…', 3);
    let overviewLink =
        document.querySelector('a[href*="overview"]') ||
        Array.from(document.querySelectorAll('a')).find(a => a.innerText.trim() === 'Overview');
    if (overviewLink) {
        overviewLink.click();
        await waitFor(() => document.querySelectorAll('tr[sly-repeat]').length > 0, 3000);
    }
    let { globalStats } = extractOverviewStats();

    // ── 2. Navigate to Solution Key ─────────────────────────────────
    updateProgress('Loading Solution Key…', 6);
    let solutionLink =
        document.querySelector('a[href*="Question"]') ||
        Array.from(document.querySelectorAll('a')).find(a => a.innerText.trim() === 'Solution Key');
    if (solutionLink) {
        solutionLink.click();
        await waitFor(() => document.querySelectorAll('a.fa-stack').length > 0, 3000);
    }

    // ── 2.5 SWITCH TO REQUESTED AI SECTION ─────────────
    let secSelect = document.querySelector('select[name="frnSectionSelect"]');
    if (secSelect && config.targetSection) {
        let targetIdx = Array.from(secSelect.options).findIndex(opt => norm(opt.text).includes(norm(config.targetSection)) || norm(config.targetSection).includes(norm(opt.text)));
        if (targetIdx !== -1) {
            await switchSection(secSelect, targetIdx);
        }
    }

    // ── 3. Collect question text for required questions ─────────────
    let qLinks = Array.from(document.querySelectorAll('a.fa-stack')).filter(a => {
        let t = a.innerText.trim(); return t && !isNaN(+t);
    });

    let extractedData = [];
    let processed = 0;

    for (let link of qLinks) {
        let qNum = +link.innerText.trim().split('\n')[0].trim();
        if (!allRequired.has(qNum)) continue;
        if (qNum > maxQ) break;

        processed++;
        updateProgress(`Reading Q${qNum} text… (${processed}/${allRequired.size})`,
            6 + (processed / allRequired.size) * 44);

        link.click();
        await delay(0);

        let sec = document.querySelector('section.clearfix');
        let qText = 'Text not found';
        if (sec) {
            let clone = sec.cloneNode(true);

            let correctOptionText = '';
            let stacks = clone.querySelectorAll('.fa-stack');
            stacks.forEach((stack, idx) => {
                let circle = stack.querySelector('i.fa-circle');
                if (circle && circle.classList.contains('color-green')) {
                    let label = stack.nextElementSibling;
                    let letter = String.fromCharCode(65 + idx); // A, B, C...
                    if (label) correctOptionText = `(${letter}) ` + label.innerText.trim();
                }
            });

            clone.querySelectorAll('#oPODSolution, .solution').forEach(el => el.remove());
            qText = clone.innerText.trim().substring(0, 1200);

            if (correctOptionText) {
                qText += `\n\nCorrect Answer: ${correctOptionText}`;
            }
        }

        let ovInfo = globalStats[String(qNum)] || {};
        let timeRaw = parseTimeToSeconds(ovInfo.timeTaken || '');
        let timeStr = ovInfo.timeTaken || 'Unknown';
        let ovStatus = ovInfo.status || '';

        // Map to KW/KR/NR/NW label
        let status = 'Not Attempted';
        let isCorrect = false;
        if (config.kw.includes(qNum)) { status = 'Known Wrong (Attempted, Wrong)'; }
        else if (config.kr.includes(qNum)) { status = 'Known Right (Attempted, Correct)'; isCorrect = true; }
        else if (config.nr.includes(qNum)) { status = 'Not Known Right (Guess, Correct)'; isCorrect = true; }
        else if (config.nw.includes(qNum)) { status = 'Not Known Wrong (Guessed, Wrong)'; }

        extractedData.push({ qNum, status, isCorrect, timeRaw, time: timeStr, text: qText });
    }

    // ── 4. Build AI prompt ──────────────────────────────────────────
    // Match section name to known keys (fuzzy)
    let secName = config.targetSection;
    let secKey = Object.keys(SECTIONS).find(k => norm(k) === norm(secName))
        || Object.keys(SECTIONS).find(k => norm(k).includes(norm(secName)) || norm(secName).includes(norm(k)))
        || Object.keys(SECTIONS)[0];
    let secTopics = SECTIONS[secKey];

    let promptText =
        `Analyze each multiple choice question for a ${secKey} section.
Topics: ${secTopics.join(', ')}

1. Classify EACH question into ONE exact topic from the list above.
2. Provide short, bulleted actionable study/pacing strategy based on questions they got wrong or spent too long on.
3. Return ONLY a pure JSON object:
{
  "mapping": { "12": "Series", "15": "Analogy" },
  "strategy": ["Review series patterns.", "Skip cube questions until basics are clear."]
}

QUESTIONS:
`;
    extractedData.forEach(item => {
        promptText += `\n--- Q${item.qNum} (${item.status} | Time: ${item.time}) ---\n${item.text}\n`;
    });

    // ── 5. Call AI API ──────────────────────────────────────────────
    updateProgress(`Calling ${config.provider === 'chatgpt' ? 'ChatGPT' : 'Gemini'} API…`, 52);

    let apiInterval = null;
    let apiPct = 52;
    apiInterval = setInterval(() => {
        if (apiPct < 85) { apiPct += 0.5; updateProgress(`AI analyzing ${extractedData.length} questions…`, apiPct); }
    }, 500);

    let topicMapping = {};
    let aiStrategy = ['No strategy generated.'];

    try {
        let rawText = '';

        if (config.provider === 'chatgpt') {
            // ── OpenAI / ChatGPT ──────────────────────────────────
            let res = await fetch('https://api.openai.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${config.apiKey}`
                },
                body: JSON.stringify({
                    model: 'gpt-4o-mini',
                    messages: [{ role: 'user', content: promptText }],
                    response_format: { type: 'json_object' }
                })
            });
            let data = await res.json();
            rawText = data?.choices?.[0]?.message?.content || '';
        } else {
            // ── Google Gemini ─────────────────────────────────────
            let geminiModels = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-pro'];
            let lastError = '';

            for (let m of geminiModels) {
                let res = await fetch(
                    `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${config.apiKey}`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            contents: [{ parts: [{ text: promptText }] }],
                            generationConfig: { response_mime_type: 'application/json' }
                        })
                    }
                );
                let data = await res.json();

                if (res.ok) {
                    rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                    if (rawText) break;
                } else {
                    lastError = data?.error?.message || `HTTP ${res.status}`;
                    // If 429 To Many Requests, or 503/500 Server Errors, or 404 Model Not Found, try next model
                    if (res.status === 429 || res.status === 503 || res.status === 500 || res.status === 404) {
                        updateProgress(`Limit/Error on ${m}, switching model…`, 55);
                        continue;
                    }
                    // For other errors (like invalid API key), break and throw
                    throw new Error(lastError);
                }
            }
            if (!rawText) throw new Error(`All fallback models exhausted or failed. Last error: ${lastError}`);
        }

        clearInterval(apiInterval);

        if (rawText) {
            try {
                let match = rawText.match(/\{[\s\S]*\}/);
                let parsed = match ? JSON.parse(match[0]) : JSON.parse(rawText);
                if (parsed.mapping) {
                    topicMapping = parsed.mapping;
                    if (Array.isArray(parsed.strategy)) aiStrategy = parsed.strategy;
                } else {
                    topicMapping = parsed;
                }
            } catch (e) { console.error('AI JSON parse error:', e); }
        }
    } catch (e) {
        clearInterval(apiInterval);
        updateProgress('API call failed.', 100);
        alert('Failed to reach AI API. Check your API key and internet connection.\n\n' + e.message);
        return;
    }

    // ── 6. Build report ─────────────────────────────────────────────
    updateProgress('Building report…', 88);

    function groupQs(arr, mapping, topic) {
        let res = arr.filter(q => {
            let a = mapping[String(q)] || mapping[q];
            if (!a) return false;
            return norm(a) === norm(topic) || norm(a).includes(norm(topic)) || norm(topic).includes(norm(a));
        });
        return res.length > 0 ? res.join(', ') : '–';
    }

    let targetTime = secKey.includes('Abstract') ? 30 : secKey.includes('Verbal') ? 35 :
        secKey.includes('Quant') ? 55 : 50;

    // Power Accuracy stats per topic
    let topicStats = {};
    extractedData.forEach(item => {
        let topic = topicMapping[String(item.qNum)] || topicMapping[item.qNum];
        if (!topic) return;
        let matched = secTopics.find(t => norm(t) === norm(topic) || norm(topic).includes(norm(t)) || norm(t).includes(norm(topic)));
        if (!matched) return;
        if (!topicStats[matched]) topicStats[matched] = { kr: 0, nr: 0, kw: 0, nw: 0, attempt: 0, totalTime: 0, timeWrong: 0 };
        let s = topicStats[matched];
        s.attempt++; s.totalTime += item.timeRaw;
        if (!item.isCorrect) s.timeWrong += item.timeRaw;
        if (item.status.includes('Not Known Right')) s.nr++;
        else if (item.status.includes('Known Right')) s.kr++;
        else if (item.status.includes('Not Known Wrong')) s.nw++;
        else if (item.status.includes('Known Wrong')) s.kw++;
    });

    let statsArray = Object.entries(topicStats).map(([topic, s]) => {
        s.topic = topic;
        s.powerAcc = s.attempt > 0 ? ((s.kr + s.nr * 0.25) / s.attempt) * 100 : 0;
        s.avgTime = s.attempt > 0 ? Math.round(s.totalTime / s.attempt) : 0;
        let tm = 0;
        if (s.avgTime > 0) {
            let baseTm = targetTime / s.avgTime;
            // Apply accuracy floor: If accuracy is low (< 50%), do NOT reward fast guessing
            tm = s.powerAcc < 50 ? Math.min(1.0, baseTm) : Math.min(1.5, baseTm);
        }
        s.efficiency = s.powerAcc * tm;
        return s;
    });

    // Classification table
    let tbodyHTML = '', countInSection = 0;
    for (let topic of secTopics) {
        let kwQs = groupQs(config.kw, topicMapping, topic);
        let nrQs = groupQs(config.nr, topicMapping, topic);
        let nwQs = groupQs(config.nw, topicMapping, topic);
        let krQs = groupQs(config.kr, topicMapping, topic);
        if ([kwQs, nrQs, nwQs, krQs].every(v => v === '–')) continue;
        countInSection++;
        tbodyHTML += `<tr>
            <td class="col-topic">${topic}</td>
            <td class="col-kw">${kwQs}</td>
            <td class="col-nr">${nrQs}</td>
            <td class="col-nw">${nwQs}</td>
            <td class="col-kr">${krQs}</td>
        </tr>`;
    }

    // Efficiency buckets
    let buckets = { mastered: '', secondary: '', practice: '' };
    [...statsArray].sort((a, b) => b.efficiency - a.efficiency).forEach((s, idx) => {
        let badgeCls = s.avgTime > targetTime ? 't-slow' : 't-fast';
        let avgStr = s.avgTime > 0 ? `${s.avgTime}s/Q` : 'N/A';
        let row = `<div class="topic-row">
            <div class="t-name"><span style="color:#94a3b8;font-size:12px;margin-right:4px;">${idx + 1}.</span>${s.topic}</div>
            <div class="t-acc-wrap">
                <div class="t-acc-bar"><div class="t-acc-fill" style="width:${s.powerAcc.toFixed(0)}%"></div></div>
                <div class="t-acc-lbl"><strong>${s.powerAcc.toFixed(0)}% Power Acc</strong>
                <span style="color:#94a3b8;margin-left:6px;">[KR:${s.kr}|NR:${s.nr}|KW:${s.kw}|NW:${s.nw}]</span></div>
            </div>
            <div class="t-time-bdg ${badgeCls}">${avgStr}</div>
        </div>`;
        if (s.efficiency >= 90 && s.powerAcc >= 75) buckets.mastered += row;
        else if (s.efficiency >= 60 && s.powerAcc >= 50) buckets.secondary += row;
        else buckets.practice += row;
    });

    let effHTML = '';
    if (buckets.mastered) effHTML += `<div style="margin-bottom:24px"><div class="bucket-label" style="color:#16a34a">★ Mastered (Ready for Exam)</div>${buckets.mastered}</div>`;
    if (buckets.secondary) effHTML += `<div style="margin-bottom:24px"><div class="bucket-label" style="color:#d97706">◩ Secondary Priority (Needs Refinement)</div>${buckets.secondary}</div>`;
    if (buckets.practice) effHTML += `<div style="margin-bottom:12px"><div class="bucket-label" style="color:#dc2626">⚠ Practice First (Critical Weakness)</div>${buckets.practice}</div>`;

    // Time sinks
    let timeSinksHTML = '';
    let sinks = [...statsArray].sort((a, b) => b.timeWrong - a.timeWrong).slice(0, 4);
    let maxW = sinks[0]?.timeWrong || 1;
    sinks.forEach(s => {
        if (!s.timeWrong) return;
        let pct = (s.timeWrong / maxW) * 100;
        let m = Math.floor(s.timeWrong / 60), sc = s.timeWrong % 60;
        let txt = m > 0 ? `${m}m ${sc}s` : `${sc}s`;
        timeSinksHTML += `<div class="wb-row">
            <div class="wb-lbl"><span>${s.topic}</span><span>${txt}</span></div>
            <div class="wb-track"><div class="wb-fill" style="width:${pct}%"></div></div>
        </div>`;
    });
    if (!timeSinksHTML) timeSinksHTML = `<div style="color:#64748b;font-size:13px;margin:auto">No wasted time identified! 🎉</div>`;

    let strategyHTML = aiStrategy.map(s => `<li>${s}</li>`).join('');
    let providerLabel = config.provider === 'chatgpt' ? '🤖 ChatGPT' : '✨ Gemini';

    let finalHTML = `<!DOCTYPE html><html><head><meta charset="UTF-8">
    <title>AI Topic Classification</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
    <style>
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
        body{font-family:'Inter',system-ui,sans-serif;background:#f0f2f5;color:#1e293b;}
        .top-banner{background:linear-gradient(135deg,#1e293b,#334155);color:#fff;padding:18px 24px;
            text-align:center;font-weight:700;font-size:15px;letter-spacing:.3px;position:sticky;top:0;z-index:10}
        .top-banner span{opacity:.7;font-weight:400;font-size:13px;margin-left:8px}
        .container{max-width:1000px;margin:40px auto;padding:0 20px}
        .page-title{text-align:center;color:#1e293b;margin:0 0 8px;font-size:26px;font-weight:700;
            letter-spacing:-.5px;text-transform:uppercase}
        .page-title::after{content:'';display:block;width:60px;height:3px;border-radius:2px;
            background:linear-gradient(90deg,#f59e0b,#d97706);margin:10px auto 0}
        .subtitle{text-align:center;color:#64748b;font-size:13px;margin-bottom:32px}
        .section-box{background:#fff;padding:24px;margin-bottom:24px;border-radius:12px;
            border:1px solid #e2e8f0;box-shadow:0 2px 8px rgba(0,0,0,.04)}
        h2{color:#334155;font-size:17px;font-weight:700;margin:0 0 16px;text-transform:uppercase;
            border-bottom:2px solid #f1f5f9;padding-bottom:10px}
        table{width:100%;border-collapse:collapse}
        th,td{padding:11px 15px;text-align:left;border:1px solid #e2e8f0;font-size:13.5px;vertical-align:top}
        th{background:#f8fafc;font-weight:600;color:#64748b;font-size:11.5px;text-transform:uppercase;letter-spacing:.5px}
        tbody tr:hover{background:#f8fafc}
        .col-topic{font-weight:600;width:38%;color:#0f172a}
        .col-kw{color:#e11d48;font-weight:600;width:16%}
        .col-nr{color:#d97706;font-weight:600;width:16%}
        .col-nw{color:#0284c7;font-weight:600;width:16%}
        .col-kr{color:#16a34a;font-weight:600;width:16%}
        .stats-dashboard{display:grid;gap:24px;margin-top:32px}
        .grid-2{display:grid;grid-template-columns:1.2fr 0.8fr;gap:24px;align-items:stretch}
        .stat-card{background:#fff;padding:24px;border-radius:12px;border:1px solid #e2e8f0;
            box-shadow:0 2px 8px rgba(0,0,0,.04);display:flex;flex-direction:column}
        .card-title{font-size:14px;font-weight:700;color:#1e293b;text-transform:uppercase;
            letter-spacing:.5px;margin-bottom:16px;display:flex;align-items:center;gap:8px}
        .bucket-label{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;
            margin-bottom:12px;display:flex;align-items:center;gap:6px}
        .topic-row{display:flex;align-items:center;padding:10px 0;border-bottom:1px solid #f1f5f9}
        .topic-row:last-child{border-bottom:none}
        .t-name{flex:1;font-weight:600;font-size:13px;color:#0f172a}
        .t-acc-wrap{flex:1;margin:0 14px}
        .t-acc-bar{height:6px;background:#e2e8f0;border-radius:4px;overflow:hidden;margin-bottom:4px}
        .t-acc-fill{height:100%;background:#22c55e;border-radius:4px}
        .t-acc-lbl{font-size:10.5px;font-weight:600;color:#475569}
        .t-time-bdg{font-size:11px;padding:4px 9px;border-radius:12px;font-weight:600;white-space:nowrap}
        .t-fast{background:#dcfce7;color:#166534}
        .t-slow{background:#fee2e2;color:#991b1b}
        .wasted-bars{display:flex;flex-direction:column;gap:14px;flex:1;margin-top:10px}
        .wb-row{display:flex;flex-direction:column;gap:5px}
        .wb-lbl{display:flex;justify-content:space-between;font-size:12.5px;font-weight:600;color:#334155}
        .wb-track{height:9px;background:#fee2e2;border-radius:6px;overflow:hidden}
        .wb-fill{height:100%;background:#ef4444;border-radius:6px}
        .strategy-list{margin:0;padding-left:20px;color:#334155;font-size:14.5px;line-height:1.65}
        .strategy-list li{margin-bottom:8px}
        @media print{body{background:#fff}.container{margin:0;padding:20px;max-width:100%}
            .top-banner{display:none}.section-box,.stat-card{border:1px solid #cbd5e1;box-shadow:none}}
    </style></head><body>
    <div class="top-banner">✅ PDF Ready — Press <kbd>Ctrl + P</kbd> to save
        <span>(Destination → Save as PDF)</span></div>
    <div class="container">
    <h1 class="page-title">AI Topic Classification & Insights</h1>
    <p class="subtitle">Section: <strong>${secKey}</strong> &nbsp;·&nbsp; Powered by ${providerLabel} &nbsp;·&nbsp; ${extractedData.length} questions analysed</p>`;

    if (countInSection > 0) {
        finalHTML += `<div class="section-box">
            <h2>${secKey} — Classification</h2>
            <table><thead><tr>
                <th class="col-topic">Topic</th>
                <th class="col-kw">KW ❌</th>
                <th class="col-nr">NR 🟡</th>
                <th class="col-nw">NW 🔵</th>
                <th class="col-kr">KR ✅</th>
            </tr></thead><tbody>${tbodyHTML}</tbody></table>
        </div>
        <div class="stats-dashboard">
            <div class="grid-2">
                <div class="stat-card">
                    <div class="card-title"><span>📊</span> Topic Efficiency</div>
                    ${effHTML || '<p style="color:#64748b;font-size:13px">Not enough data.</p>'}
                </div>
                <div class="stat-card">
                    <div class="card-title"><span>🚨</span> Top Time Sinks (0 Marks)</div>
                    <p style="font-size:12px;color:#64748b;margin-bottom:12px;margin-top:-8px">Time wasted on wrong answers.</p>
                    <div class="wasted-bars">${timeSinksHTML}</div>
                </div>
            </div>
            <div class="stat-card" style="border-left:4px solid #f59e0b">
                <div class="card-title"><span>💡</span> AI Actionable Strategy</div>
                <ul class="strategy-list">${strategyHTML}</ul>
            </div>
        </div>`;
    } else {
        finalHTML += `<div class="section-box" style="color:#64748b">
            <h2 style="color:#ef4444">AI Mapping Failed</h2>
            <p>No questions were mapped to known topics. Check your API key or try again.</p>
            <pre style="margin-top:16px;font-size:11px;background:#f1f5f9;padding:12px;border-radius:8px;overflow-x:auto;white-space:pre-wrap">Extracted: ${extractedData.length} questions\nMapping keys: ${Object.keys(topicMapping).join(', ') || 'none'}</pre>
        </div>`;
    }

    finalHTML += `</div></body></html>`;
    updateProgress('Done!', 100);
    chrome.runtime.sendMessage({ type: 'EXTRACTION_COMPLETE', html: finalHTML });
}

chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'startExtract') startExtraction(request.config);
    else if (request.action === 'startAI') startAI(request.config);
});


