import express, { type Request, type Response } from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import { db, seedData, billSlug, DEMO_TODAY } from "./db.js";
import { signToken, requireAuth, requireContractor, requireStaff, currentUser } from "./auth.js";

const app = express();
app.use(cors());
app.use(express.json());

/* ----------------------------- DTO helpers ----------------------------- */

type Row = Record<string, any>;

function contractDto(r: Row) {
  return {
    id: r.id,
    code: r.code,
    title: r.title,
    palikaId: r.palika_id,
    palikaName: r.palika_name,
    provinceId: r.province_id,
    provinceName: r.province_name,
    district: r.district,
    ward: r.ward,
    formerVdc: r.former_vdc ?? undefined,
    contractor: r.contractor,
    contractorPan: r.contractor_pan ?? undefined,
    sector: r.sector,
    approvedRs: r.approved_rs,
    disbursedPct: r.disbursed_pct,
    dueDate: r.due_date,
    agreementDate: r.agreement_date ?? undefined,
    verifiedDate: r.verified_date ?? undefined,
    engineer: r.engineer ?? undefined,
    status: r.status,
    behindDays: r.behind_days ?? undefined,
    photo: r.photo,
    description: r.description ?? undefined,
  };
}

const CONTRACT_SELECT = `
  SELECT c.*, p.name AS palika_name, p.province_id AS province_id, p.district AS district, pr.name AS province_name
  FROM contracts c
  JOIN palikas p ON p.id = c.palika_id
  JOIN provinces pr ON pr.id = p.province_id`;

function provinceDto(r: Row) {
  return {
    id: r.id,
    name: r.name,
    allocatedRs: r.allocated_rs,
    spentRs: r.spent_rs,
    contracts: r.contracts,
    spentPct: r.allocated_rs ? Math.round((r.spent_rs / r.allocated_rs) * 100) : 0,
    largestWork: JSON.parse(r.largest_work),
  };
}

function palikaDto(r: Row) {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    type: r.type,
    provinceId: r.province_id,
    district: r.district,
    wards: r.wards,
    openContracts: r.open_contracts,
  };
}

function publishedDto(r: Row) {
  return { date: r.date, code: r.code, update: r.update_text, type: r.type, by: r.by };
}

function insertPublished(code: string, update: string, type: string, by: string): Row {
  const info = db
    .prepare("INSERT INTO published_log (date,code,update_text,type,by) VALUES (?,?,?,?,?)")
    .run(DEMO_TODAY, code, update, type, by);
  return db.prepare("SELECT * FROM published_log WHERE id = ?").get(info.lastInsertRowid) as Row;
}

/* ------------------------------- public ------------------------------- */

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "civictrack-backend", today: DEMO_TODAY });
});

app.get("/api/provinces", (_req, res) => {
  const rows = db.prepare("SELECT * FROM provinces ORDER BY rowid").all() as Row[];
  res.json(rows.map(provinceDto));
});

app.get("/api/budget", (_req, res) => {
  const rows = db.prepare("SELECT * FROM provinces ORDER BY rowid").all() as Row[];
  const allocatedRs = rows.reduce((a, r) => a + r.allocated_rs, 0);
  const spentRs = rows.reduce((a, r) => a + r.spent_rs, 0);
  res.json({
    provinces: rows.map(provinceDto),
    totals: {
      allocatedRs,
      spentRs,
      spentPct: allocatedRs ? Math.round((spentRs / allocatedRs) * 100) : 0,
      contracts: rows.reduce((a, r) => a + r.contracts, 0),
      behindSchedule: (db.prepare("SELECT COUNT(*) AS n FROM contracts WHERE status = 'behind'").get() as Row).n,
    },
  });
});

app.get("/api/palikas", (req, res) => {
  const { province, district, q } = req.query as Record<string, string | undefined>;
  let sql = "SELECT * FROM palikas WHERE 1=1";
  const args: any[] = [];
  if (province) { sql += " AND province_id = ?"; args.push(province); }
  if (district) { sql += " AND district = ?"; args.push(district); }
  if (q) { sql += " AND (name LIKE ? OR district LIKE ? OR code LIKE ?)"; args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += " ORDER BY rowid";
  res.json((db.prepare(sql).all(...args) as Row[]).map(palikaDto));
});

function contractListHandler(req: Request, res: Response) {
  const q = (req.query.q as string | undefined)?.trim();
  const province = req.query.province as string | undefined;
  const district = req.query.district as string | undefined;
  const palika = req.query.palika as string | undefined;
  const ward = req.query.ward as string | undefined;
  const sector = req.query.sector as string | undefined;
  const status = req.query.status as string | undefined;
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? 8) || 8));

  const clauses: string[] = [];
  const args: any[] = [];
  if (province) { clauses.push("p.province_id = ?"); args.push(province); }
  if (district) { clauses.push("p.district = ?"); args.push(district); }
  if (palika) { clauses.push("c.palika_id = ?"); args.push(palika); }
  if (ward) { clauses.push("c.ward = ?"); args.push(Number(ward)); }
  if (sector) { clauses.push("c.sector = ?"); args.push(sector); }
  if (status) { clauses.push("c.status = ?"); args.push(status); }
  if (q) {
    // Place-name search: former VDC / tole and "ward N" are indexed alongside code, title and people.
    clauses.push(
      "(c.code LIKE ? OR c.title LIKE ? OR c.contractor LIKE ? OR p.name LIKE ? OR p.district LIKE ? OR pr.name LIKE ? OR c.former_vdc LIKE ? OR 'ward ' || c.ward LIKE ?)"
    );
    args.push(...Array(8).fill(`%${q}%`));
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";

  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM contracts c JOIN palikas p ON p.id = c.palika_id JOIN provinces pr ON pr.id = p.province_id ${where}`).get(...args) as Row
  ).n as number;

  const rows = db
    .prepare(`${CONTRACT_SELECT} ${where} ORDER BY c.rowid LIMIT ? OFFSET ?`)
    .all(...args, pageSize, (page - 1) * pageSize) as Row[];

  res.json({
    data: rows.map(contractDto),
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  });
}

app.get("/api/contracts", contractListHandler);

app.get("/api/contracts/:id", (req, res) => {
  const row = db.prepare(`${CONTRACT_SELECT} WHERE c.id = ?`).get(req.params.id) as Row | undefined;
  if (!row) {
    res.status(404).json({ error: "Contract not found" });
    return;
  }
  const payments = db
    .prepare("SELECT bill,period,amount_rs,amount_label,voucher,paid_date,status FROM payments WHERE contract_id = ? ORDER BY id")
    .all(req.params.id) as Row[];
  res.json({
    ...contractDto(row),
    payments: payments.map((p) => ({
      bill: p.bill,
      period: p.period,
      amountRs: p.amount_rs,
      amountLabel: p.amount_label ?? undefined,
      voucher: p.voucher ?? undefined,
      paidDate: p.paid_date ?? undefined,
      status: p.status,
    })),
  });
});

app.get("/api/explorer/featured-ward", (_req, res) => {
  const o = db.prepare("SELECT * FROM ward_office WHERE id = 1").get() as Row;
  const wards = db.prepare("SELECT * FROM suryabinayak_wards ORDER BY ward").all() as Row[];
  res.json({
    office: {
      province: o.province,
      district: o.district,
      palika: o.palika,
      ward: o.ward,
      formerVdc: o.former_vdc,
      address: o.address,
      hours: o.hours,
      phone: o.phone,
      hearing: o.hearing,
      secretary: o.secretary,
      openContracts: o.open_contracts,
      allocatedLabel: o.allocated_label,
      spentLabel: o.spent_label,
    },
    wards: wards.map((w) => ({
      ward: w.ward,
      area: w.area,
      secretary: w.secretary,
      hearing: w.hearing,
      openContracts: w.open_contracts,
    })),
  });
});

app.get("/api/explorer/former-vdc", (req, res) => {
  const q = ((req.query.q as string | undefined) ?? "").trim().toLowerCase();
  const rows = db.prepare("SELECT * FROM former_vdc_areas ORDER BY rowid").all() as Row[];
  const hits = q ? rows.filter((r) => String(r.name).toLowerCase().includes(q)) : rows;
  res.json(
    hits.map((r) => ({ name: r.name, ward: r.ward_label, palika: r.palika, province: r.province, district: r.district }))
  );
});

/* ------------------------ public: updates & docs ------------------------ */

// The public updates log (what staff published) and the answered Q&A. These are
// the read model for the citizen-facing "Updates" and "Ask" pages, so a bill
// paid or a reply published in the workspace is visible here immediately.
app.get("/api/updates", (req, res) => {
  const code = req.query.contract as string | undefined;
  let sql = "SELECT * FROM published_log";
  const args: any[] = [];
  if (code) { sql += " WHERE code = ?"; args.push(code); }
  sql += " ORDER BY date DESC, id DESC";
  const log = (db.prepare(sql).all(...args) as Row[]).map(publishedDto);
  const answered = (db.prepare("SELECT * FROM questions WHERE status = 'ANSWERED' ORDER BY rowid").all() as Row[])
    .filter((q) => !code || q.contract_code === code)
    .map((q) => ({
      id: q.id,
      contractCode: q.contract_code,
      question: q.question,
      reply: q.reply ?? "",
      askedDate: q.asked_date,
      answeredInfo: q.answered_info ?? undefined,
    }));
  res.json({ log, answered });
});

// Documents the ward office has marked PUBLIC. Drafts never leave the workspace.
app.get("/api/documents", (_req, res) => {
  const rows = db.prepare("SELECT * FROM documents WHERE visibility = 'PUBLIC' ORDER BY rowid").all() as Row[];
  res.json(rows.map((d) => ({
    id: d.id, title: d.title, code: d.code, contractLabel: d.contract_label, kind: d.kind,
    meta: d.meta, addedDate: d.added_date, pages: d.pages,
  })));
});

/* ------------------------------- errors ------------------------------- */

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error, _req: Request, res: Response, _next: any) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

export default app;
