const { jidNormalizedUser, delay } = require('@whiskeysockets/baileys');

const WARNING_TEXT = `⚠️ *SECURITY WARNING* ⚠️\n\n🔒 *DO NOT SHARE THIS SESSION ID WITH ANYONE!*\n\nOnly share it with your trusted bot deployer.\n\n───────────────────────\n\n✨ *SILVA TECH NEXUS*\n\n📢 Join our channel:\nhttps://whatsapp.com/channel/0029VaAkETLLY6d8qhLmZt2v\n\n🤖 Bot Repository:\nhttps://github.com/SilvaTechB/silva-md-bot`;

// sock.user.id is often device-specific (254...:12@s.whatsapp.net) or a LID
// (@lid) on current WhatsApp. Sending the session to that raw id can fail or
// land nowhere, so always resolve the plain phone-number JID first.
async function resolveSelfJid(sock, fallbackNumber) {
    const candidates = [
        sock.user?.phoneNumber,
        sock.user?.id,
        sock.authState?.creds?.me?.phoneNumber,
        sock.authState?.creds?.me?.id,
    ];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        if (candidate.endsWith('@s.whatsapp.net')) return jidNormalizedUser(candidate);
        if (/^\d{7,15}$/.test(candidate.replace(/\D/g, '')) && !candidate.includes('@')) {
            return `${candidate.replace(/\D/g, '')}@s.whatsapp.net`;
        }
    }
    const lid = [sock.user?.lid, sock.user?.id, sock.authState?.creds?.me?.lid]
        .find((value) => typeof value === 'string' && value.endsWith('@lid'));
    if (lid && typeof sock.signalRepository?.lidMapping?.getPNForLID === 'function') {
        try {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(lid);
            if (typeof pn === 'string' && pn.endsWith('@s.whatsapp.net')) {
                return jidNormalizedUser(pn);
            }
        } catch (_) {}
    }
    const digits = String(fallbackNumber || '').replace(/\D/g, '');
    if (digits.length >= 7) return `${digits}@s.whatsapp.net`;
    return null;
}

function waitForAck(sock, messageId, timeoutMs = 15000) {
    if (!messageId || typeof sock.ev?.on !== 'function') return Promise.resolve(false);
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            sock.ev.off?.('messages.update', onUpdate);
            resolve(false);
        }, timeoutMs);
        const onUpdate = (updates) => {
            for (const { key, update } of updates || []) {
                // status: 2 = delivered to server/device ack in Baileys
                if (key?.id === messageId && Number(update?.status) >= 2) {
                    clearTimeout(timer);
                    sock.ev.off?.('messages.update', onUpdate);
                    resolve(true);
                }
            }
        };
        sock.ev.on('messages.update', onUpdate);
    });
}

async function sendSessionToSelf(sock, sessionId, fallbackNumber, logPrefix = '[SESSION]') {
    const uid = await resolveSelfJid(sock, fallbackNumber);
    if (!uid) throw new Error('Could not resolve own phone-number JID for session delivery');

    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const sent = await sock.sendMessage(uid, { text: sessionId });
            const acked = await waitForAck(sock, sent?.key?.id);
            console.log(`${logPrefix} Session ID sent to ${uid} (attempt ${attempt}, ack=${acked})`);
            await delay(1500);
            await sock.sendMessage(uid, { text: WARNING_TEXT });
            // Give WhatsApp time to flush before the caller closes the socket;
            // closing immediately after sendMessage can drop the message.
            await delay(3000);
            return uid;
        } catch (error) {
            lastError = error;
            console.error(`${logPrefix} Send attempt ${attempt} to ${uid} failed:`, error?.message || error);
            await delay(attempt * 2000);
        }
    }
    throw lastError || new Error('Session delivery failed');
}

module.exports = { resolveSelfJid, sendSessionToSelf, WARNING_TEXT };
