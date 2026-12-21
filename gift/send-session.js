const { jidNormalizedUser, delay } = require('@whiskeysockets/baileys');

const WARNING_TEXT = `⚠️ *SECURITY WARNING* ⚠️\n\n🔒 *DO NOT SHARE THIS SESSION ID WITH ANYONE!*\n\nOnly share it with your trusted bot deployer.\n\n───────────────────────\n\n✨ *SILVA TECH NEXUS*\n\n📢 Join our channel:\nhttps://whatsapp.com/channel/0029VaAkETLLY6d8qhLmZt2v\n\n🤖 Bot Repository:\nhttps://github.com/SilvaTechB/silva-md-bot`;

function normalizeJid(candidate) {
    if (typeof candidate !== 'string' || !candidate.trim()) return null;
    const digits = candidate.replace(/\D/g, '');
    if (!candidate.includes('@') && digits.length >= 7 && digits.length <= 15) {
        return `${digits}@s.whatsapp.net`;
    }
    if (!candidate.includes('@')) return null;
    try { return jidNormalizedUser(candidate); } catch (_) { return candidate; }
}

// WhatsApp may expose the linked account as a phone-number JID, a device JID,
// or a LID. Prefer the PN mapping, but retain the actual self JID as a fallback.
function getSelfJidCandidates(sock, fallbackNumber) {
    const candidates = [];
    const add = (value) => {
        const jid = normalizeJid(value);
        if (jid && !candidates.includes(jid)) candidates.push(jid);
    };

    const user = sock.user || {};
    const credsMe = sock.authState?.creds?.me || {};
    add(user.phoneNumber);
    add(user.id);
    add(credsMe.phoneNumber);
    add(credsMe.id);

    const lids = [user.lid, user.id, credsMe.lid, credsMe.id]
        .filter((value) => typeof value === 'string' && value.endsWith('@lid'));
    for (const lid of lids) add(lid);

    const digits = String(fallbackNumber || '').replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) add(digits);
    return candidates;
}

async function resolveSelfJid(sock, fallbackNumber) {
    return getSelfJidCandidates(sock, fallbackNumber)[0] || null;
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
    const recipients = getSelfJidCandidates(sock, fallbackNumber);
    if (!recipients.length) throw new Error('Could not resolve own WhatsApp JID for session delivery');

    let lastError;
    for (const uid of recipients) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                const sent = await sock.sendMessage(uid, { text: sessionId });
                const acked = await waitForAck(sock, sent?.key?.id);
                console.log(`${logPrefix} Session ID sent to ${uid} (attempt ${attempt}, ack=${acked})`);
                await delay(1500);
                try {
                    await sock.sendMessage(uid, { text: WARNING_TEXT });
                } catch (warningError) {
                    console.error(`${logPrefix} Warning message failed for ${uid}:`, warningError?.message || warningError);
                }
                // Give WhatsApp time to flush before the caller closes the socket.
                await delay(3000);
                return uid;
            } catch (error) {
                lastError = error;
                console.error(`${logPrefix} Send attempt ${attempt} to ${uid} failed:`, error?.message || error);
                if (attempt < 3) await delay(attempt * 2000);
            }
        }
    }
    throw lastError || new Error('Session delivery failed');
}

module.exports = { resolveSelfJid, getSelfJidCandidates, sendSessionToSelf, WARNING_TEXT };
