import pg from "pg";
const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await c.connect();
const { rows } = await c.query("select id from users where role='admin' order by id limit 1");
const token = "test-upload-live-" + Date.now();
await c.query("insert into sessions (token,user_id,expires_at) values ($1,$2,now() + interval '30 minutes')", [token, rows[0].id]);
console.log(token);
await c.end();
