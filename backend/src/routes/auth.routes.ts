import { Router } from "express";
import * as c from "../controllers/auth.controller.js";
import { authenticate } from "../middleware/auth.js";
import { loginLimiter } from "../middleware/rateLimit.js";
import { validate } from "../middleware/validate.js";
import { changePasswordSchema, loginSchema } from "../validators/auth.validators.js";

export const authRoutes = Router();
authRoutes.post("/login", loginLimiter, validate({ body: loginSchema }), c.login);
authRoutes.post("/refresh", c.refresh);
authRoutes.post("/logout", c.logout);
authRoutes.get("/me", authenticate, c.me);
authRoutes.put("/password", authenticate, validate({ body: changePasswordSchema }), c.changePassword);
