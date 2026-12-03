import type { NextFunction, Request, Response } from "express";
import type { ZodTypeAny, z } from "zod";

/**
 * Validates req.body / req.query / req.params with Zod. Parsed values are stored on
 * res.locals so handlers get coerced, typed data (Express 5 makes req.query read-only).
 */
export const validate =
  (schemas: { body?: ZodTypeAny; query?: ZodTypeAny; params?: ZodTypeAny }) =>
  (req: Request, res: Response, next: NextFunction) => {
    try {
      if (schemas.body) res.locals.body = schemas.body.parse(req.body ?? {});
      if (schemas.query) res.locals.query = schemas.query.parse(req.query ?? {});
      if (schemas.params) res.locals.params = schemas.params.parse(req.params ?? {});
      next();
    } catch (e) {
      next(e);
    }
  };

export const body = <T extends ZodTypeAny>(res: Response) => res.locals.body as z.infer<T>;
export const query = <T extends ZodTypeAny>(res: Response) => res.locals.query as z.infer<T>;
