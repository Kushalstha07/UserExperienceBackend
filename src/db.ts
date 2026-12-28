import Database from "better-sqlite3";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";

/** The demo "today" used across the seeded workspace (BS calendar). */
export const DEMO_TODAY = "2082-02-14";

const dbPath =
  process.env.DB_PATH ??
  fileURLToPath(new URL("../data/civictrack.db", import.meta.url));

mkdirSync(dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS provinces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, allocated_rs INTEGER NOT NULL,
  spent_rs INTEGER NOT NULL, contracts INTEGER NOT NULL, largest_work TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS palikas (
  id TEXT PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
  province_id TEXT NOT NULL, district TEXT NOT NULL, wards INTEGER NOT NULL, open_contracts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY, code TEXT NOT NULL, title TEXT NOT NULL, palika_id TEXT NOT NULL,
  ward INTEGER NOT NULL, former_vdc TEXT, contractor TEXT NOT NULL, contractor_pan TEXT,
  sector TEXT NOT NULL, approved_rs INTEGER NOT NULL, disbursed_pct INTEGER NOT NULL,
  due_date TEXT NOT NULL, agreement_date TEXT, verified_date TEXT, engineer TEXT,
  status TEXT NOT NULL, behind_days INTEGER, photo TEXT NOT NULL, description TEXT
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, contract_id TEXT NOT NULL, bill TEXT NOT NULL,
  period TEXT NOT NULL, amount_rs INTEGER NOT NULL, amount_label TEXT, voucher TEXT,
  paid_date TEXT, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  name TEXT NOT NULL, role TEXT NOT NULL, palika_id TEXT, ward INTEGER
);
CREATE TABLE IF NOT EXISTS ward_office (
  id INTEGER PRIMARY KEY CHECK (id = 1), province TEXT, district TEXT, palika TEXT,
  ward INTEGER, former_vdc TEXT, address TEXT, hours TEXT, phone TEXT, hearing TEXT,
  secretary TEXT, open_contracts INTEGER, allocated_label TEXT, spent_label TEXT
);
CREATE TABLE IF NOT EXISTS suryabinayak_wards (
  ward INTEGER PRIMARY KEY, area TEXT, secretary TEXT, hearing TEXT, open_contracts INTEGER
);
CREATE TABLE IF NOT EXISTS former_vdc_areas (
  name TEXT PRIMARY KEY, ward_label TEXT, palika TEXT, province TEXT, district TEXT
);
CREATE TABLE IF NOT EXISTS measurements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, code TEXT NOT NULL, bill TEXT NOT NULL,
  amount_rs INTEGER NOT NULL, entered_by TEXT NOT NULL, status TEXT NOT NULL, items_json TEXT, note TEXT
);
CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY, bill TEXT NOT NULL, code TEXT NOT NULL, contract_title TEXT NOT NULL,
  claimed_rs INTEGER NOT NULL, measured_rs INTEGER, retention_rs INTEGER NOT NULL,
  voucher TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'AWAITING'
);
CREATE TABLE IF NOT EXISTS paid_bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, bill TEXT NOT NULL, code TEXT NOT NULL,
  amount_rs INTEGER NOT NULL, voucher TEXT NOT NULL, paid_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, code TEXT NOT NULL, contract_label TEXT,
  kind TEXT, meta TEXT, added_by TEXT, added_date TEXT, visibility TEXT NOT NULL,
  file_name TEXT, pages TEXT, size TEXT
);
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY, ward INTEGER, status TEXT NOT NULL, question TEXT NOT NULL, detail TEXT,
  asked_date TEXT, due_label TEXT, due_kind TEXT, contract_code TEXT, contract_title TEXT,
  asked_by TEXT, draft_reply TEXT, reply TEXT, answered_info TEXT
);
CREATE TABLE IF NOT EXISTS published_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, code TEXT NOT NULL,
  update_text TEXT NOT NULL, type TEXT NOT NULL, by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contractor_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, code TEXT NOT NULL,
  contractor TEXT NOT NULL, update_text TEXT NOT NULL, amount_label TEXT, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contractor_queries (
  id TEXT PRIMARY KEY, code_line TEXT NOT NULL, code TEXT NOT NULL, title TEXT NOT NULL,
  detail TEXT NOT NULL, from_name TEXT NOT NULL, date TEXT NOT NULL, status TEXT NOT NULL,
  reply TEXT, reply_date TEXT
);
`;

export function billSlug(code: string, bill: string): string {
  return `${code.toLowerCase().replaceAll("/", "-")}-${bill.toLowerCase()}`;
}

export const seedData = JSON.parse(
  readFileSync(new URL("./seed-data.json", import.meta.url), "utf-8")
) as any;

function seedAll(): void {
  const seed = seedData;

  const tx = db.transaction(() => {
    const insProvince = db.prepare(
      "INSERT INTO provinces (id,name,allocated_rs,spent_rs,contracts,largest_work) VALUES (?,?,?,?,?,?)"
    );
    for (const p of seed.provinces)
      insProvince.run(p.id, p.name, p.allocatedRs, p.spentRs, p.contracts, JSON.stringify(p.largestWork));

    const insPalika = db.prepare(
      "INSERT INTO palikas (id,code,name,type,province_id,district,wards,open_contracts) VALUES (?,?,?,?,?,?,?,?)"
    );
    for (const p of seed.palikas)
      insPalika.run(p.id, p.code, p.name, p.type, p.provinceId, p.district, p.wards, p.openContracts);

    const insContract = db.prepare(
      `INSERT INTO contracts (id,code,title,palika_id,ward,former_vdc,contractor,contractor_pan,sector,approved_rs,disbursed_pct,due_date,agreement_date,verified_date,engineer,status,behind_days,photo,description)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    const insPayment = db.prepare(
      "INSERT INTO payments (contract_id,bill,period,amount_rs,amount_label,voucher,paid_date,status) VALUES (?,?,?,?,?,?,?,?)"
    );
    for (const c of seed.contracts) {
      insContract.run(
        c.id, c.code, c.title, c.palikaId, c.ward, c.formerVdc ?? null, c.contractor,
        c.contractorPan ?? null, c.sector, c.approvedRs, c.disbursedPct, c.dueDate,
        c.agreementDate ?? null, c.verifiedDate ?? null, c.engineer ?? null, c.status,
        c.behindDays ?? null, c.photo, c.description ?? null
      );
      for (const p of c.payments ?? [])
        insPayment.run(c.id, p.bill, p.period, p.amountRs, p.amountLabel ?? null, p.voucher ?? null, p.paidDate ?? null, p.status);
    }

    const pw = bcrypt.hashSync("ward7demo", 10);
    const insUser = db.prepare(
      "INSERT INTO users (id,email,password_hash,name,role,palika_id,ward) VALUES (?,?,?,?,?,?,?)"
    );
    insUser.run("u-engineer", "maharjan@palika.gov.np", pw, "S. Maharjan", "ENGINEER", "suryabinayak", 7);
    insUser.run("u-secretary", "rshrestha@palika.gov.np", pw, "R. Shrestha", "WARD_SECRETARY", "suryabinayak", 7);
    insUser.run("u-accounts", "accounts@palika.gov.np", pw, "Accounts Section", "ACCOUNTS", "suryabinayak", 7);
    insUser.run("u-contractor", "kshrestha@shresthanirman.com.np", pw, "K. Shrestha", "CONTRACTOR", null, null);

    const insSub = db.prepare(
      "INSERT INTO contractor_submissions (date,code,contractor,update_text,amount_label,status) VALUES (?,?,?,?,?,?)"
    );
    for (const s of seed.contractorSubmissions ?? [])
      insSub.run(s.date, s.code, s.contractor, s.update, s.amountLabel ?? null, s.status);

    const insQuery = db.prepare(
      "INSERT INTO contractor_queries (id,code_line,code,title,detail,from_name,date,status,reply,reply_date) VALUES (?,?,?,?,?,?,?,?,?,?)"
    );
    for (const q of seed.contractorQueries ?? [])
      insQuery.run(q.id, q.codeLine, q.code ?? String(q.codeLine).split(" · ")[0], q.title, q.detail, q.from, q.date, q.status, q.reply ?? null, q.replyDate ?? null);

    const o = seed.ward7Office;
    db.prepare(
      `INSERT INTO ward_office (id,province,district,palika,ward,former_vdc,address,hours,phone,hearing,secretary,open_contracts,allocated_label,spent_label)
       VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(o.province, o.district, o.palika, o.ward, o.formerVdc, o.address, o.hours, o.phone, o.hearing, o.secretary, o.openContracts, o.allocatedLabel, o.spentLabel);

    const insWard = db.prepare(
      "INSERT INTO suryabinayak_wards (ward,area,secretary,hearing,open_contracts) VALUES (?,?,?,?,?)"
    );
    for (const w of seed.suryabinayakWards) insWard.run(w.ward, w.area, w.secretary, w.hearing, w.openContracts);

    const insFvdc = db.prepare(
      "INSERT INTO former_vdc_areas (name,ward_label,palika,province,district) VALUES (?,?,?,?,?)"
    );
    for (const f of seed.formerVdcLookup) insFvdc.run(f.name, f.ward, f.palika, f.province, f.district);

    const insMeas = db.prepare(
      "INSERT INTO measurements (date,code,bill,amount_rs,entered_by,status,items_json,note) VALUES (?,?,?,?,?,?,?,?)"
    );
    for (const m of seed.recentMeasurements)
      insMeas.run(m.date, m.code, m.bill, m.amountRs, m.enteredBy, m.status, null, null);

    const insBill = db.prepare(
      "INSERT INTO bills (id,bill,code,contract_title,claimed_rs,measured_rs,retention_rs,voucher,status) VALUES (?,?,?,?,?,?,?,?,?)"
    );
    for (const b of seed.billsQueue)
      insBill.run(billSlug(b.code, b.bill), b.bill, b.code, b.contractTitle, b.claimedRs, b.measuredRs, b.retentionRs, b.voucher, "AWAITING");

    const insPaid = db.prepare(
      "INSERT INTO paid_bills (date,bill,code,amount_rs,voucher,paid_by) VALUES (?,?,?,?,?,?)"
    );
    for (const p of seed.paidBills) insPaid.run(p.date, p.bill, p.code, p.amountRs, p.voucher, p.paidBy);

    const insDoc = db.prepare(
      "INSERT INTO documents (id,title,code,contract_label,kind,meta,added_by,added_date,visibility,file_name,pages,size) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    );
    for (const d of seed.documents)
      insDoc.run(d.id, d.title, d.code, d.contractLabel, d.kind, d.meta, d.addedBy, d.addedDate, d.visibility, d.fileName, d.pages, d.size);

    const insQ = db.prepare(
      `INSERT INTO questions (id,ward,status,question,detail,asked_date,due_label,due_kind,contract_code,contract_title,asked_by,draft_reply,reply,answered_info)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    for (const q of seed.questions)
      insQ.run(q.id, q.ward, q.status, q.question, q.detail, q.askedDate, q.dueLabel, q.dueKind, q.contractCode, q.contractTitle, q.askedBy, q.draftReply ?? "", q.reply ?? null, q.answeredInfo ?? null);

    const insPub = db.prepare(
      "INSERT INTO published_log (date,code,update_text,type,by) VALUES (?,?,?,?,?)"
    );
    for (const p of seed.publishedLog) insPub.run(p.date, p.code, p.update, p.type, p.by);
  });

  tx();
}

export function initDb(): void {
  db.exec(SCHEMA);
  const row = db.prepare("SELECT COUNT(*) AS n FROM provinces").get() as { n: number };
  if (row.n === 0) {
    seedAll();
    console.log("[db] seeded civictrack.db from seed-data.json");
    return;
  }
  // Existing databases (pre-contractor) get the contractor user + workspace
  // tables seeded idempotently so the contractor API works without a reseed.
  const pw = bcrypt.hashSync("ward7demo", 10);
  db.prepare(
    "INSERT OR IGNORE INTO users (id,email,password_hash,name,role,palika_id,ward) VALUES (?,?,?,?,?,?,?)"
  ).run("u-contractor", "kshrestha@shresthanirman.com.np", pw, "K. Shrestha", "CONTRACTOR", null, null);
  const seed = seedData as any;
  const insSub = db.prepare(
    "INSERT INTO contractor_submissions (date,code,contractor,update_text,amount_label,status) VALUES (?,?,?,?,?,?)"
  );
  const subCount = (db.prepare("SELECT COUNT(*) AS n FROM contractor_submissions").get() as { n: number }).n;
  if (subCount === 0) {
    for (const s of seed.contractorSubmissions ?? [])
      insSub.run(s.date, s.code, s.contractor, s.update, s.amountLabel ?? null, s.status);
  }
  const insQuery = db.prepare(
    "INSERT OR IGNORE INTO contractor_queries (id,code_line,code,title,detail,from_name,date,status,reply,reply_date) VALUES (?,?,?,?,?,?,?,?,?,?)"
  );
  for (const q of seed.contractorQueries ?? [])
    insQuery.run(q.id, q.codeLine, q.code ?? String(q.codeLine).split(" · ")[0], q.title, q.detail, q.from, q.date, q.status, q.reply ?? null, q.replyDate ?? null);
}
