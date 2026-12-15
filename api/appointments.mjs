const scheduleUrl = 'https://extl2.github.io/line-reservation-page/available_slots.json';
const defaultStateOrigin = 'https://ge-ginza-reservation-api.tsuzaka-kens-9295.chatgpt.site';
const notificationUrl = 'https://formspree.io/f/mgonvroj';
const formPage = 'https://ge-ginza.clinic/reservation';
const legacyOrigin = 'https://extl2.github.io';
const legacyNext = legacyOrigin + '/mounjaro_flow/questionnaire.html';
const measurementFields = ['年齢', '身長', '体重'];
const locationField = '診察当日の滞在場所';
const permittedFields = [
  locationField,
  '予約日', '予約時間', '受付番号', 'マンジャロ使用経験', 'お名前',
  'メールアドレス', '個人情報同意', 'ご質問・ご相談',
];

function reply(payload, status = 200) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } });
}

function startOf(label) {
  const match = label.match(/^(\d{1,2}):([0-5]\d)(?:-|$)/);
  return match ? match[1].padStart(2, '0') + ':' + match[2] : null;
}

async function publishedSlots() {
  const response = await fetch(scheduleUrl + '?v=' + Date.now(), {
    cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('slot_schedule_unavailable');
  const schedule = await response.json();
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) {
    throw new Error('invalid_schedule');
  }
  return schedule;
}

const bookingIssuers = new Set([
  'https://oidc.vercel.com',
  'https://oidc.vercel.com/extl2s-projects',
]);
const issuerKeysCache = new Map();

async function bookingSignerKeys(token) {
  if (!token) return null;
  let issuer;
  try {
    issuer = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).iss;
  } catch {
    return null;
  }
  if (!bookingIssuers.has(issuer)) return null;
  const cached = issuerKeysCache.get(issuer);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const value = fetch(issuer + '/.well-known/jwks', {
    redirect: 'error', signal: AbortSignal.timeout(3500),
  }).then(async response => {
    if (!response.ok) return null;
    const { keys } = await response.json();
    if (!Array.isArray(keys) || keys.length > 8) return null;
    const serialized = JSON.stringify(keys);
    return serialized.length <= 10000 ? serialized : null;
  }).catch(() => null);
  issuerKeysCache.set(issuer, { expiresAt: Date.now() + 60000, value });
  return value;
}

function makeStateClient(request) {
  const platformToken = process.env.VERCEL_OIDC_TOKEN ||
    request.headers.get('x-vercel-oidc-token');
  const privateToken = process.env.RESERVATION_STATE_TOKEN;
  if (!platformToken && !privateToken) return null;
  const origin = process.env.RESERVATION_STATE_ORIGIN || defaultStateOrigin;
  const signerKeys = bookingSignerKeys(platformToken);
  return async payload => {
    const keys = await signerKeys;
    return fetch(new URL('/claims', origin), {
      method: payload ? 'POST' : 'GET',
      ...(payload && { body: JSON.stringify(payload) }),
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        ...(platformToken && { Authorization: 'Bearer ' + platformToken }),
        ...(keys && { 'X-Reservation-Signing-Keys': keys }),
        ...(privateToken && { 'OAI-Sites-Authorization': 'Bearer ' + privateToken }),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  };
}

async function availableAppointments(stateRequest) {
  const [schedule, response] = await Promise.all([publishedSlots(), stateRequest()]);
  if (!response.ok) throw new Error('slot_state_unavailable');
  const blocked = new Set((await response.json()).map(({ day, start_time }) => day + ' ' + start_time));
  const available = {};
  for (const [day, times] of Object.entries(schedule)) {
    if (!Array.isArray(times)) continue;
    const openings = times.filter(label => {
      if (typeof label !== 'string') return false;
      const start = startOf(label);
      return Date.parse(day + 'T' + start + ':00+09:00') > Date.now() && !blocked.has(day + ' ' + start);
    });
    if (openings.length) available[day] = openings;
  }
  return reply(available);
}

async function submitReservation(request, stateRequest) {
  const origin = request.headers.get('Origin');
  const legacy = origin === legacyOrigin;
  if (!legacy && origin !== new URL(formPage).origin) {
    return reply({ error: 'invalid_origin' }, 403);
  }
  if (!(request.headers.get('Content-Type') || '').startsWith('multipart/form-data;')) {
    return reply({ error: 'invalid_form' }, 400);
  }
  if (Number(request.headers.get('Content-Length')) > 32000) {
    return reply({ error: 'invalid_form' }, 413);
  }
  const form = await request.formData();
  const locations = form.getAll(locationField);
  if (locations.length !== 1 || locations[0] !== '日本国内') {
    return reply({ error: 'domestic_location_required' }, 422);
  }
  const fields = new FormData();
  const fieldNames = legacy ? [...permittedFields, '電話番号'] : [...permittedFields, ...measurementFields];
  for (const name of fieldNames) {
    const value = form.get(name);
    if (value === null) continue;
    if (typeof value !== 'string' || value.length > 4000) {
      return reply({ error: 'invalid_form' }, 400);
    }
    if (measurementFields.includes(name)) {
      const number = Number(value);
      const valid = name === '年齢'
        ? Number.isSafeInteger(number) && number >= 1
        : Number.isFinite(number) && number >= 0.1;
      if (!valid) return reply({ error: 'invalid_form' }, 400);
    }
    fields.set(name, value);
  }
  const heightMeters = Number(fields.get('身長')) / 100;
  const weightKg = Number(fields.get('体重'));
  if (heightMeters > 0 && weightKg > 0) {
    const bmi = weightKg / (heightMeters ** 2);
    if (bmi < 1e21) fields.set('BMI', bmi.toFixed(1));
  }
  const day = fields.get('予約日') || '';
  const slot = fields.get('予約時間') || '';
  const start = startOf(slot);
  const attempt = form.get('_reservation_attempt');
  const name = fields.get('お名前')?.trim();
  const email = fields.get('メールアドレス')?.trim();
  const additionalFieldsValid = legacy
    ? /^[0-9０-９+＋()（）ー―‐-]{10,20}$/.test(fields.get('電話番号') || '')
    : Boolean(fields.get('マンジャロ使用経験')) && /^GE-[A-Z0-9-]{5,64}$/.test(fields.get('受付番号') || '');
  if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !fields.get('個人情報同意') ||
      !additionalFieldsValid ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(attempt || '')) {
    return reply({ error: 'invalid_form' }, 400);
  }

  const schedule = await publishedSlots();
  if (!Array.isArray(schedule[day]) ||
      !schedule[day].some(label => typeof label === 'string' && label.replace(/^(\d):/, '0$1:') === slot) ||
      !(Date.parse(day + 'T' + start + ':00+09:00') > Date.now())) {
    return reply({ error: 'slot_unavailable' }, 409);
  }

  const claim = { day, start, attempt };
  const locked = await stateRequest({ ...claim, action: 'claim' });
  if (locked.status === 200) return reply({ status: 'accepted' });
  if (locked.status === 409) return reply(await locked.json(), 409);
  if (locked.status !== 201) throw new Error('slot_lock_failed');

  // Only the clinic's existing notification service receives patient details.
  fields.set('予約日時', day + ' ' + slot);
  if (legacy) {
    fields.set('_subject', '【初診予約】新規予約申込');
    fields.set('_next', legacyNext);
  }
  let notification;
  try {
    notification = await fetch(notificationUrl, {
      method: 'POST', body: fields, redirect: 'error',
      headers: { Accept: 'application/json', Referer: formPage },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return reply({ error: 'reservation_pending' }, 409);
  }

  if (notification.ok) {
    // Keep the slot closed even if the acknowledgement cannot be recorded.
    await stateRequest({ ...claim, action: 'accept' }).catch(() => {});
    return reply({ status: 'accepted' });
  }

  if ([400, 401, 403, 404, 422, 429].includes(notification.status)) {
    await stateRequest({ ...claim, action: 'release' }).catch(() => {});
    return reply({ error: 'notification_rejected' }, 502);
  }
  return reply({ error: 'reservation_pending' }, 409);
}

async function dispatch(request) {
  const stateRequest = makeStateClient(request);
  if (!stateRequest) return reply({ error: 'reservation_service_unconfigured' }, 503);
  try {
    if (request.method === 'GET') return await availableAppointments(stateRequest);
    if (request.method === 'POST') return await submitReservation(request, stateRequest);
    return reply({ error: 'method_not_allowed' }, 405);
  } catch {
    return reply({ error: 'reservation_service_unavailable' }, 503);
  }
}

export default {
  async fetch(request) {
    const legacy = request.headers.get('Origin') === legacyOrigin;
    const response = legacy && request.method === 'OPTIONS'
      ? new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Accept, Content-Type',
      } })
      : await dispatch(request);
    response.headers.append('Vary', 'Origin');
    if (legacy) response.headers.set('Access-Control-Allow-Origin', legacyOrigin);
    return response;
  },
};
