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
