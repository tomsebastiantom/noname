import { defineCatalog } from "@json-render/core";
import { defineRegistry } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { shadcnComponents } from "@json-render/shadcn";
import { catalogSchemasFor } from "@noname/catalog";
import {
  EditorCanvasSlot,
  EditorLayerTreeSlot,
  EditorPaletteSlot,
  EditorPropsPanelSlot,
  VisualEditorShell,
} from "./components/shell/VisualEditorShell";
import { editorActionSchemas } from "./schemas/actions";
import { editorComponentSchemas } from "./schemas/components";

export { EditorCanvas } from "./components/canvas/EditorCanvas";
export { ComponentPalette } from "./components/palette/ComponentPalette";
export { PropsPanel } from "./components/panel/PropsPanel";
export { EditPageView } from "./components/shell/EditPageView";
export { SaveBar } from "./components/shell/SaveBar";
export { VisualEditorShell } from "./components/shell/VisualEditorShell";

import { editorActionHandlers } from "./actions";

const editorCatalog = defineCatalog(schema, {
  // Editor-local schemas first, the catalogue's renderer slice last: the current precedence is preserved (CAT-03 records it as an open inconsistency).
  components: { ...editorComponentSchemas, ...catalogSchemasFor(["renderer"]) },
  actions: editorActionSchemas,
});

const editorComponentMap = {
  VisualEditorShell,
  EditorPalette: EditorPaletteSlot,
  EditorLayerTree: EditorLayerTreeSlot,
  EditorCanvas: EditorCanvasSlot,
  EditorPropsPanel: EditorPropsPanelSlot,
};

export const { registry: editorRegistry, handlers: editorHandlers } = defineRegistry(
  editorCatalog,
  {
    components: { ...editorComponentMap, ...shadcnComponents },
    actions: editorActionHandlers as never,
  },
);

/** json-render component map for a spec-driven visual editor shell. */
export const editorComponents = editorComponentMap;
