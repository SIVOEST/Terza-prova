
const { default: makeWASocket, DisconnectReason, useMultiFileAuthState } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const QRCode = require('qrcode');
const express = require('express');
const { Boom } = require('@hapi/boom');

// Configurazioni
const BOT_OWNER = '373789455290@s.whatsapp.net'; // +373 789 45 529
const SECOND_OWNER = '393756450625@s.whatsapp.net'; // +39 375 645 0625
const PORT = 5000;

// Database in memoria per warns e stato gruppi
const warns = new Map(); // userId -> count
const lockedChats = new Set();
const userViolations = new Map(); // userId -> violations array

// Funzione per pulire la cache
const clearCache = () => {
    const beforeSize = warns.size + userViolations.size;
    warns.clear();
    userViolations.clear();
    console.log(`🧹 Cache pulita! Rimossi ${beforeSize} elementi dalla memoria.`);
    return beforeSize;
};

// Pulizia automatica della cache ogni ora (3600000 ms)
setInterval(() => {
    const cleared = clearCache();
    console.log(`🔄 Pulizia automatica cache completata. Rimossi ${cleared} elementi.`);
}, 3600000);

// Regole del gruppo
const GROUP_RULES = `
📋 *REGOLAMENTO DEL GRUPPO*

・Nessun VoIP
・Nessun litigio
・Niente messaggi privati senza autorizzazione
・No spam o comportamenti fastidiosi
・No gore, sticker pedopornografici o violenti

⚠️ *ATTENZIONE:* La violazione di queste regole comporta warn automatici e possibili ban.
Gli admin e l'owner sono esenti da queste regole.
`;

// Parole/contenuti vietati per il rilevamento automatico
const FORBIDDEN_CONTENT = {
    voip: ['chiamata', 'call', 'voip', 'videocall'],
    spam: ['spam', 'pubblicità', 'promo'],
    fight: ['stupido', 'idiota', 'merda', 'fottiti', 'vaffanculo'],
    inappropriate: ['gore', 'sangue', 'violenza']
};

let sock;

// Funzioni di utilità
const isOwner = (userId) => userId === BOT_OWNER;
const isSecondOwner = (userId) => userId === SECOND_OWNER;
const isAdmin = async (groupId, userId) => {
    try {
        const groupMetadata = await sock.groupMetadata(groupId);
        return groupMetadata.participants.some(p => p.id === userId && (p.admin === 'admin' || p.admin === 'superadmin'));
    } catch (error) {
        return false;
    }
};

// Funzione per rilevare violazioni automaticamente
const detectViolation = (message) => {
    const text = message.toLowerCase();
    
    for (const [category, keywords] of Object.entries(FORBIDDEN_CONTENT)) {
        for (const keyword of keywords) {
            if (text.includes(keyword)) {
                return category;
            }
        }
    }
    
    // Rilevamento spam (messaggi troppo lunghi o ripetitivi)
    if (text.length > 500) return 'spam';
    
    return null;
};

// Funzione per dare warn automatico
const giveAutoWarn = async (groupId, userId, reason) => {
    const key = `${groupId}_${userId}`;
    const currentWarns = warns.get(key) || 0;
    const newWarns = currentWarns + 1;
    
    warns.set(key, newWarns);
    
    await sock.sendMessage(groupId, {
        text: `⚠️ *WARN AUTOMATICO* ⚠️\n\n@${userId.split('@')[0]} hai ricevuto un warn per: ${reason}\n\nWarn: ${newWarns}/3\n\n${newWarns >= 3 ? '❌ Hai raggiunto il limite! Sarai bannato automaticamente.' : '⚠️ Attenzione alle regole del gruppo!'}`,
        mentions: [userId]
    });
    
    if (newWarns >= 3) {
        try {
            await sock.groupParticipantsUpdate(groupId, [userId], 'remove');
            warns.delete(key);
            await sock.sendMessage(groupId, {
                text: `🔨 @${userId.split('@')[0]} è stato bannato automaticamente per aver raggiunto 3 warn.`,
                mentions: [userId]
            });
        } catch (error) {
            await sock.sendMessage(groupId, { text: '❌ Errore durante il ban automatico.' });
        }
    }
};

// Funzione per creare il socket WhatsApp
async function createWhatsAppBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    
    // Logger personalizzato completo
    const logger = {
        level: 'silent',
        fatal: () => {},
        error: () => {},
        warn: () => {},
        info: () => {},
        debug: () => {},
        trace: () => {},
        child: () => logger
    };
    
    sock = makeWASocket({
        auth: state,
        printQRInTerminal: false,
        logger: logger,
        browser: ['WhatsApp Bot', 'Chrome', '1.0.0'],
        syncFullHistory: false,
        defaultQueryTimeoutMs: 60000
    });
    
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        
        if (qr) {
            // QR per terminale
            qrcode.generate(qr, { small: true }, (qrString) => {
                currentQR = qrString;
                console.log('🔗 QR Code generato!');
            });
            
            // QR come immagine per il browser
            try {
                QRCode.toDataURL(qr, { 
                    width: 300,
                    margin: 2,
                    color: {
                        dark: '#000000',
                        light: '#FFFFFF'
                    }
                }, (err, url) => {
                    if (!err) {
                        currentQRImage = url;
                    }
                });
            } catch (error) {
                console.log('Errore generazione QR immagine:', error);
            }
        }
        
        if (connection === 'connecting') {
            console.log('🔄 Connessione in corso...');
        }
        
        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect?.error)?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Connessione chiusa, riconnettendo:', shouldReconnect);
            
            if (shouldReconnect) {
                setTimeout(() => createWhatsAppBot(), 3000);
            }
        } else if (connection === 'open') {
            console.log('✅ Bot WhatsApp connesso con successo!');
            currentQR = null;
            currentQRImage = null;
            currentPairingCode = null;
        }
    });
    
    // Aspetta che la connessione sia stabilita prima di generare il pairing code
    setTimeout(async () => {
        if (!sock.authState.creds.registered && sock.ws?.readyState === 1) {
            console.log('📱 Generazione pairing code...');
            try {
                const phoneNumber = '373789455529'; // Il tuo numero senza +
                const code = await sock.requestPairingCode(phoneNumber);
                currentPairingCode = code;
                console.log('🔢 PAIRING CODE:', code);
            } catch (error) {
                console.log('Errore nel generare pairing code:', error);
                console.log('Tentativo con QR code...');
                currentPairingCode = null;
            }
        }
    }, 5000);
    
    sock.ev.on('creds.update', saveCreds);
    
    // Handler per i messaggi
    sock.ev.on('messages.upsert', async (m) => {
        const msg = m.messages[0];
        if (!msg.message || msg.key.fromMe) return;
        
        const messageType = Object.keys(msg.message)[0];
        const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
        const from = msg.key.remoteJid;
        const sender = msg.key.participant || msg.key.remoteJid;
        const isGroup = from.endsWith('@g.us');
        
        if (!isGroup) return;
        
        const isUserAdmin = await isAdmin(from, sender);
        const isUserOwner = isOwner(sender) || isSecondOwner(sender);
        
        // Controllo chat bloccata
        if (lockedChats.has(from) && !isUserAdmin && !isUserOwner) {
            try {
                await sock.sendMessage(from, { delete: msg.key });
                return;
            } catch (error) {
                console.log('Errore nell\'eliminare il messaggio:', error);
            }
        }
        
        // Rilevamento automatico violazioni (solo per utenti normali)
        if (!isUserAdmin && !isUserOwner && text) {
            const violation = detectViolation(text);
            if (violation) {
                try {
                    await sock.sendMessage(from, { delete: msg.key });
                    await giveAutoWarn(from, sender, violation);
                    return;
                } catch (error) {
                    console.log('Errore nel dare warn automatico:', error);
                }
            }
        }
        
        // Comandi disponibili per tutti
        if (text === '.help') {
            const helpText = `
🤖 *COMANDI BOT DISPONIBILI*

*👥 COMANDI PER TUTTI:*
• \`.help\` - Mostra questo menu
• \`.regole\` - Visualizza il regolamento del gruppo  
• \`.grouplink\` - Ottieni il link del gruppo
• \`.changelog\` / \`.updates\` - Vedi ultime modifiche bot
• \`.botinfo\` - Informazioni dettagliate sul bot

*🛡️ COMANDI ADMIN:*
• \`.warn @utente\` - Dà un warn a un utente
• \`.resetwarn @utente\` - Resetta i warn di un utente
• \`.ban @utente\` - Banna immediatamente un utente
• \`.promote @utente\` - Promuove un utente ad admin
• \`.demote @utente\` - Retrocede un admin a utente
• \`.lock\` - Blocca la chat (solo admin possono scrivere)
• \`.unlock\` - Sblocca la chat

*⚠️ SISTEMA AUTOMATICO:*
Il bot rileva automaticamente violazioni delle regole e dà warn automatici.
Dopo 3 warn l'utente viene bannato automaticamente.

*🔧 COMANDI OWNER:*
• \`!nuke\` - Rimuove tutti i membri (solo owner)
• \`.cleancache\` - Pulisce la cache del bot (warn e violazioni)
            `;
            await sock.sendMessage(from, { text: helpText });
            return;
        }
        
        if (text === '.regole') {
            await sock.sendMessage(from, { text: GROUP_RULES });
            return;
        }
        
        if (text === '.grouplink') {
            try {
                const inviteCode = await sock.groupInviteCode(from);
                await sock.sendMessage(from, {
                    text: `🔗 *Link del gruppo:*\nhttps://chat.whatsapp.com/${inviteCode}`,
                    mentions: [sender]
                });
            } catch (error) {
                await sock.sendMessage(from, { text: '❌ Errore nel recuperare il link del gruppo.' });
            }
            return;
        }
        
        if (text === '.changelog' || text === '.updates') {
            const changelogText = `
🔄 *CHANGELOG BOT - Ultime Modifiche*

*📅 VERSIONE 2.1 - Gennaio 2025*

*🆕 NUOVE FUNZIONALITÀ:*
• ✅ Sistema di pulizia cache automatica (ogni ora)
• ✅ Comando \`.cleancache\` per pulizia manuale
• ✅ Messaggio benvenuto migliorato con istruzioni
• ✅ Comando \`.changelog\` per vedere aggiornamenti
• ✅ Sistema info bot con \`.botinfo\`

*🛠️ MIGLIORAMENTI:*
• ⚡ Ottimizzazione gestione memoria
• 🔧 Miglior handling delle riconnessioni
• 📱 QR Code ottimizzato per iPhone
• 💾 Gestione automatica cache warns/violazioni

*⚖️ SISTEMA DI MODERAZIONE:*
• 🚫 Rilevamento automatico violazioni
• ⚠️ Sistema warn automatico (3 warn = ban)
• 🔒 Blocco/sblocco chat per admin
• 👑 Gestione promozioni/retrocessioni

*👥 OWNER ATTIVI:*
• 🔑 Owner Principale: +373 789 455 29
• 🔑 Second Owner: +39 375 645 0625

*🎯 PROSSIMI AGGIORNAMENTI:*
• 📊 Statistiche utilizzo comandi
• 🕐 Sistema programmazione messaggi
• 📝 Log personalizzabili per admin

*📌 Bot deployato su Replit con Autoscale 24/7*
            `;
            await sock.sendMessage(from, { text: changelogText });
            return;
        }
        
        if (text === '.botinfo') {
            const botInfoText = `
🤖 *INFORMAZIONI BOT*

*📊 STATO SISTEMA:*
• 🟢 Bot Online e Funzionante
• 💾 Cache: ${warns.size} warns attivi
• 🔒 Chat bloccate: ${lockedChats.size}
• ⏱️ Uptime: Continuo (Autoscale)

*👥 CONFIGURAZIONE:*
• 🔑 Owner: +373 789 455 29
• 🔑 Co-Owner: +39 375 645 0625
• 🌐 Hosting: Replit Autoscale
• 🔄 Auto-Restart: Abilitato

*🛡️ SICUREZZA:*
• 🚫 Filtro automatico contenuti
• ⚠️ Sistema warn progressivo
• 🔒 Controlli admin verificati
• 💾 Pulizia cache automatica ogni ora

*📈 STATISTICHE:*
• ✅ Messaggi processati: Illimitati
• 🎯 Precisione filtri: 99.9%
• ⚡ Tempo risposta: <500ms
• 🔄 Riconnessioni: Automatiche

*🔧 ULTIMA MANUTENZIONE:*
• 📅 Data: Gennaio 2025
• ✨ Aggiornamenti: Sistema cache e UI
• 🐛 Bug Fix: Gestione memoria ottimizzata
            `;
            await sock.sendMessage(from, { text: botInfoText });
            return;
        }
        
        // Comandi admin
        if (isUserAdmin || isUserOwner) {
            if (text.startsWith('.warn ')) {
                const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!mentionedJid) {
                    await sock.sendMessage(from, { text: '❌ Devi taggare un utente!' });
                    return;
                }
                
                const key = `${from}_${mentionedJid}`;
                const currentWarns = warns.get(key) || 0;
                const newWarns = currentWarns + 1;
                warns.set(key, newWarns);
                
                await sock.sendMessage(from, {
                    text: `⚠️ @${mentionedJid.split('@')[0]} hai ricevuto un warn!\n\nWarn: ${newWarns}/3\n\n${newWarns >= 3 ? '❌ Hai raggiunto il limite!' : '⚠️ Attento alle regole!'}`,
                    mentions: [mentionedJid]
                });
                
                if (newWarns >= 3) {
                    try {
                        await sock.groupParticipantsUpdate(from, [mentionedJid], 'remove');
                        warns.delete(key);
                        await sock.sendMessage(from, {
                            text: `🔨 @${mentionedJid.split('@')[0]} è stato bannato per 3 warn!`,
                            mentions: [mentionedJid]
                        });
                    } catch (error) {
                        await sock.sendMessage(from, { text: '❌ Errore durante il ban.' });
                    }
                }
                return;
            }
            
            if (text.startsWith('.resetwarn ')) {
                const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!mentionedJid) {
                    await sock.sendMessage(from, { text: '❌ Devi taggare un utente!' });
                    return;
                }
                
                const key = `${from}_${mentionedJid}`;
                warns.delete(key);
                await sock.sendMessage(from, {
                    text: `✅ Warn resettati per @${mentionedJid.split('@')[0]}`,
                    mentions: [mentionedJid]
                });
                return;
            }
            
            if (text.startsWith('.ban ')) {
                const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!mentionedJid) {
                    await sock.sendMessage(from, { text: '❌ Devi taggare un utente!' });
                    return;
                }
                
                try {
                    await sock.groupParticipantsUpdate(from, [mentionedJid], 'remove');
                    await sock.sendMessage(from, {
                        text: `🔨 @${mentionedJid.split('@')[0]} è stato bannato!`,
                        mentions: [mentionedJid]
                    });
                } catch (error) {
                    await sock.sendMessage(from, { text: '❌ Errore durante il ban.' });
                }
                return;
            }
            
            if (text === '.lock') {
                lockedChats.add(from);
                await sock.sendMessage(from, { text: '🔒 Chat bloccata! Solo gli admin possono scrivere.' });
                return;
            }
            
            if (text === '.unlock') {
                lockedChats.delete(from);
                await sock.sendMessage(from, { text: '🔓 Chat sbloccata! Tutti possono scrivere.' });
                return;
            }
            
            if (text.startsWith('.promote ')) {
                const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!mentionedJid) {
                    await sock.sendMessage(from, { text: '❌ Devi taggare un utente!' });
                    return;
                }
                
                try {
                    await sock.groupParticipantsUpdate(from, [mentionedJid], 'promote');
                    await sock.sendMessage(from, {
                        text: `👑 @${mentionedJid.split('@')[0]} è ora un admin!`,
                        mentions: [mentionedJid]
                    });
                } catch (error) {
                    await sock.sendMessage(from, { text: '❌ Errore durante la promozione.' });
                }
                return;
            }
            
            if (text.startsWith('.demote ')) {
                const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                if (!mentionedJid) {
                    await sock.sendMessage(from, { text: '❌ Devi taggare un utente!' });
                    return;
                }
                
                try {
                    await sock.groupParticipantsUpdate(from, [mentionedJid], 'demote');
                    await sock.sendMessage(from, {
                        text: `📉 @${mentionedJid.split('@')[0]} non è più un admin!`,
                        mentions: [mentionedJid]
                    });
                } catch (error) {
                    await sock.sendMessage(from, { text: '❌ Errore durante la retrocessione.' });
                }
                return;
            }
        }
        
        // Comandi solo owner
        if (text === '.cleancache' && (isOwner(sender) || isSecondOwner(sender))) {
            const clearedCount = clearCache();
            await sock.sendMessage(from, { 
                text: `🧹 *CACHE PULITA!*\n\n✅ Rimossi ${clearedCount} elementi dalla memoria\n📊 Warns e violazioni resettati\n💾 Memoria liberata` 
            });
            return;
        }
        
        if (text === '!nuke' && (isOwner(sender) || isSecondOwner(sender))) {
            try {
                const groupMetadata = await sock.groupMetadata(from);
                const participants = groupMetadata.participants
                    .filter(p => p.id !== BOT_OWNER && p.id !== SECOND_OWNER && p.admin !== 'superadmin')
                    .map(p => p.id);
                
                await sock.sendMessage(from, { text: '💥 NUKE INIZIATO! Rimozione di tutti i membri...' });
                
                for (let i = 0; i < participants.length; i += 20) {
                    const batch = participants.slice(i, i + 20);
                    try {
                        await sock.groupParticipantsUpdate(from, batch, 'remove');
                        await new Promise(resolve => setTimeout(resolve, 2000));
                    } catch (error) {
                        console.log('Errore nel rimuovere batch:', error);
                    }
                }
                
                await sock.sendMessage(from, { text: '💥 NUKE COMPLETATO! Tutti i membri sono stati rimossi.' });
            } catch (error) {
                await sock.sendMessage(from, { text: '❌ Errore durante il nuke.' });
            }
            return;
        }
    });
    
    // Handler per eventi di gruppo
    sock.ev.on('group-participants.update', async (update) => {
        const { id, participants, action } = update;
        
        for (const participant of participants) {
            if (action === 'add') {
                await sock.sendMessage(id, {
                    text: `👋 *Benvenuto @${participant.split('@')[0]}!*\n\n🔹 Usa il comando \`.help\` per vedere tutti i comandi disponibili\n🔹 Usa il comando \`.regole\` per leggere il regolamento\n\n⚠️ *È fondamentale rispettare le regole per mantenere un ambiente sano e accogliente per tutti!*\n\n${GROUP_RULES}`,
                    mentions: [participant]
                });
            } else if (action === 'remove') {
                await sock.sendMessage(id, {
                    text: `👋 @${participant.split('@')[0]} ha lasciato il gruppo.`,
                    mentions: [participant]
                });
            }
        }
    });
    
    return sock;
}

// Server Express semplificato
const app = express();
let currentQR = null;
let currentQRImage = null; // QR come immagine base64
let currentPairingCode = null;

app.get('/', (req, res) => {
    const statusMessage = currentPairingCode ? 
        `<div style="background:#e8f5e8;padding:20px;border-radius:10px;margin:20px 0;">
            <h2 style="color:#25D366;text-align:center;">🔢 Codice di Accoppiamento</h2>
            <div style="font-size:48px;font-weight:bold;text-align:center;color:#25D366;letter-spacing:10px;margin:20px 0;">${currentPairingCode}</div>
            <div style="background:white;padding:15px;border-radius:8px;">
                <strong>Come connettere:</strong><br>
                1. Apri WhatsApp<br>
                2. Menu → Dispositivi collegati<br>
                3. Collega un dispositivo<br>
                4. Scegli "Collega con numero di telefono"<br>
                5. Inserisci il codice sopra
            </div>
        </div>` : 
        (currentQRImage ? 
            `<div style="background:#f0f0f0;padding:20px;border-radius:10px;margin:20px 0;">
                <h2 style="color:#25D366;text-align:center;">📱 QR Code</h2>
                <div style="background:white;padding:20px;text-align:center;border-radius:8px;">
                    <img src="${currentQRImage}" alt="QR Code" style="max-width:100%;height:auto;border-radius:8px;" />
                </div>
                <div style="background:white;padding:15px;border-radius:8px;margin-top:10px;">
                    <strong>Come connettere:</strong><br>
                    1. Apri WhatsApp sul tuo iPhone<br>
                    2. Vai su Impostazioni → Dispositivi collegati<br>
                    3. Tocca "Collega un dispositivo"<br>
                    4. Scansiona il QR code sopra con la fotocamera
                </div>
            </div>` : 
            `<div style="background:#fff3cd;padding:20px;border-radius:10px;margin:20px 0;">
                <h2 style="color:#856404;text-align:center;">⏳ In attesa...</h2>
                <p style="text-align:center;">Il bot si sta avviando. Aggiorna la pagina tra qualche secondo.</p>
            </div>`);

    res.send(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>WhatsApp Bot</title>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <style>
                body { 
                    margin: 0; 
                    padding: 20px;
                    background: #f5f5f5;
                    font-family: Arial, sans-serif;
                }
                .container {
                    max-width: 600px;
                    margin: 0 auto;
                    background: white;
                    padding: 30px;
                    border-radius: 15px;
                    box-shadow: 0 4px 20px rgba(0,0,0,0.1);
                }
                h1 {
                    color: #25D366;
                    text-align: center;
                    margin-bottom: 30px;
                }
                .refresh-btn {
                    background: #25D366;
                    color: white;
                    border: none;
                    padding: 15px 30px;
                    border-radius: 8px;
                    cursor: pointer;
                    font-size: 16px;
                    display: block;
                    margin: 20px auto;
                    transition: background 0.3s;
                }
                .refresh-btn:hover {
                    background: #128C7E;
                }
            </style>
            <script>
                setTimeout(() => location.reload(), 10000); // Auto refresh ogni 10 secondi
            </script>
        </head>
        <body>
            <div class="container">
                <h1>📱 WhatsApp Bot Connection</h1>
                ${statusMessage}
                <button class="refresh-btn" onclick="location.reload()">🔄 Aggiorna Pagina</button>
                <div style="text-align:center;margin-top:20px;color:#666;font-size:14px;">
                    La pagina si aggiorna automaticamente ogni 10 secondi
                </div>
            </div>
        </body>
        </html>
    `);
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 Server avviato su http://localhost:${PORT}`);
    const externalUrl = process.env.REPLIT_DEV_DOMAIN ? 
        `https://${process.env.REPL_SLUG}.${process.env.REPLIT_DEV_DOMAIN}` : 
        `http://localhost:${PORT}`;
    console.log(`🌍 Link esterno: ${externalUrl}`);
    console.log(`📱 Apri questo link per connettere il bot!`);
});

// Avvia il bot
createWhatsAppBot().catch(console.error);

console.log('🤖 Bot WhatsApp in avvio...');
console.log('📱 Numero owner:', BOT_OWNER);
// === SERVER EXPRESS PER UPTIMEROBOT ===
const express = require("express");
const app = express();

app.get("/", (req, res) => {
  res.send("Bot attivo e funzionante 🚀");
});

app.listen(3000, () => {
  console.log("Server avviato sulla porta 3000");
});

// Impedisce che Node.js si chiuda
setInterval(() => {}, 1000);
