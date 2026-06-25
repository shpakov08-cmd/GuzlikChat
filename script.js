// ============================================================
//  КРИПТОГРАФИЯ (AES-GCM)
// ============================================================

async function generateCryptoKey() {
    return crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt']
    );
}

async function importKeyFromString(str) {
    const enc = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest('SHA-256', enc);
    return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function exportKeyToString(key) {
    const raw = await crypto.subtle.exportKey('raw', key);
    const bytes = new Uint8Array(raw);
    return btoa(String.fromCharCode(...bytes)).slice(0, 32);
}

async function encryptMessage(key, plaintext) {
    const enc = new TextEncoder().encode(plaintext);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc);
    const combined = new Uint8Array(iv.length + encrypted.byteLength);
    combined.set(iv, 0);
    combined.set(new Uint8Array(encrypted), iv.length);
    return btoa(String.fromCharCode(...combined));
}

async function decryptMessage(key, base64) {
    try {
        const combined = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
        const iv = combined.slice(0, 12);
        const data = combined.slice(12);
        const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
        return new TextDecoder().decode(decrypted);
    } catch {
        return null;
    }
}

function fileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = e => resolve(e.target.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

// ============================================================
//  ГЕНЕРАТОР УНИКАЛЬНОГО ID ДЛЯ СООБЩЕНИЙ
// ============================================================

function generateMessageId() {
    return Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7);
}

// ============================================================
//  СОСТОЯНИЕ
// ============================================================

const state = {
    room: '',
    key: null,
    keyString: '',
    isInRoom: false,
    myName: 'Я',
    clientId: '',           // уникальный ID этого клиента
    channel: null,
    syncInterval: null,
    processedMessages: new Set(), // ID уже обработанных сообщений
};

// Генерируем уникальный ID для этого экземпляра
state.clientId = 'client_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);

// DOM-элементы
const $ = id => document.getElementById(id);
const dom = {
    loginScreen: $('loginScreen'),
    chatScreen: $('chatScreen'),
    roomInput: $('roomInput'),
    keyInput: $('keyInput'),
    generateKeyBtn: $('generateKeyBtn'),
    joinBtn: $('joinBtn'),
    leaveBtn: $('leaveBtn'),
    shareBtn: $('shareBtn'),
    roomNameDisplay: $('roomNameDisplay'),
    keyBadge: $('keyBadge'),
    chatBox: $('chatBox'),
    messageInput: $('messageInput'),
    sendBtn: $('sendBtn'),
    fileInput: $('fileInput'),
    statusText: $('statusText'),
    connectionStatus: $('connectionStatus'),
    participantsCount: $('participantsCount'),
    myNameDisplay: $('myNameDisplay'),
    toast: $('toast'),
};

// ============================================================
//  ТОСТ-УВЕДОМЛЕНИЯ
// ============================================================

let toastTimer = null;

function showToast(text, duration = 2500) {
    const el = dom.toast;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

// ============================================================
//  РАБОТА С СООБЩЕНИЯМИ
// ============================================================

function appendMessage(sender, content, time, senderName) {
    const div = document.createElement('div');
    const isMe = sender === 'me';
    div.className = `msg ${isMe ? 'me' : 'other'}`;

    let html = '';
    
    // Имя отправителя
    if (senderName) {
        html += `<span class="sender-name">${senderName}</span>`;
    } else if (isMe) {
        html += `<span class="sender-name">Я</span>`;
    } else {
        html += `<span class="sender-name">Собеседник</span>`;
    }

    // Контент
    if (content.startsWith('data:image/')) {
        html += `<img src="${content}" alt="image" loading="lazy" onclick="window.open('${content}','_blank')">`;
    } else if (content.startsWith('data:video/')) {
        html += `<video controls src="${content}" style="max-width:220px; max-height:200px;"></video>`;
    } else {
        const escaped = content.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const linked = escaped.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" target="_blank">$1</a>');
        html += linked;
    }

    const ts = time || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    html += `<span class="time">${ts}</span>`;
    
    div.innerHTML = html;
    dom.chatBox.appendChild(div);
    dom.chatBox.scrollTop = dom.chatBox.scrollHeight;
}

function clearChat() {
    dom.chatBox.innerHTML = `
        <div class="chat-placeholder">
            <span>[=]</span>
            <p>Сообщения зашифрованы</p>
            <small>Отправьте сообщение чтобы начать</small>
        </div>
    `;
}

// ============================================================
//  ХРАНЕНИЕ ИСТОРИИ (localStorage)
// ============================================================

function getHistory(room) {
    const key = `chat_history_${room}`;
    return JSON.parse(localStorage.getItem(key) || '[]');
}

function saveHistory(room, history) {
    const key = `chat_history_${room}`;
    if (history.length > 500) history = history.slice(-500);
    localStorage.setItem(key, JSON.stringify(history));
}

function addToHistory(room, sender, text, senderName = '') {
    const hist = getHistory(room);
    const msgId = generateMessageId();
    hist.push({ 
        id: msgId,
        sender, 
        text, 
        time: Date.now(), 
        senderName,
        clientId: state.clientId 
    });
    saveHistory(room, hist);
    return msgId;
}

function getEncryptedMessages(room) {
    const key = `chat_enc_${room}`;
    return JSON.parse(localStorage.getItem(key) || '[]');
}

function saveEncryptedMessage(room, encrypted, senderName = '', msgId) {
    const key = `chat_enc_${room}`;
    const msgs = getEncryptedMessages(room);
    msgs.push({ 
        id: msgId || generateMessageId(),
        encrypted, 
        senderName, 
        time: Date.now(),
        clientId: state.clientId 
    });
    if (msgs.length > 500) msgs = msgs.slice(-500);
    localStorage.setItem(key, JSON.stringify(msgs));
}

// ============================================================
//  ЗАГРУЗКА ИСТОРИИ
// ============================================================

async function loadHistory(room) {
    clearChat();
    const history = getHistory(room);
    for (const item of history) {
        const ts = new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        appendMessage(item.sender, item.text, ts, item.senderName);
    }
}

// ============================================================
//  ОТПРАВКА СООБЩЕНИЯ
// ============================================================

async function sendMessage(text) {
    if (!state.key || !state.isInRoom) return;

    const encrypted = await encryptMessage(state.key, text);
    const msgId = generateMessageId();

    // Отправляем через BroadcastChannel с ID сообщения
    if (state.channel) {
        state.channel.postMessage({ 
            type: 'message', 
            payload: encrypted,
            senderName: state.myName,
            msgId: msgId,
            clientId: state.clientId,
            timestamp: Date.now()
        });
    }

    // Сохраняем локально
    appendMessage('me', text);
    addToHistory(state.room, 'me', text, state.myName);
    saveEncryptedMessage(state.room, encrypted, state.myName, msgId);
    
    // Добавляем ID в обработанные
    state.processedMessages.add(msgId);
}

// ============================================================
//  СИНХРОНИЗАЦИЯ МЕЖДУ ВКЛАДКАМИ
// ============================================================

function initChannel(room) {
    if (state.channel) state.channel.close();
    try {
        state.channel = new BroadcastChannel(`securechat_${room}`);
        state.channel.onmessage = async (e) => {
            if (!state.key || !state.isInRoom) return;
            const data = e.data;
            
            if (data.type === 'message') {
                // Проверяем: не отправили ли мы сами это сообщение
                if (data.clientId === state.clientId) {
                    // Это наше собственное сообщение из другой вкладки — игнорируем
                    return;
                }
                
                // Проверяем, не обрабатывали ли уже это сообщение
                if (state.processedMessages.has(data.msgId)) {
                    return;
                }
                
                // Проверяем, есть ли уже такое сообщение в истории
                const history = getHistory(state.room);
                const exists = history.some(h => h.id === data.msgId);
                if (exists) {
                    state.processedMessages.add(data.msgId);
                    return;
                }
                
                // Расшифровываем
                const dec = await decryptMessage(state.key, data.payload);
                if (dec) {
                    // Добавляем в обработанные
                    state.processedMessages.add(data.msgId);
                    
                    // Определяем имя отправителя
                    let senderName = data.senderName || 'Собеседник';
                    
                    // Показываем сообщение
                    appendMessage('other', dec, null, senderName);
                    addToHistory(state.room, 'other', dec, senderName);
                    
                    // Обновляем счётчик участников
                    updateParticipantsCount();
                }
            }
        };
    } catch (e) {
        console.warn('BroadcastChannel не поддерживается');
    }
}

function startSync(room) {
    if (state.syncInterval) clearInterval(state.syncInterval);
    state.syncInterval = setInterval(async () => {
        if (!state.key || !state.isInRoom) return;
        
        const encMsgs = getEncryptedMessages(room);
        const history = getHistory(room);
        const historyIds = new Set(history.map(h => h.id));
        
        // Проверяем все зашифрованные сообщения
        for (const item of encMsgs) {
            // Пропускаем свои сообщения
            if (item.clientId === state.clientId) continue;
            
            // Пропускаем уже обработанные
            if (state.processedMessages.has(item.id)) continue;
            
            // Пропускаем уже в истории
            if (historyIds.has(item.id)) {
                state.processedMessages.add(item.id);
                continue;
            }
            
            // Расшифровываем
            const dec = await decryptMessage(state.key, item.encrypted);
            if (dec) {
                state.processedMessages.add(item.id);
                
                let senderName = item.senderName || 'Собеседник';
                appendMessage('other', dec, null, senderName);
                addToHistory(room, 'other', dec, senderName);
            }
        }
        
        // Обновляем счётчик участников
        updateParticipantsCount();
    }, 2000);
}

// ============================================================
//  СЧЁТЧИК УЧАСТНИКОВ
// ============================================================

function updateParticipantsCount() {
    // Просто считаем уникальных отправителей в истории
    const history = getHistory(state.room);
    const senders = new Set();
    for (const item of history) {
        if (item.sender === 'me') {
            senders.add('Я');
        } else if (item.senderName) {
            senders.add(item.senderName);
        }
    }
    // Всегда есть минимум 1 (мы сами)
    const count = Math.max(1, senders.size);
    dom.participantsCount.textContent = count;
}

// ============================================================
//  ВХОД / ВЫХОД
// ============================================================

async function joinRoom() {
    const room = dom.roomInput.value.trim() || 'default';
    let keyString = dom.keyInput.value.trim();

    try {
        if (!keyString) {
            const newKey = await generateCryptoKey();
            state.key = newKey;
            state.keyString = await exportKeyToString(newKey);
            dom.keyInput.value = state.keyString;
        } else {
            state.key = await importKeyFromString(keyString);
            state.keyString = keyString;
        }
    } catch (e) {
        showToast('Ошибка: неверный формат ключа');
        return;
    }

    state.room = room;
    state.isInRoom = true;
    state.processedMessages = new Set();

    // Обновляем UI
    dom.loginScreen.classList.remove('active');
    dom.chatScreen.classList.add('active');
    dom.roomNameDisplay.textContent = room;
    dom.keyBadge.textContent = `[${state.keyString.substring(0, 8)}...]`;
    dom.messageInput.disabled = false;
    dom.sendBtn.disabled = false;
    dom.fileInput.disabled = false;
    dom.connectionStatus.className = 'status-dot online';
    dom.statusText.textContent = 'В сети';
    dom.myNameDisplay.textContent = state.myName;

    // Загружаем историю
    await loadHistory(room);
    
    // Обновляем счётчик
    updateParticipantsCount();

    // Инициализируем каналы
    initChannel(room);
    startSync(room);

    // Сохраняем в URL
    window.location.hash = `${room}:${state.keyString}`;

    showToast(`Вошли в комнату "${room}"`);
}

function leaveRoom() {
    state.isInRoom = false;
    if (state.channel) state.channel.close();
    if (state.syncInterval) clearInterval(state.syncInterval);
    state.key = null;
    state.keyString = '';
    state.processedMessages = new Set();

    dom.chatScreen.classList.remove('active');
    dom.loginScreen.classList.add('active');
    dom.messageInput.disabled = true;
    dom.sendBtn.disabled = true;
    dom.fileInput.disabled = true;
    dom.connectionStatus.className = 'status-dot offline';
    dom.statusText.textContent = 'Не в сети';
    dom.chatBox.innerHTML = '';
    dom.participantsCount.textContent = '1';
    window.location.hash = '';

    showToast('Вы вышли из комнаты');
}

// ============================================================
//  ОБРАБОТЧИКИ СОБЫТИЙ
// ============================================================

// Вход
dom.joinBtn.addEventListener('click', joinRoom);

// Выход
dom.leaveBtn.addEventListener('click', leaveRoom);

// Генерация ключа
dom.generateKeyBtn.addEventListener('click', async () => {
    const key = await generateCryptoKey();
    const str = await exportKeyToString(key);
    dom.keyInput.value = str;
    showToast('Новый ключ сгенерирован');
});

// Отправка сообщения
dom.sendBtn.addEventListener('click', async () => {
    const text = dom.messageInput.value.trim();
    if (!text || !state.isInRoom) return;
    await sendMessage(text);
    dom.messageInput.value = '';
});

dom.messageInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        dom.sendBtn.click();
    }
});

// Отправка файлов
dom.fileInput.addEventListener('change', async (e) => {
    const files = e.target.files;
    if (!files.length || !state.isInRoom) return;

    for (const file of files) {
        try {
            showToast(`Шифрование: ${file.name}...`, 3000);
            const base64 = await fileToBase64(file);
            await sendMessage(base64);
            showToast(`Файл ${file.name} отправлен (${(file.size / 1024).toFixed(1)} KB)`);
        } catch (err) {
            showToast('Ошибка при отправке файла');
        }
    }
    dom.fileInput.value = '';
});

// Поделиться ссылкой
dom.shareBtn.addEventListener('click', () => {
    const url = window.location.href.split('#')[0] + `#${state.room}:${state.keyString}`;
    if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => {
            showToast('Ссылка скопирована! Отправьте её другу.');
        }).catch(() => {
            showToast('Ссылка: ' + url);
        });
    } else {
        showToast('Ссылка: ' + url);
    }
});

// ============================================================
//  АВТО-ВХОД ПО URL
// ============================================================

window.addEventListener('load', () => {
    const hash = window.location.hash.substring(1);
    if (hash) {
        const parts = hash.split(':');
        if (parts.length === 2) {
            dom.roomInput.value = parts[0];
            dom.keyInput.value = parts[1];
            setTimeout(joinRoom, 300);
        }
    }
});

// ============================================================
//  ОБРАБОТКА ОШИБОК
// ============================================================

window.addEventListener('unhandledrejection', (e) => {
    console.warn('Unhandled rejection:', e.reason);
});

console.log('SecureChat запущен. Сквозное шифрование активно.');
console.log('Client ID:', state.clientId);