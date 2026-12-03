import type { NextFunction, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import multer from "multer";
import { logger } from "../config/logger.js";
import { ApiError } from "../utils/errors.js";

export function notFoundHandler(req: Request, _res: Response, next: NextFunction) {
  next(new ApiError(404, `Route ${req.method} ${req.path} not found`, "ROUTE_NOT_FOUND"));
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  let status = 500;
  let code = "INTERNAL_ERROR";
  let message = "Something went wrong. Please try again.";
  let details: unknown;

  if (err instanceof ApiError) {
    ({ status, code, message, details } = err);
  } else if (err instanceof ZodError) {
    status = 422;
    code = "VALIDATION_ERROR";
    message = err.issues[0] ? `${err.issues[0].path.join(".") || "input"}: ${err.issues[0].message}` : "Invalid input";
    details = err.issues.map((i) => ({ field: i.path.join("."), message: i.message }));
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      status = 409;
      code = "DUPLICATE";
      const target = (err.meta?.target as string[] | undefined)?.join(", ");
      message = `A record with the same ${target ?? "value"} already exists`;
    } else if (err.code === "P2025") {
      status = 404;
      code = "NOT_FOUND";
      message = "Record not found";
    } else if (err.code === "P2003") {
      status = 409;
      code = "IN_USE";
      message = "This record is referenced by other records and cannot be changed";
    }
  } else if (err instanceof multer.MulterError) {
    status = 400;
    code = "UPLOAD_ERROR";
    message = err.code === "LIMIT_FILE_SIZE" ? "File is too large" : err.message;
  } else if (err instanceof SyntaxError && "body" in (err as object)) {
    status = 400;
    code = "BAD_JSON";
    message = "Malformed JSON body";
  }

  if (status >= 500) logger.error({ err, path: req.path }, "Unhandled error");
  res.status(status).json({ success: false, error: { code, message, ...(details ? { details } : {}) } });
}
