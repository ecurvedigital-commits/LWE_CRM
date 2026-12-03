export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "ERROR",
    public details?: unknown,
  ) {
    super(message);
  }
  static badRequest(msg: string, details?: unknown) { return new ApiError(400, msg, "BAD_REQUEST", details); }
  static unauthorized(msg = "Authentication required") { return new ApiError(401, msg, "UNAUTHORIZED"); }
  static forbidden(msg = "You do not have permission to perform this action") { return new ApiError(403, msg, "FORBIDDEN"); }
  static notFound(entity = "Resource") { return new ApiError(404, `${entity} not found`, "NOT_FOUND"); }
  static conflict(msg: string, details?: unknown) { return new ApiError(409, msg, "CONFLICT", details); }
}
