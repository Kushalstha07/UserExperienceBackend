/**
 * Regenerates src/seed-data.json from the frontend demo datasets
 * (civictrack-frontend/src/data/*) so the backend seeds from exactly
 * the same records the frontend currently renders.
 * Run: npm run seed:export
 */
import { writeFileSync } from "node:fs";
import { PROVINCES, NATIONAL } from "../../civictrack-frontend/src/data/provinces.ts";
import { PALIKAS } from "../../civictrack-frontend/src/data/palikas.ts";
import { CONTRACTS, paymentsFor } from "../../civictrack-frontend/src/data/contracts.ts";
import { SURYABINAYAK_WARDS, WARD7_OFFICE, FORMER_VDC_LOOKUP } from "../../civictrack-frontend/src/data/wards.ts";
import {
  RECENT_MEASUREMENTS,
  BILLS_QUEUE,
  PAID_BILLS,
  DOCUMENTS,
  QUESTIONS,
  PUBLISHED_LOG,
  DASHBOARD_QUEUE,
  MEASUREMENT_BILLS,
} from "../../civictrack-frontend/src/data/staff.ts";
import { SUBMISSIONS, ENGINEER_QUERIES } from "../../civictrack-frontend/src/data/contractor.ts";

const data = {
  provinces: PROVINCES,
  national: NATIONAL,
  palikas: PALIKAS,
  contracts: CONTRACTS.map((c) => ({ ...c, payments: paymentsFor(c) })),
  suryabinayakWards: SURYABINAYAK_WARDS,
  ward7Office: WARD7_OFFICE,
  formerVdcLookup: FORMER_VDC_LOOKUP,
  recentMeasurements: RECENT_MEASUREMENTS,
  billsQueue: BILLS_QUEUE,
  paidBills: PAID_BILLS,
  documents: DOCUMENTS,
  questions: QUESTIONS,
  publishedLog: PUBLISHED_LOG,
  dashboardQueue: DASHBOARD_QUEUE,
  measurementBills: MEASUREMENT_BILLS,
  contractorSubmissions: SUBMISSIONS.map((s) => ({ ...s, contractor: "Shrestha Nirman Sewa Pvt. Ltd." })),
  contractorQueries: ENGINEER_QUERIES,
};

const out = new URL("../src/seed-data.json", import.meta.url);
writeFileSync(out, JSON.stringify(data, null, 2));
console.log(
  `seed-data.json written: ${data.contracts.length} contracts, ${data.palikas.length} palikas, ${data.provinces.length} provinces, ${data.questions.length} questions, ${data.documents.length} documents, ${data.publishedLog.length} published entries`
);
