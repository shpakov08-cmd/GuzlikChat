const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');

// ========== HTTP СЕРВЕР ДЛЯ СТАТИКИ ==========
const mimeTypes = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
    let filePath = req.url === '/' ? '/index.html' : req.url;
    filePath = path.join(__dirname, filePath);
    
    const ext = path.extname(filePath);
    const contentType = mimeTypes[ext] || 'text/plain';
    
    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404);
            res.end('404 - Файл не найден');
            return;
        }
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
    });
});

// ========== WEBSOCKET СЕРВЕР ==========
const wss = new WebSocket.Server({ server });

// Хранилище комнат
const rooms = new Map();

// Генерация ID сообщения
function generateMsgId() {
    return Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7);
}

wss.on('connection', (ws) => {
    let currentRoom = null;
    let clientId = null;
    let clientName = 'Собеседник';

    ws.on('message', async (message) => {
        try {
            const data = JSON.parse(message);
            
            // ===== ВХОД В КОМНАТУ =====
            if (data.type === 'join') {
                currentRoom = data.room;
                clientId = data.clientId || generateMsgId();
                clientName = data.clientName || 'Собеседник';
                
                // Создаём комнату если её нет
                if (!rooms.has(currentRoom)) {
                    rooms.set(currentRoom, {
                        clients: new Map(),
                        history: [],
                    });
                }
                
                const room = rooms.get(currentRoom);
                
                // Добавляем клиента
                room.clients.set(clientId, {
                    ws: ws,
                    name: clientName
                });
                
                // Отправляем историю новому клиенту
                ws.send(JSON.stringify({
                    type: 'history',
                    data: room.history
                }));
                
                // Отправляем список участников всем
                broadcastParticipants(currentRoom);
                
                console.log(`[${currentRoom}] ${clientName} (${clientId}) подключился. Участников: ${room.clients.size}`);
                return;
            }
            
            // ===== НОВОЕ СООБЩЕНИЕ =====
            if (data.type === 'message' && currentRoom) {
                const room = rooms.get(currentRoom);
                if (!room) return;
                
                const msgId = generateMsgId();
                const msgData = {
                    id: msgId,
                    sender: clientId,
                    senderName: clientName,
                    text: data.payload,
                    timestamp: Date.now(),
                    type: data.payload.startsWith('data:') ? 'file' : 'text'
                };
                
                // Сохраняем в историю (максимум 500 сообщений)
                room.history.push(msgData);
                if (room.history.length > 500) {
                    room.history = room.history.slice(-500);
                }
                
                // Рассылаем всем в комнате (кроме отправителя)
                room.clients.forEach((client, id) => {
                    if (id !== clientId && client.ws.readyState === WebSocket.OPEN) {
                        client.ws.send(JSON.stringify({
                            type: 'message',
                            data: msgData
                        }));
                    }
                });
                
                // Подтверждение отправителю
                ws.send(JSON.stringify({
                    type: 'delivered',
                    id: msgId
                }));
                
                console.log(`[${currentRoom}] ${clientName}: ${data.payload.substring(0, 30)}...`);
            }
            
            // ===== ЗАПРОС УЧАСТНИКОВ =====
            if (data.type === 'getParticipants' && currentRoom) {
                broadcastParticipants(currentRoom);
            }
            
        } catch (e) {
            console.error('Ошибка обработки сообщения:', e);
            ws.send(JSON.stringify({
                type: 'error',
                message: 'Ошибка обработки сообщения'
            }));
        }
    });
    
    // ===== ОТКЛЮЧЕНИЕ =====
    ws.on('close', () => {
        if (currentRoom && rooms.has(currentRoom)) {
            const room = rooms.get(currentRoom);
            room.clients.delete(clientId);
            
            broadcastParticipants(currentRoom);
            
            // Если комната пуста - удаляем
            if (room.clients.size === 0) {
                rooms.delete(currentRoom);
                console.log(`[${currentRoom}] Комната удалена (пуста)`);
            } else {
                console.log(`[${currentRoom}] ${clientName} отключился. Осталось: ${room.clients.size}`);
            }
        }
    });
    
    // ===== ОШИБКИ =====
    ws.on('error', (error) => {
        console.error('WebSocket ошибка:', error);
    });
});

// ===== РАССЫЛКА СПИСКА УЧАСТНИКОВ =====
function broadcastParticipants(roomName) {
    if (!rooms.has(roomName)) return;
    
    const room = rooms.get(roomName);
    const participants = [];
    
    room.clients.forEach((client) => {
        participants.push(client.name);
    });
    
    const msg = JSON.stringify({
        type: 'participants',
        data: participants
    });
    
    room.clients.forEach((client) => {
        if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(msg);
        }
    });
}

// ========== ЗАПУСК ==========
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`\n🚀 Сервер запущен!`);
    console.log(`📍 Локально: http://localhost:${PORT}`);
    console.log(`📍 Для друзей: используйте ngrok или залейте на хостинг`);
    console.log(`\n📋 Инструкция для ngrok:`);
    console.log(`   npm i -g ngrok`);
    console.log(`   ngrok http ${PORT}`);
    console.log(`\n👥 Комнаты создаются автоматически при подключении\n`);
});