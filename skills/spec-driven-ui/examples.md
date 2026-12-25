# Spec-Driven UI — Examples

Pattern recipes. Copy the **shape**, not domain-specific field names.

---

## Example 1: Editable draft panel (settings)

**Component:** `AuthSettingsForm` (admin catalog)  
**Action:** `saveAuthConfig`  
**Layout template:** `admin_dashboard`

```
AdminShell (activeNav: "auth")
  └── AuthSettingsForm (flat props from layout)
        └── useMountAction("loadAuthSettings") → $state loaded + loadedAt
        └── AuthSettingsFields key={loaded.loadedAt}
              └── useCatalogSubmit().submit({ action: "saveAuthConfig", params: { … } })
                    └── handler → setState after save
```

**Route:** `/admin/settings/auth` → existing `admin_dashboard` template.

**Build:** catalog schema (props + action params) → component + registry → load handler writes `$state` with `loadedAt` → flat layout props → action handler for save.

---

## Example 2: Editable draft panel (CMS)

**Component:** `ContentEntryAdmin`  
**Actions:** `loadContentAdmin`, `createContentEntry`, `saveContentEntry`, `publishContentEntry`  
**Layout template:** `admin_content`

```
AdminShell (activeNav: "content")
  └── ContentEntryAdmin
        └── useMountAction("loadContentAdmin", { contentType, locale })
        └── ContentEntryEntriesPanel key={loaded.loadedAt}
              └── useCatalogSubmit + entry action helpers
```

**Route:** `/admin/content`, `/admin/content/:type` → `admin_content`.

**Why not a per-type admin page:** Content type schema drives fields — one panel for `page`, `product`, any type.

---

## Example 3: Single-shot action (login)

**Components:** `AuthLayout` → `LoginForm`  
**Actions:** `login`, `idpLogin` — **`execute` directly**, no `useCatalogSubmit`  
**Layout template:** `login`

```
LoginForm (flat props from layout spec)
  └── execute({ action: "login", params: { email, password, redirectPath } })
```

Copy in layout **flat props**. Which providers show comes from API → `$state`; button **text** still from spec `props.providers.*`.

---

## Example 4: Read-only list (Access → People)

**Components:** `MountAction` (in spec) + `AccessAdmin` / `AccessTab` + `UsersAdminForm`  
**Action:** `loadScopeAdmin` → writes the scope lists and roster to their `$state` paths  
**Layout template:** `admin_access`

```json
"access": { "type": "AccessAdmin", "props": { … }, "children": ["peopleTab", "teamsTab", "folderAccessTab"] },
"peopleTab": { "type": "AccessTab", "props": { "tab": "people" }, "children": ["usersAdmin"] },
"usersAdmin": { "type": "UsersAdminForm", "props": { … } }
```

```
MountAction → handler → setState(scope/team paths)
AccessAdmin → AccessTab (keyed by the current route) → UsersAdminForm → table
```

**Dynamic loads** (URL-dependent): `useMountAction` in the panel with **stable** `useMemo` params.

**No editable draft** for the table — invite/submit actions use `useCatalogSubmit` where needed.

---

## Example 5: Extension widget (storefront)

**Extension:** `commerce` — `ProductCard`, `addToCart`

```
layout home spec
  └── ProductCard (contentRef → CMS $state at edge)
        └── Button action: "addToCart"
```

Extension catalog only — **no new client route**. Enable via tenant catalog manifest.

**Build:** extension schema + components + actions + registry + manifest entry + block in layout spec.

---

## Minimal new panel (template)

Use **`useCatalogSubmit` + `loadedAt`/`key`** for [editable draft panels](SKILL.md#editable-draft-panels). Otherwise `execute` directly.

### Catalog schema

Flat `z.object` only ([props-contract.md](props-contract.md)):

```typescript
MySettingsPanel: {
  props: z.object({
    title: z.string(),
    description: z.string().nullable(),
    saveLabel: z.string(),
    publishLabel: z.string(),
    locale: z.string().default("en"),
  }),
},
```

### Layout snippet

```typescript
{
  root: "shell",
  elements: {
    shell: {
      type: "AdminShell",
      props: {
        activeNav: "my",
        title: "My settings",
        nav: { my: "My settings" },
      },
      children: ["panel"],
    },
    panel: {
      type: "MySettingsPanel",
      props: {
        locale: "en",
        title: "My settings",
        description: null,
        saveLabel: "Save draft",
        publishLabel: "Save & publish",
      },
    },
  },
}
```

### Component (save via useCatalogSubmit)

```typescript
function MySettingsFields({ loaded, props, loadError }) {
  const { submit, pending, error } = useCatalogSubmit();
  const [enabled, setEnabled] = useState(loaded.enabled);

  async function handleSave() {
    await submit({
      action: "saveMySettings",
      params: { enabled },
      successMessage: props.savedMessage,
    });
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void handleSave(); }}>
      <Button type="submit" disabled={pending}>
        {pending ? props.savingLabel : props.saveLabel}
      </Button>
    </form>
  );
}

<MySettingsFields key={loaded.loadedAt} loaded={loaded} … />
```

Load handler attaches `loadedAt` when writing `$state`. Register handler in catalog registry.

### New template (only if needed)

Extend host template map with a new layout name, then upsert that layout document in seed/bootstrap.
