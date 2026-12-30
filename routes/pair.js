const { 
    giftedId,
    removeFile,
    generateRandomCode
} = require('../gift');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
let router = express.Router();
const pino = require("pino");
const { createHandoff, publishSession, publishCreds, readHandoff, removeHandoff, isValidToken } = require('../gift/session-handoff');
const { sendSessionToSelf, sendCredsToSelf } = require('../gift/send-session');
const { serializeSessionId, serializeCredsJson } = require('../gift/serialize-session');
const {
    default: giftedConnect,
    useMultiFileAuthState,
    delay,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    Browsers,
    DisconnectReason
} = require("@whiskeysockets/baileys");

const getSessionDir = () => {
    const dir = path.join(os.tmpdir(), 'silva-sessions', 'pair');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
};

router.get('/session/:token', (req, res) => {
    res.set('Cache-Control', 'no-store, private');
    res.set('Pragma', 'no-cache');
    if (!isValidToken(req.params.token)) return res.status(400).json({ status: 'not_found' });
    const result = readHandoff(req.params.token);
    return res.status(result.status === 'not_found' ? 404 : 200).json(result);
});

router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store, private');
    res.set('Pragma', 'no-cache');
    const handoffValue = req.query.handoff;
    if (handoffValue !== undefined && !isValidToken(handoffValue)) {
        return res.status(400).json({ code: 'Invalid session handoff token.' });
    }
    const format = req.query.format === undefined ? 'session' : req.query.format;
    if (format !== 'session' && format !== 'creds') {
        return res.status(400).json({ code: 'Invalid format. Use session or creds.' });
    }
    const handoffToken = handoffValue ? createHandoff(handoffValue) : null;
    const id = giftedId();
    const sessionDir = getSessionDir();
    const sessionPath = path.join(sessionDir, id);
    let num = req.query.number;
    let handoffPublished = false;
    let responseSent = false;
    let sessionCleanedUp = false;
    let sessionAlreadySent = false;
    let connectionInstance = null;

    if (!num) {
        return res.status(400).json({ code: 'Missing number parameter.' });
    }

    const timeout = setTimeout(async () => {
        if (!responseSent) {
            res.status(503).json({ code: 'Session timed out. Please try again.' });
            responseSent = true;
        }
        try { if (connectionInstance?.ws) await connectionInstance.ws.close(); } catch (_) {}
        await cleanUp();
    }, 120000);

    async function cleanUp() {
        clearTimeout(timeout);
        if (!sessionCleanedUp) {
            sessionCleanedUp = true;
            if (!handoffPublished) removeHandoff(handoffToken);
            try { await removeFile(sessionPath); } catch (_) {}
        }
    }

    async function start() {
        const { version } = await fetchLatestBaileysVersion();
        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

        try {
            const sock = giftedConnect({
                version,
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'fatal' })),
                },
                printQRInTerminal: false,
                logger: pino({ level: 'fatal' }),
                browser: Browsers.macOS('Safari'),
                syncFullHistory: false,
                generateHighQualityLinkPreview: false,
                getMessage: async () => undefined,
                markOnlineOnConnect: false,
                connectTimeoutMs: 60000,
                keepAliveIntervalMs: 25000,
                retryRequestDelayMs: 2000
            });
            connectionInstance = sock;

            sock.ev.on('creds.update', saveCreds);

            sock.ev.on('connection.update', async (update) => {
                const { connection, lastDisconnect } = update;

                if (connection === 'open') {
                    if (sessionAlreadySent) return;
                    sessionAlreadySent = true;

                    await delay(3000);
                    try { await saveCreds(); } catch (_) {}

                    const credsJson = format === 'creds' ? serializeCredsJson(state.creds) : null;
                    const sessionId = format === 'session' ? serializeSessionId(state.creds) : null;
                    if (format === 'creds' ? !credsJson : !sessionId) {
                        await cleanUp();
                        return;
                    }

                    try {
                        if (handoffToken) {
                            if (format === 'creds') publishCreds(handoffToken, credsJson);
                            else publishSession(handoffToken, sessionId);
                            handoffPublished = true;
                        }
                        if (format === 'creds') await sendCredsToSelf(sock, credsJson, num, '[PAIR]');
                        else await sendSessionToSelf(sock, sessionId, num, '[PAIR]');
                        try { await sock.groupAcceptInvite('KPZqnYAODRdJUtME3fEqsS'); } catch (_) {}
                    } catch (e) {
                        console.error('[PAIR] Send error:', e.message);
                        sessionAlreadySent = false;
                    } finally {
                        await delay(2000);
                        try { await sock.ws.close(); } catch (_) {}
                        await cleanUp();
                    }

                } else if (connection === 'close') {
                    const code = lastDisconnect?.error?.output?.statusCode;
                    if (code !== DisconnectReason.loggedOut && code !== 401 && !sessionAlreadySent) {
                        await delay(3000);
                        start();
                    } else {
                        await cleanUp();
                    }
                }
            });

            if (!sock.authState.creds.registered) {
                await delay(1500);
                const cleanNum = num.replace(/[^0-9]/g, '');
                const code = await sock.requestPairingCode(cleanNum, generateRandomCode());
                if (!responseSent && !res.headersSent) {
                    res.json({ code });
                    responseSent = true;
                }
            }

        } catch (err) {
            console.error('[PAIR] Fatal:', err.message);
            if (!responseSent && !res.headersSent) {
                res.status(500).json({ code: 'Service Unavailable. Please try again.' });
                responseSent = true;
            }
            await cleanUp();
        }
    }

    try { await start(); } catch (e) {
        console.error('[PAIR] Top-level error:', e.message);
        await cleanUp();
        if (!responseSent && !res.headersSent) res.status(500).json({ code: 'Service Error' });
    }
});

module.exports = router;
