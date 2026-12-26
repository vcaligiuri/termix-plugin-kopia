import type { Router } from "express";
import { registerRoutes } from "./routes.js";
import { registerOperations } from "./operations.js";

type BackendContext = Parameters<typeof registerRoutes>[1];

export async function activate(ctx: BackendContext): Promise<void> {
  const router = ctx.http.router() as Router;
  registerRoutes(router, ctx);
  registerOperations(ctx);
}
