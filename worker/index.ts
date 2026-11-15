import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import assets from './generated-assets';

type Env = { DB: D1Database; BUCKET: R2Bucket };
type Variables = { owner: string };
type CardRow = Record<string, string | number | null>;
const app = new Hono<{ Bindings: Env; Variables: Variables }>();
const MAX_CARDS = 3000;
const MAX_IMAGE = 3 * 1024 * 1024;
const MAX_JSON = 20000;
const fields = { name: 80, company: 120, department: 80, role: 80, email: 160, phone: 40, metOn: 10, tag: 40, note: 2000 } as const;
const fail = (status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 503, message: string): never => { throw new HTTPException(status, { message }); };
const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase('ja').replace(/\s/g, '');
function card(r: CardRow) {
  return { id: r.id, name: r.name, company: r.company, department: r.department, role: r.role,
    email: r.email, phone: r.phone, metOn: r.met_on, tag: r.tag, note: r.note,
    favorite: Boolean(r.favorite), hasImage: Boolean(r.image_key), version: r.version,
    createdAt: r.created_at, updatedAt: r.updated_at };
}
function draft(r: CardRow) {
  return { id: r.id, cardId: r.card_id, cardVersion: r.card_version,
    fields: JSON.parse(String(r.fields_json)), version: r.version, updatedAt: r.updated_at };
}
function draftFields(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '下書きの入力内容を確認してください。');
  const input = value as Record<string, unknown>, out: Record<string, string> = {};
  for (const [key, limit] of Object.entries(fields)) {
    const v = input[key] === undefined ? '' : input[key];
    if (typeof v !== 'string' || v.length > limit) fail(400, `${key}の入力が長すぎるか、形式が正しくありません。`);
    out[key] = v as string;
  }
  return out;
}
function draftVersion(req: Request, allowZero = false) {
  const raw = req.headers.get('if-match');
  if (!raw || !(allowZero ? /^(0|[1-9]\d{0,8})$/ : /^[1-9]\d{0,8}$/).test(raw)) fail(400, '下書きの更新番号を確認してください。');
  return Number(raw);
}
function uuid(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function encodeCursor(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function decodeCursor(raw: string) {
  if (raw.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw Error('Invalid cursor');
  const bytes = Uint8Array.from(atob(raw.replaceAll('-', '+').replaceAll('_', '/')), x => x.charCodeAt(0));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}
function validated(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '入力内容を確認してください。');
  const input = value as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [key, limit] of Object.entries(fields)) {
    const v = input[key] ?? '';
    if (typeof v !== 'string' || v.length > limit) fail(400, `${key}の入力が長すぎるか、形式が正しくありません。`);
    out[key] = (v as string).trim();
  }
  if (!out.name) fail(400, '氏名を入力してください。');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) fail(400, 'メールアドレスを確認してください。');
  if (out.metOn && (!/^\d{4}-\d{2}-\d{2}$/.test(out.metOn) || !Number.isFinite(Date.parse(out.metOn)) || new Date(out.metOn).toISOString().slice(0,10) !== out.metOn)) fail(400, '交換日を確認してください。');
  return out;
}
async function jsonBody(req: Request) {
  if (req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') fail(415, 'JSON形式で送信してください。');
  if (Number(req.headers.get('content-length') || 0) > MAX_JSON) fail(413, '入力内容が大きすぎます。');
  const reader = req.body?.getReader();
  if (!reader) fail(400, '入力内容を読み取れませんでした。');
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { done, value } = await reader!.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON) { await reader!.cancel(); fail(413, '入力内容が大きすぎます。'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const text = new TextDecoder().decode(bytes);
  let value;
  try { value = JSON.parse(text); } catch { return fail(400, '入力内容を読み取れませんでした。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '入力内容を確認してください。');
  return value;
}
function expectedVersion(req: Request) {
  const raw = req.headers.get('if-match');
  if (!raw || !/^[1-9]\d{0,8}$/.test(raw)) fail(400, '更新番号がありません。再読み込みしてください。');
  return Number(raw);
}
async function owned(db: D1Database, owner: string, id: string) {
  const r = await db.prepare('SELECT * FROM cards WHERE owner_id = ? AND id = ?').bind(owner, id).first<CardRow>();
  if (!r) fail(404, '名刺が見つかりません。');
  return r!;
}
async function collectGarbage(env: Env) {
  const { results } = await env.DB.prepare('SELECT key FROM image_garbage ORDER BY created_at LIMIT 10').all<{key: string}>();
  for (const r of results) {
    try { await env.BUCKET.delete(r.key); await env.DB.prepare('DELETE FROM image_garbage WHERE key = ?').bind(r.key).run(); } catch { /* Keep durable retry record; do not log personal data. */ }
  }
}

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
});
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  const owner = c.req.header('oai-authenticated-user-id');
  if (!owner) fail(401, 'ログインしてください。');
  c.set('owner', owner!);
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    if (!origin || origin !== new URL(c.req.url).origin || c.req.header('sec-fetch-site') === 'cross-site') fail(403, '別のサイトからの更新はできません。');
  }
  await next();
});
app.get('/health', async c => {
  try {
    await c.env.DB.prepare('SELECT id FROM cards LIMIT 0').all();
    await c.env.DB.prepare('SELECT owner_id FROM drafts LIMIT 0').all();
    return c.json({ status: 'ok', version: '0.1.0' }, 200, { 'Cache-Control': 'no-store' });
  } catch { return c.json({ status: 'unavailable' }, 503, { 'Cache-Control': 'no-store' }); }
});
app.get('/api/me', async c => {
  let name = c.req.header('oai-authenticated-user-full-name') || '';
  if (c.req.header('oai-authenticated-user-full-name-encoding') === 'percent-encoded-utf-8') { try { name = decodeURIComponent(name); } catch { name = ''; } }
  return c.json({ name: name || 'マイ名刺帳', email: c.req.header('oai-authenticated-user-email') || '', limit: MAX_CARDS });
});
app.get('/api/tags', async c => {
  const { results } = await c.env.DB.prepare("SELECT DISTINCT tag FROM cards WHERE owner_id = ? AND tag != '' ORDER BY tag LIMIT 100").bind(c.get('owner')).all<{tag:string}>();
  return c.json({ tags: results.map(r => r.tag) });
});
app.get('/api/draft', async c => {
  const r = await c.env.DB.prepare('SELECT * FROM drafts WHERE owner_id = ?').bind(c.get('owner')).first<CardRow>();
  return c.json({ draft: r ? draft(r) : null });
});
app.put('/api/draft', async c => {
  const version = draftVersion(c.req.raw, true), input = await jsonBody(c.req.raw), data = draftFields(input.fields);
  if (!uuid(input.id)) fail(400, '下書きの登録番号を確認してください。');
  if (input.cardId !== null && (typeof input.cardId !== 'string' || !input.cardId || input.cardId.length > 80)) fail(400, '下書きの名刺を確認してください。');
  if (input.cardId === null ? input.cardVersion !== null : !Number.isSafeInteger(input.cardVersion) || input.cardVersion < 1 || input.cardVersion > 999999999) fail(400, '下書きの名刺更新番号を確認してください。');
  const owner = c.get('owner');
  if (input.cardId !== null) await owned(c.env.DB, owner, input.cardId);
  const now = new Date().toISOString();
  const result = version === 0
    ? await c.env.DB.prepare('INSERT INTO drafts (owner_id,id,card_id,card_version,fields_json,version,updated_at) VALUES (?,?,?,?,?,1,?) ON CONFLICT(owner_id) DO NOTHING')
      .bind(owner, input.id, input.cardId, input.cardVersion, JSON.stringify(data), now).run()
    : await c.env.DB.prepare('UPDATE drafts SET card_id=?,card_version=?,fields_json=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?')
      .bind(input.cardId, input.cardVersion, JSON.stringify(data), now, owner, input.id, version).run();
  if (!result.meta.changes) fail(409, '別の画面で下書きが変更されています。保存済みの下書きを確認してください。');
  return c.json({ draft: { id: input.id, cardId: input.cardId, cardVersion: input.cardVersion,
    fields: data, version: version + 1, updatedAt: now } });
});
app.delete('/api/draft', async c => {
  const version = draftVersion(c.req.raw), id = c.req.header('X-Draft-Id');
  if (!uuid(id)) fail(400, '削除する下書きの登録番号を確認してください。');
  const owner = c.get('owner');
  const result = await c.env.DB.prepare('DELETE FROM drafts WHERE owner_id=? AND id=? AND version=?').bind(owner, id, version).run();
  if (!result.meta.changes) {
    const r = await c.env.DB.prepare('SELECT id FROM drafts WHERE owner_id=?').bind(owner).first();
    if (r) fail(409, '別の画面で下書きが変更されています。保存済みの下書きを確認してください。');
  }
  return c.json({ deleted: true });
});
app.get('/api/cards', async c => {
  const owner = c.get('owner'), terms = (c.req.query('q') || '').slice(0,120).normalize('NFKC').trim().split(/\s+/).filter(Boolean).slice(0,5).map(normalize);
  const tag = (c.req.query('tag') || '').slice(0,40), favorite = c.req.query('favorite') === '1';
  const sort = c.req.query('sort') || 'newest';
  const sorts = { newest: ['created_at', 'DESC', 80], name: ['name', 'ASC', 80], company: ['company', 'ASC', 120], metOn: ['met_on', 'DESC', 10] } as const;
  if (!Object.hasOwn(sorts, sort)) fail(400, '並べ替えの指定が正しくありません。');
  const [column, direction, maxPositionLength] = sorts[sort as keyof typeof sorts];
  const scopeBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([owner, sort, terms, tag, favorite])));
  const scope = Array.from(new Uint8Array(scopeBytes), v => v.toString(16).padStart(2,'0')).join('');
  const conditions = ['owner_id = ?']; const values: (string | number)[] = [owner];
  for (const term of terms) { conditions.push("search_text LIKE ? ESCAPE '\\'"); values.push('%' + term.replace(/[\\%_]/g, x => '\\' + x) + '%'); }
  if (tag) { conditions.push('tag = ?'); values.push(tag); }
  if (favorite) conditions.push('favorite = 1');
  const where = conditions.join(' AND ');
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS count FROM cards WHERE ' + where).bind(...values).first<{count:number}>();
  const total = terms.length || tag || favorite
    ? await c.env.DB.prepare('SELECT COUNT(*) AS count FROM cards WHERE owner_id = ?').bind(owner).first<{count:number}>()
    : count;
  const cursor = c.req.query('cursor');
  if (cursor) {
    try { const parsed = decodeCursor(cursor);
      if (!parsed || parsed.v !== 2 || parsed.scope !== scope || !Array.isArray(parsed.position) || parsed.position.length !== 2
        || typeof parsed.position[0] !== 'string' || parsed.position[0].length > maxPositionLength
        || typeof parsed.position[1] !== 'string' || !parsed.position[1] || parsed.position[1].length > 128) throw Error();
      const operator = direction === 'ASC' ? '>' : '<';
      conditions.push(`(${column} ${operator} ? OR (${column} = ? AND id ${operator} ?))`); values.push(parsed.position[0], parsed.position[0], parsed.position[1]);
    } catch { fail(400, 'ページの指定が正しくありません。'); }
  }
  const { results } = await c.env.DB.prepare('SELECT * FROM cards WHERE ' + conditions.join(' AND ') + ` ORDER BY ${column} ${direction}, id ${direction} LIMIT 51`).bind(...values).all<CardRow>();
  const page = results.slice(0,50); const last = page.at(-1);
  return c.json({ cards: page.map(card), count: count?.count || 0, total: total?.count || 0,
    nextCursor: results.length > 50 && last ? encodeCursor({ v: 2, scope, position: [last[column], last.id] }) : null });
});
app.post('/api/cards', async c => {
  const input = await jsonBody(c.req.raw), data = validated(input);
  if (typeof input.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.id)) fail(400, '登録番号が正しくありません。');
  const owner = c.get('owner');
  const existing = await c.env.DB.prepare('SELECT * FROM cards WHERE owner_id = ? AND id = ?').bind(owner,input.id).first<CardRow>();
  if (existing) return c.json({ card: card(existing), duplicate: true });
  const now = new Date().toISOString();
  const result = await c.env.DB.prepare(`INSERT OR IGNORE INTO cards (id,owner_id,name,company,department,role,email,phone,met_on,tag,note,search_text,favorite,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,0,?,? WHERE (SELECT COUNT(*) FROM cards WHERE owner_id = ?) < ?`)
    .bind(input.id,owner,data.name,data.company,data.department,data.role,data.email,data.phone,data.metOn,data.tag,data.note,normalize(Object.values(data).join(' ')),now,now,owner,MAX_CARDS).run();
  if (!result.meta.changes) {
    const concurrent = await c.env.DB.prepare('SELECT * FROM cards WHERE owner_id = ? AND id = ?').bind(owner, input.id).first<CardRow>();
    if (concurrent) return c.json({ card: card(concurrent), duplicate: true });
    fail(409, '無料運用の保存上限（3,000件）に達しているか、登録番号が重複しています。一覧を確認してください。');
  }
  return c.json({ card: card(await owned(c.env.DB,owner,input.id)) },201);
});
app.get('/api/duplicates', async c => {
  const name = (c.req.query('name') || '').trim().slice(0,80), company = (c.req.query('company') || '').trim().slice(0,120), email = (c.req.query('email') || '').trim().toLowerCase().slice(0,160), excluding = (c.req.query('excluding') || '').slice(0,80);
  if (!email && (!name || !company)) return c.json({ cards: [] });
  const { results } = await c.env.DB.prepare(`SELECT id,name,company FROM cards WHERE owner_id=? AND id != ? AND ((? != '' AND lower(email)=?) OR (? != '' AND ? != '' AND name=? AND company=?)) LIMIT 5`)
    .bind(c.get('owner'), excluding, email, email, name, company, name, company).all<{id:string;name:string;company:string}>();
  return c.json({ cards: results });
});
app.get('/api/cards/:id', async c => c.json({ card: card(await owned(c.env.DB,c.get('owner'),c.req.param('id'))) }));
app.put('/api/cards/:id', async c => {
  const version = expectedVersion(c.req.raw), input = await jsonBody(c.req.raw), data = validated(input);
  const owner = c.get('owner'), id = c.req.param('id'); await owned(c.env.DB,owner,id);
  const result = await c.env.DB.prepare(`UPDATE cards SET name=?,company=?,department=?,role=?,email=?,phone=?,met_on=?,tag=?,note=?,search_text=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`)
    .bind(data.name,data.company,data.department,data.role,data.email,data.phone,data.metOn,data.tag,data.note,normalize(Object.values(data).join(' ')),new Date().toISOString(),owner,id,version).run();
  if (!result.meta.changes) fail(409, '別の画面で更新されています。一覧に戻って最新の内容を確認してください。');
  return c.json({ card: card(await owned(c.env.DB,owner,id)) });
});
app.patch('/api/cards/:id/favorite', async c => {
  const version = expectedVersion(c.req.raw), input = await jsonBody(c.req.raw);
  if (typeof input.favorite !== 'boolean') fail(400, 'お気に入りの指定を確認してください。');
  const owner = c.get('owner'),id = c.req.param('id'); await owned(c.env.DB,owner,id);
  const result = await c.env.DB.prepare('UPDATE cards SET favorite=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?')
    .bind(input.favorite?1:0,new Date().toISOString(),owner,id,version).run();
  if (!result.meta.changes) fail(409, '別の画面で更新されています。再読み込みしてください。');
  return c.json({ card: card(await owned(c.env.DB,owner,id)) });
});
app.delete('/api/cards/:id', async c => {
  const version = expectedVersion(c.req.raw), owner = c.get('owner'), id = c.req.param('id');
  const r = await owned(c.env.DB,owner,id);
  if (r.version !== version) fail(409, '別の画面で更新されています。最新の内容を確認してください。');
  const result = await c.env.DB.batch([
    c.env.DB.prepare(`INSERT OR IGNORE INTO image_garbage (key,created_at) SELECT image_key,? FROM cards WHERE owner_id=? AND id=? AND version=? AND image_key IS NOT NULL`).bind(new Date().toISOString(),owner,id,version),
    c.env.DB.prepare('DELETE FROM cards WHERE owner_id=? AND id=? AND version=?').bind(owner,id,version),
  ]);
  if (!result[1].meta.changes) fail(409, '別の画面で更新されています。再読み込みしてください。');
  c.executionCtx.waitUntil(collectGarbage(c.env));
  return c.json({ deleted: true });
});
app.put('/api/cards/:id/image', async c => {
  const version = expectedVersion(c.req.raw), owner = c.get('owner'), id = c.req.param('id');
  const current = await owned(c.env.DB,owner,id);
  if (current.version !== version) fail(409, '別の画面で更新されています。再読み込みしてください。');
  const type = c.req.header('content-type') || '';
  if (!['image/jpeg','image/png','image/webp'].includes(type)) fail(415, 'JPEG・PNG・WebP画像を選んでください。');
  if (Number(c.req.header('content-length')||0) > MAX_IMAGE) fail(413, '画像は3MB以下にしてください。');
  const reader = c.req.raw.body?.getReader(); if (!reader) fail(400, '画像がありません。');
  const chunks: Uint8Array[]=[];let size=0;
  while (true) { const {done,value}=await reader!.read();if(done)break;size+=value.byteLength;if(size>MAX_IMAGE){await reader!.cancel();fail(413,'画像は3MB以下にしてください。');}chunks.push(value); }
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const isJpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  const isPng=[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
  const isWebp=new TextDecoder().decode(bytes.slice(0,4))==='RIFF'&&new TextDecoder().decode(bytes.slice(8,12))==='WEBP';
  if ((type==='image/jpeg'&&!isJpeg)||(type==='image/png'&&!isPng)||(type==='image/webp'&&!isWebp)) fail(400,'画像の内容と形式が一致しません。');
  const key='cards/'+crypto.randomUUID();
  await c.env.BUCKET.put(key,bytes,{httpMetadata:{contentType:type}});
  try {
    const result=await c.env.DB.batch([
      c.env.DB.prepare(`INSERT OR IGNORE INTO image_garbage (key,created_at) SELECT image_key,? FROM cards WHERE owner_id=? AND id=? AND version=? AND image_key IS NOT NULL`).bind(new Date().toISOString(),owner,id,version),
      c.env.DB.prepare('UPDATE cards SET image_key=?,image_type=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?').bind(key,type,new Date().toISOString(),owner,id,version),
    ]);
    if(!result[1].meta.changes){await c.env.BUCKET.delete(key);fail(409,'別の画面で更新されています。再読み込みしてください。');}
  } catch(e) { await c.env.BUCKET.delete(key).catch(()=>{});throw e; }
  c.executionCtx.waitUntil(collectGarbage(c.env));
  return c.json({card:card(await owned(c.env.DB,owner,id))});
});
app.get('/api/cards/:id/image', async c => {
  const r=await owned(c.env.DB,c.get('owner'),c.req.param('id'));
  if(!r.image_key)fail(404,'写真は登録されていません。');
  const object=await c.env.BUCKET.get(String(r.image_key));if(!object)fail(404,'写真が見つかりません。');
  return new Response(object!.body,{headers:{'Content-Type':String(r.image_type),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}});
});
app.get('/api/export', async c => {
  const {results}=await c.env.DB.prepare('SELECT * FROM cards WHERE owner_id=? ORDER BY created_at DESC,id DESC LIMIT ?').bind(c.get('owner'),MAX_CARDS).all<CardRow>();
  const csvCell=(value:unknown)=>{let s=String(value??'');if(/^[\s\u0000-\u001f]*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  const keys=['name','company','department','role','email','phone','met_on','tag','note','favorite'];
  const rows=[['氏名','会社名','部署','役職','メール','電話','交換日','タグ','メモ','お気に入り'],...results.map(r=>keys.map(k=>r[k]))];
  return new Response('\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="tsunagu-'+new Date().toISOString().slice(0,10)+'.csv"','Cache-Control':'private, no-store'}});
});
app.all('/api/*',c=>c.json({error:'この操作は見つかりません。'},404));
app.get('*',c=>{
  const path=new URL(c.req.url).pathname;
  const asset=assets[path] || (path==='/' ? assets['/index.html'] : null);
  if(!asset)return c.text('Not found',404);
  const body=asset.encoding==='base64'?Uint8Array.from(atob(asset.body),char=>char.charCodeAt(0)):asset.body;
  return c.body(body,200,{'Content-Type':asset.type,'Cache-Control':path.startsWith('/assets/')?'public, max-age=31536000, immutable':'private, no-cache',
    'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com"});
});
app.onError((err,c)=>{
  const status=err instanceof HTTPException?err.status:503;
  return c.json({error:err instanceof HTTPException?err.message:'一時的に保存先へ接続できません。時間をおいて再度お試しください。'},status,{'Cache-Control':'private, no-store'});
});
export default app;
