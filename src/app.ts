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

/* -------------------------------- auth -------------------------------- */

app.post("/api/auth/login", (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    res.status(400).json({ error: "Email and password are required" });
    return;
  }
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(String(email).toLowerCase()) as Row | undefined;
  if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
    res.status(401).json({ error: "Incorrect email or password. Try again, or reset your password." });
    return;
  }
  const authUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    palikaId: user.palika_id,
    ward: user.ward,
  };
  res.json({ token: signToken(authUser), user: authUser });
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json(currentUser(req));
});

/* -------------------------------- staff ------------------------------- */

app.get("/api/staff/contracts", requireStaff, contractListHandler);

app.get("/api/staff/dashboard", requireStaff, (req, res) => {
  const palikaId = (req.query.palika as string | undefined) ?? "suryabinayak";
  const ward = Number(req.query.ward ?? 7) || 7;
  const palika = db.prepare("SELECT * FROM palikas WHERE id = ?").get(palikaId) as Row | undefined;
  if (!palika) {
    res.status(404).json({ error: "Local level not found" });
    return;
  }
  const publishedRecent = (db.prepare("SELECT * FROM published_log ORDER BY date DESC, id DESC LIMIT 5").all() as Row[]).map(publishedDto);

  if (palikaId === "suryabinayak" && ward === 7) {
    const rb4 = db.prepare("SELECT status FROM bills WHERE id = ?").get(billSlug("SBM/2079/W7-014", "RB-4")) as Row | undefined;
    const q114 = db.prepare("SELECT status FROM questions WHERE id = 'Q-2082-114'").get() as Row | undefined;
    const queue = (seedData.dashboardQueue as any[]).filter((item) => {
      if (item.id === "q-rb4" && rb4?.status !== "AWAITING") return false;
      if (item.id === "q-114" && q114?.status === "ANSWERED") return false;
      return true;
    });
    // KPIs are derived from the workspace tables so they move with every action.
    // "Open contracts" comes from the ward profile — the same figure citizens
    // see on the public Ward 7 page — so staff and public never disagree.
    const openContracts = (db.prepare("SELECT open_contracts FROM suryabinayak_wards WHERE ward = 7").get() as Row | undefined)
      ?.open_contracts;
    const awaiting = db.prepare("SELECT COUNT(*) AS n FROM bills WHERE status = 'AWAITING' AND measured_rs IS NULL").get() as Row;
    const toVerify = db.prepare("SELECT COUNT(*) AS n FROM bills WHERE status = 'AWAITING' AND measured_rs IS NOT NULL").get() as Row;
    const unanswered = db.prepare("SELECT COUNT(*) AS n FROM questions WHERE status = 'OPEN' AND ward = 7").get() as Row;
    res.json({
      scope: { palikaId, ward },
      kpis: [
        { label: "Open contracts in Ward 7", value: String(openContracts ?? "") },
        { label: "Awaiting measurement", value: String(awaiting.n) },
        { label: "Payments to verify", value: String(toVerify.n) },
        { label: "Questions unanswered", value: String(unanswered.n), amber: true },
      ],
      queue,
      publishedRecent,
    });
    return;
  }

  const inWard = db
    .prepare("SELECT * FROM contracts WHERE palika_id = ? AND ward = ? ORDER BY rowid")
    .all(palikaId, ward) as Row[];
  const queue = [...inWard]
    .sort((a, b) => (a.status === "behind" ? -1 : 1) - (b.status === "behind" ? -1 : 1))
    .slice(0, 4)
    .map((c) => ({
      id: c.id,
      codeLine: `${c.code} · ${String(c.sector).toUpperCase()}`,
      title: c.title,
      detail: `${c.contractor} · due ${c.due_date}`,
      dueLabel: c.status === "behind" ? `${c.behind_days} days behind` : c.due_date,
      dueKind: c.status === "behind" ? "overdue" : "date",
      actionLabel: "Open in Contracts →",
      href: "/staff/contracts",
    }));
  res.json({
    scope: { palikaId, ward },
    kpis: [
      { label: `Open contracts in Ward ${ward}`, value: String(inWard.filter((c) => c.status !== "completed").length) },
      { label: "Awaiting measurement", value: String(inWard.filter((c) => c.status === "ongoing").length) },
      { label: "Payments to verify", value: String(inWard.filter((c) => c.status === "behind").length) },
      { label: "Published in palika", value: String(palika.open_contracts) },
    ],
    queue,
    publishedRecent,
  });
});

app.get("/api/staff/published", requireStaff, (req, res) => {
  const type = req.query.type as string | undefined;
  const contract = req.query.contract as string | undefined;
  const period = req.query.period as string | undefined;
  let sql = "SELECT * FROM published_log WHERE 1=1";
  const args: any[] = [];
  if (type) { sql += " AND type = ?"; args.push(type); }
  if (contract) { sql += " AND code = ?"; args.push(contract); }
  if (period === "week") { sql += " AND date >= '2082-02-08'"; }
  if (period === "month") { sql += " AND date >= '2082-01-15'"; }
  sql += " ORDER BY date DESC, id DESC";
  res.json((db.prepare(sql).all(...args) as Row[]).map(publishedDto));
});

app.post("/api/staff/published", requireStaff, (req, res) => {
  const { code, update, type, by } = req.body ?? {};
  if (!code || !update || !type) {
    res.status(400).json({ error: "code, update and type are required" });
    return;
  }
  const user = currentUser(req);
  const row = insertPublished(String(code), String(update), String(type), String(by ?? user.name));
  res.status(201).json(publishedDto(row));
});

app.post("/api/staff/publish", requireStaff, (req, res) => {
  const { contractId, type, note } = req.body ?? {};
  const contract = db.prepare("SELECT * FROM contracts WHERE id = ?").get(String(contractId ?? "")) as Row | undefined;
  if (!contract) {
    res.status(404).json({ error: "Contract not found" });
    return;
  }
  const typeLabel = String(type ?? "Progress note");
  const update = note ? `${typeLabel} — ${String(note).split("\n")[0].slice(0, 70)}` : typeLabel;
  const upper = typeLabel.toUpperCase().includes("BILL") ? "BILL PAID"
    : typeLabel.toUpperCase().includes("MEASURE") ? "MEASUREMENT"
    : typeLabel.toUpperCase().includes("PHOTO") ? "PHOTO"
    : typeLabel.toUpperCase().includes("COMPLETION") ? "DOCUMENT"
    : "NOTE";
  const row = insertPublished(contract.code, update, upper, currentUser(req).name);
  res.status(201).json(publishedDto(row));
});

app.get("/api/staff/measurements", requireStaff, (_req, res) => {
  const rows = db.prepare("SELECT * FROM measurements ORDER BY id DESC").all() as Row[];
  res.json(rows.map((m) => ({
    date: m.date,
    code: m.code,
    bill: m.bill,
    amountRs: m.amount_rs,
    enteredBy: m.entered_by,
    status: m.status,
    items: m.items_json ? JSON.parse(m.items_json) : [],
    note: m.note ?? undefined,
  })));
});

app.post("/api/staff/measurements", requireStaff, (req, res) => {
  const { code, bill, items, amountRs, status, note } = req.body ?? {};
  if (!code || !bill) {
    res.status(400).json({ error: "code and bill are required" });
    return;
  }
  let total = Number(amountRs ?? 0);
  if (Array.isArray(items) && items.length) {
    total = items.reduce((a: number, i: any) => a + Number(i.qty ?? 0) * Number(i.rateRs ?? 0), 0);
  }
  if (!total) {
    res.status(422).json({ error: "Measurement total is zero — check quantities" });
    return;
  }
  const user = currentUser(req);
  const info = db
    .prepare("INSERT INTO measurements (date,code,bill,amount_rs,entered_by,status,items_json,note) VALUES (?,?,?,?,?,?,?,?)")
    .run(DEMO_TODAY, String(code), String(bill), Math.round(total), user.name, String(status ?? "ENTERED"), JSON.stringify(items ?? []), note ? String(note) : null);
  const row = db.prepare("SELECT * FROM measurements WHERE id = ?").get(info.lastInsertRowid) as Row;
  // A saved (non-draft) measurement is what lets a bill be verified: carry it
  // onto the bill row and refresh the public claim line. Paid bills never change.
  if (String(status ?? "ENTERED") !== "DRAFT") {
    const measured = Math.round(total);
    const slug = billSlug(String(code), String(bill));
    const billRow = db.prepare("SELECT id FROM bills WHERE id = ? AND status != 'PAID'").get(slug) as Row | undefined;
    if (billRow) {
      db.prepare("UPDATE bills SET measured_rs = ?, retention_rs = ? WHERE id = ?").run(measured, Math.round(measured * 0.05), slug);
      db.prepare(
        "UPDATE payments SET amount_rs = ?, amount_label = ? WHERE status != 'PAID' AND bill = ? AND contract_id = (SELECT id FROM contracts WHERE code = ?)"
      ).run(measured, `Rs ${measured.toLocaleString("en-IN")} measured · awaiting verification`, String(bill), String(code));
    }
  }
  res.status(201).json({
    date: row.date, code: row.code, bill: row.bill, amountRs: row.amount_rs,
    enteredBy: row.entered_by, status: row.status, items: JSON.parse(row.items_json || "[]"),
  });
});

app.get("/api/staff/bills", requireStaff, (_req, res) => {
  const queue = db.prepare("SELECT * FROM bills WHERE status = 'AWAITING' ORDER BY rowid").all() as Row[];
  const paid = db.prepare("SELECT * FROM paid_bills ORDER BY id DESC").all() as Row[];
  res.json({
    queue: queue.map((b) => ({
      id: b.id, bill: b.bill, code: b.code, contractTitle: b.contract_title,
      claimedRs: b.claimed_rs, measuredRs: b.measured_rs, retentionRs: b.retention_rs, voucher: b.voucher,
    })),
    paid: paid.map((p) => ({ date: p.date, bill: p.bill, code: p.code, amountRs: p.amount_rs, voucher: p.voucher, paidBy: p.paid_by })),
  });
});

app.post("/api/staff/bills/:id/verify", requireStaff, (req, res) => {
  const bill = db.prepare("SELECT * FROM bills WHERE id = ?").get(req.params.id) as Row | undefined;
  if (!bill) {
    res.status(404).json({ error: "Bill not found" });
    return;
  }
  // Bills move one way: AWAITING -> PAID. A paid bill can never be verified (or paid) again.
  if (bill.status === "PAID") {
    res.status(409).json({ error: `Bill ${bill.bill} is already paid — it cannot be verified twice.` });
    return;
  }
  if (bill.measured_rs === null || bill.measured_rs <= 0) {
    res.status(422).json({ error: "Measurement not entered yet" });
    return;
  }
  if (!req.body?.confirmed) {
    res.status(422).json({ error: "Confirm the measurement was verified on site" });
    return;
  }
  const voucher = String(req.body.voucher ?? bill.voucher).trim() || bill.voucher;
  const net = bill.measured_rs - bill.retention_rs;
  if (net <= 0) {
    res.status(422).json({ error: "Net payable is zero — check the measured amount and retention" });
    return;
  }
  const contract = db.prepare("SELECT id, approved_rs FROM contracts WHERE code = ?").get(bill.code) as Row | undefined;
  if (contract) {
    const paidSoFar = (
      db.prepare("SELECT COALESCE(SUM(amount_rs), 0) AS n FROM payments WHERE contract_id = ? AND status = 'PAID'").get(contract.id) as Row
    ).n as number;
    if (paidSoFar + net > contract.approved_rs) {
      res.status(422).json({ error: "This payment would exceed the approved contract amount — check the measurement before paying" });
      return;
    }
  }
  const user = currentUser(req);
  const label = `Rs ${net.toLocaleString("en-IN")} paid · Rs ${bill.retention_rs.toLocaleString("en-IN")} retention held`;
  const result = db.transaction(() => {
    db.prepare("UPDATE bills SET status = 'PAID', voucher = ? WHERE id = ?").run(voucher, bill.id);
    db.prepare("UPDATE measurements SET status = 'VERIFIED' WHERE bill = ? AND code = ? AND status = 'ENTERED'").run(bill.bill, bill.code);
    const info = db.prepare("INSERT INTO paid_bills (date,bill,code,amount_rs,voucher,paid_by) VALUES (?,?,?,?,?,?)")
      .run(DEMO_TODAY, bill.bill, bill.code, net, voucher, "Accounts Section");
    const paidRow = db.prepare("SELECT * FROM paid_bills WHERE id = ?").get(info.lastInsertRowid) as Row;
    if (contract) {
      // The public record moves in the same step, so citizens and the contractor
      // see the paid bill, its voucher and the new percentage immediately.
      // Update the "under measurement" placeholder when there is one. A bill name
      // that already appears as PAID in this contract's history is never
      // rewritten — the new payment is added as its own entry instead.
      const rowsForBill = db
        .prepare("SELECT id, status FROM payments WHERE contract_id = ? AND bill = ? ORDER BY id")
        .all(contract.id, bill.bill) as Row[];
      const placeholder = rowsForBill.find((r) => r.status !== "PAID");
      if (placeholder) {
        db.prepare("UPDATE payments SET amount_rs = ?, amount_label = ?, voucher = ?, paid_date = ?, status = 'PAID' WHERE id = ?")
          .run(net, label, voucher, DEMO_TODAY, placeholder.id);
      } else {
        db.prepare("INSERT INTO payments (contract_id,bill,period,amount_rs,amount_label,voucher,paid_date,status) VALUES (?,?,?,?,?,?,?,?)")
          .run(contract.id, bill.bill, DEMO_TODAY.slice(0, 7), net, label, voucher, DEMO_TODAY, "PAID");
      }
      const paidTotal = (
        db.prepare("SELECT COALESCE(SUM(amount_rs), 0) AS n FROM payments WHERE contract_id = ? AND status = 'PAID'").get(contract.id) as Row
      ).n as number;
      db.prepare("UPDATE contracts SET disbursed_pct = ? WHERE id = ?")
        .run(Math.min(100, Math.round((paidTotal / contract.approved_rs) * 100)), contract.id);
    }
    const entry = insertPublished(bill.code, `Bill ${bill.bill} paid · ${voucher}`, "BILL PAID", user.name);
    return { paidRow, entry };
  })();
  res.json({
    paid: { date: result.paidRow.date, bill: result.paidRow.bill, code: result.paidRow.code, amountRs: result.paidRow.amount_rs, voucher: result.paidRow.voucher, paidBy: result.paidRow.paid_by },
    published: publishedDto(result.entry),
  });
});

app.get("/api/staff/documents", requireStaff, (_req, res) => {
  const rows = db.prepare("SELECT * FROM documents ORDER BY rowid").all() as Row[];
  res.json(rows.map((d) => ({
    id: d.id, title: d.title, code: d.code, contractLabel: d.contract_label, kind: d.kind,
    meta: d.meta, addedBy: d.added_by, addedDate: d.added_date, visibility: d.visibility,
    fileName: d.file_name, pages: d.pages, size: d.size,
  })));
});

app.patch("/api/staff/documents/:id", requireStaff, (req, res) => {
  const doc = db.prepare("SELECT * FROM documents WHERE id = ?").get(req.params.id) as Row | undefined;
  if (!doc) {
    res.status(404).json({ error: "Document not found" });
    return;
  }
  const visibility = String(req.body?.visibility ?? "");
  if (visibility !== "PUBLIC" && visibility !== "DRAFT") {
    res.status(400).json({ error: "visibility must be PUBLIC or DRAFT" });
    return;
  }
  db.prepare("UPDATE documents SET visibility = ? WHERE id = ?").run(visibility, doc.id);
  let entry: Row | undefined;
  if (visibility === "PUBLIC" && doc.visibility !== "PUBLIC") {
    entry = insertPublished(doc.code, `${doc.title} published`, "DOCUMENT", currentUser(req).name);
  }
  res.json({ id: doc.id, visibility, published: entry ? publishedDto(entry) : null });
});

app.get("/api/staff/questions", requireStaff, (_req, res) => {
  const rows = db.prepare("SELECT * FROM questions ORDER BY rowid").all() as Row[];
  res.json(rows.map((q) => ({
    id: q.id, ward: q.ward, status: q.status, question: q.question, detail: q.detail,
    askedDate: q.asked_date, dueLabel: q.due_label, dueKind: q.due_kind,
    contractCode: q.contract_code, contractTitle: q.contract_title, askedBy: q.asked_by,
    draftReply: q.draft_reply ?? "", reply: q.reply ?? undefined, answeredInfo: q.answered_info ?? undefined,
  })));
});

app.post("/api/staff/questions/:id/reply", requireStaff, (req, res) => {
  const q = db.prepare("SELECT * FROM questions WHERE id = ?").get(req.params.id) as Row | undefined;
  if (!q) {
    res.status(404).json({ error: "Question not found" });
    return;
  }
  const reply = String(req.body?.reply ?? "").trim();
  if (!reply) {
    res.status(422).json({ error: "Write a reply first — citizens see the question and your reply together." });
    return;
  }
  const answeredInfo = `Answered ${DEMO_TODAY} · ${currentUser(req).name}`;
  db.prepare("UPDATE questions SET status = 'ANSWERED', reply = ?, answered_info = ? WHERE id = ?")
    .run(reply, answeredInfo, q.id);
  const entry = insertPublished(q.contract_code, `Reply published (${q.id})`, "REPLY", currentUser(req).name);
  res.json({ id: q.id, status: "ANSWERED", reply, answeredInfo, published: publishedDto(entry) });
});

/* ------------------------------ contractor ------------------------------ */

const CONTRACTOR_NAME = "Shrestha Nirman Sewa";

function myContractRows() {
  return db
    .prepare(`${CONTRACT_SELECT} WHERE c.contractor LIKE ? ORDER BY c.rowid`)
    .all(`%${CONTRACTOR_NAME}%`) as Row[];
}

function paymentDto(p: Row) {
  return {
    bill: p.bill,
    period: p.period,
    amountRs: p.amount_rs,
    amountLabel: p.amount_label ?? undefined,
    voucher: p.voucher ?? undefined,
    paidDate: p.paid_date ?? undefined,
    status: p.status,
  };
}

function submissionDto(s: Row) {
  return {
    date: s.date,
    code: s.code,
    update: s.update_text,
    amountLabel: s.amount_label ?? undefined,
    status: s.status,
  };
}

app.get("/api/contractor/contracts", requireContractor, (req, res) => {
  const q = (req.query.q as string | undefined)?.trim() || "";
  const status = req.query.status as string | undefined;
  const sector = req.query.sector as string | undefined;
  let rows = myContractRows();
  if (status) rows = rows.filter((r) => r.status === status);
  if (sector) rows = rows.filter((r) => r.sector === sector);
  if (q) {
    const needle = q.toLowerCase();
    rows = rows.filter((r) => `${r.code} ${r.title} ${r.contractor}`.toLowerCase().includes(needle));
  }
  res.json(rows.map(contractDto));
});

app.get("/api/contractor/dashboard", requireContractor, (_req, res) => {
  const mine = myContractRows();
  const active = mine.filter((r) => r.status !== "completed");
  const flagship = mine.find((r) => r.id === "sbm-2079-w7-014");
  const payments = flagship
    ? (db.prepare("SELECT * FROM payments WHERE contract_id = ? ORDER BY id").all(flagship.id) as Row[])
    : [];
  const paidFlagship = payments.filter((p) => p.status === "PAID").reduce((a, p) => a + p.amount_rs, 0);
  const rb4 = payments.find((p) => p.bill === "RB-4");
  const openQueries = (
    db.prepare("SELECT COUNT(*) AS n FROM contractor_queries WHERE status = 'OPEN'").get() as Row
  ).n as number;
  const submissions = (
    db.prepare("SELECT * FROM contractor_submissions ORDER BY id DESC LIMIT 4").all() as Row[]
  ).map(submissionDto);
  // Bill RB-4's status line follows the real bill: paid once the office has paid it,
  // "waiting for measurement" after a fresh claim, otherwise "with the engineer".
  const rb4Bill = db.prepare("SELECT measured_rs, voucher FROM bills WHERE id = ?").get(billSlug("SBM/2079/W7-014", "RB-4")) as Row | undefined;
  const rb4QueueItem =
    rb4?.status === "PAID"
      ? {
          id: "rb4",
          codeLine: "SBM/2079/W7-014 · BILL RB-4",
          title: "Bill RB-4 has been paid",
          detail: `${rb4.amount_label ?? `Rs ${rb4.amount_rs.toLocaleString("en-IN")} paid`} · ${rb4.voucher ?? rb4Bill?.voucher ?? "voucher issued"}`,
          due: rb4.paid_date ?? DEMO_TODAY,
          dueAmber: false,
          actionLabel: "View payment record →",
          href: "/contractor/payments",
        }
      : {
          id: "rb4",
          codeLine: "SBM/2079/W7-014 · BILL RB-4",
          title: "Bill RB-4 is with the engineer",
          detail: rb4
            ? `${rb4.amount_label ?? `Rs ${rb4.amount_rs.toLocaleString("en-IN")} claimed`} · ${
                rb4Bill?.measured_rs === null ? "waiting for the engineer's measurement" : "being measured since 2082-02-11"
              }`
            : "Being measured since 2082-02-11",
          due: "2082-02-16",
          dueAmber: false,
          actionLabel: "View bill claim →",
          href: "/contractor/bills",
        };
  res.json({
    today: DEMO_TODAY,
    kpis: {
      activeContracts: active.length,
      awaitingVerificationRs: rb4 && rb4.status !== "PAID" ? rb4.amount_rs : 0,
      paidOnWard7Rs: paidFlagship,
      openQueries,
    },
    queue: [
      rb4QueueItem,
      {
        id: "joint",
        codeLine: "SBM/2079/W7-014 · JOINT MEASUREMENT",
        title: "Confirm footpath quantity on site",
        detail: "S. Maharjan has asked for a joint measurement at the Chitapole stretch",
        due: "2082-02-16 · 10:00",
        dueAmber: true,
        actionLabel: "Reply to engineer →",
        href: "/contractor/queries",
      },
      {
        id: "ward2",
        codeLine: "SBM/2079/W2-063 · COMPLETED",
        title: "Ward 2 gravel road — final bill paid",
        detail: "Contract completed 2081-11-14 · record is closed and public",
        due: "2081-11-14",
        dueAmber: false,
        actionLabel: "View payment record →",
        href: "/contractor/payments",
      },
    ],
    flagship: flagship
      ? { dueDate: flagship.due_date, disbursedPct: flagship.disbursed_pct }
      : null,
    recentSubmissions: submissions,
  });
});

app.post("/api/contractor/progress", requireContractor, (req, res) => {
  const { contractId, work, quantity } = req.body ?? {};
  const contract = db.prepare("SELECT * FROM contracts WHERE id = ?").get(String(contractId ?? "")) as Row | undefined;
  if (!contract) {
    res.status(404).json({ error: "Contract not found" });
    return;
  }
  if (!String(contract.contractor ?? "").startsWith(CONTRACTOR_NAME)) {
    res.status(403).json({ error: "You can only submit progress for your own contracts" });
    return;
  }
  const text = String(work ?? "").trim();
  if (!text) {
    res.status(422).json({ error: "Say what was completed this week before submitting." });
    return;
  }
  const update = quantity ? `${text.slice(0, 90)} — ${String(quantity).slice(0, 40)}` : text.slice(0, 120);
  const info = db
    .prepare("INSERT INTO contractor_submissions (date,code,contractor,update_text,amount_label,status) VALUES (?,?,?,?,?,?)")
    .run(DEMO_TODAY, contract.code, CONTRACTOR_NAME, update, null, "WITH ENGINEER");
  const row = db.prepare("SELECT * FROM contractor_submissions WHERE id = ?").get(info.lastInsertRowid) as Row;
  res.status(201).json(submissionDto(row));
});

app.get("/api/contractor/bills", requireContractor, (_req, res) => {
  const billRow = db.prepare("SELECT * FROM bills WHERE id = ?").get(billSlug("SBM/2079/W7-014", "RB-4")) as Row | undefined;
  const meas = db.prepare("SELECT * FROM measurements WHERE bill = 'RB-4' ORDER BY id DESC LIMIT 1").get() as Row | undefined;
  let items: any[] = [];
  if (meas?.items_json) {
    try { items = JSON.parse(meas.items_json); } catch { items = []; }
  }
  if (!items.length) {
    items = (seedData.measurementBills as any[]).find((b) => b.bill === "RB-4")?.items ?? [];
  }
  const flagshipPaymentsRows = db
    .prepare("SELECT * FROM payments WHERE contract_id = 'sbm-2079-w7-014' ORDER BY id")
    .all() as Row[];
  res.json({
    bill: billRow
      ? {
          bill: billRow.bill,
          code: billRow.code,
          contractTitle: billRow.contract_title,
          claimedRs: billRow.claimed_rs,
          measuredRs: billRow.measured_rs,
          retentionRs: billRow.retention_rs,
          voucher: billRow.voucher,
          status: billRow.status,
        }
      : null,
    items,
    payments: flagshipPaymentsRows.map(paymentDto),
  });
});

app.post("/api/contractor/bills/rb-4/claim", requireContractor, (req, res) => {
  const { items, note } = req.body ?? {};
  const billRow = db.prepare("SELECT * FROM bills WHERE id = ?").get(billSlug("SBM/2079/W7-014", "RB-4")) as Row | undefined;
  if (!billRow) {
    res.status(404).json({ error: "Bill RB-4 not found" });
    return;
  }
  // A paid bill is closed. Claiming it again would re-open a payment that has
  // already been made, so the contractor submits the next running bill instead.
  if (billRow.status === "PAID") {
    res.status(409).json({ error: "Bill RB-4 has already been paid — it cannot be claimed again. Submit the next running bill instead." });
    return;
  }
  if (!Array.isArray(items) || !items.length) {
    res.status(422).json({ error: "Claim at least one item with a quantity." });
    return;
  }
  const total = items.reduce((a: number, i: any) => a + Number(i.qty ?? 0) * Number(i.rateRs ?? 0), 0);
  if (!total) {
    res.status(422).json({ error: "Claim total is zero — check quantities" });
    return;
  }
  // A fresh claim needs a fresh measurement: the engineer measures again before
  // this bill can be verified, and the public claim line follows the new amount.
  const claimed = Math.round(total);
  db.prepare("UPDATE bills SET claimed_rs = ?, measured_rs = NULL, retention_rs = ?, status = 'AWAITING' WHERE id = ?")
    .run(claimed, Math.round(claimed * 0.05), billRow.id);
  db.prepare(
    "UPDATE payments SET amount_rs = ?, amount_label = ? WHERE status != 'PAID' AND bill = ? AND contract_id = (SELECT id FROM contracts WHERE code = ?)"
  ).run(claimed, `Rs ${claimed.toLocaleString("en-IN")} claimed · awaiting measurement`, billRow.bill, billRow.code);
  const info = db
    .prepare("INSERT INTO contractor_submissions (date,code,contractor,update_text,amount_label,status) VALUES (?,?,?,?,?,?)")
    .run(
      DEMO_TODAY,
      billRow.code,
      CONTRACTOR_NAME,
      `Bill RB-4 claim submitted — ${items.length} item${items.length === 1 ? "" : "s"}${note ? ` · ${String(note).slice(0, 60)}` : ""}`,
      `Rs ${Math.round(total).toLocaleString("en-IN")} claimed`,
      "WITH ENGINEER"
    );
  const row = db.prepare("SELECT * FROM contractor_submissions WHERE id = ?").get(info.lastInsertRowid) as Row;
  res.status(201).json({
    claimedRs: Math.round(total),
    retentionRs: Math.round(total * 0.05),
    netRs: Math.round(total * 0.95),
    submission: submissionDto(row),
  });
});

app.get("/api/contractor/payments", requireContractor, (_req, res) => {
  const mine = myContractRows();
  const contracts = mine.map((c) => {
    const payments = db.prepare("SELECT * FROM payments WHERE contract_id = ? ORDER BY id").all(c.id) as Row[];
    return {
      ...contractDto(c),
      payments: payments.map(paymentDto),
      paidTotalRs: payments.filter((p) => p.status === "PAID").reduce((a, p) => a + p.amount_rs, 0),
    };
  });
  res.json({ contracts });
});

app.get("/api/contractor/queries", requireContractor, (_req, res) => {
  const rows = db.prepare("SELECT * FROM contractor_queries ORDER BY date DESC, id").all() as Row[];
  res.json(
    rows.map((q) => ({
      id: q.id,
      codeLine: q.code_line,
      code: q.code,
      title: q.title,
      detail: q.detail,
      from: q.from_name,
      date: q.date,
      status: q.status,
      reply: q.reply ?? undefined,
      replyDate: q.reply_date ?? undefined,
    }))
  );
});

app.post("/api/contractor/queries/:id/reply", requireContractor, (req, res) => {
  const q = db.prepare("SELECT * FROM contractor_queries WHERE id = ?").get(req.params.id) as Row | undefined;
  if (!q) {
    res.status(404).json({ error: "Query not found" });
    return;
  }
  const reply = String(req.body?.reply ?? "").trim();
  if (!reply) {
    res.status(422).json({ error: "Write a reply first — confirm the joint measurement time, or say what is still unclear." });
    return;
  }
  db.prepare("UPDATE contractor_queries SET reply = ?, reply_date = ? WHERE id = ?").run(reply, DEMO_TODAY, q.id);
  res.json({ id: q.id, reply, replyDate: DEMO_TODAY });
});

app.get("/api/contractor/profile", requireContractor, (_req, res) => {
  res.json({
    legalName: "Shrestha Nirman Sewa Pvt. Ltd.",
    shortName: CONTRACTOR_NAME,
    pan: "304182776",
    userName: "K. Shrestha",
    userRole: "Site Engineer",
    contracts: myContractRows().length,
  });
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
