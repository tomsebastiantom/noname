CREATE TABLE "budget_envelopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"parent_envelope_id" uuid,
	"token_limit" bigint NOT NULL,
	"token_reserved" bigint DEFAULT 0 NOT NULL,
	"token_spent" bigint DEFAULT 0 NOT NULL,
	"cost_limit_micros" bigint,
	"cost_reserved_micros" bigint DEFAULT 0 NOT NULL,
	"cost_spent_micros" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_envelopes_token_limit_check" CHECK ("budget_envelopes"."token_limit" >= 0),
	CONSTRAINT "budget_envelopes_cost_limit_check" CHECK ("budget_envelopes"."cost_limit_micros" IS NULL OR "budget_envelopes"."cost_limit_micros" >= 0),
	CONSTRAINT "budget_envelopes_token_totals_check" CHECK ("budget_envelopes"."token_reserved" >= 0 AND "budget_envelopes"."token_spent" >= 0 AND "budget_envelopes"."token_reserved" + "budget_envelopes"."token_spent" <= "budget_envelopes"."token_limit"),
	CONSTRAINT "budget_envelopes_cost_totals_check" CHECK ("budget_envelopes"."cost_reserved_micros" >= 0 AND "budget_envelopes"."cost_spent_micros" >= 0 AND ("budget_envelopes"."cost_limit_micros" IS NULL OR "budget_envelopes"."cost_reserved_micros" + "budget_envelopes"."cost_spent_micros" <= "budget_envelopes"."cost_limit_micros"))
);
--> statement-breakpoint
CREATE TABLE "budget_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"envelope_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"reservation_id" uuid,
	"kind" text NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"provider" text,
	"model" text,
	"ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_ledger_kind_check" CHECK ("budget_ledger"."kind" IN ('reserve', 'consume', 'release', 'adjust')),
	CONSTRAINT "budget_ledger_amounts_check" CHECK ("budget_ledger"."tokens" >= 0 AND "budget_ledger"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "budget_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"envelope_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"tokens_reserved" bigint NOT NULL,
	"cost_reserved_micros" bigint DEFAULT 0 NOT NULL,
	"tokens_consumed" bigint DEFAULT 0 NOT NULL,
	"cost_consumed_micros" bigint DEFAULT 0 NOT NULL,
	"tokens_released" bigint DEFAULT 0 NOT NULL,
	"cost_released_micros" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"provider" text,
	"model" text,
	"ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_reservations_status_check" CHECK ("budget_reservations"."status" IN ('held', 'consumed', 'released')),
	CONSTRAINT "budget_reservations_totals_check" CHECK ("budget_reservations"."tokens_reserved" >= 0 AND "budget_reservations"."tokens_consumed" >= 0 AND "budget_reservations"."tokens_released" >= 0 AND "budget_reservations"."cost_reserved_micros" >= 0 AND "budget_reservations"."cost_consumed_micros" >= 0 AND "budget_reservations"."cost_released_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "run_refs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"kind" text NOT NULL,
	"root_run_id" uuid NOT NULL,
	"parent_run_id" uuid,
	"depth" integer NOT NULL,
	"agent_type" text,
	"registered_agent_id" uuid,
	"actor_user_id" text,
	"actor_agent_kind" text,
	"actor_agent_id" text,
	"grant_id" text,
	"channel" text NOT NULL,
	"effective_caps" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_refs_kind_check" CHECK ("run_refs"."kind" IN ('workflow', 'agent', 'external_call')),
	CONSTRAINT "run_refs_depth_check" CHECK ("run_refs"."depth" >= 0),
	CONSTRAINT "run_refs_channel_check" CHECK ("run_refs"."channel" IN ('internal', 'mcp', 'http')),
	CONSTRAINT "run_refs_actor_agent_kind_check" CHECK ("run_refs"."actor_agent_kind" IS NULL OR "run_refs"."actor_agent_kind" IN ('internal', 'external')),
	CONSTRAINT "run_refs_effective_caps_check" CHECK ("run_refs"."effective_caps" IS NULL OR jsonb_typeof("run_refs"."effective_caps") = 'array')
);
--> statement-breakpoint
ALTER TABLE "budget_envelopes" ADD CONSTRAINT "budget_envelopes_run_id_run_refs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run_refs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_envelopes" ADD CONSTRAINT "budget_envelopes_parent_envelope_id_budget_envelopes_id_fk" FOREIGN KEY ("parent_envelope_id") REFERENCES "public"."budget_envelopes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_ledger" ADD CONSTRAINT "budget_ledger_envelope_id_budget_envelopes_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."budget_envelopes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_ledger" ADD CONSTRAINT "budget_ledger_run_id_run_refs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run_refs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_ledger" ADD CONSTRAINT "budget_ledger_reservation_id_budget_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."budget_reservations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_envelope_id_budget_envelopes_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."budget_envelopes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_run_id_run_refs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run_refs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_envelopes_run_unique" ON "budget_envelopes" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "budget_envelopes_parent_idx" ON "budget_envelopes" USING btree ("parent_envelope_id");--> statement-breakpoint
CREATE INDEX "budget_ledger_org_run_idx" ON "budget_ledger" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE INDEX "budget_ledger_org_reservation_idx" ON "budget_ledger" USING btree ("org_id","reservation_id");--> statement-breakpoint
CREATE INDEX "budget_ledger_envelope_idx" ON "budget_ledger" USING btree ("envelope_id");--> statement-breakpoint
CREATE UNIQUE INDEX "budget_ledger_reservation_kind_unique" ON "budget_ledger" USING btree ("envelope_id","reservation_id","kind") WHERE "budget_ledger"."reservation_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_reservations_envelope_idempotency_unique" ON "budget_reservations" USING btree ("envelope_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "budget_reservations_org_run_idx" ON "budget_reservations" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE INDEX "run_refs_org_root_idx" ON "run_refs" USING btree ("org_id","root_run_id");--> statement-breakpoint
CREATE INDEX "run_refs_org_kind_idx" ON "run_refs" USING btree ("org_id","kind");--> statement-breakpoint
CREATE INDEX "run_refs_parent_idx" ON "run_refs" USING btree ("parent_run_id");
--> statement-breakpoint
-- Backfill the existing workflow runs. Their public ids are the ids run_refs uses.
-- Root/depth are resolved from the topmost reachable same-org ancestor; the immediate parent is
-- kept whenever that parent row exists in the same org. A same-org cycle is broken deterministically
-- at the smallest run id in the cycle (its parent becomes NULL and it is the root).
-- effective_caps stays NULL: these runs predate the authority snapshot and must fail closed.
-- workflow_runs.actor_permissions is deliberately left untouched and stays readable.
WITH RECURSIVE walks AS (
	SELECT
		w.id AS run_id,
		w.org_id,
		w.id AS ancestor_id,
		w.parent_run_id AS ancestor_parent_id,
		0 AS distance,
		ARRAY[w.id] AS path
	FROM workflow_runs w
	UNION ALL
	SELECT
		walks.run_id,
		walks.org_id,
		p.id AS ancestor_id,
		p.parent_run_id AS ancestor_parent_id,
		walks.distance + 1,
		walks.path || p.id
	FROM walks
	JOIN workflow_runs p
		ON p.id = walks.ancestor_parent_id
		AND p.org_id = walks.org_id
	WHERE NOT (p.id = ANY(walks.path))
),
terminal AS (
	SELECT DISTINCT ON (run_id)
		run_id,
		org_id,
		ancestor_id,
		ancestor_parent_id,
		distance,
		path
	FROM walks
	ORDER BY run_id, distance DESC
),
marked AS (
	SELECT
		t.*,
		CASE
			WHEN t.ancestor_parent_id IS NOT NULL
				AND t.ancestor_parent_id = ANY(t.path)
			THEN (
				SELECT min(node_id::text)::uuid
				FROM unnest(t.path) WITH ORDINALITY AS u(node_id, ord)
				WHERE u.ord >= array_position(t.path, t.ancestor_parent_id)
			)
			ELSE NULL
		END AS cycle_min
	FROM terminal t
),
resolved AS (
	SELECT
		m.*,
		COALESCE(m.cycle_min, m.ancestor_id) AS root_run_id,
		CASE
			WHEN m.cycle_min IS NOT NULL
			THEN array_position(m.path, m.cycle_min) - 1
			ELSE m.distance
		END AS depth
	FROM marked m
)
INSERT INTO run_refs (
	id,
	org_id,
	kind,
	root_run_id,
	parent_run_id,
	depth,
	channel,
	effective_caps,
	created_at
)
SELECT
	w.id,
	w.org_id,
	'workflow',
	COALESCE(r.root_run_id, w.id),
	CASE
		WHEN w.parent_run_id IS NOT NULL
			AND w.id IS DISTINCT FROM r.root_run_id
			AND EXISTS (
				SELECT 1
				FROM workflow_runs p
				WHERE p.id = w.parent_run_id
					AND p.org_id = w.org_id
			)
		THEN w.parent_run_id
		ELSE NULL
	END,
	COALESCE(r.depth, 0),
	'internal',
	NULL,
	w.started_at
FROM workflow_runs w
LEFT JOIN resolved r ON r.run_id = w.id
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
-- Backfill the existing agent tasks as root agent runs. Their created actor columns become the
-- delegating actor fields; agent_type is joined from the registration when present. No snapshot.
INSERT INTO run_refs (
	id,
	org_id,
	kind,
	root_run_id,
	parent_run_id,
	depth,
	agent_type,
	registered_agent_id,
	actor_user_id,
	actor_agent_kind,
	actor_agent_id,
	channel,
	effective_caps,
	created_at
)
SELECT
	t.id,
	t.org_id,
	'agent',
	t.id,
	NULL,
	0,
	COALESCE(ra.agent_type, ra.slug),
	t.registered_agent_id,
	CASE
		WHEN t.created_actor_type = 'human' THEN t.created_actor_id
		WHEN t.created_actor_type = 'agent' THEN t.created_on_behalf_of
		ELSE t.created_on_behalf_of
	END,
	CASE WHEN t.created_actor_type = 'agent' THEN 'internal' ELSE NULL END,
	CASE WHEN t.created_actor_type = 'agent' THEN t.created_actor_id ELSE NULL END,
	'internal',
	NULL,
	t.created_at
FROM agent_tasks t
LEFT JOIN registered_agents ra
	ON ra.id = t.registered_agent_id
	AND ra.org_id = t.org_id
ON CONFLICT (id) DO NOTHING;
