import { z } from "zod";

/**
 * Shared navigation menu contract (RFC — Admin navigation menus as content, 2026-12-28).
 *
 * One typed tree/target contract is shared by admin menus and future tenant/content menus. Admin
 * menus v1 are stricter: a link targets a route id only (`adminRoute`); the shared `url` target is
 * carried for later site/content menus and is rejected by the default validator.
 *
 * Rules pinned by this module for the later lanes:
 * - Node ids and menu ids are stable lowercase dot-separated ids; node ids are unique within one
 *   menu tree and, checked by `validateNavigationMenus`, across all menus of one owner.
 * - Array order is render order. There is no numeric order field.
 * - A group label is optional/null; a link label defaults to the target page title through
 *   `resolveMenuLinkLabel`. Null labels/icons are preserved as explicit data; labels and hrefs are
 *   trimmed.
 * - Validation is fail-closed: malformed nodes, unknown keys, duplicate ids and unsupported targets
 *   produce typed `INVALID_NAVIGATION` issues, never silently dropped nodes.
 */

export const ADMIN_NAVIGATION_CONTENT_TYPE = "navigation_menu";
export const ADMIN_SIDEBAR_MENU_ID = "admin.sidebar";
export const ADMIN_PROFILE_MENU_ID = "admin.profile";

/** The two admin menu ids, in their canonical manifest order. */
export const ADMIN_NAVIGATION_MENU_IDS = [ADMIN_SIDEBAR_MENU_ID, ADMIN_PROFILE_MENU_ID] as const;

/** The normal-content-type field marker that opts a json field into navigation validation. */
export const NAVIGATION_MENU_FIELD_FORMAT = "navigationMenu";
export const NAVIGATION_MENU_FIELD_CONSTRAINTS = Object.freeze({
  format: NAVIGATION_MENU_FIELD_FORMAT,
});

export function hasNavigationMenuFieldFormat(
  constraints: Record<string, unknown> | undefined,
): boolean {
  return constraints?.format === NAVIGATION_MENU_FIELD_FORMAT;
}

/**
 * Stable id grammar shared by menu ids, node ids and admin label-pack node keys. Every dot-separated
 * segment starts with a letter and ends with a letter or digit (no trailing `-`/`_`). A
 * UUID-shaped value is rejected explicitly below even when it satisfies this shape.
 */
export const NAVIGATION_ID_PATTERN =
  /^[a-z](?:[a-z0-9_-]*[a-z0-9])?(?:\.[a-z](?:[a-z0-9_-]*[a-z0-9])?)*$/;
export const NAVIGATION_UUID_SHAPED_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const NAVIGATION_ID_MAX_LENGTH = 128;
export const NAVIGATION_LABEL_MAX_LENGTH = 200;
export const NAVIGATION_URL_HREF_MAX_LENGTH = 2048;

function navigationIdSchema(kind: "menu" | "node") {
  return z
    .string()
    .min(1)
    .max(NAVIGATION_ID_MAX_LENGTH)
    .regex(
      NAVIGATION_ID_PATTERN,
      `${kind} id must be lowercase dot-separated segments (for example '${kind === "menu" ? "admin.sidebar" : "platform.account"}'), each ending in a letter or digit`,
    )
    .refine(
      (value) => !NAVIGATION_UUID_SHAPED_PATTERN.test(value),
      `${kind} id must not be a UUID-shaped route id`,
    );
}

export const navigationMenuIdSchema = navigationIdSchema("menu");

export const navigationNodeIdSchema = navigationIdSchema("node");

/**
 * Admin label packs key their `navigation` label overrides by this node-id contract. The shared
 * validator already enforces the same grammar; exporting the schema keeps pack validation and menu
 * entry validation on one spelling.
 */
export const adminNavigationNodeIdSchema = navigationNodeIdSchema;

export const navigationLabelSchema = z.string().trim().min(1).max(NAVIGATION_LABEL_MAX_LENGTH);

/** Admin label-pack `navigation` overrides: stable node id → translated label. */
export const adminNavigationLabelOverridesSchema = z.record(
  adminNavigationNodeIdSchema,
  navigationLabelSchema,
);
export type AdminNavigationLabelOverrides = z.infer<typeof adminNavigationLabelOverridesSchema>;

export const navigationIconSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/, "icon must be a lowercase icon name");

const NAVIGATION_URL_SCHEMES = ["http:", "https:", "mailto:", "tel:"] as const;
const HREF_FORBIDDEN_UNICODE = /[\p{Cc}\p{Cf}]/u;

function hasUnsafeHrefCharacters(href: string): boolean {
  if (HREF_FORBIDDEN_UNICODE.test(href)) return true;
  for (const character of href) {
    if (/\s/.test(character)) return true;
  }
  return false;
}

function isValidNavigationHref(href: string): boolean {
  if (hasUnsafeHrefCharacters(href)) return false;
  // Protocol-relative and backslash forms are resolved differently by browsers and URL consumers.
  if (href.startsWith("//") || href.includes("\\")) return false;
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(href)?.[0];
  if (scheme === undefined) return true;
  return NAVIGATION_URL_SCHEMES.includes(
    scheme.toLowerCase() as (typeof NAVIGATION_URL_SCHEMES)[number],
  );
}

export const navigationUrlHrefSchema = z
  .string()
  .trim()
  .min(1)
  .max(NAVIGATION_URL_HREF_MAX_LENGTH)
  .refine(
    isValidNavigationHref,
    "href must be a relative path/#fragment/?query or an http(s), mailto or tel URL without whitespace, Unicode control/format characters, backslashes or a leading '//'",
  );

const adminRouteMenuLinkTargetSchema = z.strictObject({
  kind: z.literal("adminRoute"),
  routeId: z.string().uuid(),
});

const urlMenuLinkTargetSchema = z.strictObject({
  kind: z.literal("url"),
  href: navigationUrlHrefSchema,
});

/** The shared target union; admin menu validation accepts only the `adminRoute` member. */
export const menuLinkTargetSchema = z.discriminatedUnion("kind", [
  adminRouteMenuLinkTargetSchema,
  urlMenuLinkTargetSchema,
]);

export type MenuLinkTarget = z.infer<typeof menuLinkTargetSchema>;

export interface MenuGroup {
  id: string;
  kind: "group";
  /** `null`/omitted renders the group unlabelled. */
  label?: string | null;
  children: MenuNode[];
}

export interface MenuLink {
  id: string;
  kind: "link";
  /** Optional label override; resolution defaults to the target page title. */
  label?: string | null;
  /** Admin icon name; `null`/omitted uses the generic fallback. */
  icon?: string | null;
  target: MenuLinkTarget;
}

export type MenuNode = MenuGroup | MenuLink;

export interface AdminNavigationMenu {
  id: string;
  nodes: MenuNode[];
}

/** The optional `manifest.navigation` shape. Menus are an ordered array; ids are lookup keys. */
export interface AdminManifestNavigation {
  menus: AdminNavigationMenu[];
}

export const INVALID_NAVIGATION_ERROR_CODE = "INVALID_NAVIGATION" as const;

export type NavigationPathSegment = string | number;

export interface NavigationValidationIssue {
  path: NavigationPathSegment[];
  message: string;
}

export type NavigationValidationResult<T> =
  | { valid: true; value: T; issues: []; errors: [] }
  | {
      valid: false;
      errorCode: typeof INVALID_NAVIGATION_ERROR_CODE;
      issues: NavigationValidationIssue[];
      errors: string[];
    };

export interface NavigationValidationOptions {
  /**
   * Admin menus v1 reject `url` targets. The shared type still carries them for later site/content
   * menus, which must opt in explicitly rather than silently broadening admin validation.
   */
  allowUrlTargets?: boolean;
}

/** Hard limits keep recursive validation fail-closed on pathological Content data. */
export const NAVIGATION_MAX_DEPTH = 32;
export const NAVIGATION_MAX_NODES = 2000;
export const NAVIGATION_MAX_MENUS = 100;

export function formatNavigationPath(path: readonly NavigationPathSegment[]): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") {
      out += `[${segment}]`;
    } else if (out.length > 0) {
      out += `.${segment}`;
    } else {
      out = segment;
    }
  }
  return out.length > 0 ? out : "(root)";
}

interface NavigationValidationContext {
  allowUrlTargets: boolean;
  issues: NavigationValidationIssue[];
  seenNodeIds: Map<string, string>;
  nodeCount: number;
  nodeLimitReported: boolean;
}

function createValidationContext(
  options: NavigationValidationOptions,
): NavigationValidationContext {
  return {
    allowUrlTargets: options.allowUrlTargets === true,
    issues: [],
    seenNodeIds: new Map(),
    nodeCount: 0,
    nodeLimitReported: false,
  };
}

function addIssue(
  ctx: NavigationValidationContext,
  path: readonly NavigationPathSegment[],
  message: string,
): void {
  ctx.issues.push({ path: [...path], message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(
  ctx: NavigationValidationContext,
  raw: Record<string, unknown>,
  allowed: readonly string[],
  path: readonly NavigationPathSegment[],
): void {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) addIssue(ctx, [...path, key], `unknown key '${key}'`);
  }
}

function addZodIssues(
  ctx: NavigationValidationContext,
  basePath: readonly NavigationPathSegment[],
  issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }>,
): void {
  for (const issue of issues) {
    const mapped = issue.path.map((segment) =>
      typeof segment === "number" ? segment : String(segment),
    );
    addIssue(ctx, [...basePath, ...mapped], issue.message);
  }
}

function readNodeId(
  raw: unknown,
  path: readonly NavigationPathSegment[],
  ctx: NavigationValidationContext,
): string | null {
  const parsed = navigationNodeIdSchema.safeParse(raw);
  if (!parsed.success) {
    addIssue(ctx, [...path, "id"], parsed.error.issues[0]?.message ?? "invalid node id");
    return null;
  }
  const id = parsed.data;
  const previous = ctx.seenNodeIds.get(id);
  if (previous !== undefined) {
    addIssue(ctx, [...path, "id"], `duplicate node id '${id}' (already used at ${previous})`);
  } else {
    ctx.seenNodeIds.set(id, formatNavigationPath(path));
  }
  return id;
}

function readOptionalLabel(
  raw: unknown,
  path: readonly NavigationPathSegment[],
  ctx: NavigationValidationContext,
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string") {
    addIssue(ctx, [...path, "label"], "label must be a non-blank string or null");
    return undefined;
  }
  const parsed = navigationLabelSchema.safeParse(raw);
  if (!parsed.success) {
    addIssue(
      ctx,
      [...path, "label"],
      `label must be 1-${NAVIGATION_LABEL_MAX_LENGTH} non-blank characters`,
    );
    return undefined;
  }
  return parsed.data;
}

function readOptionalIcon(
  raw: unknown,
  path: readonly NavigationPathSegment[],
  ctx: NavigationValidationContext,
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const parsed = navigationIconSchema.safeParse(raw);
  if (!parsed.success) {
    addIssue(ctx, [...path, "icon"], "icon must be a lowercase icon name");
    return undefined;
  }
  return parsed.data;
}

function readTarget(
  raw: unknown,
  path: readonly NavigationPathSegment[],
  ctx: NavigationValidationContext,
): MenuLinkTarget | null {
  const targetPath: NavigationPathSegment[] = [...path, "target"];
  if (!isRecord(raw)) {
    addIssue(ctx, targetPath, "target must be an object");
    return null;
  }
  if (raw.kind === "adminRoute") {
    const parsed = adminRouteMenuLinkTargetSchema.safeParse(raw);
    if (!parsed.success) {
      addZodIssues(ctx, targetPath, parsed.error.issues);
      return null;
    }
    return parsed.data;
  }
  if (raw.kind === "url") {
    if (!ctx.allowUrlTargets) {
      addIssue(
        ctx,
        targetPath,
        "admin navigation menus accept only adminRoute targets; url targets are not supported",
      );
    }
    const parsed = urlMenuLinkTargetSchema.safeParse(raw);
    if (!parsed.success) {
      addZodIssues(ctx, targetPath, parsed.error.issues);
      return null;
    }
    return parsed.data;
  }
  addIssue(ctx, [...targetPath, "kind"], "target kind must be 'adminRoute' or 'url'");
  return null;
}

function readNode(
  raw: unknown,
  path: readonly NavigationPathSegment[],
  depth: number,
  ctx: NavigationValidationContext,
): MenuNode | null {
  if (depth > NAVIGATION_MAX_DEPTH) {
    addIssue(ctx, path, `menu tree exceeds maximum nesting depth of ${NAVIGATION_MAX_DEPTH}`);
    return null;
  }
  if (ctx.nodeCount >= NAVIGATION_MAX_NODES) {
    if (!ctx.nodeLimitReported) {
      ctx.nodeLimitReported = true;
      addIssue(ctx, path, `menu tree exceeds maximum of ${NAVIGATION_MAX_NODES} nodes`);
    }
    return null;
  }
  if (!isRecord(raw)) {
    addIssue(ctx, path, "menu node must be an object");
    return null;
  }
  ctx.nodeCount += 1;

  if (raw.kind === "group") {
    rejectUnknownKeys(ctx, raw, ["id", "kind", "label", "children"], path);
    const id = readNodeId(raw.id, path, ctx);
    const label = readOptionalLabel(raw.label, path, ctx);
    const children: MenuNode[] = [];
    if (!Array.isArray(raw.children)) {
      addIssue(ctx, [...path, "children"], "children must be an array of menu nodes");
    } else {
      for (let index = 0; index < raw.children.length; index += 1) {
        if (ctx.nodeLimitReported) break;
        const child = readNode(raw.children[index], [...path, "children", index], depth + 1, ctx);
        if (child !== null) children.push(child);
      }
    }
    if (id === null) return null;
    return {
      id,
      kind: "group",
      ...(label !== undefined ? { label } : {}),
      children,
    };
  }

  if (raw.kind === "link") {
    rejectUnknownKeys(ctx, raw, ["id", "kind", "label", "icon", "target"], path);
    const id = readNodeId(raw.id, path, ctx);
    const label = readOptionalLabel(raw.label, path, ctx);
    const icon = readOptionalIcon(raw.icon, path, ctx);
    const target = readTarget(raw.target, path, ctx);
    if (id === null || target === null) return null;
    return {
      id,
      kind: "link",
      ...(label !== undefined ? { label } : {}),
      ...(icon !== undefined ? { icon } : {}),
      target,
    };
  }

  addIssue(ctx, [...path, "kind"], "menu node kind must be 'group' or 'link'");
  return null;
}

function succeeded<T>(value: T): NavigationValidationResult<T> {
  return { valid: true, value, issues: [], errors: [] };
}

function failed<T>(issues: NavigationValidationIssue[]): NavigationValidationResult<T> {
  return {
    valid: false,
    errorCode: INVALID_NAVIGATION_ERROR_CODE,
    issues,
    errors: issues.map((issue) => `${formatNavigationPath(issue.path)}: ${issue.message}`),
  };
}

/**
 * Validate one content field's menu tree (an ordered `MenuNode[]`). Node ids must be unique inside
 * this tree; cross-menu uniqueness and duplicate menu ids are enforced by `validateNavigationMenus`.
 */
export function validateNavigationMenuTree(
  value: unknown,
  options: NavigationValidationOptions = {},
): NavigationValidationResult<MenuNode[]> {
  const ctx = createValidationContext(options);
  if (!Array.isArray(value)) {
    addIssue(ctx, [], "menu tree must be an array of menu nodes");
    return failed(ctx.issues);
  }
  const nodes: MenuNode[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (ctx.nodeLimitReported) break;
    const node = readNode(value[index], [index], 1, ctx);
    if (node !== null) nodes.push(node);
  }
  return ctx.issues.length === 0 ? succeeded(nodes) : failed(ctx.issues);
}

/**
 * Validate a full owner menu list (the shape of `manifest.navigation`): unique menu ids and node ids
 * across every menu in the list, with array order preserved. Admin validation rejects `url`
 * targets unless `options.allowUrlTargets` is true.
 */
export function validateNavigationMenus(
  value: unknown,
  options: NavigationValidationOptions = {},
): NavigationValidationResult<AdminManifestNavigation> {
  const ctx = createValidationContext(options);
  if (!isRecord(value)) {
    addIssue(ctx, [], "navigation must be an object with a 'menus' array");
    return failed(ctx.issues);
  }
  rejectUnknownKeys(ctx, value, ["menus"], []);
  if (!Array.isArray(value.menus)) {
    addIssue(ctx, ["menus"], "menus must be an array of navigation menus");
    return failed(ctx.issues);
  }
  if (value.menus.length > NAVIGATION_MAX_MENUS) {
    addIssue(ctx, ["menus"], `menus exceeds maximum of ${NAVIGATION_MAX_MENUS} entries`);
  }
  const menuLimit = Math.min(value.menus.length, NAVIGATION_MAX_MENUS);
  const seenMenuIds = new Map<string, string>();
  const menus: AdminNavigationMenu[] = [];
  for (let index = 0; index < menuLimit; index += 1) {
    const menuPath: NavigationPathSegment[] = ["menus", index];
    const rawMenu: unknown = value.menus[index];
    if (!isRecord(rawMenu)) {
      addIssue(ctx, menuPath, "navigation menu must be an object");
      continue;
    }
    rejectUnknownKeys(ctx, rawMenu, ["id", "nodes"], menuPath);

    let id: string | null = null;
    const parsedId = navigationMenuIdSchema.safeParse(rawMenu.id);
    if (!parsedId.success) {
      addIssue(ctx, [...menuPath, "id"], parsedId.error.issues[0]?.message ?? "invalid menu id");
    } else {
      id = parsedId.data;
      const previous = seenMenuIds.get(id);
      if (previous !== undefined) {
        addIssue(
          ctx,
          [...menuPath, "id"],
          `duplicate menu id '${id}' (already used at ${previous})`,
        );
      } else {
        seenMenuIds.set(id, formatNavigationPath(menuPath));
      }
    }

    const nodes: MenuNode[] = [];
    if (!Array.isArray(rawMenu.nodes)) {
      addIssue(ctx, [...menuPath, "nodes"], "nodes must be an array of menu nodes");
    } else {
      for (let nodeIndex = 0; nodeIndex < rawMenu.nodes.length; nodeIndex += 1) {
        if (ctx.nodeLimitReported) break;
        const node = readNode(rawMenu.nodes[nodeIndex], [...menuPath, "nodes", nodeIndex], 1, ctx);
        if (node !== null) nodes.push(node);
      }
    }
    if (id !== null) menus.push({ id, nodes });
  }
  return ctx.issues.length === 0 ? succeeded({ menus }) : failed(ctx.issues);
}

/**
 * Canonical manifest menu order: `admin.sidebar`, `admin.profile`, then remaining ids lexicographic
 * by UTF-16 code unit. The validator preserves authored array order; projection is what sorts.
 */
export function compareAdminNavigationMenuIds(left: string, right: string): number {
  const fixed: readonly string[] = ADMIN_NAVIGATION_MENU_IDS;
  const leftRank = fixed.indexOf(left);
  const rightRank = fixed.indexOf(right);
  const leftKey = leftRank === -1 ? fixed.length : leftRank;
  const rightKey = rightRank === -1 ? fixed.length : rightRank;
  if (leftKey !== rightKey) return leftKey - rightKey;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Display label for a link: an authored override wins, otherwise the target page title. The route
 * title default is supplied by the projection (this module has no route read).
 */
export function resolveMenuLinkLabel(
  link: Pick<MenuLink, "label">,
  targetTitle: string | null | undefined,
): string | undefined {
  const override = link.label?.trim();
  if (override) return override;
  const title = targetTitle?.trim();
  return title ? title : undefined;
}

/**
 * Wire schema for the optional `manifest.navigation` payload. It accepts only admin-valid menus
 * (no `url` targets, unique ids), and parses to the normalized contract value.
 */
export const adminManifestNavigationSchema: z.ZodType<AdminManifestNavigation> = z
  .unknown()
  .transform((value, ctx) => {
    const result = validateNavigationMenus(value);
    if (!result.valid) {
      for (const issue of result.issues) {
        ctx.addIssue({
          code: "custom",
          path: issue.path,
          message: issue.message,
        });
      }
      return z.NEVER;
    }
    return result.value;
  });
