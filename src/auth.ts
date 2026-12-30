import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

const SECRET = process.env.JWT_SECRET ?? "civictrack-dev-secret-change-me";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  palikaId: string | null;
  ward: number | null;
}

export function signToken(user: AuthUser): string {
  return jwt.sign(user, SECRET, { expiresIn: "7d" });
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) {
    res.status(401).json({ error: "Sign-in required" });
    return;
  }
  try {
    const payload = jwt.verify(token, SECRET) as AuthUser;
    (req as any).user = payload;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired session" });
  }
}

export function currentUser(req: Request): AuthUser {
  return (req as any).user as AuthUser;
}

/** Gate for contractor-only routes. */
export function requireContractor(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    const user = currentUser(req);
    if (user.role !== "CONTRACTOR") {
      res.status(403).json({ error: "Contractor sign-in required" });
      return;
    }
    next();
  });
}

const STAFF_ROLES = new Set(["ENGINEER", "WARD_SECRETARY", "ACCOUNTS"]);

/** Gate for ward-office routes (engineer, ward secretary, accounts). */
export function requireStaff(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!STAFF_ROLES.has(currentUser(req).role)) {
      res.status(403).json({ error: "Staff sign-in required" });
      return;
    }
    next();
  });
}
