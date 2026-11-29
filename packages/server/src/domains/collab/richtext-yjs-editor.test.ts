import { plainTextToRichTextDocument, richTextToPlainText } from "@noname/documents";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { RichTextYjsEditor } from "./richtext-yjs-editor";

describe("RichTextYjsEditor", () => {
  it("writes RichTextDocument into a shared Y.Doc for other peers", () => {
    const ydoc = new Y.Doc();
    const editorA = new RichTextYjsEditor();
    const peerEditor = new RichTextYjsEditor();

    editorA.bind(ydoc);
    peerEditor.bind(ydoc);

    editorA.applyDocument(plainTextToRichTextDocument("Live merge"));

    expect(richTextToPlainText(peerEditor.currentDocument())).toBe("Live merge");

    editorA.destroy();
    peerEditor.destroy();
    ydoc.destroy();
  });
});
