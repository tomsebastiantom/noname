import type { Hono } from "hono";
import {
  createFormSubmissionsService,
  createFormsRoutes,
  createFormsService,
} from "../domains/forms";
import { createPostgresFormSubmissionsRepository } from "../domains/forms/adapters/postgres";
import type { Database } from "../drizzle";

type FormsStorage = Parameters<typeof createFormsService>[0]["storage"];
type SubmissionsCounter = Parameters<typeof createFormSubmissionsService>[0]["counter"];

/**
 * Composes and mounts the forms domain, returning the services composition still reads: the forms service (a lookup and the outbound router), the submissions
 * service (capabilities, the outbound router, the retention sweep) and the submissions repository (the reports export).
 */
export function mountFormRoutes(
  app: Hono,
  options: { db: Database; storage: FormsStorage; counter: SubmissionsCounter },
): {
  formsService: ReturnType<typeof createFormsService>;
  formSubmissions: ReturnType<typeof createFormSubmissionsService>;
  formSubmissionsRepository: ReturnType<typeof createPostgresFormSubmissionsRepository>;
} {
  const formsService = createFormsService({ storage: options.storage });
  const formSubmissionsRepository = createPostgresFormSubmissionsRepository(options.db);
  const formSubmissions = createFormSubmissionsService({
    forms: formsService,
    submissions: formSubmissionsRepository,
    counter: options.counter,
  });
  app.route("/api/forms", createFormsRoutes(formsService, formSubmissions));
  return { formsService, formSubmissions, formSubmissionsRepository };
}
