const zlib = require('zlib');
const { BufferJSON } = require('@whiskeysockets/baileys');

// Serialize Baileys creds exactly the way Baileys itself writes creds.json
// (BufferJSON.replacer: Buffers/Uint8Arrays become { type: 'Buffer', data:
// '<base64>' }). Plain JSON.stringify turns Uint8Array fields into
// { '0': .., '1': .. } objects, which the bot cannot revive and which can
// make WhatsApp close the connection with a 500 session error.
function normalizeRoutingInfo(creds) {
    const routingInfo = creds.routingInfo;
    if (routingInfo === undefined || routingInfo === null) return;
    if (Buffer.isBuffer(routingInfo)) return;
    if (routingInfo instanceof Uint8Array || Array.isArray(routingInfo)) {
        creds.routingInfo = Buffer.from(routingInfo);
        return;
    }
    if (routingInfo.type === 'Buffer' && Array.isArray(routingInfo.data)) {
        creds.routingInfo = Buffer.from(routingInfo.data);
        return;
    }
    if (routingInfo.type === 'Buffer' && typeof routingInfo.data === 'string') {
        creds.routingInfo = Buffer.from(routingInfo.data, 'base64');
        return;
    }
    // routingInfo is optional; an invalid shape makes Baileys compute
    // Buffer.alloc(NaN), so drop only that field.
    delete creds.routingInfo;
}

function serializeCredsJson(creds) {
    if (!creds || typeof creds !== 'object') return null;
    const copy = { ...creds };
    normalizeRoutingInfo(copy);
    const credsJson = JSON.stringify(copy, BufferJSON.replacer, 2);
    if (!credsJson || credsJson.length < 50) return null;
    return credsJson;
}

function serializeSessionId(creds) {
    const credsJson = serializeCredsJson(creds);
    if (!credsJson) return null;
    const compressed = zlib.gzipSync(Buffer.from(credsJson)).toString('base64');
    return `Silva~${compressed}`;
}

module.exports = { serializeSessionId, serializeCredsJson, normalizeRoutingInfo };
