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
//  СОСТОЯНИЕ
// ============================================================

const state = {
    room: '',
    key: null,
    keyString: '',
    isInRoom: false,
    myName: 'Антон',
    clientId: '',
    ws: null,
    wsConnected: false,
    processedMessages: new Set(),
};

// Генерируем уникальный ID
state.clientId = 'client_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);

// DOM-элементы
const $ = id => document.getElementById(id);
const dom = {
    loginScreen: $('loginScreen'),
    chatScreen: $('chatScreen'),
    nameInput: $('nameInput'),
    roomInput: $('roomInput'),
    keyInput: $('keyInput'),
    serverInput: $('serverInput'),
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
    participantsList: $('participantsList'),
    toast: $('toast'),
};

// ============================================================
//  ТОСТ-УВЕДОМЛЕНИЯ
// ============================================================

let toastTimer = null;

function showToast(text, duration = 3000) {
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
    
    if (senderName) {
        html += `<span class="sender-name">${senderName}</span>`;
    } else if (isMe) {
        html += `<span class="sender-name">Я (${state.myName})</span>`;
    }

    // Контент
    if (typeof content === 'string' && content.startsWith('data:image/')) {
        html += `<img src="${content}" alt="image" loading="lazy" onclick="window.open('${content}','_blank')">`;
    } else if (typeof content === 'string' && content.startsWith('data:video/')) {
        html += `<video controls src="${content}" style="max-width:220px; max-height:200px;"></video>`;
    } else {
        const escaped = String(content).replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
            <small>Подключитесь к серверу чтобы начать</small>
        </div>
    `;
}

// ============================================================
//  WEBSOCKET
// ============================================================

function connectWebSocket() {
    const serverUrl = dom.serverInput.value.trim();
    
    try {
        state.ws = new WebSocket(serverUrl);
        
        state.ws.onopen = () => {
            state.wsConnected = true;
            dom.connectionStatus.className = 'status-dot online';
            dom.statusText.textContent = 'Подключено к серверу';
            showToast('✅ Подключено к серверу');
            
            // Отправляем запрос на вход
            joinRoomOnServer();
        };
        
        state.ws.onmessage = async (event) => {
            try {
                const data = JSON.parse(event.data);
                await handleWebSocketMessage(data);
            } catch (e) {
                console.error('Ошибка парсинга сообщения:', e);
            }
        };
        
        state.ws.onclose = () => {
            state.wsConnected = false;
            dom.connectionStatus.className = 'status-dot offline';
            dom.statusText.textContent = 'Потеря связи';
            showToast('❌ Соединение с сервером потеряно');
            
            // Пробуем переподключиться через 3 секунды
            setTimeout(() => {
                if (!state.wsConnected && state.isInRoom) {
                    connectWebSocket();
                }
            }, 3000);
        };
        
        state.ws.onerror = (error) => {
            console.error('WebSocket ошибка:', error);
            showToast('⚠️ Ошибка соединения с сервером');
        };
        
    } catch (e) {
        showToast('❌ Не удалось подключиться к серверу');
        console.error('Ошибка подключения:', e);
    }
}

// ============================================================
//  ОБРАБОТКА СООБЩЕНИЙ ОТ СЕРВЕРА
// ============================================================

async function handleWebSocketMessage(data) {
    if (!state.key) return;
    
    switch (data.type) {
        case 'history': {
            // Загружаем историю
            clearChat();
            for (const msg of data.data) {
                const decrypted = await decryptMessage(state.key, msg.text);
                if (decrypted) {
                    const isMe = msg.sender === state.clientId;
                    const name = isMe ? state.myName : msg.senderName;
                    const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                    appendMessage(isMe ? 'me' : 'other', decrypted, time, name);
                }
            }
            break;
        }
        
        case 'message': {
            const msg = data.data;
            // Проверяем, не отправили ли мы сами
            if (msg.sender === state.clientId) {
                state.processedMessages.add(msg.id);
                return;
            }
            
            // Проверяем, не обработано ли уже
            if (state.processedMessages.has(msg.id)) return;
            state.processedMessages.add(msg.id);
            
            const decrypted = await decryptMessage(state.key, msg.text);
            if (decrypted) {
                const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                appendMessage('other', decrypted, time, msg.senderName);
            }
            break;
        }
        
        case 'participants': {
            const names = data.data || [];
            dom.participantsCount.textContent = names.length;
            dom.participantsList.textContent = names.join(', ') || '—';
            break;
        }
        
        case 'delivered': {
            // Сообщение доставлено
            break;
        }
        
        case 'error': {
            showToast('⚠️ ' + data.message);
            break;
        }
    }
}

// ============================================================
//  ВХОД В КОМНАТУ ЧЕРЕЗ WEBSOCKET
// ============================================================

function joinRoomOnServer() {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    
    state.ws.send(JSON.stringify({
        type: 'join',
        room: state.room,
        clientId: state.clientId,
        clientName: state.myName
    }));
}

// ============================================================
//  ОТПРАВКА СООБЩЕНИЯ
// ============================================================

async function sendMessage(text) {
    if (!state.key || !state.isInRoom) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        showToast('❌ Нет соединения с сервером');
        return;
    }
    
    // Шифруем
    const encrypted = await encryptMessage(state.key, text);
    
    // Отправляем на сервер
    state.ws.send(JSON.stringify({
        type: 'message',
        payload: encrypted
    }));
    
    // Показываем у себя (мгновенно)
    appendMessage('me', text);
}

// ============================================================
//  ВХОД / ВЫХОД
// ============================================================

async function joinRoom() {
    state.myName = dom.nameInput.value.trim() || 'Антон';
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
        showToast('❌ Ошибка: неверный формат ключа');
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
    
    dom.statusText.textContent = 'Подключение...';
    
    // Подключаемся к WebSocket
    connectWebSocket();

    // Сохраняем в URL
    window.location.hash = `${room}:${state.keyString}`;

    showToast(`🔐 Вход в комнату "${room}"...`);
}

function leaveRoom() {
    state.isInRoom = false;
    if (state.ws) {
        state.ws.close();
        state.ws = null;
    }
    state.wsConnected = false;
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
    dom.participantsCount.textContent = '0';
    dom.participantsList.textContent = '—';
    window.location.hash = '';

    showToast('👋 Вы вышли из комнаты');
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
    showToast('🔑 Новый ключ сгенерирован');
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

// Отправка файлов (исправлено для телефона)
dom.fileInput.addEventListener('change', async (e) => {
    const files = e.target.files;
    if (!files.length || !state.isInRoom) return;

    // Проверяем размер файла (максимум 10MB)
    const maxSize = 10 * 1024 * 1024;
    
    for (const file of files) {
        if (file.size > maxSize) {
            showToast(`⚠️ Файл ${file.name} слишком большой (>10MB)`);
            continue;
        }
        
        try {
            showToast(`⏳ Шифрование: ${file.name}...`, 3000);
            const base64 = await fileToBase64(file);
            await sendMessage(base64);
            showToast(`✅ ${file.name} отправлен (${(file.size / 1024).toFixed(1)} KB)`);
        } catch (err) {
            console.error('Ошибка файла:', err);
            showToast(`❌ Ошибка при отправке ${file.name}`);
        }
    }
    dom.fileInput.value = '';
});

// Поделиться ссылкой
dom.shareBtn.addEventListener('click', () => {
    const url = window.location.href.split('#')[0] + `#${state.room}:${state.keyString}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(() => {
            showToast('📋 Ссылка скопирована! Отправьте её другу.');
        }).catch(() => {
            showToast('📋 Ссылка: ' + url);
        });
    } else {
        // Для телефонов и старых браузеров
        const textarea = document.createElement('textarea');
        textarea.value = url;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        showToast('📋 Ссылка скопирована!');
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
            setTimeout(joinRoom, 500);
        }
    }
});

// ============================================================
//  ОБРАБОТКА ОШИБОК
// ============================================================

window.addEventListener('unhandledrejection', (e) => {
    console.warn('Unhandled rejection:', e.reason);
    showToast('⚠️ Произошла ошибка, но данные защищены');
});

console.log('🔒 SecureChat запущен. Сквозное шифрование активно.');
console.log('📱 Client ID:', state.clientId);