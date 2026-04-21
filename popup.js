// ─────────────────────────────────────────────────────────────
//  INIT — restore saved state
// ─────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    chrome.storage.local.get(
        ['geminiApiKey', 'chatgptApiKey', 'aiProvider', 'kwInput', 'nrInput', 'nwInput', 'krInput', 'aiSection'],
        (result) => {
            // Restore provider first (sets placeholder), then load matching key
            let provider = result.aiProvider || 'gemini';
            setProvider(provider, /* skipKeySave */ true);
            let savedKey = provider === 'chatgpt' ? result.chatgptApiKey : result.geminiApiKey;
            if (savedKey) document.getElementById('aiApiKey').value = savedKey;

            if (result.kwInput)   document.getElementById('kwInput').value   = result.kwInput;
            if (result.nrInput)   document.getElementById('nrInput').value   = result.nrInput;
            if (result.nwInput)   document.getElementById('nwInput').value   = result.nwInput;
            if (result.krInput)   document.getElementById('krInput').value   = result.krInput;
            if (result.aiSection) document.getElementById('aiSection').value = result.aiSection;
        }
    );
});

// ─────────────────────────────────────────────────────────────
//  PROVIDER TOGGLE
// ─────────────────────────────────────────────────────────────
let currentProvider = 'gemini';

// skipKeySave=true on init so we don't overwrite restored key with blank field
function setProvider(provider, skipKeySave = false) {
    const keyField   = document.getElementById('aiApiKey');
    const geminiBtn  = document.getElementById('providerGemini');
    const chatgptBtn = document.getElementById('providerChatGPT');

    // Save the current field value to the OLD provider before switching
    if (!skipKeySave) {
        let oldKey = currentProvider === 'chatgpt' ? 'chatgptApiKey' : 'geminiApiKey';
        chrome.storage.local.set({ [oldKey]: keyField.value.trim() });
    }

    currentProvider = provider;

    if (provider === 'chatgpt') {
        chatgptBtn.style.background = 'linear-gradient(135deg,#10a37f,#0d8c6e)';
        chatgptBtn.style.color      = '#fff';
        geminiBtn.style.background  = 'rgba(255,255,255,0.06)';
        geminiBtn.style.color       = '#94a3b8';
        keyField.placeholder        = 'OpenAI API Key (sk-...)';
    } else {
        geminiBtn.style.background  = 'linear-gradient(135deg,#6366f1,#4f46e5)';
        geminiBtn.style.color       = '#fff';
        chatgptBtn.style.background = 'rgba(255,255,255,0.06)';
        chatgptBtn.style.color      = '#94a3b8';
        keyField.placeholder        = 'Gemini API Key';
    }
    chrome.storage.local.set({ aiProvider: provider });

    // Load the stored key for the newly selected provider
    if (!skipKeySave) {
        let newKey = provider === 'chatgpt' ? 'chatgptApiKey' : 'geminiApiKey';
        chrome.storage.local.get([newKey], (result) => {
            keyField.value = result[newKey] || '';
        });
    }
}

document.getElementById('providerGemini').addEventListener('click', () => setProvider('gemini'));
document.getElementById('providerChatGPT').addEventListener('click', () => setProvider('chatgpt'));

// ─────────────────────────────────────────────────────────────
//  AUTO-SAVE inputs
// ─────────────────────────────────────────────────────────────
document.getElementById('aiApiKey').addEventListener('input', (e) => {
    // Save to provider-specific key
    let storageKey = currentProvider === 'chatgpt' ? 'chatgptApiKey' : 'geminiApiKey';
    chrome.storage.local.set({ [storageKey]: e.target.value.trim() });
});

['kwInput', 'nrInput', 'nwInput', 'krInput', 'aiSection'].forEach(id => {
    document.getElementById(id).addEventListener('input', (e) => {
        chrome.storage.local.set({ [id]: e.target.value });
    });
});

// ─────────────────────────────────────────────────────────────
//  CLEAR AI INPUTS
// ─────────────────────────────────────────────────────────────
document.getElementById('clearAIBtn').addEventListener('click', () => {
    ['kwInput', 'nrInput', 'nwInput', 'krInput'].forEach(id => {
        document.getElementById(id).value = '';
        chrome.storage.local.remove(id);
    });
});

// ─────────────────────────────────────────────────────────────
//  START AI
// ─────────────────────────────────────────────────────────────
document.getElementById('startAIBtn').addEventListener('click', async () => {
    let apiKey = document.getElementById('aiApiKey').value.trim();
    if (!apiKey) {
        alert(`Please enter an API Key for ${currentProvider === 'chatgpt' ? 'OpenAI (ChatGPT)' : 'Gemini'}!`);
        return;
    }

    const getNumbers = (str) => str.trim().split(/\s+/).map(n => parseInt(n)).filter(n => !isNaN(n));
    let config = {
        isAIConfig: true,
        provider:   currentProvider,
        apiKey:     apiKey,
        kw: getNumbers(document.getElementById('kwInput').value),
        nr: getNumbers(document.getElementById('nrInput').value),
        nw: getNumbers(document.getElementById('nwInput').value),
        kr: getNumbers(document.getElementById('krInput').value),
        targetSection: document.getElementById('aiSection').value
    };

    let allQs = [...config.kw, ...config.nr, ...config.nw, ...config.kr];
    if (allQs.length === 0) {
        alert('Please enter at least one question number.');
        return;
    }

    // Duplicate check
    let seen = new Set(), duplicates = new Set();
    for (let n of allQs) { if (seen.has(n)) duplicates.add(n); seen.add(n); }
    if (duplicates.size > 0) {
        alert('Repeated question numbers: ' + Array.from(duplicates).sort((a,b)=>a-b).join(', ') + '\n\nPlease fix and try again.');
        return;
    }

    // Missing sequence check
    let min = Math.min(...allQs), max = Math.max(...allQs), missing = [];
    for (let i = min; i <= max; i++) if (!seen.has(i)) missing.push(i);
    if (missing.length > 0) {
        let ok = confirm(`Missing question numbers (${min}–${max}):\n${missing.join(', ')}\n\nProceed anyway?`);
        if (!ok) return;
    }

    let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    // UI: show spinner
    let aiBtn = document.getElementById('startAIBtn');
    aiBtn.classList.add('extracting');
    aiBtn.innerHTML = `<span class="btn-icon">⏳</span> Analyzing... Do not close tab.`;
    aiBtn.disabled  = true;

    let progressContainer = document.getElementById('progressContainer');
    if (progressContainer) progressContainer.style.display = 'block';
    document.getElementById('progressText').innerText = 'Starting AI Analysis...';

    chrome.runtime.onMessage.addListener(function msgListener(request) {
        if (request.type === 'UPDATE_PROGRESS') {
            let pText    = document.getElementById('progressText');
            let pBar     = document.getElementById('progressBar');
            let pPercent = document.getElementById('progressPercent');
            if (pText)    pText.innerText    = request.text;
            if (pBar)     pBar.style.width   = request.percent + '%';
            if (pPercent) pPercent.innerText = request.percent + '%';

        } else if (request.type === 'EXTRACTION_COMPLETE') {
            chrome.runtime.onMessage.removeListener(msgListener);
            const blob = new Blob([request.html], { type: 'text/html' });
            const url  = URL.createObjectURL(blob);
            chrome.tabs.create({ url }, () => {
                setTimeout(() => { URL.revokeObjectURL(url); window.close(); }, 1000);
            });
        }
    });

    chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files:  ['extract.js']
    }).then(() => {
        chrome.tabs.sendMessage(tab.id, { action: 'startAI', config });
    });
});

// ─────────────────────────────────────────────────────────────
//  EXTRACTION BUTTONS
// ─────────────────────────────────────────────────────────────
document.getElementById('startSingleBtn2').addEventListener('click', () => startExtraction({ extractAll: false }));
document.getElementById('startAllBtn').addEventListener('click',    () => startExtraction({ extractAll: true  }));

async function startExtraction(config) {
    let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    let btnId = config.extractAll ? 'startAllBtn' : 'startSingleBtn2';
    let btn   = document.getElementById(btnId);
    btn.classList.add('extracting');
    btn.innerHTML = `<span class="btn-icon">⏳</span> ${config.extractAll ? 'Extracting All...' : 'Extracting...'} Do not close tab.`;
    document.getElementById('startSingleBtn2').disabled = true;
    document.getElementById('startAllBtn').disabled     = true;

    let progressContainer = document.getElementById('progressContainer');
    if (progressContainer) progressContainer.style.display = 'block';

    chrome.runtime.onMessage.addListener(function msgListener(request) {
        if (request.type === 'UPDATE_PROGRESS') {
            let pText    = document.getElementById('progressText');
            let pBar     = document.getElementById('progressBar');
            let pPercent = document.getElementById('progressPercent');
            if (pText)    pText.innerText    = request.text;
            if (pBar)     pBar.style.width   = request.percent + '%';
            if (pPercent) pPercent.innerText = request.percent + '%';

        } else if (request.type === 'EXTRACTION_COMPLETE') {
            chrome.runtime.onMessage.removeListener(msgListener);
            const blob = new Blob([request.html], { type: 'text/html' });
            const url  = URL.createObjectURL(blob);
            chrome.tabs.create({ url }, () => {
                setTimeout(() => { URL.revokeObjectURL(url); window.close(); }, 1000);
            });
        }
    });

    chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files:  ['extract.js']
    }).then(() => {
        chrome.tabs.sendMessage(tab.id, { action: 'startExtract', config });
    });
}
