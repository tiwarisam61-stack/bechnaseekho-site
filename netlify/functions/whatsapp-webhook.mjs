import { createHmac, timingSafeEqual } from 'node:crypto';

function equal(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export default async function handler(request) {
  const env = process.env;
  if (request.method === 'GET') {
    const query = new URL(request.url).searchParams;
    const challenge = query.get('hub.challenge');
    if (env.WHATSAPP_VERIFY_TOKEN && challenge && query.get('hub.mode') === 'subscribe' &&
        equal(query.get('hub.verify_token') ?? '', env.WHATSAPP_VERIFY_TOKEN)) {
      return new Response(challenge, { headers: { 'content-type': 'text/plain' } });
    }
    return new Response(null, { status: 403 });
  }
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { allow: 'GET, POST' } });
  }
  if (!env.WHATSAPP_APP_SECRET || !env.WHATSAPP_PHONE_NUMBER_ID) {
    return new Response(null, { status: 503 });
  }

  const body = Buffer.from(await request.arrayBuffer());
  const expected = 'sha256=' + createHmac('sha256', env.WHATSAPP_APP_SECRET).update(body).digest('hex');
  if (!equal(request.headers.get('x-hub-signature-256') ?? '', expected)) {
    return new Response(null, { status: 401 });
  }

  let event;
  try {
    event = JSON.parse(body.toString('utf8'));
  } catch {
    return new Response(null, { status: 400 });
  }

  const leads = [];
  if (event?.object === 'whatsapp_business_account') {
    for (const entry of event.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (change.field !== 'messages' || value?.metadata?.phone_number_id !== env.WHATSAPP_PHONE_NUMBER_ID) {
          continue;
        }
        const names = new Map((value.contacts ?? []).map(contact => [contact.wa_id, contact.profile?.name]));
        for (const message of value.messages ?? []) {
          if (!/^[1-9][0-9]{6,14}$/.test(message.from ?? '') ||
              !/^[0-9]{1,11}$/.test(message.timestamp ?? '') ||
              message.type === 'system') continue;
          const name = names.get(message.from);
          leads.push({
            mobile: message.from,
            name: typeof name === 'string' ? name.trim().slice(0, 200) : '',
            time: new Date(Number(message.timestamp) * 1000).toISOString(),
          });
        }
      }
    }
  }

  if (!leads.length) return new Response('OK');
  try {
    if (!env.WHATSAPP_SHEETS_SECRET) throw new Error();
    const url = new URL(env.WHATSAPP_SHEETS_URL);
    if (url.origin !== 'https://script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname)) {
      throw new Error();
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: env.WHATSAPP_SHEETS_SECRET, leads }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || (await response.json()).ok !== true) throw new Error();
    return new Response('OK');
  } catch {
    console.error('WhatsApp Sheets write failed');
    return new Response(null, { status: 503 });
  }
}
