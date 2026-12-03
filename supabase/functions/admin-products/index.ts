import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json' },
});
const enc = new TextEncoder();
const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');

async function verifyTelegram(initData: string, botToken: string) {
  const params = new URLSearchParams(initData);
  const receivedHash = params.get('hash');
  if (!receivedHash) return null;
  params.delete('hash');
  params.delete('signature');
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const baseKey = await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const secret = await crypto.subtle.sign('HMAC', baseKey, enc.encode(botToken));
  const checkKey = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const calculated = hex(await crypto.subtle.sign('HMAC', checkKey, enc.encode(dataCheckString)));
  if (calculated !== receivedHash) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > 86400) return null;
  try { return JSON.parse(params.get('user') || 'null'); } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN')!;
    const adminIds = (Deno.env.get('ADMIN_IDS') || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!url || !serviceKey || !botToken || !adminIds.length) return json({ error: 'Не настроены секреты функции' }, 500);

    const body = await req.json();
    const tgUser = await verifyTelegram(String(body.init_data || ''), botToken);
    if (!tgUser || !adminIds.includes(String(tgUser.id))) return json({ error: 'Нет доступа администратора' }, 403);

    const db = createClient(url, serviceKey);
    if (body.action === 'save') {
      const p = body.product || {};
      if (!p.id || !String(p.name || '').trim() || !Number.isFinite(Number(p.price))) return json({ error: 'Некорректные данные товара' }, 400);
      if (body.image?.data) {
        const raw = atob(String(body.image.data));
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        const mime = String(body.image.type || 'image/jpeg');
        if (!mime.startsWith('image/') || bytes.length > 8 * 1024 * 1024) return json({ error: 'Недопустимый файл изображения' }, 400);
        const ext = (String(body.image.name || 'image.jpg').split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
        const path = `${p.id}/${crypto.randomUUID()}.${ext}`;
        const { error: uploadError } = await db.storage.from('products').upload(path, bytes, { contentType: mime, upsert: false });
        if (uploadError) throw uploadError;
        const { data } = db.storage.from('products').getPublicUrl(path);
        p.image_url = data.publicUrl;
      }
      const { error } = await db.from('products').upsert(p, { onConflict: 'id' });
      if (error) throw error;
      return json({ ok: true });
    }
    if (body.action === 'seed') {
      if (!Array.isArray(body.products) || body.products.length > 1000) return json({ error: 'Некорректный список товаров' }, 400);
      const { count, error: countError } = await db.from('products').select('*', { count: 'exact', head: true });
      if (countError) throw countError;
      if ((count || 0) > 0) return json({ error: 'В таблице уже есть товары — перенос отменён' }, 409);
      const clean = body.products.map((p: Record<string, unknown>) => ({
        id:Number(p.id), name:String(p.name || ''), price:Number(p.price)||0,
        old_price:p.old_price == null ? null : Number(p.old_price), cat:String(p.cat||'pod'),
        brand:String(p.brand||''), description:String(p.description||''),
        flavors:Array.isArray(p.flavors) ? p.flavors : [], is_new:!!p.is_new,
        is_featured:!!p.is_featured, is_sale:!!p.is_sale, image_url:String(p.image_url||'')
      }));
      const { error } = await db.from('products').insert(clean);
      if (error) throw error;
      return json({ ok: true, imported: clean.length });
    }
    if (body.action === 'delete') {
      const id = Number(body.id);
      if (!Number.isSafeInteger(id) || id <= 0) return json({ error: 'Некорректный ID' }, 400);
      const { error } = await db.from('products').delete().eq('id', id);
      if (error) throw error;
      return json({ ok: true });
    }
    return json({ error: 'Неизвестное действие' }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Внутренняя ошибка' }, 500);
  }
});
